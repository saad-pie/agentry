import test from "node:test";
import assert from "node:assert/strict";
import llmOpenAICompat from "../src/handlers/llm.openai_compat.mjs";

test("LLM registry snapshots and provider key rotation are isolated per tenant", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const authLog = [];
  globalThis.fetch = async (url, options = {}) => {
    const auth = options.headers?.authorization || "";
    authLog.push({ url: String(url), auth });
    if (String(url).endsWith("/models")) {
      const id = auth === "Bearer A_registry" ? "model-a" : "model-b";
      return {
        ok: true,
        async text() { return JSON.stringify({ data: [{ id, provider: "p", limit_type: "per_week", supports_tools: true }] }); },
      };
    }
    if (auth === "Bearer A1") {
      return { status: 429, ok: false, headers: { get: () => "0" } };
    }
    const model = auth.startsWith("Bearer A") ? "model-a" : "model-b";
    return {
      ok: true,
      async json() {
        return {
          model,
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          usage: { total_tokens: 1 },
        };
      },
    };
  };

  const invoke = (tenantId, keys, registryKey) => llmOpenAICompat({
    model: "requested-model",
    provider: "p",
    messages: [{ role: "user", content: "test" }],
    accept_from: { provider: "p" },
  }, {
    config: {
      tenantId,
      llm: {
        baseUrl: "https://registry.example/v1",
        apiKey: registryKey,
        providers: { p: { baseUrl: "https://provider.example/v1", keys } },
      },
    },
    events: { emit() {} },
  });

  const a = await invoke("tenant-a", ["A1", "A2"], "A_registry");
  const b = await invoke("tenant-b", ["B1", "B2"], "B_registry");
  assert.equal(a.output.model, "model-a");
  assert.equal(b.output.model, "model-b");
  assert.deepEqual(
    authLog.filter(entry => entry.url.endsWith("/chat/completions")).map(entry => entry.auth),
    ["Bearer A1", "Bearer A2", "Bearer B1"],
  );
  assert.equal(authLog.filter(entry => entry.url.endsWith("/models") && entry.auth === "Bearer A_registry").length, 1);
  assert.equal(authLog.filter(entry => entry.url.endsWith("/models") && entry.auth === "Bearer B_registry").length, 1);
});
