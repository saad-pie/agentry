import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { synthesisPaths, capabilityFileName } from "../src/handlers/synthesize/config.mjs";
import { recordOutcome, writeReference } from "../src/handlers/synthesize/outcomes.mjs";

test("synthesis artifacts and outcome records are written inside the tenant runtime directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-synthesis-tenant-"));
  const ctx = { config: { tenantId: "tenant-a", dir } };
  try {
    const paths = synthesisPaths(ctx);
    assert.equal(paths.handlersDir, join(dir, "agentry-synthesized", "handlers"));
    assert.equal(paths.seedsDir, join(dir, "agentry-synthesized", "seeds"));
    assert.equal(paths.outcomesFile, join(dir, "agentry-synthesized", "outcomes.jsonl"));
    assert.equal(paths.referencesDir, join(dir, "agentry-synthesized", "references"));
    assert.equal(recordOutcome({ capability_id: "cap-a", trial_ok: true }, ctx).ok, true);
    const reference = writeReference({ capability_id: "cap-a", trial_ok: true }, ctx);
    assert.equal(reference.ok, true);
    assert.equal(existsSync(paths.outcomesFile), true);
    assert.equal(existsSync(join(paths.referencesDir, capabilityFileName("cap-a", ".json"))), true);
    assert.equal(JSON.parse(readFileSync(join(paths.referencesDir, capabilityFileName("cap-a", ".json")), "utf8")).capability_id, "cap-a");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("local synthesis retains its configured legacy directories", () => {
  const paths = synthesisPaths({});
  assert.equal(paths.handlersDir, process.env.AGENTRY_HANDLERS_DIR || "/tmp/home/.dsh/agentry-synthesized/handlers");
  assert.equal(paths.seedsDir, process.env.AGENTRY_SEEDS_DIR || "/tmp/home/.dsh/agentry-synthesized/seeds");
});


test("capability filenames are hashed and cannot escape tenant artifact directories", async () => {
  const { capabilityFileName, capabilityHandlerPath, capabilitySeedPath } = await import("../src/handlers/synthesize/config.mjs");
  const dir = mkdtempSync(join(tmpdir(), "agentry-synthesis-path-"));
  try {
    const ctx = { config: { tenantId: "tenant-a", dir } };
    const hostile = "../../outside/secret";
    const handlerPath = capabilityHandlerPath(ctx, hostile);
    const seedPath = capabilitySeedPath(ctx, hostile);
    assert.equal(handlerPath.startsWith(join(dir, "agentry-synthesized", "handlers") + "/"), true);
    assert.equal(seedPath.startsWith(join(dir, "agentry-synthesized", "seeds") + "/"), true);
    assert.equal(capabilityFileName(hostile).includes("/"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
