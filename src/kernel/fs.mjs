// agentry/src/kernel/fs.mjs
//
// Filesystem primitives. All paths are resolved against the session's
// cwd and enforced to stay inside the session root. Reads reject final
// symlinks; writes use an exclusive temp file and atomic rename.

import {
  constants,
  readFileSync,
  writeFileSync,
  openSync,
  closeSync,
  fsyncSync,
  renameSync,
  unlinkSync,
  mkdirSync,
  existsSync,
  readdirSync,
  statSync,
  lstatSync,
  fstatSync,
  realpathSync,
} from "node:fs";
import { dirname, join, relative, isAbsolute, sep } from "node:path";
import { randomBytes } from "node:crypto";

const MAX_READ_BYTES = 5 * 1024 * 1024;
const MAX_WRITE_BYTES = 5 * 1024 * 1024;
const NOFOLLOW = constants.O_NOFOLLOW || 0;

function assertInside(root, candidate, label = "path") {
  const rel = relative(root, candidate);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    const error = new Error(`${label} escapes session root`);
    error.code = "NOT_FOUND";
    throw error;
  }
}

function assertNoSymlinkComponents(root, candidate, label = "path") {
  const rel = relative(root, candidate);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    const error = new Error(`${label} escapes session root`);
    error.code = "NOT_FOUND";
    throw error;
  }
  let current = root;
  for (const component of rel.split(sep).filter(Boolean)) {
    current = join(current, component);
    let stat;
    try { stat = lstatSync(current); }
    catch (error) {
      if (error?.code === "ENOENT") break;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      const error = new Error(`${label} contains a symbolic-link component`);
      error.code = "NOT_FOUND";
      throw error;
    }
  }
}

function sessionRootReal(sessions, session) {
  const record = sessions.get(session);
  if (!record) {
    const error = new Error(`unknown session: ${session}`);
    error.code = "NOT_FOUND";
    throw error;
  }
  return realpathSync(record.root);
}

/**
 * Confirm that a directory entry update is durable. A failed directory sync
 * happens after rename, so callers must be told that replacement occurred but
 * crash durability is uncertain rather than receiving a false success.
 */
export function syncDirectoryDurably(directoryPath, fsOps = { openSync, fsyncSync, closeSync }) {
  let fd;
  try {
    fd = fsOps.openSync(directoryPath, constants.O_RDONLY);
    fsOps.fsyncSync(fd);
  } catch (cause) {
    const error = new Error("filesystem replacement completed, but directory durability could not be confirmed");
    error.code = "ATOMIC_WRITE_DURABILITY_UNCONFIRMED";
    error.cause = cause;
    throw error;
  } finally {
    if (fd !== undefined) fsOps.closeSync(fd);
  }
}

export function fsRead(sessions, { session, path, encoding = "utf8" }) {
  const abs = sessions.resolvePath(session, path);
  const rootReal = sessionRootReal(sessions, session);
  assertNoSymlinkComponents(rootReal, abs, "read path");
  let fd;
  try {
    fd = openSync(abs, constants.O_RDONLY | NOFOLLOW);
    const fileReal = realpathSync(abs);
    assertInside(rootReal, fileReal, "read path");
    const stat = fstatSync(fd);
    if (stat.isDirectory()) {
      const error = new Error(`is a directory: ${path}`);
      error.code = "IS_DIRECTORY";
      throw error;
    }
    if (!stat.isFile()) {
      const error = new Error(`not a regular file: ${path}`);
      error.code = "INVALID_REQUEST";
      throw error;
    }
    if (stat.size > MAX_READ_BYTES) {
      const error = new Error(`file too large: ${stat.size} bytes (max ${MAX_READ_BYTES})`);
      error.code = "TOO_LARGE";
      throw error;
    }
    const content = readFileSync(fd, encoding);
    return { content, bytes: stat.size, mtime: stat.mtimeMs };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function fsWrite(sessions, { session, path, content, encoding = "utf8" }) {
  const abs = sessions.resolvePath(session, path);
  const buf = Buffer.from(content, encoding);
  if (buf.length > MAX_WRITE_BYTES) {
    const error = new Error(`write too large: ${buf.length} bytes (max ${MAX_WRITE_BYTES})`);
    error.code = "TOO_LARGE";
    throw error;
  }

  const rootReal = sessionRootReal(sessions, session);
  const parent = dirname(abs);
  assertNoSymlinkComponents(rootReal, parent, "write parent");
  mkdirSync(parent, { recursive: true });
  assertNoSymlinkComponents(rootReal, parent, "write parent");
  assertNoSymlinkComponents(rootReal, abs, "write path");
  const parentReal = realpathSync(parent);
  assertInside(rootReal, parentReal, "write parent");

  const tempPath = join(parent, `.agentry-${randomBytes(8).toString("hex")}.tmp`);
  let fd;
  try {
    fd = openSync(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);
    writeFileSync(fd, buf);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;

    // Re-check the parent immediately before replacement. The final rename
    // replaces a final symlink instead of following it.
    assertNoSymlinkComponents(rootReal, parent, "write parent");
    assertNoSymlinkComponents(rootReal, abs, "write path");
    const parentCheck = realpathSync(parent);
    assertInside(rootReal, parentCheck, "write parent");
    renameSync(tempPath, abs);
    syncDirectoryDurably(parentCheck);
    return { bytes_written: buf.length };
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
    try { unlinkSync(tempPath); } catch {}
    throw error;
  }
}

export function fsList(sessions, { session, path = "." }) {
  const abs = sessions.resolvePath(session, path);
  if (!existsSync(abs)) {
    const error = new Error(`not found: ${path}`);
    error.code = "NOT_FOUND";
    throw error;
  }
  const rootReal = sessionRootReal(sessions, session);
  assertNoSymlinkComponents(rootReal, abs, "list path");
  const dirReal = realpathSync(abs);
  assertInside(rootReal, dirReal, "list path");
  const stat = statSync(dirReal);
  if (!stat.isDirectory()) {
    const error = new Error(`not a directory: ${path}`);
    error.code = "NOT_DIRECTORY";
    throw error;
  }
  const entries = readdirSync(dirReal, { withFileTypes: true }).map(entry => {
    const entryPath = `${path === "." ? "" : path + "/"}${entry.name}`;
    let size = null;
    try { size = lstatSync(join(dirReal, entry.name)).size; } catch {}
    return {
      name: entry.name,
      type: entry.isDirectory() ? "dir" : entry.isFile() ? "file" : entry.isSymbolicLink() ? "symlink" : "other",
      size,
      path: entryPath,
    };
  });
  return { entries };
}
