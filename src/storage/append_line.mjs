import { constants, openSync, writeSync, closeSync } from "node:fs";

export function appendLineNoFollow(path, line) {
  const flags = constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW || 0);
  const fd = openSync(path, flags, 0o600);
  try {
    writeSync(fd, line, null, "utf8");
  } finally {
    closeSync(fd);
  }
}
