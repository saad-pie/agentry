import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { synthesisPaths } from "../src/handlers/synthesize/config.mjs";

test("tenant synthesis artifacts use distinct roots for distinct runtime tenants", () => {
  const base = mkdtempSync(join(tmpdir(), "agentry-tenant-synthesis-"));
  try {
    const a = synthesisPaths({ config: { tenantId: "tenant-a", dir: join(base, "tenant-a") } });
    const b = synthesisPaths({ config: { tenantId: "tenant-b", dir: join(base, "tenant-b") } });
    assert.notEqual(a.handlersDir, b.handlersDir);
    assert.notEqual(a.seedsDir, b.seedsDir);
    assert.notEqual(a.outcomesFile, b.outcomesFile);
    assert.ok(a.handlersDir.startsWith(join(base, "tenant-a")));
    assert.ok(b.handlersDir.startsWith(join(base, "tenant-b")));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
