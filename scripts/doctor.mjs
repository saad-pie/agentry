#!/usr/bin/env node
import { readdir, readFile, access } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function probeBubblewrap(executable) {
  return spawnSync(executable, [
    "--die-with-parent", "--new-session", "--unshare-all", "--cap-drop", "ALL",
    "--ro-bind", "/usr", "/usr",
    "--ro-bind", "/bin", "/bin",
    "--proc", "/proc", "--dev", "/dev",
    "--", "/bin/true",
  ], { encoding: "utf8", timeout: 3000, maxBuffer: 16 * 1024 });
}

export async function runDoctor({
  root = ROOT,
  nodeVersion = process.versions.node,
  platform = process.platform,
  bwrapPath = process.env.AGENTRY_BWRAP_PATH,
  namespaceProbe = probeBubblewrap,
} = {}) {
  const checks = [];
  const add = (name, status, detail) => checks.push({ name, status, detail });
  const major = Number(String(nodeVersion).split(".")[0]);
  add("node-version", Number.isInteger(major) && major >= 20 ? "passed" : "failed",
    `Node.js ${nodeVersion}; required >=20`);

  let pkg;
  try {
    pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    add("package-json", "passed", `${pkg.name}@${pkg.version}`);
  } catch (error) {
    add("package-json", "failed", `CONFIG_INVALID: ${error.message}`);
  }

  for (const path of ["src/index.mjs", "src/config.mjs", "bin/agentry.mjs", "src/kernel/sandbox.mjs", "src/kernel/sessions.mjs", "src/invokers/handler_worker.mjs", "src/storage/read_text.mjs", "src/util/private_file.mjs"]) {
    try {
      await access(join(root, path));
      add(`required-file:${path}`, "passed", "present");
    } catch {
      add(`required-file:${path}`, "failed", `FILE_NOT_FOUND: ${path}`);
    }
  }

  try {
    const seedDir = join(root, "seed");
    const entries = (await readdir(seedDir)).filter(name => name.endsWith(".json")).sort();
    if (entries.length === 0) {
      add("seed-catalog", "failed", "No .json seed definitions found");
    } else {
      const invalid = [];
      for (const name of entries) {
        try {
          const parsed = JSON.parse(await readFile(join(seedDir, name), "utf8"));
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) invalid.push(`${name}: expected JSON object`);
        } catch (error) {
          invalid.push(`${name}: ${error.message}`);
        }
      }
      add("seed-catalog", invalid.length ? "failed" : "passed",
        invalid.length ? invalid.join("; ") : `${entries.length} JSON seed files parsed`);
    }
  } catch (error) {
    add("seed-catalog", "failed", `FILE_READ_FAILED: ${error.message}`);
  }

  if (platform === "linux") {
    const noFollowReady = Number.isInteger(fsConstants.O_NOFOLLOW)
      && Number.isInteger(fsConstants.O_DIRECTORY);
    add("secure-filesystem-flags", noFollowReady ? "passed" : "failed",
      noFollowReady ? "O_NOFOLLOW and O_DIRECTORY are available" : "STORAGE_NOFOLLOW_UNAVAILABLE: required filesystem flags are missing");

    const candidates = bwrapPath ? [bwrapPath] : ["/usr/bin/bwrap", "/bin/bwrap"];
    if (bwrapPath && !String(bwrapPath).startsWith("/")) {
      add("sandbox-runtime", "failed", "CONFIG_INVALID: AGENTRY_BWRAP_PATH must be absolute");
      add("sandbox-namespace", "skipped", "namespace preflight skipped because Bubblewrap path is invalid");
    } else {
      let found = null;
      for (const candidate of candidates) {
        try { await access(candidate, fsConstants.X_OK); found = candidate; break; }
        catch {}
      }
      if (!found) {
        add("sandbox-runtime", "warning",
          "SANDBOX_UNAVAILABLE: Bubblewrap executable was not found; generated execution will fail closed");
        add("sandbox-namespace", "skipped", "namespace preflight requires an installed Bubblewrap executable");
      } else {
        add("sandbox-runtime", "passed", `Bubblewrap executable found at ${found}`);
        let result;
        try { result = namespaceProbe(found); }
        catch (error) {
          result = { error, status: null, stderr: error?.message || String(error) };
        }
        const ready = !result?.error && result?.status === 0;
        const detail = ready
          ? "Bubblewrap user, mount, PID and network namespace preflight succeeded"
          : "SANDBOX_NAMESPACE_UNAVAILABLE: Bubblewrap namespace preflight failed"
            + (result?.error?.code ? ` (${result.error.code})` : "")
            + (result?.stderr ? `: ${String(result.stderr).trim().slice(0, 500)}` : "");
        add("sandbox-namespace", ready ? "passed" : "warning", detail);
      }
    }
  } else {
    add("secure-filesystem-flags", "skipped", `Linux-specific O_NOFOLLOW check skipped on ${platform}`);
    add("sandbox-runtime", "skipped", `Bubblewrap runtime check skipped on ${platform}`);
    add("sandbox-namespace", "skipped", `Bubblewrap namespace check skipped on ${platform}`);
  }

  const failures = checks.filter(check => check.status === "failed").length;
  return {
    ok: failures === 0,
    summary: {
      passed: checks.filter(x => x.status === "passed").length,
      failed: failures,
      warnings: checks.filter(x => x.status === "warning").length,
      skipped: checks.filter(x => x.status === "skipped").length,
    },
    checks,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runDoctor();
  for (const check of result.checks) {
    const tag = check.status.toUpperCase();
    console.log(`[${tag}] ${check.name}: ${check.detail}`);
  }
  console.log(`\nDoctor: ${result.summary.passed} passed, ${result.summary.failed} failed, ${result.summary.warnings} warnings, ${result.summary.skipped} skipped`);
  if (!result.ok) process.exitCode = 1;
}
