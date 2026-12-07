import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import checkpoint from "../src/handlers/agentry.checkpoint.mjs";

test("tenant checkpoint never touches the shared legacy state repository", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-checkpoint-tenant-"));
  const events = { emit() {} };
  try {
    mkdirSync(join(dir, ".git"));
    const result = await checkpoint({}, { config: { tenantId: "tenant-a", dir }, events });
    assert.equal(result.output.note, "no .git in state dir");
    assert.equal(result.output.committed, false);
    assert.equal(result.output.pushed, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
