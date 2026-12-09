// agentry/src/kernel/server.mjs
import { createServer } from "node:http";
import { readBoundedBody } from "../http_body.mjs";
import { SessionStore } from "./sessions.mjs";
import { fsRead, fsWrite, fsList } from "./fs.mjs";
import { ShellStore } from "./shell.mjs";
import { pythonRun, pythonInstall, pythonVersion } from "./languages/python.mjs";
import { nodeRun, nodeInstall, nodeNpx, nodeVersion } from "./languages/node.mjs";
import { rustRun, rustVersion } from "./languages/rust.mjs";
import { goRun, goVersion } from "./languages/go.mjs";
import { javaRun, javaVersion } from "./languages/java.mjs";
import { dotnetRun, dotnetVersion } from "./languages/dotnet.mjs";
import { gitClone, gitStatus, gitCommit, gitLog, gitVersion } from "./git.mjs";
import { ProcStore } from "./procs.mjs";
import { assertKernelBindPolicy, parseKernelTenantTokens, resolveKernelTenant } from "./security.mjs";
import { createRequestLimiter } from "../request_limiter.mjs";
import { createRateLimiter } from "../rate_limiter.mjs";
import { createFirebaseAuthenticator } from "../mcp/firebase_auth.mjs";

const PORT = Number(process.env.AGENTRY_KERNEL_PORT || 7864);
const HOST = process.env.AGENTRY_KERNEL_HOST || "127.0.0.1";
const ROOT = process.env.AGENTRY_KERNEL_ROOT || "/tmp/home/.dsh/agentry-kernel";
const AUTH_TOKEN = process.env.AGENTRY_KERNEL_AUTH_TOKEN || "";
const TENANT_TOKENS = parseKernelTenantTokens(process.env.AGENTRY_KERNEL_TENANT_TOKENS || "");
const FIREBASE_PROJECT_ID = process.env.AGENTRY_FIREBASE_PROJECT_ID || "";
const FIREBASE_API_KEY = process.env.AGENTRY_FIREBASE_API_KEY || "";
const FIREBASE_AUTHENTICATOR = FIREBASE_PROJECT_ID
  ? createFirebaseAuthenticator({ projectId: FIREBASE_PROJECT_ID, apiKey: FIREBASE_API_KEY, checkRevoked: true })
  : null;
const AUTH_ENABLED = Boolean(AUTH_TOKEN || Object.keys(TENANT_TOKENS).length || FIREBASE_AUTHENTICATOR);
assertKernelBindPolicy(HOST, AUTH_ENABLED ? "configured" : "");

const sessions = new SessionStore({ root: ROOT });
const shell = new ShellStore();
const procs = new ProcStore();
const acquireRequest = createRequestLimiter(64);
const allowTenantClient = createRateLimiter({ limit: 1200, windowMs: 60_000 });

sessions.create({ id: "default" });

async function readBody(req) {
  const raw = await readBoundedBody(req, 10 * 1024 * 1024);
  if (!raw) return {};
  try { return JSON.parse(raw); }
  catch (cause) {
    const error = new Error(`invalid JSON body: ${cause.message}`);
    error.code = "INVALID_REQUEST";
    throw error;
  }
}
function send(res, status, body) {
  const s = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(s) });
  res.end(s);
}
function sendError(res, err) {
  const code = err.code || "INTERNAL";
  const status = {
    NOT_FOUND: 404, IS_DIRECTORY: 400, NOT_DIRECTORY: 400,
    TOO_LARGE: 413, TOO_MANY_PROCS: 429, ALREADY_DONE: 409,
    WRITE_FAILED: 500, KILL_FAILED: 500, INVALID_REQUEST: 400,
  }[code] || 500;
  send(res, status, { error: { code, message: err.message } });
}

const ROUTES = {
  "GET /health": async (_b, tenantSessions) => ({
    ok: true, kernel: "agentry-kernel", version: "0.13.2",
    root: ROOT, uptime_s: Math.round(process.uptime()),
    sessions: tenantSessions.list().length,
    shell_processes: Array.from(shell.processes.values()).filter(p => p.tenant_id === tenantSessions.tenant_id).length,
    long_running_procs: Array.from(procs.procs.values()).filter(p => p.tenant_id === tenantSessions.tenant_id).length,
  }),

  "POST /session/create": async (b, tenantSessions) => tenantSessions.create(b),
  "POST /session/get":    async (b, tenantSessions) => { const s = tenantSessions.get(b.session); if (!s) { const e = new Error(`unknown session: ${b.session}`); e.code = "NOT_FOUND"; throw e; } return { session: s }; },
  "POST /session/list":   async (_b, tenantSessions) => ({ sessions: tenantSessions.list() }),
  "POST /session/cwd":    async (b, tenantSessions) => { const s = tenantSessions.setCwd(b.session, b.cwd); if (!s) { const e = new Error(`unknown session: ${b.session}`); e.code = "NOT_FOUND"; throw e; } return { cwd: s.cwd }; },
  "POST /session/env":    async (b, tenantSessions) => { const s = tenantSessions.setEnv(b.session, b.key, b.value); if (!s) { const e = new Error(`unknown session: ${b.session}`); e.code = "NOT_FOUND"; throw e; } return { env: s.env }; },

  "POST /fs/read":  async (b, tenantSessions) => fsRead(tenantSessions, b),
  "POST /fs/write": async (b, tenantSessions) => fsWrite(tenantSessions, b),
  "POST /fs/list":  async (b, tenantSessions) => fsList(tenantSessions, b),

  "POST /shell/spawn": async (b, tenantSessions) => shell.spawn(tenantSessions, b),
  "POST /shell/write": async (b, tenantSessions) => shell.write(tenantSessions, b),
  "POST /shell/read":  async (b, tenantSessions) => shell.read(tenantSessions, b),
  "POST /shell/kill":  async (b, tenantSessions) => shell.kill(tenantSessions, b),
  "POST /shell/list":  async (b, tenantSessions) => shell.list(tenantSessions, b),

  "POST /python/run":     async (b, tenantSessions) => pythonRun(tenantSessions, shell, b),
  "POST /python/install": async (b, tenantSessions) => pythonInstall(tenantSessions, b),
  "POST /python/version": async (b, tenantSessions) => pythonVersion(tenantSessions, b),

  "POST /rust/run":     async (b, tenantSessions) => rustRun(tenantSessions, b),
  "POST /rust/version": async (_b, tenantSessions) => rustVersion(),
  "POST /go/run":       async (b, tenantSessions) => goRun(tenantSessions, b),
  "POST /go/version":   async (_b, tenantSessions) => goVersion(),
  "POST /java/run":     async (b, tenantSessions) => javaRun(tenantSessions, b),
  "POST /java/version": async (_b, tenantSessions) => javaVersion(),
  "POST /dotnet/run":     async (b, tenantSessions) => await dotnetRun(tenantSessions, b),
  "POST /dotnet/version": async (_b, tenantSessions) => dotnetVersion(),

  "POST /node/run":     async (b, tenantSessions) => nodeRun(tenantSessions, b),
  "POST /node/install": async (b, tenantSessions) => nodeInstall(tenantSessions, b),
  "POST /node/npx":     async (b, tenantSessions) => nodeNpx(tenantSessions, b),
  "POST /node/version": async (b, tenantSessions) => nodeVersion(tenantSessions, b),

  "POST /git/clone":   async (b, tenantSessions) => gitClone(tenantSessions, b),
  "POST /git/status":  async (b, tenantSessions) => gitStatus(tenantSessions, b),
  "POST /git/commit":  async (b, tenantSessions) => gitCommit(tenantSessions, b),
  "POST /git/log":     async (b, tenantSessions) => gitLog(tenantSessions, b),
  "POST /git/version": async (b, tenantSessions) => gitVersion(tenantSessions, b),

  "POST /proc/start":  async (b, tenantSessions) => procs.start(tenantSessions, b),
  "POST /proc/status": async (b, tenantSessions) => procs.status(tenantSessions, b),
  "POST /proc/stop":   async (b, tenantSessions) => procs.stop(tenantSessions, b),
  "POST /proc/logs":   async (b, tenantSessions) => procs.logs(tenantSessions, b),
  "POST /proc/list":   async (b, tenantSessions) => procs.list(tenantSessions, b),
};

const server = createServer(async (req, res) => {
  const release = acquireRequest();
  if (!release) return send(res, 503, { error: { code: "SERVER_BUSY", message: "too many active requests" } });
  res.once("finish", release);
  res.once("close", release);
  let principal = null;
  let tenantId = null;
  try {
    if (FIREBASE_AUTHENTICATOR) {
      principal = await FIREBASE_AUTHENTICATOR(req);
      tenantId = principal.tenant_id;
    } else {
      tenantId = resolveKernelTenant(req.headers.authorization, {
        authToken: AUTH_TOKEN,
        tenantTokens: TENANT_TOKENS,
        defaultTenantId: process.env.AGENTRY_KERNEL_TENANT_ID || "default",
      });
      if (tenantId) {
        principal = { tenant_id: tenantId, user_id: "kernel-service", roles: ["service"] };
      }
    }
  } catch {
    return send(res, 401, { error: { code: "UNAUTHORIZED", message: "valid bearer token required" } });
  }
  if (!tenantId) {
    return send(res, 401, { error: { code: "UNAUTHORIZED", message: "valid bearer token required" } });
  }
  if (principal && !principal.roles.some(role => ["owner", "admin", "service"].includes(role))) {
    return send(res, 403, { error: { code: "FORBIDDEN", message: "principal role cannot access the kernel API" } });
  }
  const clientKey = JSON.stringify([
    principal?.tenant_id ?? tenantId,
    principal?.user_id ?? null,
    req.socket.remoteAddress || "unknown",
  ]);
  if (!allowTenantClient(clientKey)) {
    return send(res, 429, { error: { code: "RATE_LIMITED", message: "request rate limit exceeded" } });
  }
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const key = `${req.method} ${url.pathname}`;
  const handler = ROUTES[key];
  res.setHeader("x-agentry-kernel", "0.13.2");

  if (!handler) return send(res, 404, { error: { code: "NOT_FOUND", message: `no route: ${key}` } });

  const tenantSessions = principal
    ? sessions.forPrincipal(principal)
    : sessions.forTenant(tenantId);
  if (!tenantSessions.get("default")) tenantSessions.create({ id: "default" });

  try {
    let body = {};
    if (req.method === "POST") {
      try { body = await readBody(req); }
      catch (e) {
        const status = e.code === "BODY_TOO_LARGE" ? 413 : 400;
        return send(res, status, { error: { code: e.code || "INVALID_REQUEST", message: e.message } });
      }
    }
    const result = await handler(body, tenantSessions);
    return send(res, 200, result);
  } catch (err) {
    return sendError(res, err);
  }
});

server.requestTimeout = 30_000;
server.headersTimeout = 35_000;
server.keepAliveTimeout = 5_000;

server.listen(PORT, HOST, () => {
  console.log(`[agentry-kernel] listening on http://${HOST}:${PORT}`);
  console.log(`[agentry-kernel] root: ${ROOT}`);
  console.log(`[agentry-kernel] routes: ${Object.keys(ROUTES).length}`);
});

setInterval(() => {
  shell.reap();
  try {
    procs.reap();
    const protectedSessionKeys = new Set([
      ...shell.activeSessionIds(),
      ...procs.activeSessionIds(),
    ]);
    const _reaped = sessions.reap({ protectedSessionKeys });
    if (_reaped.length > 0) console.log("[kernel] reaped", _reaped.length, "idle sessions");
  } catch (e) {
    console.error("[kernel] session reap failed:", e.message);
  }
}, 60_000).unref();

process.on("SIGTERM", () => { server.close(() => process.exit(0)); });
process.on("SIGINT",  () => { server.close(() => process.exit(0)); });
