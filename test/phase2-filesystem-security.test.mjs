import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/kernel/sessions.mjs";
import { fsRead, fsWrite, fsList } from "../src/kernel/fs.mjs";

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
  fsWrite(sessions, { session: "safe", path: "target.txt", content: "inside" });
  assert.equal(readFileSync(outsideFile, "utf8"), "must-stay");
  assert.equal(readFileSync(join(session.root, "target.txt"), "utf8"), "inside");
  assert.equal(existsSync(join(session.root, "target.txt")), true);
});
