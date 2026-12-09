import { mkdirSync, rmdirSync, readFileSync, writeFileSync, openSync, closeSync, fsyncSync, unlinkSync, rmSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";

function processStartToken(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    if (close < 0) return null;
    return stat.slice(close + 2).trim().split(/\\s+/)[19] || null;
  } catch {
    return null;
  }
}

function processAlive(owner) {
  const pid = Number(owner?.pid);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); }
  catch (error) { return error?.code === "EPERM"; }
  const expectedStart = typeof owner.process_start === "string" ? owner.process_start : "";
  const currentStart = expectedStart ? processStartToken(pid) : null;
  // A live PID with a different kernel start-time is a reused PID, not
  // the process that created this lock. On platforms without /proc, keep
  // the conservative process.kill result.
  if (expectedStart && currentStart && expectedStart !== currentStart) return false;
  return true;
}

function waitBriefly() {
  if (typeof Atomics?.wait === "function" && typeof SharedArrayBuffer === "function") {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
}

function readOwner(ownerPath) {
  try { return JSON.parse(readFileSync(ownerPath, "utf8")); }
  catch { return null; }
}

function writeOwner(ownerPath, payload) {
  const fd = openSync(ownerPath, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(payload), "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function acquireFileLockSync(targetPath, {
  timeoutMs = 5000,
  staleMs = 60_000,
} = {}) {
  const lockPath = targetPath + ".lock";
  const ownerPath = lockPath + "/owner.json";
  const reaperPath = lockPath + ".reaper";
  const token = randomBytes(16).toString("hex");
  const deadline = Date.now() + Math.max(100, Number(timeoutMs) || 5000);
  let acquired = false;

  while (!acquired) {
    try {
      // mkdir is the atomic exclusion primitive. A lock is a directory so
      // its ownership record is never mistaken for a partially-created lock.
      mkdirSync(lockPath, { mode: 0o700 });
      try {
        writeOwner(ownerPath, { pid: process.pid, process_start: processStartToken(process.pid), at: Date.now(), token });
        acquired = true;
      } catch (error) {
        // A failed owner write may have left a partial file. Remove it before
        // removing the directory so the next caller is not stranded.
        try { unlinkSync(ownerPath); } catch {}
        try { rmdirSync(lockPath); } catch {}
        throw error;
      }
    } catch (error) {
      if (error?.code !== "EEXIST" && error?.code !== "EISDIR") throw error;

      const owner = readOwner(ownerPath);
      let stale = false;
      let lockStat = null;
      try { lockStat = statSync(lockPath); } catch {}
      const lockAge = lockStat
        ? Date.now() - Number(owner?.at || lockStat.mtimeMs)
        : 0;
      if (lockStat && lockAge > staleMs && (!owner || !processAlive(owner))) {
        // Serialize stale-lock reclamation separately. This also recovers
        // a process crash after mkdir(lockPath) but before owner.json is
        // durably written.
        let reaperClaimed = false;
        try {
          mkdirSync(reaperPath, { mode: 0o700 });
          reaperClaimed = true;
        } catch (claimError) {
          if (claimError?.code !== "EEXIST" && claimError?.code !== "EISDIR") throw claimError;
        }
        if (reaperClaimed) {
          try {
            const current = readOwner(ownerPath);
            let currentStat = null;
            try { currentStat = statSync(lockPath); } catch {}
            const sameLock = currentStat
              && currentStat.dev === lockStat.dev
              && currentStat.ino === lockStat.ino;
            const sameOwner = owner ? current?.token === owner.token : current === null;
            const currentAge = currentStat
              ? Date.now() - Number(current?.at || currentStat.mtimeMs)
              : 0;
            if (sameLock && sameOwner && currentAge > staleMs && (!current || !processAlive(current))) {
              rmSync(lockPath, { recursive: true, force: true });
              stale = true;
            }
          } finally {
            try { rmdirSync(reaperPath); } catch {}
          }
        }
      }

      if (stale) continue;
      if (Date.now() >= deadline) {
        const lockError = new Error(`timed out waiting for file lock: ${targetPath}`);
        lockError.code = "LOCK_TIMEOUT";
        throw lockError;
      }
      waitBriefly();
    }
  }

  try {
    return callback();
  } finally {
    const current = readOwner(ownerPath);
    if (current?.token === token) {
      try { unlinkSync(ownerPath); } catch {}
      try { rmdirSync(lockPath); } catch {}
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = readOwner(ownerPath);
    if (current?.token === token) {
      try { unlinkSync(ownerPath); } catch {}
      try { rmdirSync(lockPath); } catch {}
    }
  };
}

export function withFileLockSync(targetPath, callback, options = {}) {
  const release = acquireFileLockSync(targetPath, options);
  try {
    return callback();
  } finally {
    release();
  }
}
