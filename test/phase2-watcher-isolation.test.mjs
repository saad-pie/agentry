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
