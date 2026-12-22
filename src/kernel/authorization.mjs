export function canPrincipalUseKernel(principal) {
  if (!principal || !Array.isArray(principal.roles)) return false;
  if (principal.roles.some(role => ["owner", "admin", "service"].includes(role))) return true;
  return principal.roles.includes("member")
    && typeof principal.tenant_id === "string" && principal.tenant_id.length > 0
    && typeof principal.user_id === "string" && principal.user_id.length > 0
    && typeof principal.capability_id === "string"
    && Array.isArray(principal.allowed_services)
    && principal.allowed_services.includes(principal.capability_id);
}
