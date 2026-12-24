// Central role and service policy for MCP and the capability invocation boundary.
// Roles and service grants are supplied only by a trusted identity resolver.
import { errors } from "../errors.mjs";
const READ_TOOLS = new Set(["reason", "check", "search", "status", "trace"]);

function roleSet(principal) {
  return new Set(Array.isArray(principal?.roles) ? principal.roles : []);
}

function forbidden(message) {
  return errors.forbidden("mcp", message);
}

export function canUseTool(principal, toolName) {
  const roles = roleSet(principal);
  if (roles.has("owner") || roles.has("admin")) return true;
  if (roles.has("service")) return toolName === "invoke";
  if (roles.has("member")) return READ_TOOLS.has(toolName) || toolName === "invoke";
  return false;
}

export function assertToolPermission(principal, toolName) {
  if (!canUseTool(principal, toolName)) {
    throw forbidden("forbidden: role is not permitted to use MCP tool " + toolName);
  }
}

const SAFE_AGENTRY_CAPABILITIES = new Set([
  "agentry.check", "agentry.search", "agentry.discover",
  "agentry.reason", "agentry.reason.deep", "agentry.trace",
  "agentry.capability_gap",
]);

/**
 * External capability IDs require exact signed service grants.
 * Internal lifecycle mutations remain owner/admin-only until per-user build
 * artifacts and the sandboxed trial path are independently verified.
 */
export function assertCapabilityPermission(capabilityId, context = {}) {
  const principal = context.principal;
  if (!principal) return;

  const roles = roleSet(principal);
  if (roles.has("owner") || roles.has("admin")) return;
  if (!roles.has("member") && !roles.has("service")) {
    throw forbidden("forbidden: principal has no recognized execution role");
  }
  if (SAFE_AGENTRY_CAPABILITIES.has(capabilityId)) return;
  if (typeof capabilityId !== "string" || capabilityId.startsWith("agentry.")) {
    throw forbidden("forbidden: internal Agentry capability requires owner or admin role");
  }
  const grants = Array.isArray(principal.allowed_services) ? principal.allowed_services : [];
  if (grants.includes(capabilityId)) return;
  throw forbidden("forbidden: principal is not granted access to service " + capabilityId);
}
