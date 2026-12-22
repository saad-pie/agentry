// agentry/src/kernel/languages/node.mjs
//
// Node.js runtime primitives. Runs JS files, installs npm packages,
// runs npx. Uses the same Node binary that runs the kernel.

import { spawnSyncSandboxed } from "../sandbox.mjs";
import { join } from "node:path";
import { buildSessionChildEnv } from "../child_env.mjs";
import { fsWrite, fsMkdir, fsStat } from "../fs.mjs";


const DEFAULT_TIMEOUT_MS = 60000;
const MAX_OUTPUT_BYTES = 1 * 1024 * 1024;

export function nodeRun(sessions, { session, code, file, args = [], cwd, env = {}, timeout_ms = DEFAULT_TIMEOUT_MS } = {}) {
  const s = sessions.get(session);
  if (!s) { const e = new Error(`unknown session: ${session}`); e.code = "NOT_FOUND"; throw e; }
  if (!code && !file) {
    const e = new Error("node.run requires either 'code' or 'file'");
    e.code = "INVALID_REQUEST";
    throw e;
  }

  let scriptPath;
  if (code) {
    const dir = sessions.resolvePath(session, ".agentry_scripts");
    fsMkdir(sessions, { session, path: dir });
    const fname = `script_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}.mjs`;
    scriptPath = join(dir, fname);
    fsWrite(sessions, { session, path: scriptPath, content: code });
  } else {
    scriptPath = sessions.resolvePath(session, file);
    const scriptStat = fsStat(sessions, { session, path: scriptPath });
    if (scriptStat.type !== "file") {
      const e = new Error(`script not found: ${file}`);
      e.code = "NOT_FOUND";
      throw e;
    }
  }

  const absCwd = cwd ? sessions.resolvePath(session, cwd) : sessions.resolvePath(session, ".");
  const mergedEnv = buildSessionChildEnv({ sessionEnv: s.env, explicitEnv: env, sessionRoot: s.root });

  const r = spawnSyncSandboxed(process.execPath, [scriptPath, ...args], {
    cwd: absCwd,
    env: mergedEnv,
    sessionRoot: s.root,
    timeout: timeout_ms,
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES * 4,
  });

  return {
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    exit_code: r.status,
    signal: r.signal,
    script_path: code ? scriptPath.replace(s.root + "/", "") : file,
    error: r.error ? r.error.message : null,
  };
}

export function nodeInstall(sessions, { session, packages = [], dev = false, timeout_ms = 180000 } = {}) {
  const s = sessions.get(session);
  if (!s) { const e = new Error(`unknown session: ${session}`); e.code = "NOT_FOUND"; throw e; }
  if (!Array.isArray(packages) || packages.length === 0) {
    const e = new Error("node.install requires non-empty 'packages' array");
    e.code = "INVALID_REQUEST";
    throw e;
  }
  for (const p of packages) {
    if (typeof p !== "string" || !/^[@a-zA-Z0-9_.\-\/]+$/.test(p)) {
      const e = new Error(`invalid package name: ${p}`);
      e.code = "INVALID_REQUEST";
      throw e;
    }
  }

  // Bootstrap package.json if it doesn't exist.
  const cwd = sessions.resolvePath(session, ".");
  const pkgPath = join(cwd, "package.json");
  let packageExists = true;
  try { fsStat(sessions, { session, path: pkgPath }); }
  catch (error) { if (error.code === "NOT_FOUND") packageExists = false; else throw error; }
  if (!packageExists) {
    fsWrite(sessions, { session, path: pkgPath, content: JSON.stringify({
      name: `agentry-session-${session}`,
      version: "1.0.0",
      type: "module",
      private: true,
    }, null, 2) });
  }

  const args = ["install", "--no-audit", "--no-fund"];
  if (dev) args.push("--save-dev");
  args.push(...packages);

  const r = spawnSyncSandboxed("npm", args, {
    cwd,
    env: buildSessionChildEnv({ sessionEnv: s.env, sessionRoot: s.root }),
    sessionRoot: s.root,
    timeout: timeout_ms,
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES * 4,
  });

  return {
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    exit_code: r.status,
    installed: packages,
    error: r.error ? r.error.message : null,
  };
}

export function nodeNpx(sessions, { session, pkg, args = [], cwd, timeout_ms = 120000 } = {}) {
  const s = sessions.get(session);
  if (!s) { const e = new Error(`unknown session: ${session}`); e.code = "NOT_FOUND"; throw e; }
  if (!pkg || typeof pkg !== "string") {
    const e = new Error("node.npx requires 'pkg'");
    e.code = "INVALID_REQUEST";
    throw e;
  }
  const absCwd = cwd ? sessions.resolvePath(session, cwd) : sessions.resolvePath(session, ".");
  const r = spawnSyncSandboxed("npx", ["-y", pkg, ...args], {
    cwd: absCwd,
    env: buildSessionChildEnv({ sessionEnv: s.env, sessionRoot: s.root }),
    sessionRoot: s.root,
    timeout: timeout_ms,
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES * 4,
  });
  return {
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    exit_code: r.status,
    pkg,
  };
}

export function nodeVersion(sessions, { session }) {
  const s = sessions.get(session);
  if (!s) { const e = new Error(`unknown session: ${session}`); e.code = "NOT_FOUND"; throw e; }
  return { version: process.version };
}
