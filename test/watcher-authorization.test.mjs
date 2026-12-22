import test from "node:test";
import assert from "node:assert/strict";
import watcherPolling, { canCreateBackgroundWatch } from "../src/handlers/watcher.polling.mjs";

test("background watch creation is limited to system principals", () => {
  assert.equal(canCreateBackgroundWatch({ roles: ["owner"] }), true);
  assert.equal(canCreateBackgroundWatch({ roles: ["admin"] }), true);
  assert.equal(canCreateBackgroundWatch({ roles: ["service"] }), true);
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
