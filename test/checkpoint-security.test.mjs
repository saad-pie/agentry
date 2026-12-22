import test from "node:test";
import assert from "node:assert/strict";
import { isGitLabPushRemote, safeCheckpointPaths, safeGitText } from "../src/handlers/agentry.checkpoint.mjs";

test("checkpoint accepts only GitLab push remotes", () => {
  assert.equal(isGitLabPushRemote("https://gitlab.com/group/project.git"), true);
  assert.equal(isGitLabPushRemote("git@gitlab.com:group/project.git"), true);
  assert.equal(isGitLabPushRemote("ssh://git@gitlab.com/group/project.git"), true);
  assert.equal(isGitLabPushRemote("https://github.com/group/project.git"), false);
  assert.equal(isGitLabPushRemote("https://gitlab.com.attacker.example/group/project.git"), false);
});

test("checkpoint path allow-list rejects traversal and metadata paths", () => {
  assert.deepEqual(safeCheckpointPaths(["agentry/capabilities.jsonl"]), ["agentry/capabilities.jsonl"]);
  assert.throws(() => safeCheckpointPaths(["../outside"]), error => error.code === "CHECKPOINT_PATH_DENIED");
  assert.throws(() => safeCheckpointPaths(["agentry/.env"]), error => error.code === "CHECKPOINT_PATH_DENIED");
  assert.throws(() => safeCheckpointPaths(["agentry-synthesized/.git/config"]), error => error.code === "CHECKPOINT_PATH_DENIED");
  assert.throws(() => safeCheckpointPaths(["agentry-synthesized//secret"]), error => error.code === "CHECKPOINT_PATH_DENIED");
});

test("checkpoint Git diagnostics redact credentials and bearer tokens", () => {
  const safe = safeGitText("failed https://user:password@gitlab.com/group/repo token=abc Bearer xyz");
  assert.doesNotMatch(safe, /password|token=abc|Bearer xyz/);
  assert.ok(safe.includes("https://[redacted]@gitlab.com"));
});
