import { createHmac, timingSafeEqual, randomBytes } from "node:crypto";

const ISSUER = "agentry-dsh-mcp";
const AUDIENCE = "agentry-mcp";
const MAX_TTL_SECONDS = 30;
const ROLES = new Set(["owner", "admin", "member", "service"]);
const CLAIMS = new Set(["v", "iss", "aud", "sub", "tenant_id", "roles", "allowed_services", "capability_id", "iat", "exp", "jti"]);

function unauthorized() {
  const error = new Error("invalid DSH MCP identity assertion");
  error.code = "UNAUTHORIZED";
  return error;
}
function parseSecret(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error("CONFIG_INVALID: AGENTRY_AUTH_BRIDGE_KEY must be base64 for exactly 32 bytes");
  const secret = Buffer.from(value, "base64");
  if (secret.length !== 32 || secret.toString("base64") !== value) throw new Error("CONFIG_INVALID: AGENTRY_AUTH_BRIDGE_KEY must be base64 for exactly 32 bytes");
  return secret;
}
function decode(segment) {
  if (typeof segment !== "string" || !/^[A-Za-z0-9_-]+$/.test(segment) || segment.length % 4 === 1) throw unauthorized();
  const bytes = Buffer.from(segment, "base64url");
  if (bytes.toString("base64url") !== segment) throw unauthorized();
  try { return JSON.parse(bytes.toString("utf8")); } catch { throw unauthorized(); }
}
function safe(value, max = 256) {
  return typeof value === "string" && value.length > 0 && value.length <= max
    && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

export function signDshMcpToken(principal, secretText, nowMs = Date.now()) {
  const secret = parseSecret(secretText);
  if (!principal || typeof principal !== "object"
    || !safe(principal.tenant_id) || !safe(principal.user_id)
    || !Array.isArray(principal.roles) || principal.roles.length > ROLES.size
    || principal.roles.some(role => !ROLES.has(role))
    || !Array.isArray(principal.allowed_services || [])
    || (principal.allowed_services || []).length > 64
    || (principal.allowed_services || []).some(id => !safe(id, 128) || id === "*")
    || (principal.capability_id !== undefined && !safe(principal.capability_id, 128))
    || !Number.isSafeInteger(nowMs)) {
    throw new Error("VALIDATION_FAILED: invalid trusted kernel principal");
  }
  const issuedAt = Math.floor(nowMs / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const claims = {
    v: 1, iss: ISSUER, aud: AUDIENCE,
    sub: principal.user_id, tenant_id: principal.tenant_id,
    roles: [...new Set(principal.roles)],
    allowed_services: [...new Set(principal.allowed_services || [])],
    ...(principal.capability_id ? { capability_id: principal.capability_id } : {}),
    iat: issuedAt, exp: issuedAt + 20,
    jti: randomBytes(24).toString("base64url"),
  };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const unsigned = header + "." + body;
  return unsigned + "." + createHmac("sha256", secret).update(unsigned).digest("base64url");
}

export function createDshMcpAuthenticator(secretText, { now = () => Date.now(), replayCache = new Map() } = {}) {
  const secret = parseSecret(secretText);
  if (typeof now !== "function" || !(replayCache instanceof Map)) throw new TypeError("invalid DSH MCP authenticator options");
  return async function authenticateDshMcpRequest(req) {
    const authorization = req?.headers?.authorization;
    if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) throw unauthorized();
    const token = authorization.slice(7);
    if (!token || token.length > 4096 || /\s/.test(token)) throw unauthorized();
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some(part => !part)) throw unauthorized();
    const header = decode(parts[0]);
    const claims = decode(parts[1]);
    if (!header || typeof header !== "object" || Array.isArray(header)
      || header.alg !== "HS256" || header.typ !== "JWT"
      || Object.keys(header).some(key => key !== "alg" && key !== "typ")) throw unauthorized();
    const expected = createHmac("sha256", secret).update(parts[0] + "." + parts[1]).digest();
    let supplied;
    try { supplied = Buffer.from(parts[2], "base64url"); } catch { throw unauthorized(); }
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw unauthorized();
    const nowSeconds = Math.floor(now() / 1000);
    if (!claims || typeof claims !== "object" || Array.isArray(claims)
      || Object.keys(claims).some(key => !CLAIMS.has(key))
      || claims.v !== 1 || claims.iss !== ISSUER || claims.aud !== AUDIENCE
      || !safe(claims.sub) || !safe(claims.tenant_id)
      || !Number.isSafeInteger(claims.iat) || claims.iat > nowSeconds + 5
      || !Number.isSafeInteger(claims.exp) || claims.exp <= nowSeconds
      || claims.exp - claims.iat < 1 || claims.exp - claims.iat > MAX_TTL_SECONDS
      || typeof claims.jti !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(claims.jti)
      || !Array.isArray(claims.roles) || claims.roles.length > ROLES.size
      || claims.roles.some(role => typeof role !== "string" || !ROLES.has(role))
      || !Array.isArray(claims.allowed_services) || claims.allowed_services.length > 64
      || claims.allowed_services.some(id => !safe(id, 128) || id === "*")
      || (claims.capability_id !== undefined && !safe(claims.capability_id, 128))) throw unauthorized();
    for (const [id, expiry] of replayCache) if (expiry <= nowSeconds) replayCache.delete(id);
    if (replayCache.has(claims.jti) || replayCache.size >= 100000) throw unauthorized();
    replayCache.set(claims.jti, claims.exp);
    return Object.freeze({
      tenant_id: claims.tenant_id,
      user_id: claims.sub,
      roles: Object.freeze([...new Set(claims.roles)]),
      allowed_services: Object.freeze([...new Set(claims.allowed_services)]),
      ...(claims.capability_id ? { capability_id: claims.capability_id } : {}),
      request_id: claims.jti,
    });
  };
}
