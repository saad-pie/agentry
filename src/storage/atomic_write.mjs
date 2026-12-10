import * as fs from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";

/**
 * Replace a file atomically. The temporary file is synced before rename and
 * the containing directory is synced afterwards so the name update is durable.
 *
 * fsOps is an internal dependency-injection seam for deterministic failure
 * tests; production callers use the real node:fs implementation.
 */
export function atomicWriteFile(path, data, { fsOps = fs } = {}) {
  const temp = path + ".tmp-" + randomBytes(8).toString("hex");
  let fd;
  let renamed = false;
  try {
    fd = fsOps.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    fsOps.writeFileSync(fd, data);
    fsOps.fsyncSync(fd);
    fsOps.closeSync(fd);
    fd = undefined;

    fsOps.renameSync(temp, path);
    renamed = true;

    let dirFd;
    try {
      dirFd = fsOps.openSync(dirname(path), fs.constants.O_RDONLY);
      fsOps.fsyncSync(dirFd);
    } catch (cause) {
      const error = new Error("atomic replacement completed, but directory durability could not be confirmed");
      error.code = "ATOMIC_WRITE_DURABILITY_UNCONFIRMED";
      error.cause = cause;
      throw error;
    } finally {
      if (dirFd !== undefined) fsOps.closeSync(dirFd);
    }
  } catch (error) {
    if (fd !== undefined) {
      try { fsOps.closeSync(fd); } catch {}
    }
    if (!renamed) {
      try { fsOps.unlinkSync(temp); } catch {}
    }
    throw error;
  }
}
