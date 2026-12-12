import { timingSafeEqual } from "node:crypto";

function isLoopbackHost(host) {
  const value = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  return value === "localhost" || value === "::1" || value.startsWith("127.");
}

export function parseKernelTenantTokens(value) {
  if (!value) return {};
  let parsed;
  try { parsed = JSON.parse(value); }
  catch { throw new Error("AGENTRY_KERNEL_TENANT_TOKENS must be valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AGENTRY_KERNEL_TENANT_TOKENS must be a JSON object mapping tenant IDs to bearer tokens");
  }
  const entries = Object.entries(parsed);
  if (entries.some(([tenant, token]) => !tenant || tenant !== tenant.trim()
    || tenant.length > 256 || /[\u0000-\u001f\u007f]/.test(tenant)
    || typeof token !== "string" || token.length < 16 || token.length > 4096
    || /[\u0000-\u001f\u007f]/.test(token))) {
    throw new Error("AGENTRY_KERNEL_TENANT_TOKENS contains an invalid tenant or bearer token");
  }
  return Object.fromEntries(entries);
}

export function resolveKernelTenant(authorization, { authToken, tenantTokens = {}, defaultTenantId = "default" } = {}) {
  for (const [tenantId, token] of Object.entries(tenantTokens)) {
    if (isAuthorizedKernelRequest(authorization, token)) return tenantId;
  }
  if (authToken && isAuthorizedKernelRequest(authorization, authToken)) return defaultTenantId;
  if (!authToken && Object.keys(tenantTokens).length === 0) return "local";
  return null;
}

export function assertKernelBindPolicy(host, authToken) {
  if (!isLoopbackHost(host) && !String(authToken || "")) {
    throw new Error("Remote kernel binding requires AGENTRY_KERNEL_AUTH_TOKEN or AGENTRY_KERNEL_TENANT_TOKENS; use loopback or configure authentication");
  }
  if (String(authToken || "")) {
    throw new Error("Authenticated kernel execution is disabled until an OS/container sandbox provider is integrated; use trusted loopback mode without a bearer token");
  }
}

export function isAuthorizedKernelRequest(authorization, expectedToken) {
  if (!expectedToken) return true;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(String(expectedToken));
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
