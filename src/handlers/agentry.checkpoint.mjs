// agentry/src/handlers/agentry.checkpoint.mjs
//
// Force an immediate save-to-GitHub of the state directory.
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
// could destroy a good capability record on GitHub.
//
// Contract:
//   input:  { reason?, paths? }
//   output: { committed, pushed, sha, reason }
//
// Idempotent: if nothing has changed since the last save, this returns
// { committed: false, pushed: false }.

import { runProcessTree } from "../kernel/run_process_tree.mjs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildChildEnv } from "../kernel/child_env.mjs";

const STATE_DIR = process.env.AGENTRY_STATE_DIR || "/tmp/home/.dsh";

// Only these paths are staged by default. Kept in sync with the
// entrypoint's autosave allow-list. Adding a path here means it
// will be committed out-of-cycle on every checkpoint.
const DEFAULT_PATHS = [
  "agentry/capabilities.jsonl",
  "agentry/events.jsonl",
  "agentry-synthesized",
];

async function git(args, opts = {}, stateDir = STATE_DIR) {
  const r = await runProcessTree("git", args, {
    cwd: stateDir,
    env: buildChildEnv({
      hostEnv: process.env,
      explicitEnv: {
        GIT_TERMINAL_PROMPT: "0",
        ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}),
      },
    }),
    timeout: opts.timeout || 30000,
    maxOutputBytes: 4 * 1024 * 1024,
  });
  return {
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    exit_code: r.exit_code ?? -1,
    error: r.error,
  };
}

// Reject anything that tries to escape the state directory. Accepts
// only relative paths under STATE_DIR with no `..` segments.
function safePaths(paths) {
  if (!Array.isArray(paths) || paths.length === 0) return DEFAULT_PATHS;
  const out = [];
  for (const p of paths) {
    const s = String(p);
    if (!s || s.startsWith("/") || s.includes("..")) {
      throw new Error(`checkpoint: refusing path outside state dir: ${s}`);
    }
    out.push(s);
  }
  return out;
}

export default async function agentryCheckpoint(input, ctx) {
  const { reason = "manual", paths = null } = input || {};
  const started = Date.now();
  // A tenant runtime must never checkpoint the shared legacy state repo.
  // Until a dedicated per-tenant checkpoint repository is configured, it
  // safely reports "no .git" and leaves shared state untouched.
  const stateDir = ctx?.config?.tenantId ? ctx.config.dir : STATE_DIR;
  const runGit = (args, opts = {}) => git(args, opts, stateDir);

  if (!existsSync(join(stateDir, ".git"))) {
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

  // Stage — allow-list only.
  const stagePaths = safePaths(paths);
  const add = await runGit(["add", "--", ...stagePaths]);
  if (add.exit_code !== 0) {
    throw new Error(`checkpoint: git add failed — ${add.stderr.slice(0, 200)}`);
  }

  const diff = await runGit(["diff-index", "--quiet", "HEAD", "--"]);
  if (diff.exit_code === 0) {
    const pending = await runGit(["log", "origin/HEAD..HEAD", "--oneline"]);
    if (pending.exit_code === 0 && pending.stdout.trim().length > 0) {
      const push = await runGit(["push", "-u", "origin", "HEAD"], { timeout: 60000 });
      if (push.exit_code === 0) {
        ctx.events.emit("checkpoint.pushed_retry", { reason, commits: pending.stdout.trim().split("\n").length });
        return {
          output: { committed: false, pushed: true, sha: null, reason, note: "retried pending push" },
          cost: { time_ms: Date.now() - started },
        };
      }
      ctx.events.emit("checkpoint.push_retry_failed", { reason, stderr: push.stderr.slice(0, 200) });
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
  const commit = await runGit(["commit", "-m", message]);
  if (commit.exit_code !== 0) {
    throw new Error(`checkpoint: git commit failed — ${commit.stderr.slice(0, 200)}`);
  }

  // Extract sha from stdout like "[main abc1234] ..."
  const shaMatch = commit.stdout.match(/\[[^\]]+\s+([0-9a-f]{7,40})\]/);
  const sha = shaMatch ? shaMatch[1] : null;

  // Push — no --force. If origin moved, fail loudly; the next checkpoint
  // or the entrypoint autosave loop will reconcile.
  const push = await runGit(["push", "-u", "origin", "HEAD"], { timeout: 60000 });
  if (push.exit_code !== 0) {
    ctx.events.emit("checkpoint.push_failed", {
      reason,
      sha,
      stderr: push.stderr.slice(0, 200),
    });
    throw new Error(`checkpoint: git push failed — ${push.stderr.slice(0, 200)}`);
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
