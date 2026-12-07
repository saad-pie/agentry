import { mkdirSync, rmdirSync, readFileSync, writeFileSync, openSync, closeSync, fsyncSync, unlinkSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code === "EPERM"; }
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

export function withFileLockSync(targetPath, callback, {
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
        writeOwner(ownerPath, { pid: process.pid, at: Date.now(), token });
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
      if (owner && Date.now() - Number(owner.at || 0) > staleMs && !processAlive(owner.pid)) {
        // Serialize stale-lock reclamation separately. Only the reaper that
        // owns this claim may remove the abandoned lock directory.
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
            if (current?.token === owner.token
              && Date.now() - Number(current.at || 0) > staleMs
              && !processAlive(current.pid)) {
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
}
