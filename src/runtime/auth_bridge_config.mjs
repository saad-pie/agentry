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
  return {
    allowedOrigins: parseOrigins(env.AUTH_BRIDGE_ALLOWED_ORIGINS),
    provisioningEnabled: false,
  };
}

export function isAllowedAuthOrigin(origin, allowedOrigins = []) {
  return typeof origin === "string" && allowedOrigins.includes(origin);
}
