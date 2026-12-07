import { join } from "node:path";

// Build a child-process environment without inheriting the host's secrets.
// Callers may add explicitly scoped session/task variables; dangerous runtime
// injection variables are filtered even when supplied explicitly.
const HOST_ENV_ALLOWLIST = new Set([
  "PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "TZ",
  "SYSTEMROOT", "WINDIR", "PATHEXT",
]);

const BLOCKED_ENV = new Set([
  "LD_PRELOAD", "LD_LIBRARY_PATH", "NODE_OPTIONS", "NODE_PATH",
  "PYTHONSTARTUP", "PYTHONPATH", "BASH_ENV", "ENV", "PERL5OPT", "RUBYOPT",
]);

function copyStringEntries(target, source, allow = null) {
  if (!source || typeof source !== "object" || Array.isArray(source)) return;
  for (const [key, value] of Object.entries(source)) {
    if (typeof key !== "string" || !key || BLOCKED_ENV.has(key.toUpperCase())) continue;
    if (allow && !allow.has(key.toUpperCase())) continue;
    if (value === undefined || value === null) continue;
    target[key] = String(value);
  }
}

/**
 * Host variables are allowlisted. Session and per-invocation variables are
 * explicit grants and are layered over that safe base, except for injection
 * variables which remain blocked.
 */
export function buildChildEnv({ hostEnv = process.env, sessionEnv = {}, explicitEnv = {} } = {}) {
  const env = {};
  copyStringEntries(env, hostEnv, HOST_ENV_ALLOWLIST);
  copyStringEntries(env, sessionEnv);
  copyStringEntries(env, explicitEnv);
  return env;
}


export function buildSessionChildEnv({ hostEnv = process.env, sessionEnv = {}, explicitEnv = {}, sessionRoot } = {}) {
  const env = buildChildEnv({ hostEnv, sessionEnv, explicitEnv });
  if (typeof sessionRoot === "string" && sessionRoot) {
    const tempRoot = join(sessionRoot, ".tmp");
    env.HOME = sessionRoot;
    env.USERPROFILE = sessionRoot;
    env.TMPDIR = tempRoot;
    env.TMP = tempRoot;
    env.TEMP = tempRoot;
  }
  return env;
}
