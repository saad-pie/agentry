// agentry/src/handlers/agentry.checkpoint.mjs
//
// Force an immediate save of allow-listed runtime state to GitLab.
//
// Normally the entrypoint's autosave loop commits every 5 minutes.
// This handler triggers a commit+push out of cycle, so events that
// matter (a capability was just adopted) survive a crash in the
// window between ticks.
//
// v0.15.21: the push is no longer --force, and staging is limited
// to the state allow-list (capabilities.jsonl, events.jsonl,
// agentry-synthesized/). Previously this handler did `git add .`
// with `--force` on push, which could clobber the remote backup
// with whatever happened to be in the working tree — including
// stale session locks, credentials, and health-check text. It was
// the third mechanism (after the old autosave and npm i) that
// could destroy a good capability record on the remote.
//
// Contract:
//   input:  { reason?, paths? }
//   output: { committed, pushed, sha, reason }
//
// Idempotent: if nothing has changed since the last save, this returns
// { committed: false, pushed: false }.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const STATE_DIR = process.env.AGENTRY_STATE_DIR || "/tmp/home/.dsh";

// Only these paths are staged by default. Kept in sync with the
// entrypoint's autosave allow-list. Adding a path here means it
// will be committed out-of-cycle on every checkpoint.
const DEFAULT_PATHS = [
  "agentry/capabilities.jsonl",
  "agentry/events.jsonl",
  "agentry-synthesized",
];

export function safeGitText(value) {
  return String(value || "")
    .replace(/https?:\/\/[^/\s@]+@/gi, "https://[redacted]@")
    .replace(/(token|password|secret|api[_-]?key)=([^\s&]+)/gi, "$1=[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 200);
}

function git(args, opts = {}) {
  const r = spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd: STATE_DIR,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    timeout: opts.timeout || 30000,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  return {
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    exit_code: r.status,
    error: r.error ? r.error.message : null,
  };
}

// Reject anything that tries to escape the state directory. Accepts
// only relative paths under STATE_DIR with no `..` segments.
export function safeCheckpointPaths(paths) {
  if (!Array.isArray(paths) || paths.length === 0) return DEFAULT_PATHS;
  const out = [];
  for (const p of paths) {
    const value = String(p);
    const allowed = value === "agentry/capabilities.jsonl"
      || value === "agentry/events.jsonl"
      || value === "agentry-synthesized"
      || value.startsWith("agentry-synthesized/");
    const parts = value.split("/");
    if (!value || value.startsWith("/") || parts.some(part => !part || part === "." || part === ".." || part === ".git")
        || value.includes(String.fromCharCode(92)) || !allowed) {
      const error = new Error("checkpoint: refusing path outside the runtime-state allow-list");
      error.code = "CHECKPOINT_PATH_DENIED";
      throw error;
    }
    out.push(value);
  }
  return Array.from(new Set(out));
}

export function isGitLabPushRemote(remote) {
  const value = String(remote || "").trim();
  if (!value) return false;
  if (/^git@gitlab\.com:[^\s]+$/i.test(value)) return true;
  try {
    const parsed = new URL(value);
    return parsed.hostname.toLowerCase() === "gitlab.com"
      && ["https:", "ssh:"].includes(parsed.protocol);
  } catch {
    return false;
  }
}

export default async function agentryCheckpoint(input, ctx) {
  const { reason = "manual", paths = null } = input || {};
  const started = Date.now();

  if (!existsSync(join(STATE_DIR, ".git"))) {
    return {
      output: {
        committed: false,
        pushed: false,
        sha: null,
        reason,
        note: "no .git in state dir",
      },
      cost: { time_ms: Date.now() - started },
    };
  }

  // Enforce GitLab as the only write destination. Check push URLs, not
  // fetch URLs, because Git permits a separate remote.origin.pushurl.
  const remote = git(["remote", "get-url", "--push", "--all", "origin"]);
  const pushUrls = remote.exit_code === 0 ? remote.stdout.split("\n").map(value => value.trim()).filter(Boolean) : [];
  if (!pushUrls.length || pushUrls.some(url => !isGitLabPushRemote(url))) {
    ctx.events.emit("checkpoint.remote_denied", { reason, remote_configured: pushUrls.length > 0 });
    const error = new Error("checkpoint: push remote must be configured exclusively to gitlab.com");
    error.code = remote.exit_code === 0 ? "CHECKPOINT_REMOTE_DENIED" : "CHECKPOINT_REMOTE_UNAVAILABLE";
    throw error;
  }

  // Stage — narrow allow-list only.
  const stagePaths = safeCheckpointPaths(paths);
  const add = git(["add", "--", ...stagePaths]);
  if (add.exit_code !== 0) {
    throw Object.assign(new Error("checkpoint: git add failed — " + safeGitText(add.stderr)), { code: "CHECKPOINT_ADD_FAILED" });
  }

  const diff = git(["diff-index", "--quiet", "HEAD", "--"]);
  if (diff.exit_code !== 0 && diff.exit_code !== 1) {
    const error = new Error("checkpoint: diff inspection failed — " + safeGitText(diff.stderr));
    error.code = "CHECKPOINT_DIFF_FAILED";
    throw error;
  }
  if (diff.exit_code === 0) {
    const pending = git(["log", "origin/HEAD..HEAD", "--oneline"]);
    if (pending.exit_code === 0 && pending.stdout.trim().length > 0) {
      const push = git(["push", "-u", "origin", "HEAD"], { timeout: 60000 });
      if (push.exit_code === 0) {
        ctx.events.emit("checkpoint.pushed_retry", { reason, commits: pending.stdout.trim().split("\n").length });
        return {
          output: { committed: false, pushed: true, sha: null, reason, note: "retried pending push" },
          cost: { time_ms: Date.now() - started },
        };
      }
      ctx.events.emit("checkpoint.push_retry_failed", { reason, stderr: safeGitText(push.stderr) });
      const error = new Error("checkpoint: pending push failed — " + safeGitText(push.stderr));
      error.code = "CHECKPOINT_PUSH_FAILED";
      throw error;
    }
    if (pending.exit_code !== 0) {
      const error = new Error("checkpoint: pending push state could not be inspected — " + safeGitText(pending.stderr));
      error.code = "CHECKPOINT_PENDING_INSPECTION_FAILED";
      throw error;
    }
    ctx.events.emit("checkpoint.clean", { reason });
    return {
      output: {
        committed: false,
        pushed: false,
        sha: null,
        reason,
        note: "clean tree",
      },
      cost: { time_ms: Date.now() - started },
    };
  }

  // Commit
  const message = `checkpoint: ${reason} @ ${new Date().toISOString()}`;
  const commit = git(["commit", "-m", message]);
  if (commit.exit_code !== 0) {
    throw Object.assign(new Error("checkpoint: git commit failed — " + safeGitText(commit.stderr)), { code: "CHECKPOINT_COMMIT_FAILED" });
  }

  // Extract sha from stdout like "[main abc1234] ..."
  const shaMatch = commit.stdout.match(/\[[^\]]+\s+([0-9a-f]{7,40})\]/);
  const sha = shaMatch ? shaMatch[1] : null;

  // Push — no --force. If origin moved, fail loudly; the next checkpoint
  // or the entrypoint autosave loop will reconcile.
  const push = git(["push", "-u", "origin", "HEAD"], { timeout: 60000 });
  if (push.exit_code !== 0) {
    ctx.events.emit("checkpoint.push_failed", {
      reason,
      sha,
      stderr: safeGitText(push.stderr),
    });
    throw Object.assign(new Error("checkpoint: git push failed — " + safeGitText(push.stderr)), { code: "CHECKPOINT_PUSH_FAILED" });
  }

  ctx.events.emit("checkpoint.pushed", { reason, sha, ms: Date.now() - started });

  return {
    output: {
      committed: true,
      pushed: true,
      sha,
      reason,
      message,
    },
    cost: { time_ms: Date.now() - started },
  };
}
