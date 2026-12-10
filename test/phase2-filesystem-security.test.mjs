import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/kernel/sessions.mjs";
import { fsRead, fsWrite, fsList, syncDirectoryDurably } from "../src/kernel/fs.mjs";


test("session store rejects a configured root that is a symlink", t => {
  const parent = mkdtempSync(join(tmpdir(), "agentry-session-config-root-"));
  const target = mkdtempSync(join(tmpdir(), "agentry-session-config-target-"));
  t.after(() => { rmSync(parent, { recursive: true, force: true }); rmSync(target, { recursive: true, force: true }); });
  const link = join(parent, "root-link");
  symlinkSync(target, link, "dir");
  assert.throws(() => new SessionStore({ root: link }), /cannot be a symbolic link/);
});

test("filesystem reads and lists reject symlink escapes", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-fs-guard-"));
  const outside = mkdtempSync(join(tmpdir(), "agentry-fs-outside-"));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  const sessions = new SessionStore({ root });
  const session = sessions.create({ id: "safe" }).session;
  writeFileSync(join(outside, "secret.txt"), "outside-secret");
  symlinkSync(outside, join(session.root, "escape"));
  assert.throws(() => fsRead(sessions, { session: "safe", path: "escape/secret.txt" }), error => error.code === "NOT_FOUND");
  assert.throws(() => fsList(sessions, { session: "safe", path: "escape" }), error => error.code === "NOT_FOUND");
});

test("filesystem writes replace a final symlink rather than following it", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-fs-write-"));
  const outside = mkdtempSync(join(tmpdir(), "agentry-fs-write-outside-"));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  const sessions = new SessionStore({ root });
  const session = sessions.create({ id: "safe" }).session;
  const outsideFile = join(outside, "victim.txt");
  writeFileSync(outsideFile, "must-stay");
  symlinkSync(outsideFile, join(session.root, "target.txt"));
  assert.throws(
    () => fsWrite(sessions, { session: "safe", path: "target.txt", content: "inside" }),
    error => error.code === "NOT_FOUND"
  );
  assert.equal(readFileSync(outsideFile, "utf8"), "must-stay");
  assert.equal(existsSync(join(session.root, "target.txt")), true);
});


test("session root replacement with an external symlink is rejected", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-session-root-"));
  const outside = mkdtempSync(join(tmpdir(), "agentry-session-root-outside-"));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  const sessions = new SessionStore({ root });
  const session = sessions.create({ id: "replace-root" }).session;
  rmSync(session.root, { recursive: true, force: true });
  symlinkSync(outside, session.root, "dir");
  assert.throws(
    () => sessions.resolvePath("replace-root", "secret.txt"),
    error => error.code === "NOT_FOUND"
  );
});


test("filesystem rejects symlinked parent components even when the target remains inside the session", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-fs-internal-link-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = new SessionStore({ root });
  const session = sessions.create({ id: "safe" }).session;
  mkdirSync(join(session.root, "real-dir"));
  writeFileSync(join(session.root, "real-dir", "inside.txt"), "inside");
  symlinkSync(join(session.root, "real-dir"), join(session.root, "linked-dir"));
  assert.throws(
    () => fsRead(sessions, { session: "safe", path: "linked-dir/inside.txt" }),
    error => error.code === "NOT_FOUND"
  );
  assert.throws(
    () => fsList(sessions, { session: "safe", path: "linked-dir" }),
    error => error.code === "NOT_FOUND"
  );
  assert.throws(
    () => fsWrite(sessions, { session: "safe", path: "linked-dir/new.txt", content: "blocked" }),
    error => error.code === "NOT_FOUND"
  );
  assert.equal(existsSync(join(session.root, "real-dir", "new.txt")), false);
});

test("filesystem directory sync failure is reported instead of hidden", () => {
  const operations = {
    openSync: () => 17,
    fsyncSync: () => { throw new Error("simulated directory sync failure"); },
    closeSync: () => {},
  };
  assert.throws(
    () => syncDirectoryDurably("/virtual/session", operations),
    error => error.code === "ATOMIC_WRITE_DURABILITY_UNCONFIRMED" &&
      error.cause?.message === "simulated directory sync failure",
  );
});
