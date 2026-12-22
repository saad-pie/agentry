// agentry/src/handlers/agentry.trial.mjs
//
// Trial a synthesized handler in an isolated session.
//
//   1. Write a trial node so prepareSession can read `requires`.
//   1b. Composition pre-check: every id in requires.capability must be
//       in the graph. A missing one fails fast with a named phase and
//       records a gap against the *inner* id.
//   2. Prepare the trial session (npm + post_install via installer,
//      recursively including composed capabilities).
//   3. import() the handler with cache-busting.
//   4. Call accept().
//   5. On pass: keep the node (clear trial marker), return {ok: true}.
//      On fail: retire the trial node, keep the gap, return {ok: false}.
//
// Does NOT retire the gap. Does NOT email. Adopt owns that.
// Does NOT copy the handler into src/handlers. The handler lives at
// handler_file; the runtime lazy-loads it via the in_process_js patch.
//
// v0.15.25 — composition pre-check.

import { constants, readFileSync, openSync, closeSync, fstatSync, lstatSync, realpathSync } from "node:fs";
import { getGeneratedHandlerSessionRoot, getGeneratedHandlerTempRoot, runGeneratedHandler } from "../invokers/handler_worker.mjs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { SEEDS_DIR } from "./synthesize/config.mjs";
import { recordComposedDepGap } from "./agentry.capability_gap.mjs";

export function resolveTrialArtifactPath(value, workspaceRoot) {
  if (typeof value !== "string" || !value.trim()) {
    const error = new Error("trial artifact path must be a non-empty string");
    error.code = "ARTIFACT_PATH_INVALID";
    throw error;
  }
  const root = resolve(workspaceRoot);
  const candidate = value === "/workspace"
    ? root
    : value.startsWith("/workspace/")
      ? resolve(root, value.slice("/workspace/".length))
      : isAbsolute(value) ? resolve(value) : resolve(root, value);
  const rel = relative(root, candidate);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
    const error = new Error("trial artifact path is outside the session workspace");
    error.code = "ARTIFACT_PATH_DENIED";
    throw error;
  }
  return candidate;
}

const MAX_SEED_BYTES = 256 * 1024;

export function readSeedSpec(seedPath, seedRootPath = SEEDS_DIR) {
  if (typeof seedPath !== "string" || !isAbsolute(seedPath)) {
    const error = new Error("seed path must be an absolute path inside the configured seeds directory");
    error.code = "SEED_PATH_INVALID";
    throw error;
  }
  const seedRootStat = lstatSync(seedRootPath);
  if (seedRootStat.isSymbolicLink() || !seedRootStat.isDirectory()
      || realpathSync(seedRootPath) !== resolve(seedRootPath)) {
    const error = new Error("configured seed directory must be a real non-symlink directory");
    error.code = "SEED_DIRECTORY_INVALID";
    throw error;
  }
  const seedRoot = realpathSync(seedRootPath);
  const absolute = resolve(seedPath);
  const relativePath = relative(seedRoot, absolute);
  if (!relativePath || relativePath === ".." || relativePath.startsWith(".." + sep) || isAbsolute(relativePath)) {
    const error = new Error("seed path is outside the configured seeds directory");
    error.code = "SEED_PATH_DENIED";
    throw error;
  }
  const linkStat = lstatSync(absolute);
  if (linkStat.isSymbolicLink() || !linkStat.isFile() || linkStat.nlink > 1 || linkStat.size > MAX_SEED_BYTES) {
    const error = new Error("seed must be a regular file no larger than 256 KiB");
    error.code = "SEED_FILE_INVALID";
    throw error;
  }
  const real = realpathSync(absolute);
  const realRelative = relative(seedRoot, real);
  if (realRelative === ".." || realRelative.startsWith(".." + sep) || isAbsolute(realRelative)) {
    const error = new Error("seed resolves outside the configured seeds directory");
    error.code = "SEED_PATH_DENIED";
    throw error;
  }
  if (!Number.isInteger(constants.O_NOFOLLOW)) {
    const error = new Error("filesystem does not support O_NOFOLLOW for seed reads");
    error.code = "STORAGE_NOFOLLOW_UNAVAILABLE";
    throw error;
  }
  const fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink > 1 || opened.size > MAX_SEED_BYTES) {
      const error = new Error("seed changed or is not a regular bounded file");
      error.code = "SEED_FILE_INVALID";
      throw error;
    }
    const parsed = JSON.parse(readFileSync(fd, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      const error = new Error("seed document must contain a JSON object");
      error.code = "SEED_VALIDATION_FAILED";
      throw error;
    }
    return parsed;
  } finally {
    closeSync(fd);
  }
}

export default async function agentryTrial(input, ctx) {
  const { capability_id, handler_path, seed_path, session } = input || {};
  if (!capability_id) throw new Error("agentry.trial requires capability_id");
  if (!handler_path) throw new Error("agentry.trial requires handler_path");
  if (typeof ctx.invoke !== "function") throw new Error("agentry.trial requires ctx.invoke");

  const started = Date.now();
  const { graph, events } = ctx;
  const trialSession = session || `trial_${capability_id.replace(/[^a-z0-9_.-]/gi, "_")}_${Date.now().toString(36)}`;

  events.emit("trial.started", { capability_id, handler_path, session: trialSession });

  // ── 1. Trial node (needed for prepareSession to read `requires`) ──
  let seedSpec = null;
  if (seed_path) {
    try { seedSpec = readSeedSpec(seed_path); }
    catch (e) {
      events.emit("trial.seed_read_failed", {
        seed_path,
        error_code: e.code || "SEED_READ_FAILED",
        error: e.message,
      });
      return {
        output: {
          ok: false,
          phase: "seed_read",
          error_code: e.code || "SEED_READ_FAILED",
          error: e.message,
          session: trialSession,
        },
        cost: { time_ms: Date.now() - started },
      };
    }
  }

  // v0.60.0-phase2.3.2 — preserve existing handler_file. Prior version
  // overwrote it with handler_path, which during promote points to the
  // STAGED file (deleted after promote commits). Cap became unusable.
  const _existingForTrial = graph.getCapability(capability_id);
  const trialNode = {
    id: capability_id,
    kind: seedSpec?.kind || "unknown",
    invoked_via: "invoker.in_process_js",
    handler: capability_id,
    handler_file: (_existingForTrial && _existingForTrial.handler_file) || handler_path,
    accepts: seedSpec?.accepts || null,
    produces: seedSpec?.produces || null,
    requires: {
      ...(seedSpec?.requires || {}),
      capability: Array.from(new Set([
        ...(Array.isArray(seedSpec?.requires?.capability) ? seedSpec.requires.capability : []),
        "agentry.os",
        ...((seedSpec?.kind || "unknown") === "agent_skill" ? ["llm.openai_compat"] : []),
      ])),
    },
    source: seedSpec?.source || "synthesized:trial",
    notes: seedSpec?.notes || null,
    trial: true,
    trial_started_at: Date.now(),
  };

  try {
    graph.putCapability(trialNode);
    events.emit("trial.node_written", { capability_id, handler_file: handler_path });
  } catch (e) {
    events.emit("trial.node_write_failed", { capability_id, error: e.message });
    return {
      output: { ok: false, phase: "node_write", error: e.message, session: trialSession },
      cost: { time_ms: Date.now() - started },
    };
  }

  // ── 1b. Composition pre-check ──
  // If this capability declares composed dependencies, verify they all
  // exist in the graph. Missing inner → record the gap against the inner
  // id and fail this trial with a phase adopt can name.
  const composed = Array.isArray(trialNode.requires?.capability)
    ? trialNode.requires.capability
    : [];
  for (const innerId of composed) {
    const inner = graph.getCapability(innerId);
    if (!inner) {
      let gapId = null;
      try {
        const gap = recordComposedDepGap(
          { graph, events },
          {
            outer_capability_id: capability_id,
            missing_capability_id: innerId,
          }
        );
        gapId = gap?.id || null;
      } catch (e) {
        events.emit("trial.composed_dep_gap_record_failed", {
          capability_id,
          missing_capability_id: innerId,
          error: e.message,
        });
      }
      events.emit("trial.composed_dep_missing", {
        capability_id,
        missing_capability_id: innerId,
        gap_id: gapId,
      });
      _retire(ctx, capability_id, `trial composed_dep_missing: ${innerId}`);
      return {
        output: {
          ok: false,
          phase: "composed_dep_missing",
          error: `composed dependency ${innerId} is not in the graph`,
          missing_capability_id: innerId,
          gap_id: gapId,
          session: trialSession,
          handler_path,
        },
        cost: { time_ms: Date.now() - started },
      };
    }
  }

  // ── 2. Prepare session ──
  try {
    const { validateWorkerRequirements } = await import("../invokers/handler_worker.mjs");
    validateWorkerRequirements(trialNode, graph);
    const { prepareSession } = await import("../runtime/installer.mjs");
    const prep = await prepareSession(ctx, { capId: capability_id, session: trialSession });
    events.emit("trial.prepared", { capability_id, session: trialSession, prep });
  } catch (e) {
    // If installer throws a structured composed-dep error, name it.
    const phase = e.phase === "composed_dep_missing" ? "composed_dep_missing"
                : e.phase === "composed_dep_cycle"   ? "composed_dep_cycle"
                : "prepare";
    events.emit("trial.prepare_failed", {
      capability_id, session: trialSession, phase,
      error_code: e.code || "TRIAL_PREPARE_FAILED", error: e.message,
    });
    if (phase === "composed_dep_missing" && e.missing_capability_id) {
      try {
        recordComposedDepGap(
          { graph, events },
          {
            outer_capability_id: capability_id,
            missing_capability_id: e.missing_capability_id,
          }
        );
      } catch { /* best effort */ }
    }
    _retire(ctx, capability_id, `trial ${phase}: ${e.message}`);
    return {
      output: {
        ok: false,
        phase,
        error_code: e.code || "TRIAL_PREPARE_FAILED",
        error: e.message,
        missing_capability_id: e.missing_capability_id || null,
        cycle: e.cycle || null,
        session: trialSession,
        handler_path,
      },
      cost: { time_ms: Date.now() - started },
    };
  }

  // Generated code is loaded and exercised only in the isolated worker.
  let acceptResult;
  try {
    acceptResult = await runGeneratedHandler({
      capability: trialNode,
      handlerPath: handler_path,
      input: { session: trialSession },
      context: ctx,
      mode: "accept",
      session: trialSession,
    });
  } catch (e) {
    events.emit("trial.accept_threw", {
      capability_id, session: trialSession, error: e.message,
      error_code: e.code || "HANDLER_EXECUTION_FAILED",
    });
    _retire(ctx, capability_id, `trial isolated accept: ${e.message}`);
    return {
      output: {
        ok: false, phase: "accept", error: e.message,
        error_code: e.code || "HANDLER_EXECUTION_FAILED",
        session: trialSession, handler_path,
      },
      cost: { time_ms: Date.now() - started },
    };
  }
  const trialWorkspaceRoot = getGeneratedHandlerSessionRoot(trialSession, ctx);
  const trialTempRoot = getGeneratedHandlerTempRoot(trialSession, ctx);

  // ── 4.5 v0.56.18 — magic-byte verification ──
  {
    const _MAGIC = {
      pdf: "25504446", png: "89504e470d0a1a0a", jpg: "ffd8ff", jpeg: "ffd8ff",
      gif: "474946", bmp: "424d", zip: "504b", parquet: "50415231",
      avro: "4f626a01", orc: "4f5243", gz: "1f8b", tar: "75737461",
    };
    const _out = (acceptResult && acceptResult.output) || acceptResult || {};
    const _failures = [];
    const _checked = [];
    for (const [key, val] of Object.entries(_out)) {
      if (typeof val !== "string") continue;
      if (!/\.(pdf|png|jpg|jpeg|gif|bmp|zip|parquet|avro|orc|gz|tar)$/i.test(val)) continue;
      const ext = String(val.split(".").pop()).toLowerCase();
      const expected = _MAGIC[ext];
      if (!expected) continue;
      _checked.push({ key, path: val, ext });
      try {
        const fsCheck = await import("node:fs");
        const valuePath = String(val);
        const abs = valuePath === "/tmp"
          ? trialTempRoot
          : valuePath.startsWith("/tmp/")
            ? resolve(trialTempRoot, valuePath.slice(5))
            : valuePath === "/workspace"
              ? trialWorkspaceRoot
              : valuePath.startsWith("/workspace/")
                ? resolve(trialWorkspaceRoot, valuePath.slice(11))
                : resolve(trialWorkspaceRoot, valuePath);
        const within = (root, candidate) => {
          const rel = relative(root, candidate);
          return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
        };
        if (!within(trialWorkspaceRoot, abs) && !within(trialTempRoot, abs)) {
          _failures.push(key + ": path_outside_trial_workspace"); continue;
        }
        const real = fsCheck.realpathSync(abs);
        if (!within(trialWorkspaceRoot, real) && !within(trialTempRoot, real)) {
          _failures.push(key + ": symlink_outside_trial_workspace"); continue;
        }
        const lst = fsCheck.lstatSync(abs);
        if (lst.isSymbolicLink() || lst.nlink > 1) { _failures.push(key + ": symlink_or_hardlink_not_allowed"); continue; }
        const st = fsCheck.statSync(real);
        if (!st.isFile() || st.nlink > 1) { _failures.push(key + ": not_a_regular_unlinked_file"); continue; }
        if (st.size === 0) { _failures.push(key + ": file_empty"); continue; }
        const _fd = fsCheck.openSync(real, fsCheck.constants.O_RDONLY | fsCheck.constants.O_NOFOLLOW);
        const _buf = Buffer.alloc(8);
        try { fsCheck.readSync(_fd, _buf, 0, 8, 0); }
        finally { fsCheck.closeSync(_fd); }
        const head = _buf.toString("hex");
        if (!head.startsWith(expected)) {
          _failures.push(key + ": magic_mismatch ext=" + ext + " got=" + head + " expected=" + expected);
        }
      } catch (e) {
        _failures.push(key + ": check_threw " + e.message);
      }
    }
    if (_failures.length > 0) {
      events.emit("trial.magic_verify_failed", { capability_id, session: trialSession, failures: _failures });
      _retire(ctx, capability_id, "trial magic_verify: " + _failures.slice(0, 2).join("; "));
      return {
        output: { ok: false, phase: "magic_verify", error: _failures.join("; "), session: trialSession, handler_path },
        cost: { time_ms: Date.now() - started },
      };
    }
    if (_checked.length > 0) {
      events.emit("trial.magic_verified", { capability_id, session: trialSession, checked_count: _checked.length });
    }
  }

  // ── 5. Pass. Clear the trial marker. ──
  try {
    graph.putCapability({
      id: capability_id,
      kind: trialNode.kind,
      trial: false,
      trial_passed_at: Date.now(),
      trial_session: trialSession,
    });
  } catch (e) {
    events.emit("trial.marker_clear_failed", { capability_id, error: e.message });
  }

  events.emit("trial.completed", {
    capability_id, session: trialSession, ok: true, ms: Date.now() - started,
    accept: acceptResult,
  });

  return {
    output: {
      ok: true, capability_id, session: trialSession,
      handler_path, accept: acceptResult,
    },
    cost: { time_ms: Date.now() - started },
  };
}

function _retire(ctx, capabilityId, reason) {
  try {
    ctx.graph.retireCapability(capabilityId, reason);
    ctx.events.emit("trial.node_retired", { capability_id: capabilityId, reason });
  } catch (e) {
    ctx.events.emit("trial.node_retire_failed", { capability_id: capabilityId, error: e.message });
  }
}
