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

import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { recordComposedDepGap } from "./agentry.capability_gap.mjs";
import { validateOutputContract } from "./synthesize/validate/output-contract.mjs";
import { assertTrustedHandlerPath } from "../runtime/handler_trust.mjs";

export default async function agentryTrial(input, ctx) {
  const { capability_id, handler_path, seed_path, session } = input || {};
  if (!capability_id) throw new Error("agentry.trial requires capability_id");
  if (!handler_path) throw new Error("agentry.trial requires handler_path");
  if (typeof ctx.invoke !== "function") throw new Error("agentry.trial requires ctx.invoke");

  const started = Date.now();
  const { graph, events } = ctx;
  const trialSession = session || `trial_${capability_id.replace(/[^a-z0-9_.-]/gi, "_")}_${Date.now().toString(36)}`;

  events.emit("trial.started", { capability_id, handler_path, session: trialSession });

  // A trial must never import generated code in the MCP process. Until a
  // verified OS/container sandbox exists, only trusted built-in handlers
  // beneath src/handlers may be imported.
  let trustedHandlerPath;
  try {
    trustedHandlerPath = assertTrustedHandlerPath(capability_id, handler_path);
  } catch (error) {
    events.emit("trial.sandbox_required", { capability_id, handler_path, code: error?.code || "FORBIDDEN", reason: error?.meta?.reason || "sandbox_required" });
    return {
      output: { ok: false, phase: "sandbox_required", reason: "sandbox_required", error: error.message, session: trialSession, handler_path },
      cost: { time_ms: Date.now() - started },
    };
  }

  // ── 1. Trial node (needed for prepareSession to read `requires`) ──
  let seedSpec = null;
  if (seed_path) {
    try { seedSpec = JSON.parse(readFileSync(seed_path, "utf8")); }
    catch (e) { events.emit("trial.seed_read_failed", { seed_path, error: e.message }); }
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
    accepts: (_existingForTrial && _existingForTrial.accepts) || seedSpec?.accepts || null,
    produces: (_existingForTrial && _existingForTrial.produces) || seedSpec?.produces || null,
    accept_spec: (_existingForTrial && _existingForTrial.accept_spec) || seedSpec?.accept_spec || null,
    requires: (_existingForTrial && _existingForTrial.requires) || seedSpec?.requires || {},
    source: seedSpec?.source || "synthesized:trial",
    notes: seedSpec?.notes || null,
    trial: true,
    trial_existing: !!(_existingForTrial && !_existingForTrial.trial && !_existingForTrial.retired_at && _existingForTrial.handler_file),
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
    const { prepareSession } = await import("../runtime/installer.mjs");
    const prep = await prepareSession(ctx, { capId: capability_id, session: trialSession });
    events.emit("trial.prepared", { capability_id, session: trialSession, prep });
  } catch (e) {
    // If installer throws a structured composed-dep error, name it.
    const phase = e.phase === "composed_dep_missing" ? "composed_dep_missing"
                : e.phase === "composed_dep_cycle"   ? "composed_dep_cycle"
                : "prepare";
    events.emit("trial.prepare_failed", {
      capability_id, session: trialSession, phase, error: e.message,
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
        error: e.message,
        missing_capability_id: e.missing_capability_id || null,
        cycle: e.cycle || null,
        session: trialSession,
        handler_path,
      },
      cost: { time_ms: Date.now() - started },
    };
  }

  // ── 3. Import ──
  let mod;
  try {
    mod = await import(pathToFileURL(trustedHandlerPath).href + `?trial=${Date.now()}`);
  } catch (e) {
    events.emit("trial.import_failed", { capability_id, handler_path, error: e.message });
    _retire(ctx, capability_id, `trial import: ${e.message}`);
    return {
      output: { ok: false, phase: "import", error: e.message, session: trialSession, handler_path },
      cost: { time_ms: Date.now() - started },
    };
  }

  if (typeof mod.default !== "function") {
    _retire(ctx, capability_id, "trial: no default export");
    return {
      output: { ok: false, phase: "import", error: "no default export", session: trialSession, handler_path },
      cost: { time_ms: Date.now() - started },
    };
  }
  if (typeof mod.accept !== "function") {
    _retire(ctx, capability_id, "trial: no accept export");
    return {
      output: { ok: false, phase: "accept_export", error: "no accept export", session: trialSession, handler_path },
      cost: { time_ms: Date.now() - started },
    };
  }

  // ── 4. accept() ──
  let acceptResult;
  try {
    acceptResult = await mod.accept(ctx, { session: trialSession });
  } catch (e) {
    events.emit("trial.accept_threw", { capability_id, session: trialSession, error: e.message });
    _retire(ctx, capability_id, `trial accept: ${e.message}`);
    return {
      output: { ok: false, phase: "accept", error: e.message, session: trialSession, handler_path },
      cost: { time_ms: Date.now() - started },
    };
  }

  if (acceptResult === false || (acceptResult && typeof acceptResult === "object" && acceptResult.ok === false)) {
    const reason = String(acceptResult?.error || acceptResult?.reason || "accept returned ok:false").slice(0, 500);
    events.emit("trial.accept_rejected", { capability_id, session: trialSession, error: reason });
    _retire(ctx, capability_id, "trial accept rejected: " + reason);
    return {
      output: { ok: false, phase: "accept_result", error: reason, session: trialSession, handler_path },
      cost: { time_ms: Date.now() - started },
    };
  }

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
        if (!fsCheck.existsSync(val)) { _failures.push(key + ": file_missing"); continue; }
        const st = fsCheck.statSync(val);
        if (st.size === 0) { _failures.push(key + ": file_empty"); continue; }
        const _fd = fsCheck.openSync(val, "r");
        const _buf = Buffer.alloc(8);
        fsCheck.readSync(_fd, _buf, 0, 8, 0);
        fsCheck.closeSync(_fd);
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

  // ── 4.8 Logical output-contract validation ──
  // Syntax, accept(), and magic bytes are necessary but not sufficient.
  // A trial may also declare user-facing output requirements (e.g. a
  // downloadable URL rather than an opaque Base64 payload).
  const _trialOutput = (acceptResult && acceptResult.output && typeof acceptResult.output === "object")
    ? acceptResult.output : (acceptResult && typeof acceptResult === "object" ? acceptResult : {});
  const _outputContract = seedSpec?.accept_spec?.output_contract
    || _existingForTrial?.accept_spec?.output_contract || null;
  if (_outputContract) {
    const _contractResult = validateOutputContract(_trialOutput, _outputContract);
    events.emit(_contractResult.ok ? "trial.output_contract_passed" : "trial.output_contract_failed", {
      capability_id, session: trialSession,
      checked_count: _contractResult.checked_count,
      failures: _contractResult.failures,
    });
    if (!_contractResult.ok) {
      _retire(ctx, capability_id, "trial output_contract: " + _contractResult.failures.slice(0, 3).map(f => f.code + ":" + f.path).join(", "));
      return {
        output: {
          ok: false, phase: "output_contract",
          error: "output contract failed",
          failures: _contractResult.failures,
          session: trialSession, handler_path,
        },
        cost: { time_ms: Date.now() - started },
      };
    }
  }

  // ── 5. Pass. Clear the trial marker. ──
  try {
    graph.putCapability({
      id: capability_id,
      kind: trialNode.kind,
      trial: false,
      trial_existing: false,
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
    const current = ctx.graph.getCapability(capabilityId);
    if (current?.trial_existing) {
      ctx.graph.putCapability({
        ...current, trial: false, trial_existing: false,
        trial_failed_at: Date.now(), trial_failure_reason: String(reason).slice(0, 500),
      });
      ctx.events.emit("trial.existing_capability_preserved", { capability_id: capabilityId, reason });
      return;
    }
    ctx.graph.retireCapability(capabilityId, reason);
    ctx.events.emit("trial.node_retired", { capability_id: capabilityId, reason });
  } catch (e) {
    ctx.events.emit("trial.node_retire_failed", { capability_id: capabilityId, error: e.message });
  }
}
