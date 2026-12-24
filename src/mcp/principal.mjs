import { randomBytes } from "node:crypto";

const MAX_ALLOWED_SERVICES = 64;
const MAX_SERVICE_ID_LENGTH = 128;

export function normalizePrincipal(value) {
  if (!value || typeof value !== "object") {
    throw new TypeError("authenticated principal is required");
  }
  const tenantId = typeof value.tenant_id === "string" ? value.tenant_id.trim() : "";
  const userId = typeof value.user_id === "string" ? value.user_id.trim() : "";
  if (!tenantId || tenantId.length > 256 || /[\\u0000-\\u001f\\u007f]/.test(tenantId)) {
    throw new TypeError("principal.tenant_id must be a non-empty safe string");
  }
  if (!userId || userId.length > 256 || /[\\u0000-\\u001f\\u007f]/.test(userId)) {
    throw new TypeError("principal.user_id must be a non-empty safe string");
  }
  const roles = Array.isArray(value.roles)
    ? [...new Set(value.roles.filter(role => typeof role === "string").map(role => role.slice(0, 64)))]
    : [];
  const rawServices = value.allowed_services === undefined ? [] : value.allowed_services;
  if (!Array.isArray(rawServices) || rawServices.length > MAX_ALLOWED_SERVICES
    || rawServices.some(service => typeof service !== "string"
      || !service.trim()
      || service.trim().length > MAX_SERVICE_ID_LENGTH
      || /[\\u0000-\\u001f\\u007f]/.test(service))) {
    throw new TypeError("principal.allowed_services must be an array of at most 64 safe service IDs");
  }
  const allowedServices = [...new Set(rawServices.map(service => service.trim()))];

  return Object.freeze({
    tenant_id: tenantId,
    user_id: userId,
    roles: Object.freeze(roles),
    allowed_services: Object.freeze(allowedServices),
    request_id: typeof value.request_id === "string" && value.request_id
      ? value.request_id.slice(0, 128)
      : randomBytes(12).toString("hex"),
  });
}
