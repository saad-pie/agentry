import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CapabilityGraph } from "../src/graph.mjs";
import { EventLog } from "../src/events.mjs";
import { TenantRuntimeRegistry } from "../src/runtime/tenant_registry.mjs";

test("same capability ID is isolated across concurrent tenant runtime partitions", async () => {
  const baseDir = mkdtempSync(join(tmpdir(), "agentry-tenant-graphs-"));
  let boots = 0;
  const registry = new TenantRuntimeRegistry({
    baseDir,
    startRuntime: false,
    runtimeFactory: config => {
      const graph = new CapabilityGraph({ dir: config.dir });
      const events = new EventLog({ dir: config.dir });
      return {
        config,
        deps: { graph, events, config },
        async boot() { boots++; },
        start() {},
        stop() {},
        invoke: async () => ({ ok: true }),
      };
    },
  });
  try {
    const [a, aAgain, b] = await Promise.all([
      registry.forTenant("tenant-a"),
      registry.forTenant("tenant-a"),
      registry.forTenant("tenant-b"),
    ]);
    a.graph.putCapability({ id: "shared-capability-id", kind: "tool", description: "tenant A" });
    b.graph.putCapability({ id: "shared-capability-id", kind: "tool", description: "tenant B" });
    assert.equal(a.graph.getCapability("shared-capability-id").description, "tenant A");
    assert.equal(aAgain.graph.getCapability("shared-capability-id").description, "tenant A");
    assert.equal(b.graph.getCapability("shared-capability-id").description, "tenant B");
    assert.equal(boots, 2);
    assert.notEqual(a.config.dir, b.config.dir);
  } finally {
    registry.close();
    rmSync(baseDir, { recursive: true, force: true });
  }
});
