import test from "node:test";
import assert from "node:assert/strict";
import { clearWatches, getWatches } from "../src/handlers/watcher.polling.mjs";

test("watcher in-memory state is isolated by graph/runtime", () => {
  const graphA = {};
  const graphB = {};
  clearWatches(graphA);
  clearWatches(graphB);
  getWatches(graphA).set("watch-a", { id: "watch-a" });
  assert.equal(getWatches(graphA).has("watch-a"), true);
  assert.equal(getWatches(graphB).has("watch-a"), false);
  clearWatches(graphA);
  assert.equal(getWatches(graphA).size, 0);
  assert.equal(getWatches(graphB).size, 0);
});


test("watchers cannot turn a discovery poll or notification into a privileged Agentry action", async () => {
  const { default: watcherPolling } = await import("../src/handlers/watcher.polling.mjs");
  const graph = {
    getCapability: id => ({ id }),
    putCapability() {},
  };
  const ctx = { graph, events: { emit() {} }, config: { tenantId: "tenant-a", userId: "user-a" } };
  const base = { query: "new releases", interval_ms: 60000, dedupe_key: "id", on_new: "notify.console" };
  await assert.rejects(
    () => watcherPolling({ ...base, source: "agentry.promote" }, ctx),
    /source must be a discovery/,
  );
  await assert.rejects(
    () => watcherPolling({ ...base, source: "discovery.web_search", on_new: "agentry.promote" }, ctx),
    /on_new must be a notify/,
  );
});
