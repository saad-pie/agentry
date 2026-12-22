import {
  constants, mkdirSync, chmodSync, lstatSync, realpathSync, readFileSync,
  openSync, writeFileSync, fsyncSync, closeSync, renameSync, unlinkSync,
  fstatSync, fchmodSync, ftruncateSync, writeSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";

export function ensurePrivateDirectory(directory) {
  const absolute = resolve(directory);
  if (absolute === sep) {
    const error = new Error("filesystem root cannot be used as private storage");
    error.code = "STORAGE_PATH_INVALID";
    throw error;
  }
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

function assertExistingPrivateDirectory(directory) {
  const absolute = resolve(directory);
  if (absolute === sep) {
    const error = new Error("filesystem root cannot be used as private storage");
    error.code = "STORAGE_PATH_INVALID";
    throw error;
  }
  let current = sep;
  for (const part of absolute.split(sep).filter(Boolean)) {
    current = join(current, part);
    const stat = lstatSync(current);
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
  return absolute;
}

export function readPrivateFile(filePath, {
  rootDirectory,
  maxBytes = 2 * 1024 * 1024,
  encoding = "utf8",
} = {}) {
  const target = resolve(filePath);
  const root = rootDirectory ? assertExistingPrivateDirectory(rootDirectory) : null;
  if (root) {
    const rel = relative(root, target);
    if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsoluteRelative(rel)) {
      const error = new Error("private file path escapes its configured storage directory");
      error.code = "STORAGE_PATH_DENIED";
      throw error;
    }
  }
  const parent = dirname(target);
  if (root) {
    const parentRel = relative(root, parent);
    if (parentRel === ".." || parentRel.startsWith(".." + sep) || isAbsoluteRelative(parentRel)) {
      const error = new Error("private file parent escapes its configured storage directory");
      error.code = "STORAGE_PATH_DENIED";
      throw error;
    }
  }
  assertExistingPrivateDirectory(parent);
  if (!Number.isInteger(constants.O_NOFOLLOW)) {
    const error = new Error("filesystem does not support O_NOFOLLOW for private file reads");
    error.code = "STORAGE_NOFOLLOW_UNAVAILABLE";
    throw error;
  }
  let fd;
  try {
    const linkStat = lstatSync(target);
    if (linkStat.isSymbolicLink() || !linkStat.isFile() || linkStat.nlink > 1 || linkStat.size > maxBytes) {
      const error = new Error("private file must be a regular bounded non-symlink file");
      error.code = "FILE_READ_FAILED";
      throw error;
    }
    fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink > 1 || opened.size > maxBytes
        || opened.dev !== linkStat.dev || opened.ino !== linkStat.ino) {
      const error = new Error("private file changed or exceeds its size limit");
      error.code = "FILE_READ_FAILED";
      throw error;
    }
    return readFileSync(fd, encoding);
  } catch (cause) {
    if (cause?.code === "ENOENT") {
      const error = new Error("private file was not found");
      error.code = "FILE_NOT_FOUND";
      error.cause = cause;
      throw error;
    }
    throw cause;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function statPrivateFile(filePath, {
  rootDirectory,
  maxBytes = Number.POSITIVE_INFINITY,
} = {}) {
  const target = resolve(filePath);
  const root = rootDirectory ? assertExistingPrivateDirectory(rootDirectory) : null;
  if (root) {
    const rel = relative(root, target);
    if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsoluteRelative(rel)) {
      const error = new Error("private file path escapes its configured storage directory");
      error.code = "STORAGE_PATH_DENIED";
      throw error;
    }
  }
  const parent = dirname(target);
  if (root) {
    const parentRel = relative(root, parent);
    if (parentRel === ".." || parentRel.startsWith(".." + sep) || isAbsoluteRelative(parentRel)) {
      const error = new Error("private file parent escapes its configured storage directory");
      error.code = "STORAGE_PATH_DENIED";
      throw error;
    }
  }
  assertExistingPrivateDirectory(parent);
  if (!Number.isInteger(constants.O_NOFOLLOW)) {
    const error = new Error("filesystem does not support O_NOFOLLOW for private file stats");
    error.code = "STORAGE_NOFOLLOW_UNAVAILABLE";
    throw error;
  }
  let fd;
  try {
    const linkStat = lstatSync(target);
    if (linkStat.isSymbolicLink() || !linkStat.isFile() || linkStat.nlink > 1 || linkStat.size > maxBytes) {
      const error = new Error("private file must be a regular bounded non-symlink file");
      error.code = "FILE_READ_FAILED";
      throw error;
    }
    fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink > 1 || opened.size > maxBytes
        || opened.dev !== linkStat.dev || opened.ino !== linkStat.ino) {
      const error = new Error("private file changed or exceeds its size limit");
      error.code = "FILE_READ_FAILED";
      throw error;
    }
    return { path: target, size: opened.size, mtime: opened.mtimeMs, mode: opened.mode };
  } catch (cause) {
    if (cause?.code === "ENOENT") {
      const error = new Error("private file was not found");
      error.code = "FILE_NOT_FOUND";
      error.cause = cause;
      throw error;
    }
    throw cause;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function appendPrivateFile(filePath, content, { rootDirectory, mode = 0o600 } = {}) {
  const target = resolve(filePath);
  const root = rootDirectory ? ensurePrivateDirectory(rootDirectory) : null;
  if (root) {
    const rel = relative(root, target);
    if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsoluteRelative(rel)) {
      const error = new Error("private append path escapes its configured storage directory");
      error.code = "STORAGE_PATH_DENIED";
      throw error;
    }
  }
  const directory = ensurePrivateDirectory(dirname(target));
  if (root) {
    const parentRel = relative(root, directory);
    if (parentRel === ".." || parentRel.startsWith(".." + sep) || isAbsoluteRelative(parentRel)) {
      const error = new Error("private append parent escapes its configured storage directory");
      error.code = "STORAGE_PATH_DENIED";
      throw error;
    }
  }
  if (!Number.isInteger(constants.O_NOFOLLOW)) {
    const error = new Error("filesystem does not support O_NOFOLLOW for private appends");
    error.code = "STORAGE_NOFOLLOW_UNAVAILABLE";
    throw error;
  }
  try {
    const existing = lstatSync(target);
    if (existing.isSymbolicLink() || !existing.isFile() || existing.nlink > 1) {
      const error = new Error("private append target must be a regular unlinked file");
      error.code = "STORAGE_PATH_INVALID";
      throw error;
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  let fd;
  let originalSize = 0;
  let canRollback = false;
  try {
    fd = openSync(target, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, mode);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink > 1) {
      const error = new Error("private append target changed or is not a regular file");
      error.code = "STORAGE_PATH_INVALID";
      throw error;
    }
    originalSize = opened.size;
    canRollback = true;
    fchmodSync(fd, mode);
    const payload = Buffer.from(String(content), "utf8");
    let offset = 0;
    while (offset < payload.length) {
      const written = writeSync(fd, payload, offset, payload.length - offset, null);
      if (written <= 0) throw new Error("private append made no forward progress");
      offset += written;
    }
    fsyncSync(fd);
    return { path: target, bytes: payload.length };
  } catch (error) {
    if (fd !== undefined && canRollback) {
      try { ftruncateSync(fd, originalSize); fsyncSync(fd); } catch {}
    }
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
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
