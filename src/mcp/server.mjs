// agentry/src/mcp/server.mjs
// Streamable-HTTP MCP server. Exposes agentry's capabilities as tools
// the DeepSeek Harness can call.
//
// Protocol: MCP over HTTP.
//   POST /mcp  — JSON-RPC requests (initialize, tools/list, tools/call)
//   GET  /mcp  — SSE stream for notifications (list_changed)
//   DELETE /mcp — session termination

import { createServer } from "node:http";
import { readBoundedBody } from "../http_body.mjs";
import { randomBytes } from "node:crypto";
import {
  assertMcpBindPolicy,
  isAllowedMcpOrigin,
  isAuthorizedMcpRequest,
} from "./mcp_security.mjs";
import { normalizePrincipal } from "./principal.mjs";
import { createRequestLimiter } from "../request_limiter.mjs";
import { createRateLimiter } from "../rate_limiter.mjs";
import { createFirebaseAuthenticator, readFirebaseAuthConfig } from "./firebase_auth.mjs";
import { createDshMcpAuthenticator } from "./dsh_auth.mjs";

const DEFAULT_PORT = 7863;
const DEFAULT_HOST = "127.0.0.1";
const PROTOCOL_VERSION = "2024-11-05";
const SERVER_NAME = "agentry";
const SERVER_VERSION = "0.10.0";

const TOOLS = new Map();

export function registerTool(definition, handler) {
  if (!definition?.name) throw new Error("tool.name required");
  if (typeof handler !== "function") throw new Error("handler must be a function");
  TOOLS.set(definition.name, { definition, handler });
}

export function listRegisteredTools() {
  return Array.from(TOOLS.keys());
}

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}
function rpcError(id, code, message, data) {
  return { jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } };
}

async function readBody(req) {
  return readBoundedBody(req, 10 * 1024 * 1024);
}

function json(res, status, body, extraHeaders = {}) {
  const s = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(s),
    "vary": "Origin",
    ...extraHeaders,
  });
  res.end(s);
}

async function handleRpc(method, params, ctx, requireAuthenticatedPrincipal = false, perRequestAuthenticated = false) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      };
    case "notifications/initialized":
      return null;
    case "tools/list": {
      const tools = [];
      for (const { definition } of TOOLS.values()) {
        tools.push({
          name: definition.name,
          description: definition.description || "",
          inputSchema: definition.inputSchema || { type: "object", properties: {} },
        });
      }
      return { tools };
    }
    case "tools/call": {
      if (requireAuthenticatedPrincipal && (!perRequestAuthenticated || !ctx?.principal)) {
        const error = new Error("authenticated principal required for MCP tool execution");
        error.code = -32001;
        throw error;
      }
      const { name, arguments: args = {} } = params || {};
      const entry = TOOLS.get(name);
      if (!entry) {
        const err = new Error(`Unknown tool: ${name}`);
        err.code = -32601;
        throw err;
      }
      try {
        const raw = await entry.handler(args, ctx);
        if (raw && typeof raw === "object" && Array.isArray(raw.content)) return raw;
        if (raw && typeof raw === "object" && "output" in raw) {
          return { content: [{ type: "text", text: JSON.stringify(raw.output, null, 2) }] };
        }
        return { content: [{ type: "text", text: typeof raw === "string" ? raw : JSON.stringify(raw ?? null) }] };
      } catch (e) {
        return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
      }
    }
    case "ping":
      return {};
    default: {
      const err = new Error(`Method not supported: ${method}`);
      err.code = -32601;
      throw err;
    }
  }
}

export function createMcpServer({ context = {}, authToken, authenticateRequest, allowedOrigins = [], requireAuthenticatedPrincipal = false } = {}) {
  const sessions = new Set();
  const basePrincipal = context.principal ? normalizePrincipal(context.principal) : null;
  if (authToken && typeof authenticateRequest !== "function" && !basePrincipal) {
    throw new Error("Static MCP bearer authentication requires a trusted context.principal; use authenticateRequest for per-user identity");
  }
  const acquireRequest = createRequestLimiter(64);
  const allowClient = createRateLimiter({ limit: 600, windowMs: 60_000 });

  const server = createServer(async (req, res) => {
    const release = acquireRequest();
    if (!release) return json(res, 503, { error: "server_busy" }, { "retry-after": "1" });
    res.once("finish", release);
    res.once("close", release);
    const origin = req.headers.origin;
    const cors = origin && isAllowedMcpOrigin(origin, allowedOrigins)
      ? { "access-control-allow-origin": origin, "vary": "Origin" }
      : { "vary": "Origin" };

    if (origin && !isAllowedMcpOrigin(origin, allowedOrigins)) {
      return json(res, 403, { error: "origin_not_allowed" });
    }
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

    if (req.method === "OPTIONS") {
      if (!origin || !isAllowedMcpOrigin(origin, allowedOrigins)) {
        return json(res, 403, { error: "origin_not_allowed" });
      }
      res.writeHead(204, {
        ...cors,
        "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
        "access-control-allow-headers": "content-type, accept, mcp-session-id, authorization",
        "access-control-max-age": "86400",
      });
      return res.end();
    }
    
    if (!allowClient(req.socket.remoteAddress || "unknown")) {
      return json(res, 429, { error: "rate_limit_exceeded" }, { ...cors, "retry-after": "60" });
    }

    let principal = basePrincipal;
    let perRequestAuthenticated = false;
    if (typeof authenticateRequest === "function") {
      try {
        principal = normalizePrincipal(await authenticateRequest(req));
        perRequestAuthenticated = true;
      } catch {
        return json(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
      }
    } else if (authToken && !isAuthorizedMcpRequest(req.headers.authorization, authToken)) {
      return json(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
    }
    const requestContext = principal ? { ...context, principal } : context;

    if (req.method === "GET" && url.pathname === "/health") {
      return json(res, 200, {
        ok: true,
        service: "agentry.mcp",
        version: SERVER_VERSION,
        tools: Array.from(TOOLS.keys()),
        sessions: sessions.size,
      }, cors);
    }

    if (url.pathname !== "/mcp" && url.pathname !== "/") {
      return json(res, 404, { error: "not found", path: url.pathname }, cors);
    }

    if (req.method === "GET") {
      const sessionId = req.headers["mcp-session-id"];
      if (sessionId) sessions.add(sessionId);
      res.writeHead(200, {
        ...cors,
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        "connection": "keep-alive",
      });
      const hb = setInterval(() => {
        try { res.write(": heartbeat\n\n"); } catch { clearInterval(hb); }
      }, 30000);
      req.on("close", () => { clearInterval(hb); if (sessionId) sessions.delete(sessionId); });
      return;
    }

    if (req.method === "DELETE") {
      const sessionId = req.headers["mcp-session-id"];
      if (sessionId) sessions.delete(sessionId);
      res.writeHead(204, cors);
      return res.end();
    }

    if (req.method === "POST") {
      let body;
      try {
        body = await readBody(req);
      } catch (error) {
        if (error.code === "BODY_TOO_LARGE") {
          return json(res, 413, rpcError(null, -32600, "Request body too large"), cors);
        }
        return json(res, 400, rpcError(null, -32600, "Request body could not be read"), cors);
      }
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        return json(res, 400, rpcError(null, -32700, "Parse error"), cors);
      }

      const isBatch = Array.isArray(parsed);
      const requests = isBatch ? parsed : [parsed];
      const responses = [];

      for (const req0 of requests) {
        if (!req0 || typeof req0 !== "object") continue;
        const { id, method, params } = req0;
        if (id === undefined || id === null) {
          try { await handleRpc(method, params, requestContext, requireAuthenticatedPrincipal, perRequestAuthenticated); } catch { /* notifications have no response */ }
          continue;
        }
        try {
          const result = await handleRpc(method, params, requestContext, requireAuthenticatedPrincipal, perRequestAuthenticated);
          if (result !== null) responses.push(rpcResult(id, result));
        } catch (e) {
          responses.push(rpcError(id, e.code ?? -32603, e.message ?? "internal error"));
        }
      }

      const extraHeaders = { ...cors };
      if (!req.headers["mcp-session-id"]) {
        extraHeaders["mcp-session-id"] = randomBytes(16).toString("hex");
      }
      if (responses.length === 0) return json(res, 202, {}, extraHeaders);
      return json(res, 200, isBatch ? responses : responses[0], extraHeaders);
    }

    return json(res, 405, rpcError(null, -32600, "Method not allowed"), cors);
  });

  server.requestTimeout = 30_000;
  server.headersTimeout = 35_000;
  server.keepAliveTimeout = 5_000;
  return server;
}

export function startMcpServer({ port, host, context, authToken, authenticateRequest, allowedOrigins } = {}) {
  const p = Number(port || process.env.AGENTRY_MCP_PORT || DEFAULT_PORT);
  const h = host || process.env.AGENTRY_MCP_HOST || DEFAULT_HOST;
  const token = authToken || process.env.AGENTRY_MCP_AUTH_TOKEN || "";
  const origins = allowedOrigins || String(process.env.AGENTRY_MCP_ALLOWED_ORIGINS || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  const dshAuthEnabled = process.env.AGENTRY_MCP_DSH_AUTH === "1";
  const firebaseConfig = dshAuthEnabled ? null : readFirebaseAuthConfig(process.env);
  const requestAuthenticator = authenticateRequest || (dshAuthEnabled
    ? createDshMcpAuthenticator(process.env.AGENTRY_AUTH_BRIDGE_KEY || "")
    : firebaseConfig ? createFirebaseAuthenticator(firebaseConfig) : undefined);
  if (token && typeof requestAuthenticator === "function") {
    throw new Error("configure either static MCP bearer authentication or a per-request identity resolver, not both");
  }

  assertMcpBindPolicy(h, token || (typeof requestAuthenticator === "function" ? "request-resolver" : ""));
  const server = createMcpServer({
    context,
    authToken: token || undefined,
    authenticateRequest: requestAuthenticator,
    allowedOrigins: origins,
    requireAuthenticatedPrincipal: process.env.AGENTRY_MCP_REQUIRE_PRINCIPAL === "1",
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(p, h, () => {
      const addr = server.address();
      resolve({ server, host: addr.address, port: addr.port });
    });
  });
}
