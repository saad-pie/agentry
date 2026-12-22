import {
  constants, openSync, readFileSync, closeSync, lstatSync, fstatSync,
} from "node:fs";

function storageError(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

export function readTextNoFollow(path, encoding = "utf8") {
  if (!Number.isInteger(constants.O_NOFOLLOW)) {
    throw storageError("STORAGE_NOFOLLOW_UNAVAILABLE", "filesystem does not support O_NOFOLLOW");
  }
  let fd;
  try {
    const linkStat = lstatSync(path);
    if (linkStat.isSymbolicLink() || !linkStat.isFile() || linkStat.nlink > 1) {
      throw storageError("STORAGE_PATH_INVALID", "storage file must be a single-link regular non-symlink file");
    }
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink > 1
        || opened.dev !== linkStat.dev || opened.ino !== linkStat.ino) {
      throw storageError("STORAGE_PATH_INVALID", "storage file changed during secure open");
    }
    return readFileSync(fd, encoding);
  } catch (cause) {
    if (cause?.code === "ELOOP") {
      throw storageError("STORAGE_PATH_INVALID", "storage path became a symbolic link", cause);
    }
    throw cause;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
