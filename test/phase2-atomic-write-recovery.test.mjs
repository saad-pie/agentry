import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWriteFile } from "../src/storage/atomic_write.mjs";

function tempFile(t) {
  const dir = mkdtempSync(join(tmpdir(), "agentry-atomic-write-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.json");
  writeFileSync(path, "old-state");
  return { dir, path };
}

test("atomic replacement leaves the prior file intact when the temporary file cannot be synced", t => {
  const { dir, path } = tempFile(t);
  const ops = {
    ...fs,
    fsyncSync(fd) {
      fs.fsyncSync(fd);
      throw new Error("simulated interruption before rename");
    },
  };
  assert.throws(() => atomicWriteFile(path, "new-state", { fsOps: ops }), /simulated interruption/);
  assert.equal(readFileSync(path, "utf8"), "old-state");
  assert.deepEqual(readdirSync(dir), ["state.json"]);
});

test("atomic replacement reports uncertain durability if directory sync fails after rename", t => {
  const { dir, path } = tempFile(t);
  let syncCalls = 0;
  const ops = {
    ...fs,
    fsyncSync(fd) {
      syncCalls++;
      if (syncCalls === 1) return fs.fsyncSync(fd);
      throw new Error("simulated directory sync failure");
    },
  };
  assert.throws(
    () => atomicWriteFile(path, "new-state", { fsOps: ops }),
    error => error.code === "ATOMIC_WRITE_DURABILITY_UNCONFIRMED" &&
      error.cause?.message === "simulated directory sync failure",
  );
  assert.equal(readFileSync(path, "utf8"), "new-state");
  assert.deepEqual(readdirSync(dir), ["state.json"]);
});

test("atomic replacement persists a complete new file", t => {
  const { path } = tempFile(t);
  atomicWriteFile(path, JSON.stringify({ version: 2 }));
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 2 });
});
