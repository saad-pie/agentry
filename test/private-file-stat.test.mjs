import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, symlinkSync, linkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensurePrivateDirectory, readPrivateFile, writePrivateFile, statPrivateFile } from "../src/util/private_file.mjs";

test("private file stat returns descriptor-verified metadata", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-private-stat-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  ensurePrivateDirectory(root);
  const file = join(root, "safe.txt");
  writePrivateFile(file, "hello", { rootDirectory: root });
  const stat = statPrivateFile(file, { rootDirectory: root });
  assert.equal(stat.size, 5);
  assert.equal(stat.mode & 0o777, 0o600);
  assert.equal(readPrivateFile(file, { rootDirectory: root }), "hello");
});

test("private file stat rejects symlinks, hardlinks and paths outside the root", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-private-stat-"));
  const otherRoot = mkdtempSync(join(tmpdir(), "agentry-private-other-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  t.after(() => rmSync(otherRoot, { recursive: true, force: true }));
  const outside = join(root, "outside.txt");
  const link = join(root, "link.txt");
  const hardlink = join(root, "hardlink.txt");
  writeFileSync(outside, "secret");
  symlinkSync(outside, link);
  linkSync(outside, hardlink);
  assert.throws(() => statPrivateFile(link, { rootDirectory: root }), error => error.code === "FILE_READ_FAILED");
  assert.throws(() => statPrivateFile(hardlink, { rootDirectory: root }), error => error.code === "FILE_READ_FAILED");
  assert.throws(() => statPrivateFile(outside, { rootDirectory: otherRoot }), error => error.code === "STORAGE_PATH_DENIED");
});
