// Cross-process operation lock backed by an exclusive-create file.
// The lock is only reclaimed automatically when its owner process is gone.
import { openSync, closeSync, writeSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

export function acquireOperationLock({ dir, namespace, key, staleMs = 600000 }) {
  if (typeof dir !== "string" || !dir || typeof namespace !== "string" || !namespace
      || typeof key !== "string" || !key) {
    throw new TypeError("acquireOperationLock requires dir, namespace, and key");
  }
  const digest = createHash("sha256").update(key).digest("hex");
  const lockPath = join(dir, "." + namespace + "-" + digest + ".lock");
  const token = randomUUID();

  const acquire = () => {
    const fd = openSync(lockPath, "wx", 0o600);
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() }));
    } finally {
      closeSync(fd);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      try {
        const owner = JSON.parse(readFileSync(lockPath, "utf8"));
        if (owner.token === token) unlinkSync(lockPath);
      } catch {}
    };
  };

  try {
    return acquire();
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }

  try {
    const owner = JSON.parse(readFileSync(lockPath, "utf8"));
    if (Number.isInteger(owner.pid) && owner.pid > 0) {
      try { process.kill(owner.pid, 0); return null; }
      catch (e) { if (e.code !== "ESRCH") return null; }
    } else if (Date.now() - statSync(lockPath).mtimeMs < staleMs) {
      return null;
    }
    unlinkSync(lockPath);
    return acquire();
  } catch (e) {
    if (e.code === "EEXIST") return null;
    try {
      if (Date.now() - statSync(lockPath).mtimeMs >= staleMs) {
        unlinkSync(lockPath);
        return acquire();
      }
    } catch {}
    return null;
  }
}
