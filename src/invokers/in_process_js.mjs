// agentry/src/invokers/in_process_js.mjs
// The ground-truth invoker.
// A capability whose `invoked_via` is "invoker.in_process_js" is expected to
// have a companion module registered in the HANDLERS map below.
//
// This is the ONLY invoker that executes JS directly. Every other invoker
// (HTTP, MCP, browser, shell) ultimately either calls out to another process
// or delegates here. This is the floor.

import { errors } from "../errors.mjs";
import { registerInvoker } from "../invoke.mjs";
import { handlerIsolationError } from "./handler_policy.mjs";
import { runGeneratedHandler, validateWorkerRequirements, resolveGeneratedSessionId } from "./handler_worker.mjs";

/**
 * A handler is: async (input, ctx) → { output, cost? } | throws
 * The ctx has { config, graph, events, invoke, task_id, tenant, capability }.
 */
const HANDLERS = new Map();

export function registerHandler(id, fn) {
  if (typeof fn !== "function") throw errors.internal(`handler ${id} must be a function`);
  HANDLERS.set(id, fn);
}

export function listHandlers() {
  return Array.from(HANDLERS.keys());
}

/**
 * Generated handler modules are untrusted code. They must never be imported
 * into the Agentry application process. A dedicated isolated executor is
 * required before a handler_file can be run.
 */
export async function loadHandlerFromFile(id, filePath) {
  throw handlerIsolationError(id, filePath);
}

// ---- the invoker function itself ----
async function inProcessJsInvoker(cap, input, context) {
  const handlerId = cap.handler || cap.id;
  let fn = HANDLERS.get(handlerId);
  let generatedHandler = false;
  let generatedSession = null;

  // ── BATCH 14: lazy handler load ──────────────────────────────
  // Synthesized handlers are written to disk by one process (the
  // discovery loop) but may be invoked by another (the MCP server).
  // The HANDLERS map is per-process, so a fresh process will miss
  // a handler that exists on disk. When the capability carries a
  // `handler_file` pointer, load it on first miss and cache it.
  // After the first invoke, this is a plain map lookup.
  if (!fn && typeof cap.handler_file === "string" && cap.handler_file.length > 0) {
    generatedHandler = true;
    generatedSession = resolveGeneratedSessionId(context.session || input?.session, cap.id);
    context.events?.emit("invoker.handler_worker_started", {
      capability_id: cap.id,
      handler_id: handlerId,
      isolation: "bubblewrap",
    });
    fn = (workerInput, workerContext) => runGeneratedHandler({
      capability: cap,
      handlerPath: cap.handler_file,
      input: workerInput,
      context: workerContext,
      session: generatedSession,
      mode: "run",
    });
  }
  // ── END BATCH 14 ─────────────────────────────────────────────

  if (!fn) {
    throw errors.invalidSpec(cap.id, `no handler registered for "${handlerId}"`);
  }

  // If the capability declares accepts, do a minimal shape check.
  // We do NOT enforce JSON Schema yet — that comes when we have a schema kind.
  if (cap.accepts && typeof cap.accepts === "object" && !Array.isArray(cap.accepts)) {
    for (const key of Object.keys(cap.accepts)) {
      const spec = cap.accepts[key];
      const optional = spec && typeof spec === "object" && spec.optional === true;
      if (input[key] === undefined && !optional) {
        throw errors.invalidSpec(cap.id, `missing required input: ${key}`);
      }
    }
  }

  // v0.15.28 — invoker-managed session preparation.
  // Any capability that declares `requires` (npm / pip / post_install /
  // capability) has those deps installed before its handler function
  // runs. prepareSession is idempotent per (session, capId), so this
  // is cheap after the first call. Makes "capability self-contained"
  // true for seeds too, not just for synthesized handlers whose
  // template already bakes the call in.
  if (generatedHandler) {
    try {
      validateWorkerRequirements(cap, context.graph);
      const prepSession = generatedSession || resolveGeneratedSessionId(context.session || input?.session, cap.id);
      const { prepareSession } = await import("../runtime/installer.mjs");
      await prepareSession(
        { graph: context.graph, events: context.events, invoke: context.invoke, principal: context.principal },
        { capId: cap.id, session: prepSession }
      );
      context.events?.emit("invoker.session_prepared", { capability_id: cap.id, session: prepSession });
    } catch (e) {
      context.events?.emit("invoker.generated_dependency_rejected", {
        capability_id: cap.id,
        error_code: e.code || "HANDLER_DEPENDENCY_UNSUPPORTED",
        error: e.message,
      });
      throw errors.invokerFailed(cap.invoked_via, e, {
        capability_id: cap.id,
        phase: "generated_dependency_validation",
        cause_code: e.code || "HANDLER_DEPENDENCY_UNSUPPORTED",
      });
    }
  } else if (cap.requires && typeof cap.requires === "object") {
    const hasAny =
      (Array.isArray(cap.requires.npm) && cap.requires.npm.length > 0) ||
      (Array.isArray(cap.requires.pip) && cap.requires.pip.length > 0) ||
      (typeof cap.requires.post_install === "string" && cap.requires.post_install.length > 0) ||
      (Array.isArray(cap.requires.capability) && cap.requires.capability.length > 0) ||
      Boolean(cap.requires.dsh_plugin);
    if (hasAny) {
      const prepSession = input?.session || (cap.id + "-default");
      try {
        const { prepareSession } = await import("../runtime/installer.mjs");
        await prepareSession(
          { graph: context.graph, events: context.events, invoke: context.invoke, principal: context.principal },
          { capId: cap.id, session: prepSession }
        );
        context.events?.emit("invoker.session_prepared", {
          capability_id: cap.id,
          session: prepSession,
        });
      } catch (e) {
        context.events?.emit("invoker.session_prepare_failed", {
          capability_id: cap.id,
          session: prepSession,
          error: e.message,
          phase: e.phase || null,
        });
        throw errors.invokerFailed(cap.invoked_via, e, {
          capability_id: cap.id,
          phase: "prepareSession",
          cause_code: e.code || null,
        });
      }
    }
  }

  const started = Date.now();
  // Pass invoke down so composite handlers can call other capabilities
  // through the same dispatch boundary. Set by invoke.mjs in step 4.
  const raw = await fn(input, {
    ...context,
    capability: cap,
    invoke: context.invoke || null,
  });
  const ms = Date.now() - started;

  // Handler may return { output, cost } or just output.
  if (raw && typeof raw === "object" && "output" in raw) {
    return { output: raw.output, cost: { ...(raw.cost || {}), time_ms: ms } };
  }
  return { output: raw, cost: { time_ms: ms } };
}

// ---- self-register on import ----
registerInvoker("invoker.in_process_js", inProcessJsInvoker);
