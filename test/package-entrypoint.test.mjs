import test from "node:test";
import assert from "node:assert/strict";

test("package root exposes its declared public API", async () => {
  const api = await import("agentry");
  for (const name of [
    "errors", "CODES", "AgentryError", "ok", "fail",
    "CapabilityGraph", "EventLog", "loadConfig", "assertConfigured",
    "invoke", "registerInvoker", "listInvokers", "loadSeed",
  ]) {
    assert.ok(name in api, `missing package export: ${name}`);
  }
});
