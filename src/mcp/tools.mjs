// agentry/src/mcp/tools.mjs
// v0.61.x — DSH-native capability tools, including session-level output recovery. No chat.
// No discover-as-MCP-tool. DSH drives; agentry serves.
//
// Tools:
//   reason   — reasoner (kept; DSH uses it when stuck)
//   check    — does this capability exist? returns matches or gap
//   search   — raw adapter fan-out, DSH picks adapters
//   build    — synthesize from DSH-chosen candidate
//   invoke   — run a capability
//   status   — list live capabilities
//   trace    — events for a capability

import { registerTool } from "./server.mjs";
import { validateOutputContract } from "../handlers/synthesize/validate/output-contract.mjs";
import { assertToolPermission } from "./authorization.mjs";

async function requestDeps(deps, ctx, toolName) {
  const principal = ctx?.principal;
  if (principal) assertToolPermission(principal, toolName);
  if (typeof deps.forPrincipal === "function") {
    if (!principal?.tenant_id || !principal?.user_id) throw new Error("authenticated tenant and user principal required");
    const runtime = await deps.forPrincipal(principal);
    if (typeof runtime.invoke !== "function") throw new Error("tenant runtime does not expose an invocation boundary");
    return { scoped: { ...runtime, invoke: (id, input, callContext = {}) => runtime.invoke(id, input, {
      ...callContext, tenant: principal.tenant_id, user_id: principal.user_id,
      request_id: principal.request_id, roles: principal.roles, principal,
    }) }, tenantId: principal.tenant_id };
  }
  if (principal?.tenant_id) throw new Error("refusing to use a shared runtime for an authenticated principal; configure TenantRuntimeRegistry");
  return { scoped: deps, tenantId: "mcp" };
}


export function registerAgentryTools(deps) {
  // ───────── reason ─────────
  registerTool({
    name: "reason",
    description: "Ask agentry's reasoner to diagnose a failure or gap. Deep path (Groq tool loop with web_search/fetch_url) by default. Returns structured analysis: what's missing, immediate action, candidate fixes. Use when you're stuck.",
    inputSchema: {
      type: "object",
      properties: {
        failure: { type: "string", description: "What went wrong." },
        intent: { type: "string", description: "Original user intent." },
        attempted: { type: "array", items: { type: "string" }, description: "Strategies already tried." },
        depth: { type: "string", enum: ["deep", "fast"], description: "Default 'deep'." },
      },
      required: ["failure"],
    },
  }, async (args, ctx) => {
    const { scoped, tenantId } = await requestDeps(deps, ctx, "reason");
    const depth = args.depth || "deep";
    if (depth === "deep") {
      try {
        const r = await scoped.invoke("agentry.reason.deep", args, { tenant: tenantId, by: "mcp.reason" });
        if (r.ok) return { content: [{ type: "text", text: JSON.stringify({ ...r.output, depth_used: "deep" }, null, 2) }] };
      } catch (e) {}
    }
    const r = await scoped.invoke("agentry.reason", args, { tenant: tenantId, by: "mcp.reason.fast" });
    if (!r.ok) return { content: [{ type: "text", text: `reason failed: ${r.error?.code}: ${r.error?.message}` }], isError: true };
    return { content: [{ type: "text", text: JSON.stringify({ ...r.output, depth_used: "fast" }, null, 2) }] };
  });

  // ───────── check ─────────
  registerTool({
    name: "check",
    description: "Does agentry have a capability for this intent? Returns {exists:true, capability_id, matches:[...]} when one or more candidates match — YOU pick which to invoke. Returns {exists:false, gap_id, capability_id} when nothing matches; a gap is auto-created and you should call search() next.",
    inputSchema: {
      type: "object",
      properties: {
        intent_or_id: { type: "string", description: "Natural language intent OR exact capability id." },
        wanted_kind: { type: "string", description: "Optional kind hint ('tool', 'web', 'notify', ...)." },
      },
      required: ["intent_or_id"],
    },
  }, async (args, ctx) => {
    const { scoped, tenantId } = await requestDeps(deps, ctx, "check");
    if (typeof scoped.graph.invalidateCache === "function") scoped.graph.invalidateCache();
    const r = await scoped.invoke("agentry.check", args, { tenant: tenantId, by: "mcp.check" });
    if (!r.ok) return { content: [{ type: "text", text: JSON.stringify({ exists: false, error: { code: r.error?.code, message: r.error?.message } }, null, 2) }], isError: true };
    return { content: [{ type: "text", text: JSON.stringify(r.output, null, 2) }] };
  });

  // ───────── search ─────────
  registerTool({
    name: "search",
    description: "Search external registries. Returns RAW results grouped by adapter — no ranking, no filtering, no recommendation. YOU read them and pick one, then call build(). Adapters: npm, pypi, crates, gomod, maven, nuget, agentskills_code, clawhub, hermes_atlas, dsh_plugins, github, web, mcp.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Natural language search query." },
        adapters: { type: "array", items: { type: "string" }, description: "Optional subset of adapter names. Omit to search all." },
        limit: { type: "number", description: "Max results per adapter, default 10." },
      },
      required: ["query"],
    },
  }, async (args, ctx) => {
    const { scoped, tenantId } = await requestDeps(deps, ctx, "search");
    const r = await scoped.invoke("agentry.search", args, { tenant: tenantId, by: "mcp.search" });
    if (!r.ok) return { content: [{ type: "text", text: JSON.stringify({ error: { code: r.error?.code, message: r.error?.message } }, null, 2) }], isError: true };
    return { content: [{ type: "text", text: JSON.stringify(r.output, null, 2) }] };
  });

  // ───────── build ─────────
  registerTool({
    name: "build",
    description: "Synthesize a capability from a candidate YOU chose. Pass gap_id (from check()) and one full candidate object (from search()). Agentry synthesizes the handler, trials it against magic bytes, and adopts on success. Returns {ok:true, capability_id, handler_path} or {ok:false, reason}.",
    inputSchema: {
      type: "object",
      properties: {
        gap_id: { type: "string", description: "The gap_id from check() when exists was false." },
        candidate: { type: "object", description: "Full candidate object from search()." },
        wanted_kind: { type: "string", description: "Optional kind hint." },
        model_tier: { type: "string", enum: ["auto", "agentry-weak", "agentry-medium", "agentry-strong", "agentry-frontier"], description: "Quality tier. Default 'auto' (agentry classifies). Manual prefix always wins." },
      },
      required: ["gap_id", "candidate"],
    },
  }, async (args, ctx) => {
    const { scoped, tenantId } = await requestDeps(deps, ctx, "build");
    const r = await scoped.invoke("agentry.build_from_candidate", args, { tenant: tenantId, by: "mcp.build" });
    if (!r.ok) return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: { code: r.error?.code, message: r.error?.message } }, null, 2) }], isError: true };
    return { content: [{ type: "text", text: JSON.stringify(r.output, null, 2) }] };
  });

  // ───────── build_from_plan ─────────
  registerTool({
    name: "build_from_plan",
    description: "v0.58.6 — STRONG-MODEL fast path. YOU write the plan (prepare/execute/emit code blocks). Agentry renders the handler, trials it, and adopts on pass. 15-30s vs 45-75s for build(). Use this when you can read the package README and write working code yourself. Use build() only for background/weak-model synthesis.",
    inputSchema: {
      type: "object",
      properties: {
        gap_id: { type: "string", description: "Gap id from check(). Optional if capability_id provided." },
        capability_id: { type: "string", description: "Desired capability id. Optional if gap_id provided." },
        candidate: { type: "object", description: "Candidate object from search(). Used for kind/source hints." },
        model_tier: { type: "string", enum: ["auto", "agentry-weak", "agentry-medium", "agentry-strong", "agentry-frontier"], description: "Quality tier hint. Default 'auto'. Manual prefix wins. Stored on capability as tier_hint for downstream promotion." },
        plan_spec: {
          type: "object",
          description: "The plan. Shape: { accepts, produces, requires, plan:[{verb, code}], accept_spec }",
          properties: {
            accepts: { type: "object" },
            produces: { type: "object" },
            requires: { type: "object" },
            kernel_language: { type: "string" },
            plan: { type: "array", items: { type: "object", properties: { verb: { type: "string" }, code: { type: "string" } }, required: ["code"] } },
            accept_spec: { type: "object" },
          },
          required: ["accepts", "produces", "plan"],
        },
      },
      required: ["plan_spec"],
    },
  }, async (args, ctx) => {
    const { scoped, tenantId } = await requestDeps(deps, ctx, "build_from_plan");
    if (typeof scoped.graph.invalidateCache === "function") scoped.graph.invalidateCache();
    const r = await scoped.invoke("agentry.build_from_plan", args, { tenant: tenantId, by: "mcp.build_from_plan" });
    if (!r.ok) return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: { code: r.error?.code, message: r.error?.message } }, null, 2) }], isError: true };
    return { content: [{ type: "text", text: JSON.stringify(r.output, null, 2) }], isError: r.output?.ok === false };
  });

  // ───────── invoke ─────────
  registerTool({
    name: "invoke",
    description: "Run a capability by id. Returns {ok, output, error, ms}. Input shape depends on the capability — use status() or check() to see accepts/produces.",
    inputSchema: {
      type: "object",
      properties: {
        capability_id: { type: "string" },
        input: { type: "object" },
      },
      required: ["capability_id"],
    },
  }, async (args, ctx) => {
    const { scoped, tenantId } = await requestDeps(deps, ctx, "invoke");
    if (typeof scoped.graph.invalidateCache === "function") scoped.graph.invalidateCache();
    const r = await scoped.invoke(args.capability_id, args.input || {}, { tenant: tenantId, by: "mcp.invoke" });
    return {
      content: [{ type: "text", text: JSON.stringify({
        ok: r.ok,
        output: r.output || null,
        error: r.error ? { code: r.error.code, message: r.error.message } : null,
        ms: r.ms,
      }, null, 2) }],
      isError: !r.ok,
    };
  });

  // ───────── recover ─────────
  // Session-level feedback loop: validate the actual result, recover locally,
  // or ask Agentry to improve the reusable capability contract/implementation.
  registerTool({
    name: "recover",
    description: "Report that a capability's output did not meet the user's actual requirement. Provide the observed output and required_output contract. Use strategy='local' when you can repair the result yourself, or strategy='improve' to ask Agentry to upgrade and logically re-test the capability. Re-execution happens only when safe_to_retry=true.",
    inputSchema: {
      type: "object",
      properties: {
        capability_id: { type: "string" },
        intent: { type: "string" },
        input: { type: "object" },
        output: { type: "object" },
        required_output: {
          type: "object",
          description: "{required: string[], types: {field: string|url|file_ref|...}, forbidden: string[], produces: object}",
          properties: {
            required: { type: "array", items: { type: "string" } },
            forbidden: { type: "array", items: { type: "string" } },
            types: { type: "object" },
            equals: { type: "object" },
            contains: { type: "object" },
            produces: { type: "object" },
          },
        },
        strategy: { type: "string", enum: ["assess", "local", "improve"] },
        model_tier: { type: "string", enum: ["auto", "agentry-weak", "agentry-medium", "agentry-strong", "agentry-frontier"] },
        safe_to_retry: { type: "boolean" },
        task_id: { type: "string" },
        conversation_id: { type: "string" },
      },
      required: ["capability_id", "intent", "output", "required_output"],
    },
  }, async (args, ctx) => {
    const { scoped, tenantId } = await requestDeps(deps, ctx, "recover");
    const strategy = args.strategy || "assess";
    if (!["assess", "local", "improve"].includes(strategy)) {
      return { content: [{ type: "text", text: JSON.stringify({
        ok: false, satisfied: false, code: "INVALID_RECOVERY_STRATEGY",
        message: "strategy must be assess, local, or improve.",
      }) }], isError: true };
    }
    if (typeof scoped.graph.invalidateCache === "function") scoped.graph.invalidateCache();
    const cap = scoped.graph.getCapability(args.capability_id);
    if (!cap || cap.retired_at) {
      return { content: [{ type: "text", text: JSON.stringify({ ok: false, code: "CAPABILITY_NOT_FOUND", capability_id: args.capability_id }) }], isError: true };
    }
    const evaluation = validateOutputContract(args.output, args.required_output);
    if (evaluation.failures.some(f => f.code === "OUTPUT_CONTRACT_INVALID" || f.code === "OUTPUT_CONTRACT_EMPTY")) {
      return { content: [{ type: "text", text: JSON.stringify({
        ok: false, satisfied: false, code: "INVALID_OUTPUT_CONTRACT", evaluation,
      }, null, 2) }], isError: true };
    }
    if (evaluation.ok) {
      return { content: [{ type: "text", text: JSON.stringify({ ok: true, satisfied: true, action: "none", capability_id: args.capability_id, evaluation }) }] };
    }

    const missing = evaluation.failures.map(f => f.path);
    scoped.events.emit("capability.feedback_received", {
      capability_id: args.capability_id,
      task_id: args.task_id || null,
      conversation_id: args.conversation_id || null,
      intent: String(args.intent).slice(0, 500),
      unmet_paths: missing,
      output_keys: Object.keys(args.output || {}).slice(0, 50),
      strategy,
    });

    if (strategy === "local" || strategy === "assess") {
      return { content: [{ type: "text", text: JSON.stringify({
        ok: true, satisfied: false,
        action: strategy === "local" ? "local_recovery" : "choose_recovery",
        capability_id: args.capability_id,
        evaluation,
        guidance: strategy === "local"
          ? "Repair the current result with available deterministic tools. Do not rebuild the capability if the conversion can be completed locally. Report the final result back through recover to validate it."
          : "You can repair this result locally, or call recover again with strategy='improve' to ask Agentry to upgrade the reusable capability.",
      }, null, 2) }] };
    }

    const _produces = args.required_output?.produces;
    if (! _produces || typeof _produces !== "object" || Array.isArray(_produces) || Object.keys(_produces).length === 0) {
      return { content: [{ type: "text", text: JSON.stringify({
        ok: false, satisfied: false, code: "PRODUCES_SCHEMA_REQUIRED",
        message: "For a reusable upgrade, provide required_output.produces as the complete new output schema. Include every required output field and omit fields that should no longer be returned.",
        evaluation,
      }, null, 2) }], isError: true };
    }
    const _schemaKeys = new Set(Object.keys(_produces));
    const _missingSchema = (args.required_output.required || [])
      .map(path => String(path).split(".")[0]).filter(path => !_schemaKeys.has(path));
    const _forbiddenStillDeclared = (args.required_output.forbidden || [])
      .map(path => String(path)).filter(path => !path.includes(".") && _schemaKeys.has(path));
    if (_missingSchema.length || _forbiddenStillDeclared.length) {
      return { content: [{ type: "text", text: JSON.stringify({
        ok: false, satisfied: false, code: "PRODUCES_SCHEMA_MISMATCH",
        missing_required_fields: [...new Set(_missingSchema)],
        forbidden_fields_still_declared: [...new Set(_forbiddenStillDeclared)],
        message: "The complete produces schema must include all required output fields and exclude forbidden fields.",
        evaluation,
      }, null, 2) }], isError: true };
    }

    const rubric = [
      "Improve capability " + args.capability_id + " for this user intent: " + String(args.intent).slice(0, 1000),
      "The observed output failed these requirements: " + JSON.stringify(evaluation.failures),
      "Required output contract: " + JSON.stringify(args.required_output),
      "Preserve existing working behaviour while implementing the missing output contract.",
    ].join("\n");
    const improved = await scoped.invoke("agentry.promote", {
      capability_id: args.capability_id,
      model_tier: args.model_tier || "auto",
      output_contract: args.required_output,
      improvement_rubric: rubric,
    }, { tenant: tenantId, by: "mcp.recover", task_id: args.task_id });
    if (!improved.ok || !improved.output?.promoted) {
      return { content: [{ type: "text", text: JSON.stringify({
        ok: false, satisfied: false, action: "improvement_failed",
        capability_id: args.capability_id,
        promotion: improved.output || null,
        error: improved.error ? { code: improved.error.code, message: improved.error.message } : null,
        evaluation,
      }, null, 2) }], isError: true };
    }

    if (args.safe_to_retry !== true || !args.input || typeof args.input !== "object" || Array.isArray(args.input)) {
      return { content: [{ type: "text", text: JSON.stringify({
        ok: true, satisfied: false, action: "capability_improved",
        capability_id: args.capability_id,
        promotion: improved.output,
        replayed: false,
        note: args.safe_to_retry === true
          ? "Capability upgraded. Original task was not replayed because the original input was not supplied."
          : "Capability upgraded. Original task was not replayed because safe_to_retry was not explicitly true.",
      }, null, 2) }] };
    }

    const retried = await scoped.invoke(args.capability_id, args.input, {
      tenant: tenantId, by: "mcp.recover.retry", task_id: args.task_id,
    });
    if (!retried.ok) {
      return { content: [{ type: "text", text: JSON.stringify({
        ok: false, satisfied: false, action: "capability_improved_retry_failed",
        capability_id: args.capability_id, promotion: improved.output,
        error: { code: retried.error?.code || "INVOKE_FAILED", message: retried.error?.message || "retry failed" },
      }, null, 2) }], isError: true };
    }
    const retriedEvaluation = validateOutputContract(retried.output, args.required_output);
    return { content: [{ type: "text", text: JSON.stringify({
      ok: retriedEvaluation.ok, satisfied: retriedEvaluation.ok,
      action: retriedEvaluation.ok ? "recovered" : "improved_but_contract_still_fails",
      capability_id: args.capability_id,
      promotion: improved.output,
      replayed: true,
      output: retried.output,
      evaluation: retriedEvaluation,
    }, null, 2) }], isError: !retriedEvaluation.ok };
  });

  // ───────── status ─────────
  registerTool({
    name: "status",
    description: "List every live capability with accepts/produces. Use before deciding to invoke or build.",
    inputSchema: {
      type: "object",
      properties: {
        verbose: { type: "boolean", description: "Default true. Include per-capability list." },
      },
    },
  }, async (args, ctx) => {
    const { scoped } = await requestDeps(deps, ctx, "status");
    if (typeof scoped.graph.invalidateCache === "function") scoped.graph.invalidateCache();
    const caps = scoped.graph.capabilities();
    const invokable = [];
    const SKIP = new Set(["agent","edge","capability_gap","watch_instance","proposal","synthesis_attempt","task","message"]);
    for (const c of caps.values()) {
      if (c.retired_at || !c.invoked_via || SKIP.has(c.kind)) continue;
      invokable.push({ id: c.id, kind: c.kind, accepts: c.accepts || null, produces: c.produces || null });
    }
    invokable.sort((a, b) => a.id.localeCompare(b.id));
    const out = { count: invokable.length };
    if (args?.verbose !== false) out.invokable = invokable;
    return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
  });

  // ───────── trace ─────────
  registerTool({
    name: "trace",
    description: "Reconstruct the event timeline for a capability. Useful for debugging builds and trials.",
    inputSchema: {
      type: "object",
      properties: {
        capability_id: { type: "string" },
        gap_id: { type: "string" },
        limit: { type: "number", description: "Default 1000." },
      },
    },
  }, async (args, ctx) => {
    const { scoped, tenantId } = await requestDeps(deps, ctx, "trace");
    if (typeof scoped.graph.invalidateCache === "function") scoped.graph.invalidateCache();
    const r = await scoped.invoke("agentry.trace", {
      capability_id: args.capability_id,
      gap_id: args.gap_id,
      limit: Math.min(Number(args.limit) || 1000, 2000),
    }, { tenant: tenantId, by: "mcp.trace" });
    if (!r.ok) return { content: [{ type: "text", text: JSON.stringify({ error: { code: r.error?.code, message: r.error?.message } }, null, 2) }], isError: true };
    return { content: [{ type: "text", text: JSON.stringify(r.output, null, 2) }] };
  });
}
