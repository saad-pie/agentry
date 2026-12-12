import test from "node:test";
import assert from "node:assert/strict";
import { createMcpServer } from "../src/mcp/server.mjs";
import { registerAgentryTools } from "../src/mcp/tools.mjs";

test("authenticated MCP tools resolve a tenant-specific runtime instead of the shared graph", async () => {
  const seen = [];
  const invokeContexts = [];
  registerAgentryTools({
    async forTenant(tenantId) {
      seen.push(tenantId);
      return {
        graph: { invalidateCache() {}, capabilities: () => new Map() },
        invoke: async (capabilityId, _input, context) => {
          invokeContexts.push(context);
          return { ok: true, output: { capabilityId, tenant: context.tenant } };
        },
      };
    },
  });
  const server = createMcpServer({
    authenticateRequest: async () => ({ tenant_id: "tenant-a", user_id: "user-a", roles: ["member"] }),
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(base + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "search", arguments: { query: "test", tenant_id: "tenant-b", user_id: "user-b" } },
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.tenant, "tenant-a");
    assert.ok(seen.every(tenant => tenant === "tenant-a"));
    assert.equal(invokeContexts[0].user_id, "user-a");
    assert.deepEqual(invokeContexts[0].roles, ["member"]);
    assert.ok(invokeContexts[0].request_id);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});


test("authenticated MCP requests resolve distinct runtimes for distinct users", async () => {
  const resolved = [];
  const runtimes = new Map();
  const context = {
    async forPrincipal(principal) {
      resolved.push({ tenant_id: principal.tenant_id, user_id: principal.user_id });
      if (!runtimes.has(principal.user_id)) {
        runtimes.set(principal.user_id, {
          graph: { invalidateCache() {}, capabilities: () => new Map() },
          invoke: async (capabilityId, _input, invokeContext) => ({
            ok: true,
            output: { capabilityId, user_id: invokeContext.user_id, tenant: invokeContext.tenant },
          }),
        });
      }
      return runtimes.get(principal.user_id);
    },
  };
  registerAgentryTools(context);
  const server = createMcpServer({
    authenticateRequest: async req => ({
      tenant_id: "agentry",
      user_id: req.headers["x-test-user"],
      roles: ["member"],
      allowed_services: [],
    }),
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function callAs(userId, id) {
    const response = await fetch(base + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": userId },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "search", arguments: { query: "test" } },
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    return JSON.parse(body.result.content[0].text);
  }
  try {
    const a = await callAs("user-a", 1);
    const b = await callAs("user-b", 2);
    assert.equal(a.user_id, "user-a");
    assert.equal(b.user_id, "user-b");
    assert.deepEqual(resolved, [
      { tenant_id: "agentry", user_id: "user-a" },
      { tenant_id: "agentry", user_id: "user-b" },
    ]);
    assert.equal(runtimes.size, 2);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
