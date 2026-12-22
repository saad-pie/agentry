import { constants, openSync, readFileSync, closeSync, lstatSync } from "node:fs";

export function readTextNoFollow(path, encoding = "utf8") {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    return readFileSync(fd, encoding);
  } finally {
    closeSync(fd);
  }
}

export function assertRegularFileNoFollow(path, errorCode = "STORAGE_PATH_INVALID") {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    const error = new Error("storage path must be a regular non-symlink file");
    error.code = errorCode;
    throw error;
  }
  return stat;
}
