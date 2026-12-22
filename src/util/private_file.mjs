import {
  constants, mkdirSync, chmodSync, lstatSync, realpathSync,
  openSync, writeFileSync, fsyncSync, closeSync, renameSync, unlinkSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";

export function ensurePrivateDirectory(directory) {
  const absolute = resolve(directory);
  let current = sep;
  for (const part of absolute.split(sep).filter(Boolean)) {
    current = join(current, part);
    let stat;
    try { stat = lstatSync(current); }
    catch (error) {
      if (error?.code !== "ENOENT") throw error;
      mkdirSync(current, { mode: 0o700 });
      stat = lstatSync(current);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      const error = new Error("private storage path contains a symlink or non-directory component");
      error.code = "STORAGE_PATH_INVALID";
      throw error;
    }
  }
  if (realpathSync(absolute) !== absolute) {
    const error = new Error("private storage directory resolves through a symbolic link");
    error.code = "STORAGE_PATH_INVALID";
    throw error;
  }
  chmodSync(absolute, 0o700);
  return absolute;
}

export function writePrivateFile(filePath, content, { rootDirectory, mode = 0o600 } = {}) {
  const target = resolve(filePath);
  const root = rootDirectory ? ensurePrivateDirectory(rootDirectory) : null;
  if (root) {
    const rel = relative(root, target);
    if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsoluteRelative(rel)) {
      const error = new Error("private file path escapes its configured storage directory");
      error.code = "STORAGE_PATH_DENIED";
      throw error;
    }
  }
  const directory = ensurePrivateDirectory(dirname(target));
  if (root) {
    const parentRel = relative(root, directory);
    if (parentRel === ".." || parentRel.startsWith(".." + sep) || isAbsoluteRelative(parentRel)) {
      const error = new Error("private file parent escapes its configured storage directory");
      error.code = "STORAGE_PATH_DENIED";
      throw error;
    }
  }
  if (!Number.isInteger(constants.O_NOFOLLOW)) {
    const error = new Error("filesystem does not support O_NOFOLLOW for private file writes");
    error.code = "STORAGE_NOFOLLOW_UNAVAILABLE";
    throw error;
  }
  const temporary = join(directory, "." + basename(target) + "." + randomBytes(12).toString("hex") + ".tmp");
  let fd;
  try {
    fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
    writeFileSync(fd, String(content), "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, target);
    const dirFd = openSync(directory, "r");
    try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
    try { unlinkSync(temporary); } catch {}
    throw error;
  }
  return { path: target, bytes: Buffer.byteLength(String(content), "utf8") };
}

function isAbsoluteRelative(value) {
  return value.startsWith(sep) || value.startsWith("/");
}
