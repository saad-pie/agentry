import test from "node:test";
import assert from "node:assert/strict";
import { createMcpServer, registerTool, startMcpServer } from "../src/mcp/server.mjs";
import { assertMcpBindPolicy, isAllowedMcpOrigin, isAuthorizedMcpRequest } from "../src/mcp/mcp_security.mjs";

test("remote MCP binding requires an explicit authentication token", () => {
  assert.doesNotThrow(() => assertMcpBindPolicy("127.0.0.1", ""));
  assert.doesNotThrow(() => assertMcpBindPolicy("localhost", ""));
  assert.throws(() => assertMcpBindPolicy("0.0.0.0", ""), /requires AGENTRY_MCP_AUTH_TOKEN/);
  assert.doesNotThrow(() => assertMcpBindPolicy("0.0.0.0", "configured-secret"));
});

test("MCP bearer authentication and origin matching are exact", () => {
  assert.equal(isAuthorizedMcpRequest("Bearer secret", "secret"), true);
  assert.equal(isAuthorizedMcpRequest("Bearer wrong", "secret"), false);
  assert.equal(isAuthorizedMcpRequest("secret", "secret"), false);
  assert.equal(isAllowedMcpOrigin("https://app.example", ["https://app.example"]), true);
  assert.equal(isAllowedMcpOrigin("https://evil.example", ["https://app.example"]), false);
});

test("MCP HTTP server rejects unauthenticated requests and permits the configured bearer", async () => {
  const server = createMcpServer({ authToken: "test-secret", context: { principal: { tenant_id: "test-tenant", user_id: "test-user", roles: ["admin"] } } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const denied = await fetch(base + "/health");
    assert.equal(denied.status, 401);
    const allowed = await fetch(base + "/health", { headers: { authorization: "Bearer test-secret" } });
    assert.equal(allowed.status, 200);
    const badOrigin = await fetch(base + "/health", {
      headers: { authorization: "Bearer test-secret", origin: "https://evil.example" },
    });
    assert.equal(badOrigin.status, 403);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("MCP CORS preflight is allowed only for configured origins and does not require bearer credentials", async () => {
  const server = createMcpServer({ authToken: "test-secret", context: { principal: { tenant_id: "test-tenant", user_id: "test-user", roles: ["admin"] } }, allowedOrigins: ["https://client.example"] });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const allowed = await fetch(base + "/mcp", {
      method: "OPTIONS",
      headers: { origin: "https://client.example", "access-control-request-method": "POST" },
    });
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://client.example");
    const denied = await fetch(base + "/mcp", {
      method: "OPTIONS",
      headers: { origin: "https://untrusted.example", "access-control-request-method": "POST" },
    });
    assert.equal(denied.status, 403);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("MCP enforces its per-client request rate limit", async () => {
  const server = createMcpServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let last;
    for (let index = 0; index < 601; index++) last = await fetch(base + "/health");
    assert.equal(last.status, 429);
    assert.equal(last.headers.get("retry-after"), "60");
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});


test("MCP can fail closed when a per-request principal is required", async () => {
  let invoked = false;
  const toolName = "p0.require-principal";
  registerTool({ name: toolName, inputSchema: { type: "object", properties: {} } }, async () => {
    invoked = true;
    return { ok: true };
  });
  const server = createMcpServer({
    context: { principal: { tenant_id: "shared", user_id: "shared", roles: ["admin"] } },
    requireAuthenticatedPrincipal: true,
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    const response = await fetch(base + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: toolName, arguments: {} } }),
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.error.code, -32001);
    assert.match(payload.error.message, /authenticated principal required/);
    assert.equal(invoked, false);
    const notification = await fetch(base + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "tools/call", params: { name: toolName, arguments: {} } }),
    });
    assert.equal(notification.status, 202);
    assert.equal(invoked, false);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});


test("MCP accepts a per-request principal when principal enforcement is enabled", async () => {
  let invoked = false;
  const toolName = "p0.per-request-principal";
  registerTool({ name: toolName, inputSchema: { type: "object", properties: {} } }, async (_args, ctx) => {
    invoked = ctx.principal?.user_id === "user-42";
    return { ok: invoked };
  });
  const server = createMcpServer({
    requireAuthenticatedPrincipal: true,
    authenticateRequest: async () => ({ tenant_id: "tenant-42", user_id: "user-42", roles: ["member"] }),
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    const response = await fetch(base + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: toolName, arguments: {} } }),
    });
    const payload = await response.json();
    assert.equal(payload.result.content[0].text, JSON.stringify({ ok: true }));
    assert.equal(invoked, true);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});


test("startMcpServer honors the DSH per-request-principal fail-closed flag", async () => {
  const keys = ["AGENTRY_MCP_REQUIRE_PRINCIPAL", "AGENTRY_MCP_HOST", "AGENTRY_MCP_PORT", "AGENTRY_MCP_AUTH_TOKEN", "AGENTRY_FIREBASE_PROJECT_ID", "AGENTRY_FIREBASE_API_KEY"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const toolName = "p0.startup-principal-guard";
  registerTool({ name: toolName, inputSchema: { type: "object", properties: {} } }, async () => ({ ok: true }));
  Object.assign(process.env, {
    AGENTRY_MCP_REQUIRE_PRINCIPAL: "1",
    AGENTRY_MCP_HOST: "127.0.0.1",
    AGENTRY_MCP_PORT: "0",
    AGENTRY_MCP_AUTH_TOKEN: "",
    AGENTRY_FIREBASE_PROJECT_ID: "",
    AGENTRY_FIREBASE_API_KEY: "",
  });
  let started;
  try {
    started = await startMcpServer();
    const response = await fetch("http://127.0.0.1:" + started.port + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: toolName, arguments: {} } }),
    });
    const payload = await response.json();
    assert.equal(payload.error.code, -32001);
  } finally {
    if (started?.server) await new Promise((resolve, reject) => started.server.close(error => error ? reject(error) : resolve()));
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});
