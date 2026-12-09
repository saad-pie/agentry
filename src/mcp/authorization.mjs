// Central role policy for MCP and the capability invocation boundary.
// Roles are supplied only by the trusted authenticateRequest resolver.
const READ_TOOLS = new Set(["reason", "check", "search", "status", "trace"]);
const PRIVILEGED_CAPABILITIES = new Set([
  "agentry.build", "agentry.build_from_candidate", "agentry.build_from_plan",
  "agentry.adopt", "agentry.promote", "agentry.retire", "agentry.trial",
  "agentry.synthesize", "agentry.synthesize_via_dsh", "agentry.ensure",
  "agentry.discover", "agentry.mature", "agentry.proposal",
  "agentry.checkpoint", "agentry.os", "agentry.approval_http",
]);
function roleSet(principal) { return new Set(Array.isArray(principal?.roles) ? principal.roles : []); }
const SAFE_AGENTRY_CAPABILITIES = new Set(["agentry.check", "agentry.search", "agentry.discover", "agentry.reason", "agentry.reason.deep", "agentry.trace", "agentry.capability_gap"]);
export function canUseTool(principal, toolName) {
  const roles = roleSet(principal);
  if (roles.has("owner") || roles.has("admin")) return true;
  if (roles.has("service")) return toolName === "invoke";
  if (roles.has("member")) return READ_TOOLS.has(toolName) || toolName === "invoke";
  return false;
}
export function assertToolPermission(principal, toolName) {
  if (!canUseTool(principal, toolName)) {
    const error = new Error("forbidden: role is not permitted to use MCP tool " + toolName);
    error.code = "FORBIDDEN";
    throw error;
  }
}
export function assertCapabilityPermission(capabilityId, context = {}) {
  if (!context.principal) return;
  const roles = roleSet(context.principal);
  if (roles.has("owner") || roles.has("admin")) return;
  if (SAFE_AGENTRY_CAPABILITIES.has(capabilityId)) return;
  if (!PRIVILEGED_CAPABILITIES.has(capabilityId) && !capabilityId.startsWith("agentry.")) return;
  const error = new Error("forbidden: internal Agentry capability requires owner or admin role");
  error.code = "FORBIDDEN";
  throw error;
}
