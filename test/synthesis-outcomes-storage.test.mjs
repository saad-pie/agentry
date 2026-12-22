import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordOutcome, writeReference } from "../src/handlers/synthesize/outcomes.mjs";

test("synthesis outcomes append through private locked storage", t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-outcomes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "outcomes.jsonl");
  const result = recordOutcome({ capability_id: "cap.one", trial_ok: true }, { outcomesFile: file });
  assert.equal(result.ok, true);
  assert.equal(JSON.parse(readFileSync(file, "utf8").trim()).capability_id, "cap.one");
});

test("synthesis references reject traversal and write only inside the reference root", t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-references-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const good = writeReference({ capability_id: "cap.one", trial_ok: true }, { referencesDir: dir });
  assert.equal(good.ok, true);
  assert.equal(existsSync(join(dir, "cap.one.json")), true);
  const bad = writeReference({ capability_id: "../outside", trial_ok: true }, { referencesDir: dir });
  assert.equal(bad.ok, false);
  assert.equal(bad.error_code, "REFERENCE_ID_INVALID");
  assert.equal(existsSync(join(dir, "..", "outside.json")), false);
});
