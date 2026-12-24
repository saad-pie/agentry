import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TenantRuntimeRegistry } from "../src/runtime/tenant_registry.mjs";
import * as watcher from "../src/handlers/watcher.polling.mjs";

test("tenant runtime registry creates isolated data roots and reuses each tenant runtime", async () => {
  const baseDir = mkdtempSync(join(tmpdir(), "agentry-tenants-"));
  const created = [];
  const registry = new TenantRuntimeRegistry({
    baseDir,
    startRuntime: false,
    runtimeFactory: config => {
      const runtime = {
        config,
        deps: { graph: { tenantDir: config.dir }, events: {}, config },
        async boot() { created.push(config.dir); },
        start() {},
        stop() {},
        invoke: async (_id, _input, context) => ({ tenant: context.tenant }),
      };
      return runtime;
    },
  });
  try {
    const a = await registry.forTenant("tenant-a");
    const aAgain = await registry.forTenant("tenant-a");
    const b = await registry.forTenant("tenant-b");
    assert.equal(a.graph.tenantDir, aAgain.graph.tenantDir);
    assert.notEqual(a.graph.tenantDir, b.graph.tenantDir);
    assert.equal(created.length, 2);
    assert.deepEqual(await a.invoke("cap", {}, {}), { tenant: "tenant-a" });
  } finally {
    registry.close();
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test("tenant runtime registry rejects empty and control-character tenant identifiers", async () => {
  const baseDir = mkdtempSync(join(tmpdir(), "agentry-tenant-invalid-"));
  const registry = new TenantRuntimeRegistry({ baseDir, startRuntime: false, runtimeFactory: () => ({ boot() {}, start() {}, stop() {}, deps: {} }) });
  try {
    await assert.rejects(registry.get(""), error => error.code === "INVALID_TENANT");
    await assert.rejects(registry.get("bad\nname"), error => error.code === "INVALID_TENANT");
  } finally {
    registry.close();
    rmSync(baseDir, { recursive: true, force: true });
  }
});


test("tenant runtime registry isolates users within the same tenant", async () => {
  const baseDir = mkdtempSync(join(tmpdir(), "agentry-user-runtimes-"));
  const created = [];
  const registry = new TenantRuntimeRegistry({
    baseDir,
    startRuntime: false,
    runtimeFactory: config => {
      const runtime = {
        config,
        deps: { graph: { dir: config.dir }, events: {}, config },
        async boot() { created.push(config.dir); },
        start() {},
        stop() {},
        invoke: async () => ({ ok: true }),
      };
      return runtime;
    },
  });
  try {
    const alice = await registry.forPrincipal({ tenant_id: "tenant-a", user_id: "alice", roles: ["member"] });
    const aliceAgain = await registry.forPrincipal({ tenant_id: "tenant-a", user_id: "alice", roles: ["member"] });
    const bob = await registry.forPrincipal({ tenant_id: "tenant-a", user_id: "bob", roles: ["member"] });
    assert.equal(alice.graph.dir, aliceAgain.graph.dir);
    assert.notEqual(alice.graph.dir, bob.graph.dir);
    assert.equal(created.length, 2);
    assert.equal(alice.config.tenantId, "tenant-a");
    assert.equal(alice.config.userId, "alice");
    assert.equal(bob.config.userId, "bob");
  } finally {
    registry.close();
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test("watcher state is isolated by runtime graph", () => {
  const graphA = {};
  const graphB = {};
  watcher.clearWatches(graphA);
  watcher.clearWatches(graphB);
  watcher.getWatches(graphA).set("watch-a", { id: "watch-a" });
  assert.equal(watcher.getWatches(graphA).size, 1);
  assert.equal(watcher.getWatches(graphB).size, 0);
  watcher.clearWatches(graphA);
  watcher.clearWatches(graphB);
});
