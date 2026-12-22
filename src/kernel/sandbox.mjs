// Linux namespace sandbox for all untrusted kernel workloads.
// Fail closed: never fall back to host child_process execution.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, realpathSync, statSync, lstatSync, mkdirSync, openSync, closeSync, fstatSync, fchmodSync, constants } from "node:fs";
import { isAbsolute, relative, sep, dirname, basename } from "node:path";
import { buildSessionChildEnv } from "./child_env.mjs";
import { sessionTempRootPath } from "./sessions.mjs";

const SYSTEM_DIRS = ["/usr", "/usr/local", "/bin", "/lib", "/lib64"];
const SYSTEM_FILES = ["/etc/passwd", "/etc/group", "/etc/nsswitch.conf", "/etc/localtime"];
const SYSTEM_OPTIONAL_DIRS = ["/etc/ssl/certs", "/etc/ca-certificates"];
const READY = new Set();

function sandboxError(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

export function sandboxFailureDetails(result = {}) {
  const stderr = String(result.stderr || "").trim().slice(0, 1000);
  const stdout = String(result.stdout || "").trim().slice(0, 500);
  return {
    status: Number.isInteger(result.status) ? result.status : null,
    signal: result.signal || null,
    stderr: stderr || null,
    stdout: stdout || null,
    spawn_error_code: result.error?.code || null,
  };
}

function runtimePath() {
  const configured = process.env.AGENTRY_BWRAP_PATH;
  if (configured) {
    if (!isAbsolute(configured)) {
      throw sandboxError("CONFIG_INVALID", "AGENTRY_BWRAP_PATH must be an absolute executable path");
    }
    let configuredStat;
    try { configuredStat = lstatSync(configured); }
    catch (cause) { throw sandboxError("CONFIG_INVALID", "AGENTRY_BWRAP_PATH is unavailable", cause); }
    if (configuredStat.isSymbolicLink() || !configuredStat.isFile()) {
      throw sandboxError("CONFIG_INVALID", "AGENTRY_BWRAP_PATH must be a regular non-symlink executable");
    }
    return realpathSync(configured);
  }
  for (const candidate of ["/usr/bin/bwrap", "/bin/bwrap"]) {
    if (existsSync(candidate)) return candidate;
  }
  throw sandboxError("SANDBOX_UNAVAILABLE", "bubblewrap is not installed; refusing to run code outside a sandbox");
}

function checkedRoot(root) {
  if (typeof root !== "string" || !isAbsolute(root)) {
    throw sandboxError("CONFIG_INVALID", "sandbox session root must be an absolute path");
  }
  let resolved;
  try {
    if (lstatSync(root).isSymbolicLink()) throw sandboxError("SANDBOX_ROOT_INVALID", "sandbox session root cannot be a symbolic link");
    resolved = realpathSync(root);
  }
  catch (cause) { throw sandboxError("SANDBOX_ROOT_INVALID", "sandbox session root is unavailable", cause); }
  if (!statSync(resolved).isDirectory()) throw sandboxError("SANDBOX_ROOT_INVALID", "sandbox session root is not a directory");
  return resolved;
}

function sessionTmpPath(root) {
  const tmpPath = sessionTempRootPath(root);
  try { mkdirSync(tmpPath, { mode: 0o700 }); }
  catch (error) { if (error?.code !== "EEXIST") throw error; }
  let fd;
  try {
    if (!Number.isInteger(constants.O_DIRECTORY) || !Number.isInteger(constants.O_NOFOLLOW)) {
      throw sandboxError("STORAGE_NOFOLLOW_UNAVAILABLE", "safe session temporary directory checks are unavailable");
    }
    const before = lstatSync(tmpPath);
    if (before.isSymbolicLink() || !before.isDirectory()) {
      throw sandboxError("SANDBOX_ROOT_INVALID", "session temporary path must be a real directory");
    }
    fd = openSync(tmpPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    if (!fstatSync(fd).isDirectory()) throw sandboxError("SANDBOX_ROOT_INVALID", "session temporary path is not a directory");
    fchmodSync(fd, 0o700);
    const real = realpathSync(tmpPath);
    if (real !== tmpPath || dirname(real) !== dirname(root) || basename(real) !== ".agentry-tmp-" + basename(root)) {
      throw sandboxError("SANDBOX_ROOT_INVALID", "session temporary path escaped its private parent directory");
    }
    return real;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function mapPath(value, root) {
  if (typeof value !== "string" || !isAbsolute(value)) return value;
  const rel = relative(root, value);
  if (rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel))) {
    return rel ? "/workspace/" + rel.split(sep).join("/") : "/workspace";
  }
  return value;
}

export function getSandboxTempRoot(sessionRoot) {
  return sessionTmpPath(checkedRoot(sessionRoot));
}

export function buildSandboxInvocation({ cmd, args = [], cwd, env = {}, sessionRoot, preserveFds = 0 }) {
  if (typeof cmd !== "string" || !cmd || !Array.isArray(args) || args.some(v => typeof v !== "string")
      || !Number.isInteger(preserveFds) || preserveFds < 0 || preserveFds > 64) {
    throw sandboxError("VALIDATION_FAILED", "sandbox command, arguments, or preserved descriptor count are invalid");
  }
  const root = checkedRoot(sessionRoot);
  const workdir = cwd ? realpathSync(cwd) : root;
  const relCwd = relative(root, workdir);
  if (relCwd === ".." || relCwd.startsWith(".." + sep) || isAbsolute(relCwd)) {
    throw sandboxError("SANDBOX_PATH_DENIED", "working directory must remain inside the session workspace");
  }

  const bwrap = runtimePath();
  const argv = [
    "--die-with-parent", "--new-session", "--unshare-all", "--cap-drop", "ALL",
    "--dir", "/etc",
  ];
  if (Number.isInteger(preserveFds) && preserveFds > 0) argv.push("--preserve-fds", String(preserveFds));
  for (const dir of SYSTEM_DIRS) {
    if (existsSync(dir)) argv.push("--ro-bind", dir, dir);
  }
  for (const file of SYSTEM_FILES) {
    if (existsSync(file)) argv.push("--ro-bind", file, file);
  }
  for (const dir of SYSTEM_OPTIONAL_DIRS) {
    if (existsSync(dir)) argv.push("--ro-bind", dir, dir);
  }
  const tmpPath = sessionTmpPath(root);
  argv.push("--proc", "/proc", "--dev", "/dev", "--dir", "/tmp", "--bind", tmpPath, "/tmp");
  argv.push("--dir", "/workspace", "--bind", root, "/workspace", "--chdir", relCwd ? "/workspace/" + relCwd.split(sep).join("/") : "/workspace");

  const safeEnv = buildSessionChildEnv({ hostEnv: {}, explicitEnv: env, sessionRoot: root });
  safeEnv.PATH = "/workspace/node_modules/.bin:/workspace/.venv/bin:/workspace/.cargo/bin:/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin";
  safeEnv.HOME = "/workspace";
  safeEnv.USERPROFILE = "/workspace";
  safeEnv.TMPDIR = "/tmp";
  safeEnv.TMP = "/tmp";
  safeEnv.TEMP = "/tmp";
  safeEnv.NODE_OPTIONS = undefined;
  safeEnv.NODE_PATH = undefined;
  safeEnv.PYTHONPATH = undefined;
  for (const [key, value] of Object.entries(safeEnv)) {
    if (value === undefined) continue;
    safeEnv[key] = mapPath(String(value), root);
  }
  const limits = "set -eu; umask 077; ulimit -c 0; ulimit -t 300; ulimit -v 2097152; ulimit -u 128; ulimit -n 256; ulimit -f 102400; exec \"$@\"";
  argv.push("--", "/bin/sh", "-c", limits, "agentry-sandbox", mapPath(cmd, root), ...args.map(value => mapPath(value, root)));
  return { command: bwrap, args: argv, sessionRoot: root, env: safeEnv };
}

export function ensureSandboxReady(sessionRoot) {
  const root = checkedRoot(sessionRoot);
  if (READY.has(root)) return { ok: true, runtime: "bubblewrap", network: "disabled", workspace: "read-write", system: "read-only" };
  const invocation = buildSandboxInvocation({ cmd: "/usr/bin/true", args: [], cwd: root, env: {}, sessionRoot: root });
  const version = spawnSync(invocation.command, ["--version"], { encoding: "utf8", timeout: 3000 });
  if (version.error || version.status !== 0) {
    const details = sandboxFailureDetails(version);
    const error = sandboxError("SANDBOX_UNAVAILABLE", "bubblewrap runtime could not be started", version.error || undefined);
    error.details = details;
    throw error;
  }
  const probe = spawnSync(invocation.command, invocation.args, { encoding: "utf8", timeout: 5000, maxBuffer: 64 * 1024 });
  if (probe.error || probe.status !== 0) {
    const details = sandboxFailureDetails(probe);
    const error = sandboxError(
      "SANDBOX_UNAVAILABLE",
      "bubblewrap namespace preflight failed; host execution remains disabled"
        + (details.stderr ? ": " + details.stderr : "")
        + (details.spawn_error_code ? " (" + details.spawn_error_code + ")" : ""),
      probe.error || undefined
    );
    error.details = details;
    throw error;
  }
  READY.add(root);
  return { ok: true, runtime: "bubblewrap", network: "disabled", workspace: "read-write", system: "read-only" };
}

export function spawnSandboxed(cmd, args, options = {}) {
  ensureSandboxReady(options.sessionRoot);
  const invocation = buildSandboxInvocation({ cmd, args, cwd: options.cwd, env: options.env, sessionRoot: options.sessionRoot, preserveFds: options.preserveFds || 0 });
  const { sessionRoot, env, preserveFds, ...spawnOptions } = options;
  return spawn(invocation.command, invocation.args, { ...spawnOptions, cwd: undefined, env: invocation.env });
}

export function spawnSyncSandboxed(cmd, args, options = {}) {
  ensureSandboxReady(options.sessionRoot);
  const invocation = buildSandboxInvocation({ cmd, args, cwd: options.cwd, env: options.env, sessionRoot: options.sessionRoot, preserveFds: options.preserveFds || 0 });
  const { sessionRoot, env, preserveFds, ...spawnOptions } = options;
  return spawnSync(invocation.command, invocation.args, { ...spawnOptions, cwd: undefined, env: invocation.env });
}
