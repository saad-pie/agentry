import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSeedSpec } from "../src/handlers/agentry.trial.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "agentry-seeds-"));
  const outside = mkdtempSync(join(tmpdir(), "agentry-outside-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  return { root, outside };
}

test("trial seed reader accepts a bounded regular JSON object inside the seed root", t => {
  const { root } = fixture(t);
  const file = join(root, "candidate.json");
  writeFileSync(file, JSON.stringify({ capability: { id: "candidate.one" } }));
  assert.equal(readSeedSpec(file, root).capability.id, "candidate.one");
});

test("trial seed reader rejects paths outside the configured seed root", t => {
  const { root, outside } = fixture(t);
  const file = join(outside, "outside.json");
  writeFileSync(file, JSON.stringify({ capability: { id: "outside" } }));
  assert.throws(() => readSeedSpec(file, root), error => error.code === "SEED_PATH_DENIED");
});

test("trial seed reader rejects symbolic links", t => {
  const { root, outside } = fixture(t);
  const target = join(outside, "target.json");
  const link = join(root, "link.json");
  writeFileSync(target, JSON.stringify({ capability: { id: "linked" } }));
  symlinkSync(target, link);
  assert.throws(() => readSeedSpec(link, root), error => error.code === "SEED_FILE_INVALID");
});

test("trial seed reader rejects non-object JSON and oversized files", t => {
  const { root } = fixture(t);
  const arrayFile = join(root, "array.json");
  writeFileSync(arrayFile, "[]");
  assert.throws(() => readSeedSpec(arrayFile, root), error => error.code === "SEED_VALIDATION_FAILED");
  const largeFile = join(root, "large.json");
  writeFileSync(largeFile, " ".repeat(256 * 1024 + 1));
  assert.throws(() => readSeedSpec(largeFile, root), error => error.code === "SEED_FILE_INVALID");
});

test("trial artifact paths map workspace paths and reject escapes", async () => {
  const { resolveTrialArtifactPath } = await import("../src/handlers/agentry.trial.mjs");
  const root = "/tmp/agentry-session/work";
  assert.equal(resolveTrialArtifactPath("output/report.pdf", root), "/tmp/agentry-session/work/output/report.pdf");
  assert.equal(resolveTrialArtifactPath("/workspace/output/report.pdf", root), "/tmp/agentry-session/work/output/report.pdf");
  assert.throws(() => resolveTrialArtifactPath("../outside.pdf", root), error => error.code === "ARTIFACT_PATH_DENIED");
  assert.throws(() => resolveTrialArtifactPath("/etc/passwd", root), error => error.code === "ARTIFACT_PATH_DENIED");
});

test("trial seed reader rejects hardlinked seed files", t => {
  const { root, outside } = fixture(t);
  const target = join(outside, "target.json");
  const link = join(root, "hardlink.json");
  writeFileSync(target, JSON.stringify({ capability: { id: "linked" } }));
  linkSync(target, link);
  assert.throws(() => readSeedSpec(link, root), error => error.code === "SEED_FILE_INVALID");
});
