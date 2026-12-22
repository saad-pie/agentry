// agentry/src/kernel/languages/dotnet.mjs
// .NET 8 — writes Program.cs, creates project if needed, runs dotnet run.
import { spawnSync } from "node:child_process";
import { spawnSyncSandboxed } from "../sandbox.mjs";
import { join } from "node:path";
import { buildSessionChildEnv } from "../child_env.mjs";
import { fsWrite, fsMkdir, fsStat, fsRead } from "../fs.mjs";


const DEFAULT_TIMEOUT_MS = 240000;
const MAX_OUTPUT_BYTES = 1 * 1024 * 1024;

function runSync(cmd, args, opts = {}) {
  const runner = opts.sessionRoot ? spawnSyncSandboxed : spawnSync;
  const r = runner(cmd, args, { timeout: opts.timeout || DEFAULT_TIMEOUT_MS, encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES * 4, ...opts });
  return { stdout: r.stdout || "", stderr: r.stderr || "", exit_code: typeof r.status === "number" ? r.status : -1, signal: r.signal, error: r.error ? r.error.message : null };
}

export async function dotnetRun(sessions, { session, code, file, args = [], cwd, env = {}, timeout_ms = DEFAULT_TIMEOUT_MS, project_name } = {}) {
  const s = sessions.get(session);
  if (!s) { const e = new Error(`unknown session: ${session}`); e.code = "NOT_FOUND"; throw e; }
  if (!code && !file) { const e = new Error("dotnet.run requires 'code' or 'file'"); e.code = "INVALID_REQUEST"; throw e; }

  const projName = (project_name || "AgentryApp_" + Date.now().toString(36)).replace(/[^A-Za-z0-9_]/g, "");
  const projDir = sessions.resolvePath(session, "dotnet_proj_" + projName);
  fsMkdir(sessions, { session, path: projDir });

  let source;
  if (code) {
    source = code;
  } else {
    const filePath = sessions.resolvePath(session, file);
    const fileStat = fsStat(sessions, { session, path: filePath });
    if (fileStat.type !== "file") { const e = new Error(`script not found: ${file}`); e.code = "NOT_FOUND"; throw e; }
    source = fsRead(sessions, { session, path: filePath }).content;
  }

  const mergedEnv = buildSessionChildEnv({ sessionEnv: s.env, explicitEnv: env, sessionRoot: s.root });
  mergedEnv.DOTNET_SYSTEM_GLOBALIZATION_INVARIANT = "1";
  mergedEnv.DOTNET_CLI_TELEMETRY_OPTOUT = "1";
  mergedEnv.DOTNET_NOLOGO = "1";
  mergedEnv.DOTNET_SKIP_FIRST_TIME_EXPERIENCE = "1";

  const csproj = join(projDir, projName + ".csproj");

  // v0.30.1 — MUST init project BEFORE writing our source.
  // Prior version wrote Program.cs first, then `dotnet new console --force`
  // OVERWROTE it with the default "Hello, World!" template. Result: our
  // source never ran; test got default output with exit 0 (silently wrong).
  let projectExists = true;
  try { fsStat(sessions, { session, path: csproj }); }
  catch (error) { if (error.code === "NOT_FOUND") projectExists = false; else throw error; }
  if (!projectExists) {
    const init = runSync("dotnet", ["new", "console", "-n", projName, "-o", ".", "--force"], { cwd: projDir, env: mergedEnv, timeout: 60000, sessionRoot: s.root });
    if (init.exit_code !== 0) {
      return { stdout: init.stdout, stderr: init.stderr, exit_code: init.exit_code, script_path: "(inline)", lang: "dotnet", runner: "dotnet-new", error: init.error };
    }
  }

  // Now write our source — after template creation, so it sticks.
  fsWrite(sessions, { session, path: join(projDir, "Program.cs"), content: source });

  const r = runSync("dotnet", ["run", "--project", csproj, "--", ...args], { cwd: projDir, env: mergedEnv, timeout: timeout_ms, sessionRoot: s.root });
  return { stdout: r.stdout, stderr: r.stderr, exit_code: r.exit_code, signal: r.signal, script_path: code ? "(inline)" : file, lang: "dotnet", runner: "dotnet-run", error: r.error };
}

export function dotnetVersion() {
  const r = runSync("dotnet", ["--version"], { timeout: 10000 });
  return { version: (r.stdout || r.stderr || "").trim(), exit_code: r.exit_code };
}
