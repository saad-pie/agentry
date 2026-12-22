import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, symlinkSync, linkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants } from "node:fs";
import { readTextNoFollow } from "../src/storage/read_text.mjs";

test("readTextNoFollow reads a single-link regular file", () => {
  const root = mkdtempSync(join(tmpdir(), "agentry-read-nofollow-"));
  try {
    const file = join(root, "state.json");
    writeFileSync(file, "{\"ok\":true}", { mode: 0o600 });
    assert.equal(readTextNoFollow(file), "{\"ok\":true}");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readTextNoFollow rejects symbolic links", () => {
  const root = mkdtempSync(join(tmpdir(), "agentry-read-nofollow-"));
  try {
    const target = join(root, "target.json");
    const link = join(root, "link.json");
    writeFileSync(target, "{\"secret\":true}");
    symlinkSync(target, link);
    assert.throws(() => readTextNoFollow(link), error => error.code === "STORAGE_PATH_INVALID");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readTextNoFollow rejects hard-linked storage files", () => {
  const root = mkdtempSync(join(tmpdir(), "agentry-read-nofollow-"));
  try {
    const file = join(root, "state.json");
    const alias = join(root, "alias.json");
    writeFileSync(file, "{\"ok\":true}");
    linkSync(file, alias);
    assert.throws(() => readTextNoFollow(file), error => error.code === "STORAGE_PATH_INVALID");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readTextNoFollow preserves missing-file errors", () => {
  const root = mkdtempSync(join(tmpdir(), "agentry-read-nofollow-"));
  try {
    assert.throws(() => readTextNoFollow(join(root, "missing.json")), error => error.code === "ENOENT");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readTextNoFollow fails closed when O_NOFOLLOW is unavailable", () => {
  if (Number.isInteger(constants.O_NOFOLLOW)) return;
  assert.throws(() => readTextNoFollow("/unused"), error => error.code === "STORAGE_NOFOLLOW_UNAVAILABLE");
});
