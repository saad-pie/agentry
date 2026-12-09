import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CapabilityGraph } from "../src/graph.mjs";
import { EventLog } from "../src/events.mjs";
import { TenantRuntimeRegistry } from "../src/runtime/tenant_registry.mjs";
import { link, RELATIONS, findEdges } from "../src/graph/edges.mjs";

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


test("adoption provenance and retirement remain private across users and tenants", async () => {
  const baseDir = mkdtempSync(join(tmpdir(), "agentry-lifecycle-isolation-"));
  const registry = new TenantRuntimeRegistry({
    baseDir,
    startRuntime: false,
    runtimeFactory: config => {
      const graph = new CapabilityGraph({ dir: config.dir, sharedDir: config.sharedCapabilitiesDir });
      return {
        config,
        deps: { graph, config },
        async boot() {},
        start() {},
        stop() {},
        invoke: async () => ({ ok: true }),
      };
    },
  });
  try {
    const [alice, bob, otherTenant] = await Promise.all([
      registry.forPrincipal({ tenant_id: "tenant-a", user_id: "alice", roles: ["owner"] }),
      registry.forPrincipal({ tenant_id: "tenant-a", user_id: "bob", roles: ["owner"] }),
      registry.forPrincipal({ tenant_id: "tenant-b", user_id: "alice", roles: ["owner"] }),
    ]);
    const adopt = (runtime, candidate) => {
      runtime.graph.putCapability({ id: "cap.lifecycle", kind: "tool", source: "synthesized" });
      link(runtime.graph, {
        from: "cap.lifecycle",
        to: candidate,
        relation: RELATIONS.CAPABILITY_SOURCED_FROM,
        meta: { publisher: runtime.config.userId, tenant: runtime.config.tenantId },
      });
    };
    adopt(alice, "candidate:alice");
    adopt(bob, "candidate:bob");
    adopt(otherTenant, "candidate:other-tenant");

    assert.deepEqual(findEdges(alice.graph, { from: "cap.lifecycle" }).map(edge => edge.to), ["candidate:alice"]);
    assert.deepEqual(findEdges(bob.graph, { from: "cap.lifecycle" }).map(edge => edge.to), ["candidate:bob"]);
    assert.deepEqual(findEdges(otherTenant.graph, { from: "cap.lifecycle" }).map(edge => edge.to), ["candidate:other-tenant"]);

    alice.graph.putCapability({ id: "cap.lifecycle", retired_at: Date.now(), retired_reason: "owner_retired" });
    assert.equal(alice.graph.getCapability("cap.lifecycle"), null);
    assert.equal(bob.graph.getCapability("cap.lifecycle").source, "synthesized");
    assert.equal(otherTenant.graph.getCapability("cap.lifecycle").source, "synthesized");
    // Provenance edges remain as local audit history after capability retirement.
    assert.deepEqual(findEdges(alice.graph, { from: "cap.lifecycle" }).map(edge => edge.to), ["candidate:alice"]);
    assert.deepEqual(findEdges(bob.graph, { from: "cap.lifecycle" }).map(edge => edge.to), ["candidate:bob"]);
    assert.deepEqual(findEdges(otherTenant.graph, { from: "cap.lifecycle" }).map(edge => edge.to), ["candidate:other-tenant"]);
  } finally {
    registry.close();
    rmSync(baseDir, { recursive: true, force: true });
  }
});
