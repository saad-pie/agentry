import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, linkSync, rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/kernel/sessions.mjs";
import { fsRead, fsWrite, fsList, fsMkdir, fsStat, fsHead } from "../src/kernel/fs.mjs";

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "agentry-kernel-fs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = new SessionStore({ root: join(root, "store") });
  const { session } = sessions.create({ id: "fs-test" });
  return { root, sessions, session };
}

test("session filesystem supports descriptor-anchored nested reads, writes and lists", t => {
  const { sessions } = setup(t);
  fsMkdir(sessions, { session: "fs-test", path: "nested" });
  const write = fsWrite(sessions, { session: "fs-test", path: "nested/deep/file.txt", content: "hello" });
  assert.equal(write.bytes_written, 5);
  assert.equal(fsRead(sessions, { session: "fs-test", path: "nested/deep/file.txt" }).content, "hello");
  assert.equal(fsStat(sessions, { session: "fs-test", path: "nested/deep/file.txt" }).type, "file");
  assert.equal(fsHead(sessions, { session: "fs-test", path: "nested/deep/file.txt", bytes: 4 }).hex, "68656c6c");
  assert.equal(fsStat(sessions, { session: "fs-test", path: "nested/deep" }).type, "dir");
  const entries = fsList(sessions, { session: "fs-test", path: "nested/deep" }).entries;
  assert.deepEqual(entries.map(entry => entry.name), ["file.txt"]);
  assert.equal(entries[0].type, "file");
  assert.equal(entries[0].path, "nested/deep/file.txt");
  const trailingSlashEntries = fsList(sessions, { session: "fs-test", path: "nested/deep/" }).entries;
  assert.equal(trailingSlashEntries[0].path, "nested/deep/file.txt");
});

test("session filesystem refuses symlink files and parent directories", t => {
  const { sessions, session } = setup(t);
  const inside = join(session.root, "inside.txt");
  const outside = join(session.root, "..", "outside.txt");
  writeFileSync(inside, "inside");
  writeFileSync(outside, "preserve");
  symlinkSync(inside, join(session.root, "link.txt"));
  symlinkSync(session.root, join(session.root, "parent-link"));
  assert.throws(
    () => fsRead(sessions, { session: "fs-test", path: "link.txt" }),
    error => error.code === "SYMLINK_NOT_ALLOWED"
  );
  assert.throws(
    () => fsStat(sessions, { session: "fs-test", path: "link.txt" }),
    error => error.code === "SYMLINK_NOT_ALLOWED"
  );
  assert.throws(
    () => fsHead(sessions, { session: "fs-test", path: "link.txt" }),
    error => error.code === "SYMLINK_NOT_ALLOWED"
  );
  assert.throws(
    () => fsWrite(sessions, { session: "fs-test", path: "link.txt", content: "overwrite" }),
    error => error.code === "SYMLINK_NOT_ALLOWED"
  );
  assert.throws(
    () => fsWrite(sessions, { session: "fs-test", path: "parent-link/escaped.txt", content: "escape" }),
    error => error.code === "SYMLINK_NOT_ALLOWED"
  );
  assert.equal(readFileSync(inside, "utf8"), "inside");
  assert.equal(readFileSync(outside, "utf8"), "preserve");
  assert.equal(fsList(sessions, { session: "fs-test" }).entries.find(entry => entry.name === "link.txt").type, "link");
});

test("session filesystem refuses hardlinked file reads and overwrites", t => {
  const { sessions, session } = setup(t);
  const outside = join(session.root, "..", "hardlink-target.txt");
  const hardlink = join(session.root, "hardlink.txt");
  writeFileSync(outside, "preserve");
  linkSync(outside, hardlink);
  assert.throws(
    () => fsRead(sessions, { session: "fs-test", path: "hardlink.txt" }),
    error => error.code === "HARDLINK_NOT_ALLOWED"
  );
  assert.throws(
    () => fsWrite(sessions, { session: "fs-test", path: "hardlink.txt", content: "overwrite" }),
    error => error.code === "HARDLINK_NOT_ALLOWED"
  );
  assert.equal(readFileSync(outside, "utf8"), "preserve");
});

test("session filesystem rejects path traversal and oversized writes", t => {
  const { sessions } = setup(t);
  assert.throws(
    () => fsWrite(sessions, { session: "fs-test", path: "../outside.txt", content: "escape" }),
    error => error.code === "NOT_FOUND"
  );
  assert.throws(
    () => fsWrite(sessions, { session: "fs-test", path: "large.txt", content: "x".repeat(5 * 1024 * 1024 + 1) }),
    error => error.code === "TOO_LARGE"
  );
});
