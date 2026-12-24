// agentry/src/runtime.mjs
import { CapabilityGraph } from "./graph.mjs";
import { EventLog } from "./events.mjs";
import { loadConfig } from "./config.mjs";
import { loadSeed } from "./seed.mjs";
import { invoke } from "./invoke.mjs";
import { startRollupTimer } from "./graph/runs.mjs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import "./invokers/in_process_js.mjs";
import "./handlers/_register.mjs";
import * as watcher from "./handlers/watcher.polling.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

export class Runtime {
  constructor(opts = {}) {
    this.config = opts.config || loadConfig();
    this.tenantId = this.config.tenantId || "local";
    this.rollupTimer = null;
    this.graph = new CapabilityGraph({ dir: this.config.dir });
    this.events = new EventLog({ dir: this.config.dir });
    this.deps = { graph: this.graph, events: this.events, config: this.config };
    this.running = false;
    this.tickTimer = null;
    this.tickCount = 0;
  }

  async boot() {
    this.events.emit("runtime.boot.started", { dir: this.config.dir });

    // v0.56.31 — auto-compact capabilities.jsonl if oversized. Fold-on-read
    // only uses the last line per id, so compacting to one line per id is
    // semantically identical. Runs before seed/watches load so the faster
    // file is what everything downstream reads. Idempotent, safe, no-op
    // below 10 MB.
    try {
      const _compact = this.graph.compact();
      if (_compact.compacted) {
        this.events.emit("runtime.boot.compacted", _compact);
      }
    } catch (e) {
      this.events.emit("runtime.boot.compact_failed", { error: String(e.message || e).slice(0, 300) });
    }

    // v0.56.36 — rotate events.jsonl at boot if oversized. Same threshold
    // concept as graph.compact but different strategy: events are facts, so
    // archive oldest chunk verbatim rather than fold. Full history preserved.
    try {
      const _rot = this.events.rotate();
      if (_rot.rotated) {
        this.events.emit("runtime.boot.events_rotated", _rot);
      }
    } catch (e) {
      this.events.emit("runtime.boot.events_rotate_failed", { error: String(e.message || e).slice(0, 300) });
    }

    // v0.56.42 — retire legacy agent.dsh + agent.dsh_poll if still live.
    // They used the DeepSeek Harness business API, which silently returns
    // "done" without producing real artifacts. Superseded by agentry.agent.dsh
    // (headless, returns final/messages/tool_calls synchronously).
    // v0.58.0 — retire planning/task/message caps. Their handlers are
    // deleted; graph nodes would dangle otherwise. status() would list
    // them, DSH could try to invoke, get ENOENT.
    for (const _legacyId of [
      "agentry.agent.plan",
      "agentry.agent.task",
      "agentry.agent.boot",
      "agentry.task.run",
      "agentry.message.send",
      "agentry.message.read",
      "agentry.chat",
      "agentry.approval_http",
    ]) {
      try {
        const _cap = this.graph.getCapability(_legacyId);
        if (_cap && !_cap.retired_at) {
          this.graph.retireCapability(_legacyId, "v0.58.0: chat is lookup-only, DSH is the brain; handler removed");
          this.events.emit("runtime.boot.legacy_retired", { capability_id: _legacyId });
        }
      } catch (_e) {
        this.events.emit("runtime.boot.legacy_retire_failed", { capability_id: _legacyId, error: String(_e.message || _e).slice(0, 200) });
      }
    }

    for (const _legacyId of ["agent.dsh", "agent.dsh_poll"]) {
      try {
        const _cap = this.graph.getCapability(_legacyId);
        if (_cap && !_cap.retired_at) {
          this.graph.retireCapability(_legacyId, "v0.56.42: superseded by agentry.agent.dsh; silent success without artifact");
          this.events.emit("runtime.boot.legacy_retired", { capability_id: _legacyId });
        }
      } catch (_e) {
        this.events.emit("runtime.boot.legacy_retire_failed", { capability_id: _legacyId, error: String(_e.message || _e).slice(0, 200) });
      }
    }

    const seedResult = loadSeed({
      graph: this.graph,
      events: this.events,
      seedDir: join(__dirname, "..", "seed"),
    });
    this.events.emit("runtime.boot.seeded", seedResult);
    // v0.61.x — migrate the existing promotion capability's input contract.
    // loadSeed is intentionally insert-only, so changing seed/054 alone does
    // not update already-persisted graph nodes.
    try {
      const _promote = this.graph.getCapability("agentry.promote");
      if (_promote && !_promote.retired_at) {
        const _accepts = { ...(_promote.accepts || {}) };
        const _added = [];
        if (!_accepts.output_contract) {
          _accepts.output_contract = { type: "object", optional: true };
          _added.push("output_contract");
        }
        if (!_accepts.improvement_rubric) {
          _accepts.improvement_rubric = { type: "string", optional: true };
          _added.push("improvement_rubric");
        }
        if (_added.length > 0) {
          this.graph.putCapability({ id: "agentry.promote", accepts: _accepts });
          this.events.emit("runtime.capability_schema_migrated", {
            capability_id: "agentry.promote", added_fields: _added,
          });
        }
      }
    } catch (e) {
      this.events.emit("runtime.capability_schema_migration_failed", {
        capability_id: "agentry.promote", error: String(e.message || e).slice(0, 200),
      });
    }


    watcher.clearWatches(this.graph);
    for (const cap of this.graph.capabilities().values()) {
      if (cap.kind === "watch_instance") watcher.getWatches(this.graph).set(cap.id, cap);
    }
    this.events.emit("runtime.boot.watches_loaded", { count: watcher.getWatches(this.graph).size });

    // v0.16.1 — periodic reliability rollup over runs.jsonl.
    if (this.rollupTimer) clearInterval(this.rollupTimer);
    this.rollupTimer = startRollupTimer(
      this.graph,
      this.events,
      Number(process.env.AGENTRY_ROLLUP_MS) || 300000
    );

    this.events.emit("runtime.boot.completed", {
      capabilities: this.graph.capabilities().size,
      watches: watcher.getWatches(this.graph).size,
    });

    return {
      capabilities: this.graph.capabilities().size,
      watches: watcher.getWatches(this.graph).size,
      seeded: seedResult,
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.events.emit("runtime.started", { tick_ms: this.config.runtime.pollTickMs });
    this._scheduleTick(0);
  }

  stop() {
    this.running = false;
    if (this.tickTimer) clearTimeout(this.tickTimer);
    this.tickTimer = null;
    if (this.rollupTimer) clearInterval(this.rollupTimer);
    this.rollupTimer = null;
    this.events.emit("runtime.stopped", { tick_count: this.tickCount });
  }

  _scheduleTick(delayMs) {
    if (!this.running) return;
    this.tickTimer = setTimeout(() => this._tick().catch(e => {
      this.events.emit("runtime.tick.error", { error: e.message });
    }).finally(() => this._scheduleTick(this.config.runtime.pollTickMs)), delayMs);
  }

  async _tick() {
    this.tickCount++;
    const now = Date.now();
    this.events.emit("runtime.tick", { n: this.tickCount, at: now });

    // v0.52.1 — read watches from graph each tick instead of the in-process
    // Map. Prior version used watcher.dueWatches(now) which iterates the
    // module-level `watches` Map. That Map is populated at Runtime.boot()
    // and by watcherPolling() on create — but in practice only ~10 of 100
    // watches were ever visible to _tick, so 90 sat with last_poll_at=null
    // for hours. Reading from graph is cross-process safe and reflects
    // ground truth (capabilities.jsonl). Cost is one invalidateCache +
    // one fold per tick — same work as boot(), negligible at our scale.
    if (typeof this.graph.invalidateCache === "function") this.graph.invalidateCache();
    const due = [];
    for (const cap of this.graph.capabilities().values()) {
      if (cap.kind !== "watch_instance") continue;
      if (cap.retired_at) continue;
      // v0.52.2 — skip watches whose source is not a real discovery capability.
      // Legacy watches (pre-v0.15.5) have source:"unknown" from graph.putCapability
      // default and were never polled until v0.52.1 exposed them. They fail on
      // every poll and eat file I/O on 62880-line capabilities.jsonl. Skip here
      // AND retire in the cleanup script; skip is defense in depth.
      const src = String(cap.source || "");
      if (!/^(discovery|agentry)\./.test(src)) continue;
      const interval = Number(cap.interval_ms) || 300000;
      const last = Number(cap.last_poll_at) || 0;
      if (now - last >= interval) due.push(cap);
    }
    if (!due.length) return;

    const max = this.config.runtime.watchMaxConcurrent;
    const batch = due.slice(0, max);
    const results = await Promise.allSettled(batch.map(w => watcher.pollWatch(this.deps, w)));
    const summary = results.map((r, i) => ({
      watch_id: batch[i].id,
      ok: r.status === "fulfilled",
      ...(r.status === "fulfilled" ? r.value : { error: r.reason?.message }),
    }));
    this.events.emit("runtime.tick.watches_polled", { count: batch.length, summary });
  }

  invoke(capabilityId, input, context = {}) {
    return invoke(this.deps, capabilityId, input, context);
  }
  createWatch(spec) {
    return this.invoke("watcher.polling", spec, { tenant: this.tenantId, user_id: this.config.userId || undefined, by: "runtime" });
  }
  notify(spec, channel = "notify.console") {
    return this.invoke(channel, spec, { tenant: this.tenantId, user_id: this.config.userId || undefined, by: "runtime" });
  }
}
