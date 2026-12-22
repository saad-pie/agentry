#!/usr/bin/env node
import { readdir, readFile, access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

export async function runDoctor({ root = ROOT, nodeVersion = process.versions.node } = {}) {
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

  for (const path of ["src/index.mjs", "src/config.mjs", "bin/agentry.mjs"]) {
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

  const failures = checks.filter(check => check.status === "failed").length;
  return {
    ok: failures === 0,
    summary: { passed: checks.filter(x => x.status === "passed").length, failed: failures, warnings: checks.filter(x => x.status === "warning").length },
    checks,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runDoctor();
  for (const check of result.checks) {
    const tag = check.status.toUpperCase();
    console.log(`[${tag}] ${check.name}: ${check.detail}`);
  }
  console.log(`\nDoctor: ${result.summary.passed} passed, ${result.summary.failed} failed, ${result.summary.warnings} warnings`);
  if (!result.ok) process.exitCode = 1;
}
