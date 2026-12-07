// agentry/src/kernel/languages/dotnet.mjs
import { buildSessionChildEnv } from "../child_env.mjs";
// .NET 8 — writes Program.cs, creates project if needed, runs dotnet run.
import { runProcessTree } from "../run_process_tree.mjs";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_TIMEOUT_MS = 240000;
const MAX_OUTPUT_BYTES = 1 * 1024 * 1024;

async function runSync(cmd, args, opts = {}) {
  const r = await runProcessTree(cmd, args, {
    cwd: opts.cwd, env: opts.env, timeout: opts.timeout || DEFAULT_TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT_BYTES * 4,
  });
  return { stdout: r.stdout || "", stderr: r.stderr || "", exit_code: typeof r.exit_code === "number" ? r.exit_code : -1, signal: r.signal, error: r.error, timed_out: r.timed_out, output_limited: r.output_limited };
}

export async function dotnetRun(sessions, { session, code, file, args = [], cwd, env = {}, timeout_ms = DEFAULT_TIMEOUT_MS, project_name } = {}) {
  const s = sessions.get(session);
  if (!s) { const e = new Error(`unknown session: ${session}`); e.code = "NOT_FOUND"; throw e; }
  if (!code && !file) { const e = new Error("dotnet.run requires 'code' or 'file'"); e.code = "INVALID_REQUEST"; throw e; }

  const projName = (project_name || "AgentryApp_" + Date.now().toString(36)).replace(/[^A-Za-z0-9_]/g, "");
  const projDir = sessions.resolvePath(session, "dotnet_proj_" + projName);
  mkdirSync(projDir, { recursive: true });

  let source;
  if (code) {
    source = code;
  } else {
    const filePath = sessions.resolvePath(session, file);
    if (!existsSync(filePath)) { const e = new Error(`script not found: ${file}`); e.code = "NOT_FOUND"; throw e; }
    const fs = await import("node:fs");
    source = fs.readFileSync(filePath, "utf8");
  }

  const mergedEnv = buildSessionChildEnv({
    hostEnv: process.env,
    sessionEnv: s.env,
    sessionRoot: s.root,
    explicitEnv: {
      ...env,
      DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1",
      DOTNET_CLI_TELEMETRY_OPTOUT: "1",
      DOTNET_NOLOGO: "1",
      DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1",
      DOTNET_CLI_HOME: join(s.root, ".dotnet"),
      NUGET_PACKAGES: join(s.root, ".nuget", "packages"),
      ...(process.env.DOTNET_ROOT ? { DOTNET_ROOT: process.env.DOTNET_ROOT } : {}),
    },
  });

  const csproj = join(projDir, projName + ".csproj");

  // v0.30.1 — MUST init project BEFORE writing our source.
  // Prior version wrote Program.cs first, then `dotnet new console --force`
  // OVERWROTE it with the default "Hello, World!" template. Result: our
  // source never ran; test got default output with exit 0 (silently wrong).
  if (!existsSync(csproj)) {
    const init = await runSync("dotnet", ["new", "console", "-n", projName, "-o", ".", "--force"], { cwd: projDir, env: mergedEnv, timeout: 60000 });
    if (init.exit_code !== 0) {
      return { stdout: init.stdout, stderr: init.stderr, exit_code: init.exit_code, script_path: "(inline)", lang: "dotnet", runner: "dotnet-new", error: init.error };
    }
  }

  // Now write our source — after template creation, so it sticks.
  writeFileSync(join(projDir, "Program.cs"), source);

  const r = await runSync("dotnet", ["run", "--project", csproj, "--", ...args], { cwd: projDir, env: mergedEnv, timeout: timeout_ms });
  return { stdout: r.stdout, stderr: r.stderr, exit_code: r.exit_code, signal: r.signal, script_path: code ? "(inline)" : file, lang: "dotnet", runner: "dotnet-run", error: r.error };
}

export async function dotnetVersion() {
  const r = await runSync("dotnet", ["--version"], { timeout: 10000, env: buildSessionChildEnv({ hostEnv: process.env }) });
  return { version: (r.stdout || r.stderr || "").trim(), exit_code: r.exit_code };
}
