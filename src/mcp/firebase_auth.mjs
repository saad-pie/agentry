import { X509Certificate, verify as verifySignature } from "node:crypto";

const CERT_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const LOOKUP_URL = "https://identitytoolkit.googleapis.com/v1/accounts:lookup";
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_TOKEN_LIFETIME_SECONDS = 60 * 60 + 5 * 60;
const ALLOWED_ROLES = new Set(["owner", "admin", "member", "service"]);

function unauthorized() {
  const error = new Error("invalid Firebase bearer credential");
  error.code = "UNAUTHORIZED";
  return error;
}

function decodeSegment(segment) {
  try {
    const value = Buffer.from(segment, "base64url").toString("utf8");
    return JSON.parse(value);
  } catch {
    throw unauthorized();
  }
}

function safeIdentityString(value, max = 256) {
  return typeof value === "string" && value.length > 0 && value.length <= max
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function cacheMaxAge(headers) {
  const value = headers?.get?.("cache-control") || "";
  const match = value.match(/(?:^|,)\s*max-age=(\d+)/i);
  return match ? Math.min(Number(match[1]), 6 * 60 * 60) * 1000 : 60 * 60 * 1000;
}

export function readFirebaseAuthConfig(env = process.env) {
  const projectId = typeof env?.AGENTRY_FIREBASE_PROJECT_ID === "string"
    ? env.AGENTRY_FIREBASE_PROJECT_ID.trim()
    : "";
  const apiKey = typeof env?.AGENTRY_FIREBASE_API_KEY === "string"
    ? env.AGENTRY_FIREBASE_API_KEY.trim()
    : "";
  if (!projectId && !apiKey) return null;
  if (!safeIdentityString(projectId, 128) || !safeIdentityString(apiKey, 512)) {
    const error = new Error("Firebase auth requires both AGENTRY_FIREBASE_PROJECT_ID and AGENTRY_FIREBASE_API_KEY");
    error.code = "FIREBASE_CONFIG_INCOMPLETE";
    throw error;
  }
  return { projectId, apiKey, checkRevoked: true };
}

export function createFirebaseAuthenticator({
  projectId,
  apiKey,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  keyResolver,
  checkRevoked = true,
} = {}) {
  if (!safeIdentityString(projectId, 128)) throw new TypeError("Firebase projectId is required");
  if (checkRevoked && !safeIdentityString(apiKey, 512)) {
    throw new TypeError("Firebase API key is required when revoked-token checks are enabled");
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetch implementation is required");

  let cachedKeys = null;
  let keysExpireAt = 0;

  async function resolveKey(kid) {
    if (keyResolver) {
      const key = await keyResolver(kid);
      if (!key) throw unauthorized();
      return key;
    }
    if (!cachedKeys || now() >= keysExpireAt) {
      const response = await fetchImpl(CERT_URL, { method: "GET", redirect: "error" });
      if (!response.ok) throw new Error("Firebase signing-key service unavailable");
      const keys = await response.json();
      if (!keys || typeof keys !== "object" || Array.isArray(keys)) {
        throw new Error("Firebase signing-key response invalid");
      }
      cachedKeys = keys;
      keysExpireAt = now() + cacheMaxAge(response.headers);
    }
    const pem = cachedKeys[kid];
    if (typeof pem !== "string" || !pem.includes("BEGIN CERTIFICATE")) throw unauthorized();
    try { return new X509Certificate(pem).publicKey; }
    catch { throw unauthorized(); }
  }

  async function checkTokenRevocation(token, uid, authTime) {
    const response = await fetchImpl(`${LOOKUP_URL}?key=${encodeURIComponent(apiKey)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idToken: token }),
      redirect: "error",
    });
    if (!response.ok) throw unauthorized();
    const result = await response.json();
    const users = result?.users;
    if (!Array.isArray(users) || users.length !== 1) throw unauthorized();
    const user = users[0];
    if (user?.localId !== uid || user?.disabled === true) throw unauthorized();
    if (!user || typeof user !== "object" || Array.isArray(user)) throw unauthorized();
    const rawValidSince = user.validSince;
    if (rawValidSince !== undefined) {
      const validSinceText = typeof rawValidSince === "string" ? rawValidSince
        : typeof rawValidSince === "number" && Number.isSafeInteger(rawValidSince) ? String(rawValidSince)
          : "";
      if (!/^\d+$/.test(validSinceText)) throw unauthorized();
      const validSince = Number(validSinceText);
      if (!Number.isSafeInteger(validSince) || validSince < 0) throw unauthorized();
      if (validSince > 0 && authTime < validSince) throw unauthorized();
    }
  }

  return async function authenticateFirebaseRequest(req) {
    const authorization = req?.headers?.authorization;
    if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) throw unauthorized();
    const token = authorization.slice(7);
    if (!token || token.length > 16 * 1024 || /\s/.test(token)) throw unauthorized();

    const parts = token.split(".");
    if (parts.length !== 3 || parts.some(part => !part)) throw unauthorized();
    const header = decodeSegment(parts[0]);
    const claims = decodeSegment(parts[1]);
    if (header?.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) throw unauthorized();

    const currentSeconds = Math.floor(now() / 1000);
    const exp = claims?.exp;
    const iat = claims?.iat;
    const authTime = claims?.auth_time;
    const notBefore = claims?.nbf;
    if (claims?.iss !== `https://securetoken.google.com/${projectId}`
      || claims?.aud !== projectId
      || !safeIdentityString(claims?.sub, 128)
      || typeof exp !== "number" || !Number.isSafeInteger(exp)
      || typeof iat !== "number" || !Number.isSafeInteger(iat)
      || typeof authTime !== "number" || !Number.isSafeInteger(authTime) || authTime <= 0
      || (notBefore !== undefined && (typeof notBefore !== "number" || !Number.isSafeInteger(notBefore) || notBefore > currentSeconds))
      || exp <= currentSeconds
      || iat > currentSeconds + CLOCK_SKEW_MS / 1000
      || authTime > currentSeconds + CLOCK_SKEW_MS / 1000
      || exp - iat > MAX_TOKEN_LIFETIME_SECONDS
      || authTime > iat) {
      throw unauthorized();
    }

    const key = await resolveKey(header.kid);
    let valid = false;
    try {
      valid = verifySignature(
        "RSA-SHA256",
        Buffer.from(parts[0] + "." + parts[1]),
        key,
        Buffer.from(parts[2], "base64url"),
      );
    } catch {
      throw unauthorized();
    }
    if (!valid) throw unauthorized();

    if (checkRevoked) await checkTokenRevocation(token, claims.sub, authTime);

    const firebaseTenant = claims.firebase && typeof claims.firebase === "object"
      ? claims.firebase.tenant
      : undefined;
    const tenantId = claims.tenant_id ?? firebaseTenant ?? `firebase:${projectId}`;
    if (!safeIdentityString(tenantId, 256)) throw unauthorized();

    const customRoles = Array.isArray(claims.roles) ? claims.roles : [];
    const roles = [...new Set(customRoles.filter(role => ALLOWED_ROLES.has(role)))];
    if (roles.length === 0) roles.push("member");

    const allowedServices = claims.allowed_services === undefined ? [] : claims.allowed_services;
    if (!Array.isArray(allowedServices) || allowedServices.length > 64
      || allowedServices.some(service => !safeIdentityString(service, 128) || service.trim() !== service)) {
      throw unauthorized();
    }

    return {
      tenant_id: tenantId,
      user_id: claims.sub,
      roles,
      allowed_services: [...new Set(allowedServices)],
    };
  };
}
