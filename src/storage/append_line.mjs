import { constants, openSync, writeSync, closeSync, fsyncSync } from "node:fs";

export function appendLineNoFollow(path, line, { sync = false } = {}) {
  const flags = constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW || 0);
  const fd = openSync(path, flags, 0o600);
  try {
    const buffer = Buffer.isBuffer(line) ? line : Buffer.from(String(line), "utf8");
    let offset = 0;
    while (offset < buffer.length) {
      const written = writeSync(fd, buffer, offset, buffer.length - offset);
      if (!Number.isInteger(written) || written <= 0) {
        const error = new Error("append write made no forward progress");
        error.code = "WRITE_FAILED";
        throw error;
      }
      offset += written;
    }
    if (sync) fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
