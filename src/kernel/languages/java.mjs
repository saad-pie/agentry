// agentry/src/kernel/languages/java.mjs
import { buildSessionChildEnv } from "../child_env.mjs";
// Java 17+ — single .java file, javac + java.
import { runProcessTree } from "../run_process_tree.mjs";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";

const DEFAULT_TIMEOUT_MS = 180000;
const MAX_OUTPUT_BYTES = 1 * 1024 * 1024;

async function runSync(cmd, args, opts = {}) {
  const r = await runProcessTree(cmd, args, {
    cwd: opts.cwd, env: opts.env, timeout: opts.timeout || DEFAULT_TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT_BYTES * 4,
  });
  return { stdout: r.stdout || "", stderr: r.stderr || "", exit_code: typeof r.exit_code === "number" ? r.exit_code : -1, signal: r.signal, error: r.error, timed_out: r.timed_out, output_limited: r.output_limited };
}

export async function javaRun(sessions, { session, code, file, args = [], cwd, env = {}, timeout_ms = DEFAULT_TIMEOUT_MS, class_name } = {}) {
  const s = sessions.get(session);
  if (!s) { const e = new Error(`unknown session: ${session}`); e.code = "NOT_FOUND"; throw e; }
  if (!code && !file) { const e = new Error("java.run requires 'code' or 'file'"); e.code = "INVALID_REQUEST"; throw e; }

  let scriptPath;
  let mainClass = class_name || "Main";
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(mainClass)) {
    const e = new Error(`java.run: invalid class_name: ${mainClass}`);
    e.code = "INVALID_REQUEST";
    throw e;
  }
  if (code) {
    const dir = sessions.resolvePath(session, ".agentry_scripts");
    mkdirSync(dir, { recursive: true });
    const m = code.match(/public\s+class\s+([A-Za-z_][A-Za-z0-9_]*)/);
    if (m) mainClass = m[1];
    const fname = mainClass + ".java";
    scriptPath = join(dir, fname);
    writeFileSync(scriptPath, code);
  } else {
    scriptPath = sessions.resolvePath(session, file);
    if (!existsSync(scriptPath)) { const e = new Error(`script not found: ${file}`); e.code = "NOT_FOUND"; throw e; }
    const m = String(file).match(/([A-Za-z_][A-Za-z0-9_]*)\.java$/);
    if (m) mainClass = m[1];
  }

  const absCwd = cwd ? sessions.resolvePath(session, cwd) : sessions.resolvePath(session, ".");
  const mergedEnv = buildSessionChildEnv({
    hostEnv: process.env,
    sessionEnv: s.env,
    sessionRoot: s.root,
    explicitEnv: { ...env, ...(process.env.JAVA_HOME ? { JAVA_HOME: process.env.JAVA_HOME } : {}) },
  });

  const cmp = await runSync("javac", [scriptPath], { cwd: absCwd, env: mergedEnv, timeout: timeout_ms });
  if (cmp.exit_code !== 0) {
    return { stdout: cmp.stdout, stderr: cmp.stderr, exit_code: cmp.exit_code, script_path: code ? scriptPath.replace(s.root + "/", "") : file, lang: "java", runner: "javac", error: cmp.error };
  }
  // v0.30.1 — classpath must point where javac wrote .class files
  // (the scripts dir), not absCwd (session root). Prior version
  // passed -cp absCwd, java couldn't find Main.class, exit 1 empty stdout.
  const scriptDir = dirname(scriptPath);
  const ex = await runSync("java", ["-cp", scriptDir, mainClass, ...args], { cwd: absCwd, env: mergedEnv, timeout: timeout_ms });
  return { stdout: ex.stdout, stderr: ex.stderr, exit_code: ex.exit_code, signal: ex.signal, script_path: code ? scriptPath.replace(s.root + "/", "") : file, lang: "java", runner: "java", main_class: mainClass, class_dir: scriptDir, error: ex.error };
}

export async function javaVersion() {
  const r = await runSync("java", ["-version"], { timeout: 10000, env: buildSessionChildEnv({ hostEnv: process.env }) });
  return { version: (r.stderr || r.stdout || "").trim(), exit_code: r.exit_code };
}
