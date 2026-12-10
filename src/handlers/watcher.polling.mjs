// agentry/src/handlers/watcher.polling.mjs
import { invoke } from "../invoke.mjs";
import { link, RELATIONS } from "../graph/edges.mjs";
import { acquireOperationLock } from "../operation_lock.mjs";

const watchStores = new WeakMap();
const fallbackWatches = new Map();

function watchStore(graph) {
  if (!graph || (typeof graph !== "object" && typeof graph !== "function")) return fallbackWatches;
  let store = watchStores.get(graph);
  if (!store) {
    store = new Map();
    watchStores.set(graph, store);
  }
  return store;
}

export function getWatches(graph) { return watchStore(graph); }
export function clearWatches(graph) { watchStore(graph).clear(); }

const REASON_SEP = "::";

// reason format: "<gap.id>::<source>" (new)
//                or "<gap.id>"         (legacy)
function extractGapId(reason) {
  if (typeof reason !== "string" || !reason) return null;
  if (reason.includes(REASON_SEP)) {
    return reason.split(REASON_SEP)[0];
  }
  if (reason.startsWith("gap:")) return reason;
  return null;
}

export default async function watcherPolling(input, ctx) {
  const { source, query, interval_ms, dedupe_key, on_new, reason } = input || {};
  if (!source) throw new Error("watcher.polling requires source (a discovery capability id)");
  if (!query) throw new Error("watcher.polling requires query");
  if (!interval_ms || interval_ms < 1000) throw new Error("watcher.polling requires interval_ms >= 1000");
  if (!dedupe_key) throw new Error("watcher.polling requires dedupe_key");
  if (!on_new) throw new Error("watcher.polling requires on_new (a notify capability id)");
  if (!source.startsWith("discovery.") && source !== "agentry.discover") {
    throw new Error("watcher.polling source must be a discovery.* capability");
  }
  if (!on_new.startsWith("notify.")) {
    throw new Error("watcher.polling on_new must be a notify.* capability");
  }

  if (!ctx.graph.getCapability(source)) throw new Error(`watcher.polling: unknown source ${source}`);
  if (!ctx.graph.getCapability(on_new)) throw new Error(`watcher.polling: unknown on_new ${on_new}`);

  const id = `watch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const watch = {
    id, kind: "watch_instance",
    source, query, interval_ms, dedupe_key, on_new,
    seen_ids: [], last_poll_at: null, last_error: null,
    created_by: ctx.task_id || "agentry.runtime",
    created_by_tenant_id: ctx.principal?.tenant_id || ctx.tenant || ctx.config?.tenantId || null,
    created_by_user_id: ctx.principal?.user_id || ctx.user_id || null,
    created_by_request_id: ctx.principal?.request_id || ctx.request_id || null,
    reason: reason || "unspecified",
    created_at: Date.now(), updated_at: Date.now(),
  };

  ctx.graph.putCapability({ ...watch, invoked_via: null, accepts: null, produces: null });
  getWatches(ctx.graph).set(id, watch);

  ctx.events.emit("watch.created", {
    watch_id: id, source, on_new, interval_ms, reason: watch.reason,
    task_id: ctx.task_id ?? null,
  });

  return { output: { watch_id: id, state: watch } };
}

export function dueWatches(now = Date.now(), graph = null) {
  const due = [];
  for (const w of getWatches(graph).values()) {
    const next = Number(w.next_poll_at) || 0;
    const last = Number(w.last_poll_at) || 0;
    if (next ? now >= next : now - last >= w.interval_ms) due.push(w);
  }
  return due;
}

async function pollWatchUnlocked(deps, watch) {
  const { graph, events } = deps;
  const startedAt = Date.now();
  const tenantId = deps.config?.tenantId || "local";
  const servicePrincipal = {
    tenant_id: tenantId,
    user_id: deps.config?.userId || "agentry:watcher",
    roles: ["service"],
    // A watcher is a narrowly scoped service principal: it may invoke only
    // the discovery source and notification target recorded on this watch.
    allowed_services: [watch.source, watch.on_new],
    request_id: `watch:${watch.id}`,
  };
  const serviceContext = {
    task_id: null,
    tenant: tenantId,
    user_id: servicePrincipal.user_id,
    request_id: servicePrincipal.request_id,
    roles: servicePrincipal.roles,
    principal: servicePrincipal,
    by: "runtime.watcher",
  };
  let candidates = [];
  let errorMsg = null;
  let errorMeta = null;

  try {
    const result = await invoke(deps, watch.source, { query: watch.query, limit: 30 }, serviceContext);
    if (result.ok && Array.isArray(result.output?.candidates)) {
      candidates = result.output.candidates;
    } else if (result.ok && result.output?.results && typeof result.output.results === "object") {
      // v0.23.6 — agentry.discover shape: { results: { source: [items] } }
      // Flatten into a single candidate list so the rest of the watcher
      // (dedupe, watch_result, notify) sees uniform items.
      const flat = [];
      for (const [src, items] of Object.entries(result.output.results)) {
        if (!Array.isArray(items)) continue;
        for (const it of items) {
          if (it && typeof it === "object") flat.push({ ...it, source: it.source || src });
        }
      }
      candidates = flat;
    } else if (!result.ok) {
      errorMsg = `${result.error.code}: ${result.error.message}`;
      errorMeta = (result.error && result.error.meta) || null;
    }
  } catch (e) {
    errorMsg = e.message;
    errorMeta = { retryable: e && e.retryable === true, retry_after_ms: e && e.retry_after_ms };
  }

  const seen = new Set(watch.seen_ids || []);
  const fresh = [];
  for (const c of candidates) {
    const key = computeDedupe(watch.dedupe_key, c);
    if (!key) continue;
    if (!seen.has(key)) { fresh.push({ key, candidate: c }); seen.add(key); }
  }

  const _now = Date.now();
  const _retry_after_ms = errorMeta && errorMeta.retry_after_ms ? Number(errorMeta.retry_after_ms) : null;
  const _shouldDefer = Boolean(errorMsg && (_retry_after_ms !== null || (errorMeta && errorMeta.retryable === true)));
  // Retryable/transient errors do not consume the permanent-failure budget.
  const _consecutive = errorMsg
    ? Number(watch.consecutive_failures || 0) + (_shouldDefer ? 0 : 1)
    : 0;
  const _next_poll_at = _now + (_shouldDefer
    ? (_retry_after_ms !== null ? _retry_after_ms : (Number(watch.interval_ms) || 60000))
    : (Number(watch.interval_ms) || 60000));
  // Retryable failures (including 429s) are deferred, not counted toward
  // permanent retirement. Non-retryable failures retain the 3-strike cap.
  const _shouldRetire = _consecutive >= 3 && !_shouldDefer;
  const updated = {
    ...watch,
    seen_ids: Array.from(seen).slice(-10000),
    last_poll_at: _now,
    next_poll_at: _next_poll_at,
    last_error: errorMsg,
    consecutive_failures: _consecutive,
    updated_at: _now,
  };
  if (_shouldDefer) {
    events.emit("watch.rate_limit_deferred", {
      watch_id: watch.id, source: watch.source,
      retry_after_ms: _retry_after_ms,
      next_poll_in_ms: _next_poll_at - _now,
      consecutive_failures: _consecutive,
    });
  }
  graph.putCapability({
    id: watch.id, kind: "watch_instance",
    seen_ids: updated.seen_ids,
    last_poll_at: updated.last_poll_at,
    next_poll_at: updated.next_poll_at,
    last_error: updated.last_error,
    consecutive_failures: _consecutive,
    updated_at: updated.updated_at,
  });
  getWatches(graph).set(watch.id, updated);
  if (_shouldRetire) {
    try {
      graph.retireCapability(watch.id, "consecutive_failures_" + _consecutive);
      getWatches(graph).delete(watch.id);
      events.emit("watch.retired_after_failures", {
        watch_id: watch.id, source: watch.source,
        consecutive_failures: _consecutive,
        last_error: String(errorMsg || "").slice(0, 200),
      });
    } catch (e) {
      events.emit("watch.retire_failed", { watch_id: watch.id, error: e.message });
    }
  }

  events.emit("watch.polled", {
    watch_id: watch.id, source: watch.source,
    candidates: candidates.length, fresh: fresh.length,
    error: errorMsg, ms: Date.now() - startedAt,
  });

  // Persist fresh candidates as a `watch_result` node so the discovery
  // loop can turn them into a proposal on its next tick. The watch node
  // carries only seen_ids; the candidate objects live here.
  if (fresh.length > 0) {
    const resultId = `watch_result:${watch.id}:${Date.now()}`;
    const gapId = extractGapId(watch.reason);
    graph.putCapability({
      id: resultId,
      kind: "watch_result",
      watch_id: watch.id,
      gap_id: gapId,
      source: watch.source,
      candidates: fresh.map(f => f.candidate),
      created_at: Date.now(),
    });
    if (gapId) {
      try {
        link(graph, {
          from: resultId,
          to: gapId,
          relation: RELATIONS.WATCH_RESULT_FOR_GAP,
          meta: { source: watch.source, candidate_count: fresh.length },
        });
      } catch (e) {
        events.emit("watch.edge_write_failed", {
          watch_result_id: resultId, gap_id: gapId, error: e.message,
        });
      }
    }
    events.emit("watch.result_recorded", {
      watch_result_id: resultId,
      watch_id: watch.id,
      gap_id: gapId,
      source: watch.source,
      candidates: fresh.length,
    });
  }

  // v0.15.21: one batched notify per poll, not one per candidate.
  // Previously a watch that returned 30 fresh candidates sent 30
  // emails. Now it sends one email listing all of them. The
  // on_new handler may still fan out if it wants to; this layer
  // does not.
  let notified = 0;
  if (fresh.length > 0) {
    try {
      const notifyResult = await invoke(deps, watch.on_new, {
        subject: `[agentry] ${fresh.length} new from ${watch.source}`,
        body_markdown: renderBatch(watch, fresh),
        priority: "normal",
        candidate_count: fresh.length,
        candidate_ids: fresh
          .map(f => f.candidate?.id || f.candidate?.url || null)
          .filter(Boolean),
      }, serviceContext);
      if (notifyResult.ok) {
        notified = 1;
        events.emit("watch.notified", {
          watch_id: watch.id,
          source: watch.source,
          candidate_count: fresh.length,
        });
      } else {
        events.emit("watch.notify_failed", {
          watch_id: watch.id,
          error: String(notifyResult.error?.message || "notification returned not-ok").slice(0, 200),
        });
      }
    } catch (e) {
      events.emit("watch.notify_failed", { watch_id: watch.id, error: e.message });
    }
  }

  return { polled: true, candidates: candidates.length, fresh: fresh.length, notified, error: errorMsg };
}

function computeDedupe(expr, obj) {
  const parts = expr.split("+").map(s => s.trim());
  const values = [];
  for (const part of parts) {
    let v = obj;
    for (const p of part.split(".")) v = v?.[p];
    if (v !== undefined && v !== null) values.push(String(v));
  }
  return values.length ? values.join("|") : null;
}

function renderBatch(watch, fresh) {
  const lines = [];
  lines.push(`**Watch:** \`${watch.id}\``);
  lines.push(`**Source:** \`${watch.source}\``);
  lines.push(`**New candidates:** ${fresh.length}`);
  lines.push("");
  for (const { candidate } of fresh) {
    const id = candidate?.id || candidate?.url || "(unknown id)";
    const name = candidate?.name || candidate?.title || null;
    const url = candidate?.url || null;
    const desc = (candidate?.description || candidate?.snippet || "").slice(0, 140);
    lines.push(`- \`${id}\``);
    if (name && name !== id) lines.push(`  - name: ${name}`);
    if (url && url !== id) lines.push(`  - url: ${url}`);
    if (desc) lines.push(`  - ${desc}`);
  }
  return lines.join("\n");
}


export async function pollWatch(deps, watch) {
  const graph = deps?.graph;
  if (!graph?.dir || typeof watch?.id !== "string" || !watch.id) {
    throw new Error("watcher.polling requires a graph directory and watch ID");
  }

  // A scheduler must never execute a watch record loaded from another
  // tenant's graph/runtime. Missing ownership is rejected in tenant-scoped
  // runtimes; legacy ownerless watches remain usable only in local mode.
  const runtimeTenant = typeof deps.config?.tenantId === "string"
    ? deps.config.tenantId
    : "local";
  const ownerTenant = watch.created_by_tenant_id;
  if (runtimeTenant !== "local" && ownerTenant !== runtimeTenant) {
    deps.events?.emit("watch.poll_denied", {
      watch_id: watch.id,
      reason: ownerTenant ? "tenant_mismatch" : "owner_tenant_missing",
      tenant: runtimeTenant,
      owner_tenant: ownerTenant || null,
    });
    return { skipped: true, reason: ownerTenant ? "tenant_mismatch" : "owner_tenant_missing", watch_id: watch.id };
  }
  if (ownerTenant && ownerTenant !== runtimeTenant) {
    deps.events?.emit("watch.poll_denied", {
      watch_id: watch.id,
      reason: "tenant_mismatch",
      tenant: runtimeTenant,
      owner_tenant: ownerTenant,
    });
    return { skipped: true, reason: "tenant_mismatch", watch_id: watch.id };
  }

  const validSource = typeof watch.source === "string"
    && (watch.source.startsWith("discovery.") || watch.source === "agentry.discover");
  const validNotify = typeof watch.on_new === "string" && watch.on_new.startsWith("notify.");
  if (!validSource || !validNotify
    || (typeof graph.getCapability === "function"
      && (!graph.getCapability(watch.source) || !graph.getCapability(watch.on_new)))) {
    deps.events?.emit("watch.poll_denied", {
      watch_id: watch.id,
      reason: "invalid_service_target",
      tenant: runtimeTenant,
    });
    return { skipped: true, reason: "invalid_service_target", watch_id: watch.id };
  }

  const release = acquireOperationLock({
    dir: graph.dir,
    namespace: "watch-poll",
    key: JSON.stringify([runtimeTenant, watch.id]),
  });
  if (!release) {
    return { skipped: true, reason: "in_progress_elsewhere", watch_id: watch.id };
  }
  try {
    return await pollWatchUnlocked(deps, watch);
  } finally {
    release();
  }
}
