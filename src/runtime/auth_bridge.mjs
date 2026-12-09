import { createServer } from "node:http";
import { loadAuthBridgeConfig, isAllowedAuthOrigin } from "./auth_bridge_config.mjs";
import { createRequestLimiter } from "../request_limiter.mjs";

const PORT = 7866;
const HOST = "127.0.0.1";
const AUTH_CONFIG = loadAuthBridgeConfig();
const acquireRequest = createRequestLimiter(16);

function send(res, status, body, origin) {
  const payload = JSON.stringify(body);
  const headers = {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    "vary": "Origin",
  };
  if (origin && isAllowedAuthOrigin(origin, AUTH_CONFIG.allowedOrigins)) {
    headers["access-control-allow-origin"] = origin;
  }
  res.writeHead(status, headers);
  res.end(payload);
}

const server = createServer(async (req, res) => {
  const origin = req.headers.origin;
  const release = acquireRequest();
  if (!release) return send(res, 503, { ok: false, error: "server_busy" }, origin);
  res.once("finish", release);
  res.once("close", release);

  if (origin && !isAllowedAuthOrigin(origin, AUTH_CONFIG.allowedOrigins)) {
    return send(res, 403, { ok: false, error: "origin_not_allowed" });
  }

  if (req.method === "OPTIONS") {
    if (!origin) return send(res, 403, { ok: false, error: "origin_required" });
    res.writeHead(204, {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      "access-control-max-age": "86400",
      "cache-control": "no-store",
      "vary": "Origin",
    });
    return res.end();
  }

  if (req.method === "GET" && req.url === "/health") {
    return send(res, 200, {
      ok: true,
      service: "auth-bridge",
      provisioning: false,
      reason: "secure_dsh_handoff_not_available",
    }, origin);
  }

  if (req.method === "POST" && req.url === "/api/auth/provision") {
    // Never place a DSH API key in a browser URL. The DSH-side one-time
    // handoff/session-exchange endpoint is not part of this repository yet,
    // so provisioning fails closed until that server-side contract exists.
    return send(res, 503, {
      ok: false,
      error: "secure_handoff_unavailable",
    }, origin);
  }

  return send(res, 404, { ok: false, error: "not_found" }, origin);
});

server.requestTimeout = 30_000;
server.headersTimeout = 35_000;
server.keepAliveTimeout = 5_000;

server.listen(PORT, HOST, () => {
  console.log("[auth-bridge] listening on http://" + HOST + ":" + PORT + " (provisioning disabled until secure DSH handoff is available)");
});
