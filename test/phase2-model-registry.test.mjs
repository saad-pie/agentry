import test from "node:test";
import assert from "node:assert/strict";
import { ModelRegistry } from "../src/model_registry.mjs";

test("ModelRegistry normalizes optional metadata without treating unknown as unsupported", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => ({
    ok: true,
    async text() {
      return JSON.stringify({ data: [
        { id: "model-a", provider: "provider-a", limit_type: "per_week", context_window: 32000, supports_tools: true, modalities: ["text", "image"] },
        { id: "model-b", provider: "provider-b", limit_type: "per_minute" },
      ] });
    },
  });
  const registry = new ModelRegistry({ baseUrl: "https://example.invalid/v1", apiKey: "test" });
  const result = await registry.refresh();
  assert.equal(result.ok, true);
  assert.equal(registry.metadata("model-a").context_window, 32000);
  assert.equal(registry.supports("model-a", "tools"), true);
  assert.equal(registry.supports("model-b", "tools"), null);
  assert.equal(registry.validateChain([{ provider: "provider-b", model: "model-b" }], { requireTools: true })[0].eligible, true);
  assert.equal(registry.snapshot().unknown_tool_support, 1);
});

test("ModelRegistry preserves the last valid snapshot after malformed refresh", async t => {
  const originalFetch = globalThis.fetch;
  let malformed = false;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => ({
    ok: true,
    async text() {
      return JSON.stringify(malformed ? { data: "not-an-array" } : { data: [{ id: "valid-model", provider: "p", limit_type: "per_week" }] });
    },
  });
  const registry = new ModelRegistry({ baseUrl: "https://example.invalid/v1", apiKey: "test" });
  assert.equal((await registry.refresh()).ok, true);
  malformed = true;
  const result = await registry.refresh();
  assert.equal(result.ok, false);
  assert.equal(registry.accepts("valid-model"), true);
  assert.ok(registry.snapshot().error);
});


test("ModelRegistry rejects oversized provider payloads without clearing prior models", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let oversized = false;
  globalThis.fetch = async () => ({
    ok: true,
    headers: { get: name => name === "content-length" && oversized ? String(6 * 1024 * 1024) : null },
    async text() { return oversized ? "{}" : JSON.stringify({ data: [{ id: "safe-model", provider: "p", limit_type: "per_week" }] }); },
  });
  const registry = new ModelRegistry({ baseUrl: "https://example.invalid/v1", apiKey: "test" });
  assert.equal((await registry.refresh()).ok, true);
  oversized = true;
  assert.equal((await registry.refresh()).ok, false);
  assert.equal(registry.accepts("safe-model"), true);
});
