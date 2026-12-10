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


test("the internal discovery loop's read-only discovery capability remains watchable", async () => {
  const { default: watcherPolling } = await import("../src/handlers/watcher.polling.mjs");
  const nodes = new Map([["agentry.discover", { id: "agentry.discover" }], ["notify.console", { id: "notify.console" }]]);
  const graph = {
    getCapability: id => nodes.get(id) || null,
    putCapability: node => nodes.set(node.id, node),
  };
  const ctx = { graph, events: { emit() {} }, config: { tenantId: "tenant-a", userId: "user-a" } };
  const result = await watcherPolling({
    source: "agentry.discover",
    query: "find a capability",
    interval_ms: 60000,
    dedupe_key: "id",
    on_new: "notify.console",
  }, ctx);
  assert.equal(result.output.state.source, "agentry.discover");
});


test("a watch cannot be polled concurrently by two scheduler ticks", async t => {
  const { pollWatch } = await import("../src/handlers/watcher.polling.mjs");
  const { registerInvoker } = await import("../src/invoke.mjs");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "agentry-watch-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let resolveInvoke;
  let calls = 0;
  const graph = {
    dir,
    getCapability: id => ({ id, invoked_via: "test.watch.poll.lock", tier: "durable" }),
    putCapability() {},
    retireCapability() {},
  };
  registerInvoker("test.watch.poll.lock", async () => {
    calls++;
    return new Promise(resolve => { resolveInvoke = resolve; });
  });
  const deps = {
    graph,
    config: { tenantId: "tenant-a", userId: "user-a" },
    events: { emit() {} },
    invoke: async () => ({ ok: true, output: { candidates: [] } }),
  };
  const watch = {
    id: "watch-shared",
    created_by_tenant_id: "tenant-a",
    source: "discovery.web_search",
    query: "new releases",
    interval_ms: 60000,
    dedupe_key: "id",
    on_new: "notify.console",
    seen_ids: [],
    reason: "gap:test",
  };
  const first = pollWatch(deps, watch);
  const second = await pollWatch(deps, watch);
  assert.deepEqual(second, { skipped: true, reason: "in_progress_elsewhere", watch_id: "watch-shared" });
  assert.equal(calls, 1);
  resolveInvoke({ output: { candidates: [] } });
  await first;
});


test("tenant-scoped watcher polling rejects foreign and ownerless watch records", async t => {
  const { pollWatch } = await import("../src/handlers/watcher.polling.mjs");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "agentry-watch-tenant-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = [];
  const deps = {
    graph: { dir },
    config: { tenantId: "tenant-a", userId: "service-a" },
    events: { emit: (name, data) => events.push({ name, data }) },
  };
  const foreign = await pollWatch(deps, {
    id: "watch-foreign",
    created_by_tenant_id: "tenant-b",
  });
  assert.deepEqual(foreign, {
    skipped: true,
    reason: "tenant_mismatch",
    watch_id: "watch-foreign",
  });
  const ownerless = await pollWatch(deps, { id: "watch-legacy" });
  assert.deepEqual(ownerless, {
    skipped: true,
    reason: "owner_tenant_missing",
    watch_id: "watch-legacy",
  });
  assert.equal(events.length, 2);
  assert.ok(events.every(event => event.name === "watch.poll_denied"));
});

test("local developer mode does not apply tenant ownership denial to legacy ownerless records", async t => {
  const { pollWatch } = await import("../src/handlers/watcher.polling.mjs");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "agentry-watch-local-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const deps = {
    graph: { dir, getCapability: () => null, putCapability() {}, retireCapability() {} },
    config: { tenantId: "local", userId: "developer" },
    events: { emit() {} },
  };
  const result = await pollWatch(deps, { id: "watch-local" });
  assert.deepEqual(result, {
    skipped: true,
    reason: "invalid_service_target",
    watch_id: "watch-local",
  });
});


test("persisted watcher records cannot widen the discovery and notification service grant", async t => {
  const { pollWatch } = await import("../src/handlers/watcher.polling.mjs");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "agentry-watch-target-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = [];
  const result = await pollWatch({
    graph: { dir, getCapability: id => ({ id }) },
    config: { tenantId: "tenant-a", userId: "service-a" },
    events: { emit: (name, data) => events.push({ name, data }) },
  }, {
    id: "watch-tampered",
    created_by_tenant_id: "tenant-a",
    source: "agentry.promote",
    on_new: "notify.console",
  });
  assert.deepEqual(result, {
    skipped: true,
    reason: "invalid_service_target",
    watch_id: "watch-tampered",
  });
  assert.equal(events[0].name, "watch.poll_denied");
});
