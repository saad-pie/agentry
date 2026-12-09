const SECRET_ENV_KEY = /(?:TOKEN|API[_-]?KEY|SECRET|PASSWORD|CREDENTIAL|AUTH|PRIVATE[_-]?KEY)/i;

export function collectSecretValues(environment = {}) {
  return [...new Set(Object.entries(environment)
    .filter(([key, value]) => SECRET_ENV_KEY.test(key) && typeof value === "string" && value.length >= 4)
    .map(([, value]) => value))]
    .sort((a, b) => b.length - a.length);
}

export function redactSensitiveText(value, secretValues = []) {
  let text = String(value ?? "");
  for (const secret of secretValues) {
    if (typeof secret === "string" && secret.length >= 4) {
      text = text.split(secret).join("[REDACTED]");
    }
  }
  text = text.replace(/(\bBearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, "$1[REDACTED]");
  text = text.replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|credential)\s*[:=]\s*["']?)[^\s"' ,;]+/gi, "$1[REDACTED]");
  return text;
}
