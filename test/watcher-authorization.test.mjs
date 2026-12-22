import test from "node:test";
import assert from "node:assert/strict";
import watcherPolling, { canCreateBackgroundWatch } from "../src/handlers/watcher.polling.mjs";

test("background watch creation is limited to system principals", () => {
  assert.equal(canCreateBackgroundWatch({ tenant_id: "local", roles: ["owner"] }), true);
  assert.equal(canCreateBackgroundWatch({ tenant_id: "local", roles: ["admin"] }), true);
  assert.equal(canCreateBackgroundWatch({ tenant_id: "local", roles: ["service"] }), true);
  assert.equal(canCreateBackgroundWatch({ tenant_id: "tenant-a", roles: ["owner"] }), false);
  assert.equal(canCreateBackgroundWatch({ tenant_id: "tenant-a", roles: ["admin"] }), false);
  assert.equal(canCreateBackgroundWatch({ roles: ["member"] }), false);
  assert.equal(canCreateBackgroundWatch(null, { tenant: "local" }), true);
  assert.equal(canCreateBackgroundWatch(null, { tenant: "tenant-a" }), false);
});

test("member cannot create a system-wide background watch", async () => {
  const graph = {
    getCapability: () => ({ id: "source" }),
    putCapability() { throw new Error("must not write watch state"); },
  };
  await assert.rejects(
    watcherPolling({
      source: "source", query: "q", interval_ms: 5000, dedupe_key: "id", on_new: "notify.console",
    }, {
      graph, events: { emit() {} }, tenant: "tenant-a",
      principal: { tenant_id: "tenant-a", user_id: "alice", roles: ["member"] },
    }),
    error => error.code === "PERMISSION_DENIED"
  );
});

test("persisted watch hydration rejects legacy or non-system watch records", async () => {
  const { isPersistedWatchAuthorized } = await import("../src/handlers/watcher.polling.mjs");
  assert.equal(isPersistedWatchAuthorized({ kind: "watch_instance", tenant_id: "local", created_by_system: true }), true);
  assert.equal(isPersistedWatchAuthorized({ kind: "watch_instance", tenant_id: "local", created_by_tenant_id: "local", created_by_roles: ["owner"] }), true);
  assert.equal(isPersistedWatchAuthorized({ kind: "watch_instance", tenant_id: "local", created_by_tenant_id: "tenant-a", created_by_roles: ["owner"] }), false);
  assert.equal(isPersistedWatchAuthorized({ kind: "watch_instance", tenant_id: "local", created_by_roles: ["member"] }), false);
  assert.equal(isPersistedWatchAuthorized({ kind: "watch_instance", tenant_id: "tenant-a", created_by_roles: ["owner"] }), false);
  assert.equal(isPersistedWatchAuthorized({ kind: "watch_instance", tenant_id: "local" }), false);
});
