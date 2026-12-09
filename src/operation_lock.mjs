// Cross-process operation lock backed by the shared, owner-verified file-lock implementation.
import { join } from "node:path";
import { createHash } from "node:crypto";
import { acquireFileLockSync } from "./storage/file_lock.mjs";

export function acquireOperationLock({ dir, namespace, key, staleMs = 600000 }) {
  if (typeof dir !== "string" || !dir || typeof namespace !== "string" || !namespace
      || typeof key !== "string" || !key) {
    throw new TypeError("acquireOperationLock requires dir, namespace, and key");
  }
  const digest = createHash("sha256").update(key).digest("hex");
  const targetPath = join(dir, "." + namespace + "-" + digest);
  try {
    return acquireFileLockSync(targetPath, { timeoutMs: 100, staleMs });
  } catch (error) {
    if (error?.code === "LOCK_TIMEOUT") return null;
    throw error;
  }
}
