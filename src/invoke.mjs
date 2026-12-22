// agentry/src/invoke.mjs
// The single invoke() function.
// Every side-effect in agentry goes through here. No exceptions.
//
// invoke(capabilityId, input, context) → { ok: true, output, cost, ms } | { ok: false, error }

import { errors, ok, fail } from "./errors.mjs";
import { recordRun } from "./graph/runs.mjs";

/**
 * The Invoker registry. An invoker is a function:
 *   async (capability, input, context) → { output, cost } | throws AgentryError
 *
 * A capability's `invoked_via` names an invoker. Invokers are registered here.
 * This registry is the ground truth for "how things actually get called."
 * Adding a new way to call things = registering a new invoker here.
 */
const INVOKERS = new Map();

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
 * @param {object} context     — { task_id?, tenant?, deadline_ms?, by? }
 * @returns {Promise<{ ok:boolean, output?:any, error?:AgentryError, cost?:object, ms:number }>}
 */
const MEMBER_DENIED_CAPABILITIES = new Set([
  "agentry.adopt", "agentry.agent.dsh", "agentry.approval_http", "agentry.build",
  "agentry.build_from_candidate", "agentry.build_from_plan",
  "agentry.checkpoint", "agentry.discover", "agentry.ensure",
  "agentry.mature", "agentry.promote", "agentry.proposal",
  "agentry.synthesize", "agentry.synthesize_via_dsh", "agentry.trial",
  "watcher.polling",
]);

export function isMemberCapabilityAllowed(graph, principal, requestedCapabilityId) {
  if (MEMBER_DENIED_CAPABILITIES.has(requestedCapabilityId)) return false;
  const rootId = principal?.capability_id;
  if (typeof principal.tenant_id !== "string" || !principal.tenant_id
      || typeof principal.user_id !== "string" || !principal.user_id
      || typeof rootId !== "string" || !rootId
      || !Array.isArray(principal.allowed_services)
      || !principal.allowed_services.includes(rootId)) return false;
  const pending = [rootId];
  const visited = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (id === requestedCapabilityId) return true;
    if (visited.has(id)) continue;
    if (visited.size >= 256) return false;
    visited.add(id);
    const dependencies = graph.getCapability(id)?.requires?.capability;
    if (!Array.isArray(dependencies)) continue;
    for (const dependency of dependencies) {
      if (typeof dependency === "string" && dependency.length > 0
          && dependency.length <= 256 && !visited.has(dependency)) pending.push(dependency);
    }
  }
  return false;
}

export function canonicalizeInvokeContext(context = {}) {
  if (!context.principal) {
    return { ...context, tenant: context.tenant || "local" };
  }
  return {
    ...context,
    tenant: context.principal.tenant_id || "local",
    user_id: context.principal.user_id || null,
  };
}

export function inheritInvokeContext(parent = {}, requested = {}) {
  return {
    ...parent,
    tenant: parent.principal?.tenant_id ?? parent.tenant ?? "local",
    principal: parent.principal || null,
    task_id: parent.task_id || null,
    by: typeof requested.by === "string" ? requested.by.slice(0, 128) : (parent.by || null),
  };
}

export function principalAccessClass(principal, tenant = "local") {
  if (!principal) return tenant == null || tenant === "local" ? "system" : "denied";
  if (!Array.isArray(principal.roles)) return "denied";
  if (principal.roles.some(role => ["owner", "admin", "service"].includes(role))) return "privileged";
  if (principal.roles.includes("member")) return "member";
  return "denied";
}

export function createScopedEventLog(eventLog, context = {}) {
  const principal = context.principal || null;
  const roles = Array.isArray(principal?.roles) ? principal.roles : [];
  const tenantId = principal?.tenant_id || context.tenant || "local";
  const userId = principal?.user_id || null;
  const privileged = roles.some(role => ["owner", "admin", "service"].includes(role))
    || (!principal && (context.tenant == null || context.tenant === "local"));
  return {
    emit(kind, fields = {}) {
      if (!eventLog || typeof eventLog.emit !== "function") return null;
      return eventLog.emit(kind, {
        ...(fields && typeof fields === "object" ? fields : {}),
        tenant_id: tenantId,
        user_id: userId,
      });
    },
    all() {
      if (!eventLog || typeof eventLog.all !== "function") return [];
      const events = eventLog.all();
      if (privileged) return events;
      if (roles.includes("member") && (!tenantId || !userId)) return [];
      return events.filter(event =>
        (event.tenant_id || event.tenant || "local") === tenantId
        && (event.user_id || null) === userId
      );
    },
  };
}

export async function invoke(deps, capabilityId, input = {}, context = {}) {
  context = canonicalizeInvokeContext(context);
  if (!context.session && typeof input?.session === "string" && input.session.trim()) {
    context = { ...context, session: input.session.trim() };
  }
  const { graph } = deps;
  const events = createScopedEventLog(deps.events, context);
  const startedAt = Date.now();

  // 1. Enforce a recognized verified principal before resolving or invoking a capability.
  const accessClass = principalAccessClass(context.principal, context.tenant);
  const cap = graph.getCapability(capabilityId);
  if (accessClass === "denied"
      || (accessClass === "member" && !isMemberCapabilityAllowed(graph, context.principal, capabilityId))) {
    const err = errors.forbidden(capabilityId, "member identity may invoke only its granted capability and declared dependency closure", {
      tenant_id: context.principal.tenant_id || null,
      user_id: context.principal.user_id || null,
    });
    events.emit("invoke.failed", { capability_id: capabilityId, code: err.code, task_id: context.task_id, auth_denied: true });
    return { ...fail(err), ms: Date.now() - startedAt };
  }
  if (!cap) {
    const err = errors.invalidCapability(capabilityId);
    events.emit("invoke.failed", { capability_id: capabilityId, code: err.code, task_id: context.task_id });
    await observeGap({ ...deps, events }, { capabilityId, error: err, context });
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
    await observeGap({ ...deps, events }, { capabilityId, error: err, context });
    return { ...fail(err), ms: Date.now() - startedAt };
  }

  // 3. Emit start event
  events.emit("invoke.started", {
    capability_id: capabilityId,
    invoker: cap.invoked_via,
    task_id: context.task_id ?? null,
    tenant: context.principal?.tenant_id ?? context.tenant ?? "local",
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
        invoke(deps, otherCapId, otherInput, inheritInvokeContext(context, otherCtx)),
    });
    result = { ...ok(raw?.output ?? raw), cost: raw?.cost ?? {} };
  } catch (e) {
    // Any throw becomes a structured error. Never leak raw exceptions up.
    if (e?.code && e?.message && e.constructor?.name === "AgentryError") {
      result = fail(e);
    } else {
      const _extraMeta = {};
      if (e && e.code) _extraMeta.cause_code = String(e.code).slice(0, 100);
      if (e && e.retryable !== undefined) _extraMeta.retryable = e.retryable;
      if (e && e.retry_after_ms !== undefined) _extraMeta.retry_after_ms = e.retry_after_ms;
      if (e && e.status !== undefined) _extraMeta.status = e.status;
      if (e && /^SANDBOX_/.test(String(e.code || "")) && e.details && typeof e.details === "object") {
        _extraMeta.details = e.details;
      }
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
    recordRun(graph, {
      capability_id: capabilityId,
      session_id: inputSession,
      tenant: context.principal?.tenant_id || context.tenant || "local",
      user_id: context.principal?.user_id || null,
      by: context.by || null,
      task_id: context.task_id || null,
      ok: result.ok,
      ms,
      error_code: result.ok ? null : (result.error?.code || null),
      error_message: result.ok ? null : (result.error?.message || null),
      cost: result.cost || null,
    });
  } catch (e) {
    events.emit("invoke.run_record_failed", { capability_id: capabilityId, error: e.message });
  }

  // v0.60.0-phase2.1 — mark ephemeral on first success AND fire promote
  // immediately (fire-and-forget). Runtime tick stays as backstop.
  if (result.ok && cap.tier === "ephemeral" && !cap.first_succeeded_at) {
    try {
      graph.putCapability({ id: capabilityId, first_succeeded_at: Date.now() });
      const roles = Array.isArray(context.principal?.roles) ? context.principal.roles : [];
      const canPromote = !context.principal || roles.some(role => ["owner", "admin", "service"].includes(role));
      if (canPromote) {
        const _deps = deps;
        const _capId = capabilityId;
        const _events = events;
        const promotionContext = {
          tenant: context.principal?.tenant_id ?? context.tenant ?? "local",
          principal: context.principal ?? null,
          task_id: context.task_id ?? null,
          by: "invoke.auto_promote",
        };
        setImmediate(() => {
          invoke(_deps, "agentry.promote", { capability_id: _capId }, promotionContext)
            .catch(e => _events.emit("invoke.auto_promote_failed", { capability_id: _capId, error: String(e && e.message || "").slice(0, 200) }));
        });
      } else {
        events.emit("invoke.auto_promote_skipped", { capability_id: capabilityId, reason: "member_identity" });
      }
    } catch (e) {
      events.emit("invoke.first_success_mark_failed", { capability_id: capabilityId, error: String(e.message || "").slice(0, 200) });
    }
  }

  // 6. Emit finish event
  events.emit(result.ok ? "invoke.succeeded" : "invoke.failed", {
    capability_id: capabilityId,
    invoker: cap.invoked_via,
    task_id: context.task_id ?? null,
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
