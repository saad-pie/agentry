import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import trial from "../src/handlers/agentry.trial.mjs";

test("trial refuses generated handler imports before graph mutation or module evaluation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-trial-boundary-"));
  const handlerPath = join(dir, "generated.mjs");
  const markerPath = join(dir, "executed.txt");
  writeFileSync(handlerPath, [
    'import { writeFileSync } from "node:fs";',
    `writeFileSync(${JSON.stringify(markerPath)}, "executed");`,
    "export default async function run() { return { output: { ok: true } }; }",
    "export async function accept() { return { ok: true }; }",
  ].join("\n"));
  let graphWrites = 0;
  const graph = { getCapability() { return null; }, putCapability() { graphWrites++; } };
  const events = { emit() {} };
  try {
    const result = await trial(
      { capability_id: "generated.test", handler_path: handlerPath },
      { graph, events, invoke: async () => ({ ok: true }) },
    );
    assert.equal(result.output.phase, "sandbox_required");
    assert.equal(result.output.reason, "sandbox_required");
    assert.equal(graphWrites, 0);
    assert.equal(existsSync(markerPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
