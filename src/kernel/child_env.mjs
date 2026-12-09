import { join } from "node:path";
import { collectSecretValues, redactSensitiveText } from "../util/redact.mjs";
export { collectSecretValues, redactSensitiveText } from "../util/redact.mjs";

// Build a child-process environment without inheriting the host's secrets.
// Callers may add explicitly scoped session/task variables; dangerous runtime
// injection variables are filtered even when supplied explicitly.
const HOST_ENV_ALLOWLIST = new Set([
  "PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "TZ",
  "SYSTEMROOT", "WINDIR", "PATHEXT", "JAVA_HOME", "DOTNET_ROOT",
  "GOROOT", "MAVEN_HOME", "GRADLE_HOME",
]);

const BLOCKED_ENV = new Set([
  "LD_PRELOAD", "LD_LIBRARY_PATH", "NODE_OPTIONS", "NODE_PATH",
  "PYTHONSTARTUP", "PYTHONPATH", "PYTHONHOME", "BASH_ENV", "ENV", "SHELLOPTS", "BASHOPTS",
  "PERL5OPT", "RUBYOPT", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS",
  "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH", "DYLD_FRAMEWORK_PATH", "NPM_CONFIG_PREFIX",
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
    env.NPM_CONFIG_CACHE = join(sessionRoot, ".cache", "npm");
    env.PIP_CACHE_DIR = join(sessionRoot, ".cache", "pip");
    env.CARGO_HOME = join(sessionRoot, ".cargo");
    env.RUSTUP_HOME = join(sessionRoot, ".rustup");
    env.GOPATH = join(sessionRoot, ".go");
    env.GOCACHE = join(sessionRoot, ".cache", "go-build");
    env.GOMODCACHE = join(sessionRoot, ".cache", "go-mod");
    env.GRADLE_USER_HOME = join(sessionRoot, ".gradle");
    env.DOTNET_CLI_HOME = join(sessionRoot, ".dotnet");
    env.NUGET_PACKAGES = join(sessionRoot, ".nuget", "packages");
  }
  return env;
}

