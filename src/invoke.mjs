// agentry/src/invoke.mjs
// The single invoke() function.
// Every side-effect in agentry goes through here. No exceptions.
//
// invoke(capabilityId, input, context) → { ok: true, output, cost, ms } | { ok: false, error }

import { errors, ok, fail } from "./errors.mjs";
import { recordRun } from "./graph/runs.mjs";
import { assertCapabilityPermission } from "./mcp/authorization.mjs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BUILTIN_HANDLERS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "handlers");

/**
 * The Invoker registry. An invoker is a function:
 *   async (capability, input, context) → { output, cost } | throws AgentryError
 *
 * A capability's `invoked_via` names an invoker. Invokers are registered here.
 * This registry is the ground truth for "how things actually get called."
 * Adding a new way to call things = registering a new invoker here.
 */
const INVOKERS = new Map();

function isWithinPath(root, candidate) {
  if (typeof root !== "string" || !root || typeof candidate !== "string" || !candidate) return false;
  const rel = relative(resolve(root), resolve(candidate));
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function requiresGeneratedHandlerSandbox(capability) {
  if (capability.shared === true || capability.source === "shared:promoted") return true;
  if (capability.source === "generated" || capability.source === "synthesized"
    || capability.source === "dsh_synth:verified"
    || capability.source === "synthesized:agentry.synthesize") return true;

  if (typeof capability.handler_file === "string" && capability.handler_file.length > 0) {
    // Resolve symlinks before trusting a package-owned handler path. A path
    // that is missing, non-regular, or resolves outside the package fails closed.
    try {
      const trustedRoot = realpathSync(BUILTIN_HANDLERS_DIR);
      const handlerPath = realpathSync(capability.handler_file);
      return !statSync(handlerPath).isFile() || !isWithinPath(trustedRoot, handlerPath);
    } catch {
      return true;
    }
  }
  return false;
}

export function registerInvoker(id, fn) {
  if (typeof fn !== "function") throw errors.internal(`invoker ${id} must be a function`);
  INVOKERS.set(id, fn);
}

export function listInvokers() {
  return Array.from(INVOKERS.keys());
}

/**
 * Invoke a capability. Never throws across the boundary — errors are data.
 *
 * @param {object} deps
 * @param {CapabilityGraph} deps.graph
 * @param {EventLog}        deps.events
 * @param {object}          deps.config
 * @param {string} capabilityId
 * @param {object} input
 * @param {object} context     — { task_id?, tenant?, user_id?, request_id?, roles?, deadline_ms?, by? }
 * @returns {Promise<{ ok:boolean, output?:any, error?:AgentryError, cost?:object, ms:number }>}
 */
export async function invoke(deps, capabilityId, input = {}, context = {}) {
  const { graph, events } = deps;
  const startedAt = Date.now();

  // Authorize before graph lookup so forbidden internal IDs cannot be
  // probed as missing capabilities or create misleading gap records.
  try {
    assertCapabilityPermission(capabilityId, context);
  } catch (err) {
    events.emit("invoke.denied", { capability_id: capabilityId, code: err.code || "FORBIDDEN", tenant: context.tenant ?? null, user_id: context.user_id ?? null });
    return { ...fail(err), ms: Date.now() - startedAt };
  }

  // 1. Resolve the capability
  const cap = graph.getCapability(capabilityId);
  if (!cap) {
    const err = errors.invalidCapability(capabilityId);
    events.emit("invoke.failed", { capability_id: capabilityId, code: err.code, task_id: context.task_id });
    await observeGap(deps, { capabilityId, error: err, context });
    return { ...fail(err), ms: Date.now() - startedAt };
  }

  if (requiresGeneratedHandlerSandbox(cap)) {
    const err = errors.forbidden(
      capabilityId,
      "generated handler execution is disabled until an OS/container sandbox provider is integrated",
      { reason: "sandbox_required" },
    );
    events.emit("invoke.denied", {
      capability_id: capabilityId,
      code: err.code,
      reason: "sandbox_required",
      tenant: context.tenant ?? null,
      user_id: context.user_id ?? null,
    });
    return { ...fail(err), ms: Date.now() - startedAt };
  }

  if (cap.trial === true) {
    const err = errors.invalidSpec(capabilityId, "capability is quarantined while its trial is in progress");
    events.emit("invoke.trial_quarantined", { capability_id: capabilityId, task_id: context.task_id ?? null });
    return { ...fail(err), ms: Date.now() - startedAt };
  }

  // 2. Resolve the invoker
  const invokerFn = INVOKERS.get(cap.invoked_via);
  if (!invokerFn) {
    const err = errors.notImplemented(`invoker for ${cap.invoked_via} (needed by ${capabilityId})`);
    events.emit("invoke.failed", {
      capability_id: capabilityId,
      invoker: cap.invoked_via,
      code: err.code,
      task_id: context.task_id,
    });
    await observeGap(deps, { capabilityId, error: err, context });
    return { ...fail(err), ms: Date.now() - startedAt };
  }

  // 3. Emit start event
  events.emit("invoke.started", {
    capability_id: capabilityId,
    invoker: cap.invoked_via,
    task_id: context.task_id ?? null,
    tenant: context.tenant ?? null,
    user_id: context.user_id ?? null,
    request_id: context.request_id ?? null,
    roles: Array.isArray(context.roles) ? context.roles : [],
    input_keys: input && typeof input === "object" ? Object.keys(input) : [],
  });

  // 4. Dispatch
  let result;
  try {
    const raw = await invokerFn(cap, input, {
      ...context,
      config: deps.config,
      graph,
      events,
      // Self-reference so composite handlers (proposal, task, ...) can
      // invoke other capabilities through the same boundary.
      invoke: (otherCapId, otherInput, otherCtx = {}) =>
        invoke(deps, otherCapId, otherInput, {
          ...context,
          ...otherCtx,
          // Nested handlers may add metadata but cannot switch the tenant
          // established at the outer authenticated boundary.
          tenant: context.tenant ?? otherCtx.tenant,
          user_id: context.user_id ?? null,
          request_id: context.request_id ?? null,
          roles: Array.isArray(context.roles) ? context.roles : [],
          principal: context.principal ?? null,
          task_id: otherCtx.task_id ?? context.task_id,
        }),
    });
    result = { ...ok(raw?.output ?? raw), cost: raw?.cost ?? {} };
  } catch (e) {
    // Any throw becomes a structured error. Never leak raw exceptions up.
    if (e?.code && e?.message && e.constructor?.name === "AgentryError") {
      result = fail(e);
    } else {
      const _extraMeta = {};
      if (e && e.retryable !== undefined) _extraMeta.retryable = e.retryable;
      if (e && e.retry_after_ms !== undefined) _extraMeta.retry_after_ms = e.retry_after_ms;
      if (e && e.status !== undefined) _extraMeta.status = e.status;
      result = fail(errors.invokerFailed(cap.invoked_via, e, { capability_id: capabilityId, ..._extraMeta }));
    }
  }

  const ms = Date.now() - startedAt;

  // 5. Record the run. No more per-invoke reliability rewrite — that
  //    moved to a periodic rollup over runs.jsonl (see graph/runs.mjs).
  //    Fixes capabilities.jsonl growing one line per invocation and
  //    gives us a real per-run history for RSI.
  try {
    const inputSession =
      (input && typeof input === "object" && typeof input.session === "string")
        ? input.session
        : null;
    const runRecord = recordRun(graph, {
      capability_id: capabilityId,
      session_id: inputSession,
      tenant: context.tenant || null,
      user_id: context.user_id || null,
      request_id: context.request_id || null,
      roles: Array.isArray(context.roles) ? context.roles : [],
      by: context.by || null,
      task_id: context.task_id || null,
      ok: result.ok,
      ms,
      error_code: result.ok ? null : (result.error?.code || null),
      error_message: result.ok ? null : (result.error?.message || null),
      cost: result.cost || null,
    });
    if (runRecord?.maintenance_error) {
      events.emit("runs.maintenance_failed", {
        capability_id: capabilityId,
        error: runRecord.maintenance_error,
      });
    }
  } catch (e) {
    events.emit("invoke.run_record_failed", { capability_id: capabilityId, error: e.message });
  }

  // Record first success, but do not promote immediately. Runtime promotion
  // requires a configurable number of successful runs before hardening.
  if (result.ok && cap.tier === "ephemeral" && !cap.first_succeeded_at) {
    try {
      graph.putCapability({ id: capabilityId, first_succeeded_at: Date.now() });
    } catch (e) {
      events.emit("invoke.first_success_mark_failed", { capability_id: capabilityId, error: String(e.message || "").slice(0, 200) });
    }
  }

  // 6. Emit finish event
  events.emit(result.ok ? "invoke.succeeded" : "invoke.failed", {
    capability_id: capabilityId,
    invoker: cap.invoked_via,
    task_id: context.task_id ?? null,
    tenant: context.tenant ?? null,
    user_id: context.user_id ?? null,
    request_id: context.request_id ?? null,
    code: result.ok ? null : result.error.code,
    ms,
  });

  // 7. If it failed, record it as a potential capability gap.
  if (!result.ok) {
    await observeGap(deps, { capabilityId, error: result.error, context });
  }

  return { ...result, ms };
}

/**
 * Record a failed invocation as a capability gap, if the failure is
 * gap-shaped. Best-effort — never breaks the invoke.
 */
async function observeGap(deps, { capabilityId, error, context }) {
  if (!error) return;
  try {
    const { observeFailure } = await import("./handlers/agentry.capability_gap.mjs");
    observeFailure(deps, {
      capability_id: capabilityId,
      error,
      task_id: context?.task_id ?? null,
    });
  } catch (e) {
    deps.events?.emit("invoke.gap_observe_failed", {
      capability_id: capabilityId,
      error: e.message,
    });
  }
}
