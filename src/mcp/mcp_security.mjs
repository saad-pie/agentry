import { timingSafeEqual } from "node:crypto";

export function isLoopbackHost(host) {
  const value = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  return value === "localhost" || value === "::1" || value.startsWith("127.");
}

export function assertMcpBindPolicy(host, authToken) {
  if (!isLoopbackHost(host) && !String(authToken || "")) {
    throw new Error("Remote MCP binding requires AGENTRY_MCP_AUTH_TOKEN; use loopback or configure authentication");
  }
}

export function isAuthorizedMcpRequest(authorization, expectedToken) {
  if (!expectedToken) return true;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(String(expectedToken));
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function isAllowedMcpOrigin(origin, allowedOrigins = []) {
  return typeof origin === "string" && allowedOrigins.includes(origin);
}
