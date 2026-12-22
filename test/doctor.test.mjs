import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDoctor } from "../scripts/doctor.mjs";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "agentry-doctor-"));
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "bin"), { recursive: true });
  await mkdir(join(root, "seed"), { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "agentry", version: "test" }));
  for (const file of ["src/index.mjs", "src/config.mjs", "bin/agentry.mjs"]) {
    await writeFile(join(root, file), "");
  }
  await writeFile(join(root, "seed/000.json"), JSON.stringify({ id: "test" }));
  return root;
}

test("doctor passes a structurally valid repository", async () => {
  const root = await fixture();
  try {
    const result = await runDoctor({ root, nodeVersion: "22.0.0" });
    assert.equal(result.ok, true);
    assert.equal(result.summary.failed, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("doctor fails clearly for unsupported Node versions", async () => {
  const root = await fixture();
  try {
    const result = await runDoctor({ root, nodeVersion: "18.20.0" });
    assert.equal(result.ok, false);
    assert.match(result.checks.find(x => x.name === "node-version").detail, /required >=20/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("doctor identifies malformed seed JSON", async () => {
  const root = await fixture();
  try {
    await writeFile(join(root, "seed/broken.json"), "{");
    const result = await runDoctor({ root, nodeVersion: "22.0.0" });
    assert.equal(result.ok, false);
    assert.match(result.checks.find(x => x.name === "seed-catalog").detail, /broken.json/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("doctor reports a missing required source file", async () => {
  const root = await fixture();
  try {
    const { rm: removeFile } = await import("node:fs/promises");
    await removeFile(join(root, "src/config.mjs"));
    const result = await runDoctor({ root, nodeVersion: "22.0.0" });
    assert.equal(result.ok, false);
    assert.match(result.checks.find(x => x.name === "required-file:src/config.mjs").detail, /FILE_NOT_FOUND/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("doctor reports invalid package metadata", async () => {
  const root = await fixture();
  try {
    await writeFile(join(root, "package.json"), "{");
    const result = await runDoctor({ root, nodeVersion: "22.0.0" });
    assert.equal(result.ok, false);
    assert.match(result.checks.find(x => x.name === "package-json").detail, /CONFIG_INVALID/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
