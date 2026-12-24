import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizePrincipal } from "./principal.mjs";

const ISSUER = "agentry-dsh-mcp";
const AUDIENCE = "agentry-mcp";
const MAX_TOKEN_TTL_SECONDS = 30;
const MAX_REPLAY_ENTRIES = 100_000;
const ALLOWED_ROLES = new Set(["owner", "admin", "member", "service"]);
const ALLOWED_CLAIMS = new Set([
  "v", "iss", "aud", "sub", "tenant_id", "roles", "allowed_services", "iat", "exp", "jti",
]);

function unauthorized() {
  const error = new Error("invalid DSH MCP identity assertion");
  error.code = "UNAUTHORIZED";
  return error;
}

function parseSecret(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    const error = new Error("AGENTRY_AUTH_BRIDGE_KEY must be base64 for exactly 32 bytes");
    error.code = "CONFIG_INVALID";
    throw error;
  }
  const secret = Buffer.from(value, "base64");
  if (secret.length !== 32 || secret.toString("base64") !== value) {
    const error = new Error("AGENTRY_AUTH_BRIDGE_KEY must be base64 for exactly 32 bytes");
    error.code = "CONFIG_INVALID";
    throw error;
  }
  return secret;
}

function decodeSegment(segment) {
  if (typeof segment !== "string" || !/^[A-Za-z0-9_-]+$/.test(segment) || segment.length % 4 === 1) throw unauthorized();
  const bytes = Buffer.from(segment, "base64url");
  if (bytes.toString("base64url") !== segment) throw unauthorized();
  try { return JSON.parse(bytes.toString("utf8")); }
  catch { throw unauthorized(); }
}

function safeString(value, max = 256) {
  return typeof value === "string" && value.length > 0 && value.length <= max
    && value.trim() === value && !/[\\u0000-\\u001f\\u007f]/.test(value);
}

function validateClaims(claims, nowSeconds) {
  if (!claims || typeof claims !== "object" || Array.isArray(claims)
    || Object.keys(claims).some(key => !ALLOWED_CLAIMS.has(key))
    || claims.v !== 1
    || claims.iss !== ISSUER
    || claims.aud !== AUDIENCE
    || !safeString(claims.sub)
    || !safeString(claims.tenant_id)
    || !Number.isSafeInteger(claims.iat)
    || claims.iat > nowSeconds + 5
    || !Number.isSafeInteger(claims.exp)
    || claims.exp <= nowSeconds
    || claims.exp - claims.iat < 1
    || claims.exp - claims.iat > MAX_TOKEN_TTL_SECONDS
    || typeof claims.jti !== "string"
    || !/^[A-Za-z0-9_-]{32,128}$/.test(claims.jti)) throw unauthorized();

  if (!Array.isArray(claims.roles) || claims.roles.length > ALLOWED_ROLES.size
    || claims.roles.some(role => typeof role !== "string" || !ALLOWED_ROLES.has(role))) throw unauthorized();
  if (!Array.isArray(claims.allowed_services) || claims.allowed_services.length > 64
    || claims.allowed_services.some(service => !safeString(service, 128) || service === "*")) throw unauthorized();

  return {
    tenant_id: claims.tenant_id,
    user_id: claims.sub,
    roles: [...new Set(claims.roles)],
    allowed_services: [...new Set(claims.allowed_services)],
    request_id: claims.jti,
  };
}

export function createDshMcpAuthenticator(secretText, {
  now = () => Date.now(),
  replayCache = new Map(),
} = {}) {
  const secret = parseSecret(secretText);
  if (typeof now !== "function" || !(replayCache instanceof Map)) {
    throw new TypeError("invalid DSH MCP authenticator options");
  }

  return async function authenticateDshMcpRequest(req) {
    const authorization = req?.headers?.authorization;
    if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) throw unauthorized();
    const token = authorization.slice(7);
    if (!token || token.length > 4096 || /\\s/.test(token)) throw unauthorized();
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some(part => !part)) throw unauthorized();

    const header = decodeSegment(parts[0]);
    const claims = decodeSegment(parts[1]);
    if (!header || typeof header !== "object" || Array.isArray(header)
      || header.alg !== "HS256" || header.typ !== "JWT"
      || Object.keys(header).some(key => key !== "alg" && key !== "typ")) throw unauthorized();

    const expected = createHmac("sha256", secret).update(parts[0] + "." + parts[1]).digest();
    const supplied = Buffer.from(parts[2], "base64url");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw unauthorized();

    const nowSeconds = Math.floor(now() / 1000);
    const principalInput = validateClaims(claims, nowSeconds);
    for (const [id, expiry] of replayCache) if (expiry <= nowSeconds) replayCache.delete(id);
    if (replayCache.has(claims.jti) || replayCache.size >= MAX_REPLAY_ENTRIES) throw unauthorized();
    replayCache.set(claims.jti, claims.exp);

    return normalizePrincipal(principalInput);
  };
}
