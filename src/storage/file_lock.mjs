import { constants, openSync, closeSync, readFileSync, statSync, unlinkSync, writeSync, fsyncSync } from "node:fs";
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

export function withFileLockSync(targetPath, callback, {
  timeoutMs = 5000,
  staleMs = 60_000,
} = {}) {
  const lockPath = targetPath + ".lock";
  const token = randomBytes(16).toString("hex");
  const deadline = Date.now() + Math.max(100, Number(timeoutMs) || 5000);
  let fd;

  while (fd === undefined) {
    try {
      fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      const payload = JSON.stringify({ pid: process.pid, at: Date.now(), token });
      writeSync(fd, payload, null, "utf8");
      fsyncSync(fd);
    } catch (error) {
      if (fd !== undefined) {
        try { closeSync(fd); } catch {}
        fd = undefined;
        try { unlinkSync(lockPath); } catch {}
      }
      if (error?.code !== "EEXIST") throw error;

      let stale = false;
      try {
        const stat = statSync(lockPath);
        const lock = JSON.parse(readFileSync(lockPath, "utf8"));
        if (Date.now() - stat.mtimeMs > staleMs && !processAlive(lock.pid)) stale = true;
      } catch {
        try { stale = Date.now() - statSync(lockPath).mtimeMs > staleMs; } catch { stale = true; }
      }
      if (stale) {
        try { unlinkSync(lockPath); } catch {}
        continue;
      }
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
    try { closeSync(fd); } catch {}
    try {
      const current = JSON.parse(readFileSync(lockPath, "utf8"));
      if (current.token === token) unlinkSync(lockPath);
    } catch {}
  }
}
