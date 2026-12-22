// agentry/src/kernel/fs.mjs
//
// Session filesystem operations are anchored to open directory descriptors.
// No operation follows a caller-controlled symlink outside the session root.

import {
  constants, openSync, closeSync, fstatSync, lstatSync, mkdirSync,
  readFileSync, readSync, writeSync, fsyncSync, renameSync, unlinkSync, readdirSync,
} from "node:fs";
import { relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";

const MAX_READ_BYTES = 5 * 1024 * 1024;
const MAX_WRITE_BYTES = 5 * 1024 * 1024;
const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

function fsError(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

function mapPathError(error, action) {
  if (error?.code === "ELOOP") return fsError("SYMLINK_NOT_ALLOWED", action + ": symbolic links are not allowed", error);
  if (error?.code === "ENOTDIR") return fsError("PATH_COMPONENT_INVALID", action + ": path component is not a directory", error);
  if (error?.code === "ENOENT") return fsError("NOT_FOUND", action + ": path not found", error);
  return error;
}

function procChild(fd, name) {
  if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
    throw fsError("PATH_COMPONENT_INVALID", "invalid session path component");
  }
  return "/proc/self/fd/" + fd + "/" + name;
}

function openSessionDirectory(sessionRoot, parts, { create = false } = {}) {
  if (!Number.isInteger(constants.O_NOFOLLOW) || !Number.isInteger(constants.O_DIRECTORY)) {
    throw fsError("STORAGE_NOFOLLOW_UNAVAILABLE", "secure session filesystem operations require O_NOFOLLOW and O_DIRECTORY");
  }
  let fd;
  try {
    fd = openSync(resolve(sessionRoot), DIRECTORY_FLAGS);
    if (!fstatSync(fd).isDirectory()) throw fsError("PATH_COMPONENT_INVALID", "session root is not a directory");
    for (const part of parts) {
      const childPath = procChild(fd, part);
      let nextFd;
      try {
        try {
          nextFd = openSync(childPath, DIRECTORY_FLAGS);
        } catch (error) {
          if (!create || error?.code !== "ENOENT") throw error;
          try { mkdirSync(childPath, { mode: 0o700 }); }
          catch (mkdirError) { if (mkdirError?.code !== "EEXIST") throw mkdirError; }
          nextFd = openSync(childPath, DIRECTORY_FLAGS);
        }
        if (!fstatSync(nextFd).isDirectory()) {
          throw fsError("PATH_COMPONENT_INVALID", "session path component is not a directory");
        }
      } catch (error) {
        if (nextFd !== undefined) { try { closeSync(nextFd); } catch {} }
        throw error;
      }
      const previousFd = fd;
      fd = nextFd;
      closeSync(previousFd);
    }
    return fd;
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
    throw mapPathError(error, "session directory open");
  }
}

function resolveSessionPath(sessions, session, path) {
  const absolute = sessions.resolvePath(session, path);
  const record = sessions.get(session);
  if (!record?.root) throw fsError("NOT_FOUND", "unknown session");
  const root = resolve(record.root);
  const rel = relative(root, absolute);
  if (rel === ".." || rel.startsWith(".." + sep) || rel.startsWith(sep)) {
    throw fsError("NOT_FOUND", "path escapes session root");
  }
  return { root, relativePath: rel, parts: rel ? rel.split(sep).filter(Boolean) : [] };
}

export function fsRead(sessions, { session, path, encoding = "utf8" }) {
  const resolved = resolveSessionPath(sessions, session, path);
  if (!resolved.parts.length) throw fsError("IS_DIRECTORY", "cannot read the session root as a file");
  const filename = resolved.parts.pop();
  const parentFd = openSessionDirectory(resolved.root, resolved.parts);
  let fd;
  try {
    const target = procChild(parentFd, filename);
    let linkStat;
    try { linkStat = lstatSync(target); }
    catch (error) { throw mapPathError(error, "file read"); }
    if (linkStat.isSymbolicLink()) throw fsError("SYMLINK_NOT_ALLOWED", "symbolic-link reads are not allowed");
    if (!linkStat.isFile()) throw fsError("IS_DIRECTORY", "path is not a regular file");
    if (linkStat.nlink > 1) throw fsError("HARDLINK_NOT_ALLOWED", "hardlinked session files cannot be read");
    if (linkStat.size > MAX_READ_BYTES) throw fsError("TOO_LARGE", "file exceeds the 5 MB read limit");
    try { fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { throw mapPathError(error, "file read"); }
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink > 1 || opened.dev !== linkStat.dev || opened.ino !== linkStat.ino) {
      throw fsError("FILE_CHANGED", "file changed during secure open");
    }
    const content = readFileSync(fd, encoding);
    return { content, bytes: opened.size, mtime: opened.mtimeMs };
  } finally {
    if (fd !== undefined) closeSync(fd);
    closeSync(parentFd);
  }
}

export function fsWrite(sessions, { session, path, content, encoding = "utf8" }) {
  const resolved = resolveSessionPath(sessions, session, path);
  if (!resolved.parts.length) throw fsError("PATH_COMPONENT_INVALID", "a file path is required");
  const filename = resolved.parts.pop();
  const buf = Buffer.from(content, encoding);
  if (buf.length > MAX_WRITE_BYTES) throw fsError("TOO_LARGE", "write exceeds the 5 MB limit");
  const parentFd = openSessionDirectory(resolved.root, resolved.parts, { create: true });
  const target = procChild(parentFd, filename);
  const tempName = ".agentry-write-" + randomBytes(12).toString("hex") + ".tmp";
  const tempPath = procChild(parentFd, tempName);
  let tempFd;
  try {
    try {
      const existing = lstatSync(target);
      if (existing.isSymbolicLink()) throw fsError("SYMLINK_NOT_ALLOWED", "symbolic-link writes are not allowed");
      if (!existing.isFile()) throw fsError("PATH_COMPONENT_INVALID", "write target is not a regular file");
      if (existing.nlink > 1) throw fsError("HARDLINK_NOT_ALLOWED", "hardlinked session files cannot be overwritten");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    tempFd = openSync(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    const openedTemp = fstatSync(tempFd);
    if (!openedTemp.isFile() || openedTemp.nlink !== 1) throw fsError("STORAGE_PATH_INVALID", "temporary write target is not a private regular file");
    let offset = 0;
    while (offset < buf.length) {
      const written = writeSync(tempFd, buf, offset, buf.length - offset, null);
      if (written <= 0) throw fsError("WRITE_FAILED", "session file write made no forward progress");
      offset += written;
    }
    fsyncSync(tempFd);
    closeSync(tempFd);
    tempFd = undefined;
    // renameat-style paths remain anchored to the already-open parent fd.
    // Replacing a raced symlink is safe: rename replaces the link, never follows it.
    renameSync(tempPath, target);
    fsyncSync(parentFd);
    return { bytes_written: buf.length };
  } catch (error) {
    throw mapPathError(error, "file write");
  } finally {
    if (tempFd !== undefined) { try { closeSync(tempFd); } catch {} }
    try { unlinkSync(tempPath); } catch {}
    closeSync(parentFd);
  }
}

export function fsMkdir(sessions, { session, path }) {
  const resolved = resolveSessionPath(sessions, session, path);
  const fd = openSessionDirectory(resolved.root, resolved.parts, { create: true });
  try { fsyncSync(fd); return { created: true }; }
  finally { closeSync(fd); }
}

export function fsStat(sessions, { session, path }) {
  const resolved = resolveSessionPath(sessions, session, path);
  if (!resolved.parts.length) {
    const fd = openSessionDirectory(resolved.root, []);
    try { return { type: "dir", size: null, mtime: fstatSync(fd).mtimeMs }; }
    finally { closeSync(fd); }
  }
  const filename = resolved.parts.pop();
  const parentFd = openSessionDirectory(resolved.root, resolved.parts);
  try {
    const target = procChild(parentFd, filename);
    let stat;
    try { stat = lstatSync(target); }
    catch (error) { throw mapPathError(error, "file stat"); }
    if (stat.isSymbolicLink()) throw fsError("SYMLINK_NOT_ALLOWED", "symbolic-link paths are not allowed");
    if (stat.isDirectory()) {
      const fd = openSync(target, DIRECTORY_FLAGS);
      try {
        const opened = fstatSync(fd);
        if (!opened.isDirectory() || opened.dev !== stat.dev || opened.ino !== stat.ino) {
          throw fsError("FILE_CHANGED", "directory changed during secure open");
        }
        return { type: "dir", size: null, mtime: opened.mtimeMs };
      } finally { closeSync(fd); }
    }
    if (stat.isFile()) {
      if (stat.nlink > 1) throw fsError("HARDLINK_NOT_ALLOWED", "hardlinked session files are not allowed");
      const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const opened = fstatSync(fd);
        if (!opened.isFile() || opened.nlink > 1 || opened.dev !== stat.dev || opened.ino !== stat.ino) {
          throw fsError("FILE_CHANGED", "file changed during secure stat");
        }
        return { type: "file", size: opened.size, mtime: opened.mtimeMs };
      } finally { closeSync(fd); }
    }
    throw fsError("PATH_COMPONENT_INVALID", "path is not a regular file or directory");
  } catch (error) {
    throw mapPathError(error, "file stat");
  } finally {
    closeSync(parentFd);
  }
}

export function fsHead(sessions, { session, path, bytes = 8 }) {
  const resolved = resolveSessionPath(sessions, session, path);
  if (!resolved.parts.length) throw fsError("IS_DIRECTORY", "cannot inspect the session root as a file");
  const filename = resolved.parts.pop();
  const parentFd = openSessionDirectory(resolved.root, resolved.parts);
  let fd;
  try {
    const target = procChild(parentFd, filename);
    let linkStat;
    try { linkStat = lstatSync(target); }
    catch (error) { throw mapPathError(error, "file head"); }
    if (linkStat.isSymbolicLink()) throw fsError("SYMLINK_NOT_ALLOWED", "symbolic-link reads are not allowed");
    if (!linkStat.isFile()) throw fsError("IS_DIRECTORY", "path is not a regular file");
    if (linkStat.nlink > 1) throw fsError("HARDLINK_NOT_ALLOWED", "hardlinked session files cannot be read");
    try { fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { throw mapPathError(error, "file head"); }
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink > 1 || opened.dev !== linkStat.dev || opened.ino !== linkStat.ino) {
      throw fsError("FILE_CHANGED", "file changed during secure open");
    }
    const limit = Math.max(1, Math.min(64, Math.floor(Number(bytes) || 8)));
    const buf = Buffer.alloc(Math.min(limit, opened.size));
    let offset = 0;
    while (offset < buf.length) {
      const count = readSync(fd, buf, offset, buf.length - offset, offset);
      if (count <= 0) break;
      offset += count;
    }
    const data = buf.subarray(0, offset);
    return { size: opened.size, read_bytes: offset, hex: data.toString("hex"), base64: data.toString("base64"), mtime: opened.mtimeMs };
  } catch (error) {
    throw mapPathError(error, "file head");
  } finally {
    if (fd !== undefined) closeSync(fd);
    closeSync(parentFd);
  }
}

export function fsList(sessions, { session, path = "." }) {
  const resolved = resolveSessionPath(sessions, session, path);
  const dirFd = openSessionDirectory(resolved.root, resolved.parts);
  try {
    const dirPath = "/proc/self/fd/" + dirFd;
    const rawPath = String(path || ".");
    const displayBase = rawPath === "." ? "" : rawPath.replace(/\/+$/, "");
    const displayPrefix = displayBase ? displayBase + "/" : "";
    const entries = readdirSync(dirPath).map(name => {
      let stat;
      try { stat = lstatSync(procChild(dirFd, name)); }
      catch { return { name, type: "other", size: null, path: displayPrefix + name }; }
      return {
        name,
        type: stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "dir" : stat.isFile() ? "file" : "other",
        size: stat.isFile() && stat.nlink === 1 ? stat.size : null,
        mtime: stat.isSymbolicLink() ? null : stat.mtimeMs,
        path: displayPrefix + name,
      };
    });
    return { entries };
  } finally {
    closeSync(dirFd);
  }
}
