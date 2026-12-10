import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendLineNoFollow } from "../src/storage/append_line.mjs";

test("appendLineNoFollow supports an fsync durability boundary", t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-append-sync-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "events.jsonl");
  appendLineNoFollow(path, '{"kind":"durable"}\n', { sync: true });
  assert.equal(readFileSync(path, "utf8"), '{"kind":"durable"}\n');
});
