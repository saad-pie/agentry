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


test("principal runtimes isolate users within a tenant while reusing the same user's runtime", async () => {
  const baseDir = mkdtempSync(join(tmpdir(), "agentry-principal-graphs-"));
  let boots = 0;
  const registry = new TenantRuntimeRegistry({
    baseDir,
    startRuntime: false,
    runtimeFactory: config => {
      const graph = new CapabilityGraph({ dir: config.dir, sharedDir: config.sharedCapabilitiesDir });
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
  const principalA = { tenant_id: "tenant-a", user_id: "alice", roles: ["member"], request_id: "r-a" };
  const principalB = { tenant_id: "tenant-a", user_id: "bob", roles: ["member"], request_id: "r-b" };
  try {
    const [alice, aliceAgain, bob] = await Promise.all([
      registry.forPrincipal(principalA),
      registry.forPrincipal(principalA),
      registry.forPrincipal(principalB),
    ]);
    assert.equal(alice.config.dir, aliceAgain.config.dir);
    assert.notEqual(alice.config.dir, bob.config.dir);
    assert.equal(alice.config.tenantId, "tenant-a");
    assert.equal(alice.config.userId, "alice");
    alice.graph.putCapability({ id: "private-capability", kind: "tool", description: "alice only" });
    bob.graph.putCapability({ id: "private-capability", kind: "tool", description: "bob only" });
    assert.equal(aliceAgain.graph.getCapability("private-capability").description, "alice only");
    assert.equal(bob.graph.getCapability("private-capability").description, "bob only");
    assert.equal(boots, 2);
    const invoked = await alice.invoke("private-capability", {}, {});
    assert.equal(invoked.ok, true);
  } finally {
    registry.close();
    rmSync(baseDir, { recursive: true, force: true });
  }
});
