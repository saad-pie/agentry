const DEFAULT_ALLOWED_ORIGINS = [];

function parseOrigins(value) {
  if (!value) return DEFAULT_ALLOWED_ORIGINS;
  const origins = String(value).split(",").map(value => value.trim()).filter(Boolean);
  const normalized = [];
  for (const origin of origins) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error("AUTH_BRIDGE_ALLOWED_ORIGINS must contain valid origins");
    }
    if (parsed.origin !== origin || !["http:", "https:"].includes(parsed.protocol)) {
      throw new Error("AUTH_BRIDGE_ALLOWED_ORIGINS entries must be exact HTTP(S) origins without paths");
    }
    normalized.push(parsed.origin);
  }
  return [...new Set(normalized)];
}

export function loadAuthBridgeConfig(env = process.env) {
  const dshAdminToken = String(env.DSH_ADMIN_TOKEN || "").trim();
  if (!dshAdminToken) {
    throw new Error("DSH_ADMIN_TOKEN is required; auth bridge refuses to start without an injected admin credential");
  }
  return {
    dshAdminToken,
    allowedOrigins: parseOrigins(env.AUTH_BRIDGE_ALLOWED_ORIGINS),
  };
}

export function isAllowedAuthOrigin(origin, allowedOrigins = []) {
  return typeof origin === "string" && allowedOrigins.includes(origin);
}
