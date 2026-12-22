// agentry/src/handlers/agentry.agent.dsh.mjs
// v0.40.0 — DSH headless execution with full trace.
//
// Replaces the old submit-and-poll pattern (agent.dsh) with a direct
// subprocess call to `dsh headless --json <prompt>`. The old pattern
// required a browser client to drive the agent loop; headless is
// self-contained and emits structured run events on stdout.
//
// Design:
//   - spawn dsh in an isolated kernel session (unique id per call)
//   - --json flag emits NDJSON run events on stdout
//   - events parsed line-by-line, grouped into messages/tool_calls/usage
//   - full events_raw preserved for UI rendering (chat stream, tool cards)
//   - returns { ok, exit_code, final, messages, tool_calls, events_raw, usage, stderr }
//
// The "final" field is the assistant's final text — what callers usually want.
// events_raw is the full trace — what a UI renders.
//
// Model: unorouter/qwen3.8-27b:free by default (free, no TPM wall,
// tool-call capable — see agentry's config.llm.providers.unorouter).

import { dirname } from "node:path";
import { ensurePrivateDirectory, readPrivateFile, writePrivateFile } from "../util/private_file.mjs";

const DEFAULT_TIMEOUT_MS = 180000;
const DSH_BIN = process.env.DSH_BIN || "/tmp/home/.npm/_npx/b86ed90107c62dab/node_modules/.bin/dsh";
const DSH_PROFILE = process.env.DSH_PROFILE || "headless";
const ATRIA_KEY = process.env.ATRIA_API_KEY || "";

function genSessionId() {
  return "dsh_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
}

function parseEvents(stdout) {
  const events = [];
  for (const line of String(stdout || "").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    if (t[0] !== "{") continue; // skip non-JSON junk (shouldn't be on stdout with --json)
    try {
      events.push(JSON.parse(t));
    } catch (e) {
      events.push({ type: "parse_error", raw: t.slice(0, 300), error: e.message });
    }
  }
  return events;
}

function structure(events) {
  const messages = [];
  const tool_calls = [];
  const errors = [];
  const session_info = { sessionId: null, cwd: null };
  const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0 };
  let final_text = null;
  let turn_count = 0;
  let step_count = 0;

  for (const ev of events) {
    if (!ev || typeof ev !== "object") continue;
    switch (ev.type) {
      case "session":
        session_info.sessionId = ev.sessionId || null;
        session_info.cwd = ev.cwd || null;
        break;
      case "thinking":
        messages.push({ role: "thinking", text: String(ev.text || "") });
        break;
      case "text":
        messages.push({ role: "assistant", text: String(ev.text || "") });
        break;
      case "tool_call": {
        tool_calls.push({
          callId: ev.callId || null,
          tool: ev.tool || null,
          input: ev.input || {},
          status: null,
          result: null,
        });
        break;
      }
      case "tool_result": {
        const call = tool_calls.find(t => t.callId && t.callId === ev.callId);
        if (call) {
          call.status = ev.status || null;
          call.result = ev.result || null;
        } else {
          // result without matching call — record anyway for completeness
          tool_calls.push({
            callId: ev.callId || null,
            tool: null, input: null,
            status: ev.status || null,
            result: ev.result || null,
          });
        }
        break;
      }
      case "status": {
        if (ev.phase === "turn_start") turn_count = Math.max(turn_count, Number(ev.turn || 0));
        if (ev.phase === "step_start") step_count = Math.max(step_count, Number(ev.step || 0));
        if (ev.usage) {
          usage.inputTokens += Number(ev.usage.inputTokens || 0);
          usage.outputTokens += Number(ev.usage.outputTokens || 0);
          usage.totalTokens += Number(ev.usage.totalTokens || 0);
          usage.cacheReadTokens += Number(ev.usage.cacheReadTokens || 0);
        }
        break;
      }
      case "final":
        final_text = String(ev.text || "");
        break;
      case "error":
        errors.push({
          message: String(ev.message || ev.error || "unknown"),
          code: ev.code || null,
        });
        break;
      case "parse_error":
        errors.push({ message: "parse_error: " + ev.error, code: "parse_error" });
        break;
    }
  }

  return {
    messages,
    tool_calls,
    errors,
    session_info,
    usage,
    final_text,
    turn_count,
    step_count,
  };
}

// v0.52.23 — fallback chain with per-key groq attempts + profile builder
function _buildFallbackChain() {
  const chain = [
    { provider: "requesty",  model: process.env.DSH_HEADLESS_REQUESTY_MODEL  || "nemotron-3-ultra-550b-a55b" },
    { provider: "unorouter", model: process.env.DSH_HEADLESS_UNOROUTER_MODEL || "qwen3.8-27b:free" },
  ];
  const groqModel = process.env.DSH_HEADLESS_GROQ_MODEL || "openai/gpt-oss-120b";
  const groqKeys = [
    process.env.GROQ_API_KEY,
    process.env.GROQ_API_KEY_1,
    process.env.GROQ_API_KEY_2,
    process.env.GROQ_API_KEY_3,
  ].filter(k => typeof k === "string" && k.length > 0);
  if (groqKeys.length === 0) {
    chain.push({ provider: "groq", model: groqModel, groqKey: "" });
  } else {
    for (const k of groqKeys) chain.push({ provider: "groq", model: groqModel, groqKey: k });
  }
  return chain;
}
const DSH_FALLBACK_CHAIN = _buildFallbackChain();

// v0.60.0-phase2.3.1 — tier-aware chain resolution. Prefixes tier models
// in front of the default chain. Deduped by (provider, model).
function _tierFirstChain(tierChain) {
  if (!Array.isArray(tierChain) || tierChain.length === 0) return DSH_FALLBACK_CHAIN;
  // v0.60.0-phase2.3.3 — DSH only has adapters for a fixed provider set.
  // Providers like coarena/crowllm work for agentry's llm.openai_compat
  // (direct HTTPS) but NOT for the DSH subprocess (NO_ADAPTER error).
  // Filter them out here so agent.dsh never routes a tier model DSH can't call.
  // v0.60.0-phase2.3.4 — empirical DSH-supported providers from the
  // headless cordis.patch.yml that agent.dsh writes: requesty, unorouter,
  // groq. Everything else returns NO_ADAPTER (coarena, crowllm, orcarouter,
  // google, anyrouter, ollama).
  const _DSH_SUPPORTED = new Set(["groq", "requesty", "unorouter"]);
  const seen = new Set();
  const out = [];
  for (const m of tierChain) {
    if (!_DSH_SUPPORTED.has(m.provider)) continue;
    const k = m.provider + "/" + m.model;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(m);
  }
  for (const m of DSH_FALLBACK_CHAIN) {
    // v0.60.0-phase2.3.4 — filter the append loop too. Prior version
    // appended DSH_FALLBACK_CHAIN entries unfiltered, so unorouter
    // (not in _DSH_SUPPORTED) still got routed and failed NO_ADAPTER.
    if (!_DSH_SUPPORTED.has(m.provider)) continue;
    const k = m.provider + "/" + m.model;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(m);
  }
  if (out.length === 0) {
    // Absolute fallback: filter DSH_FALLBACK_CHAIN
    return DSH_FALLBACK_CHAIN.filter(m => _DSH_SUPPORTED.has(m.provider));
  }
  return out;
}

// v0.52.24 — defaultMaxTokens raised from 2048 to 8192. Prior value was
// DSH's default chat response budget; way too small for agentic reasoning
// where each turn produces thinking + tool_calls. Symptom: model hits
// reason:"max-tokens" mid-thought, exits with empty final, chain stalls.
// 8192 fits reasoning + 2-3 tool calls per turn without truncation.
const _PROVIDERS_YAML = "      requesty:\n" +
  "        apiKeyEnv: REQUESTYAI_API_KEY\n" +
  "        api: openai-completions\n" +
  "        baseURL: https://router.requesty.ai/v1\n" +
  "        supportsDeveloperRole: false\n" +
  "        defaultMaxTokens: 8192\n" +
  "        models:\n" +
  "          - id: nemotron-3-ultra-550b-a55b\n" +
  "            displayName: nemotron-3-ultra-550b-a55b (requesty)\n" +
  "            maxTokens: 8192\n" +
  "          - id: gemma-4-31b-it\n" +
  "            displayName: gemma-4-31b-it (requesty)\n" +
  "            maxTokens: 8192\n" +
  "      unorouter:\n" +
  "        apiKeyEnv: ATRIA_API_KEY\n" +
  "        api: openai-completions\n" +
  "        baseURL: https://antigravity-seven-delta.vercel.app/v1\n" +
  "        supportsDeveloperRole: false\n" +
  "        defaultMaxTokens: 8192\n" +
  "        models:\n" +
  "          - id: qwen3.8-27b:free\n" +
  "            displayName: qwen3.8-27b:free (unorouter)\n" +
  "            maxTokens: 8192\n" +
  "      groq:\n" +
  "        apiKeyEnv: GROQ_API_KEY\n" +
  "        api: openai-completions\n" +
  "        baseURL: https://api.groq.com/openai/v1\n" +
  "        supportsDeveloperRole: false\n" +
  "        defaultMaxTokens: 8192\n" +
  "        models:\n" +
  "          - id: openai/gpt-oss-120b\n" +
  "            displayName: openai/gpt-oss-120b (groq)\n" +
  "            maxTokens: 8192\n" +
  "          - id: qwen/qwen3.8-27b\n" +
  "            displayName: qwen/qwen3.8-27b (groq)\n" +
  "            maxTokens: 8192\n";

function _buildHeadlessPatch(provider, model) {
  return "- id: llm-pi-ai\n  config:\n    providers:\n"
    + _PROVIDERS_YAML
    + "- id: agent-default-model\n"
    + "  name: \"@deepseek-ai/dsh-agent-default-model\"\n"
    + "  config:\n"
    + "    provider: " + provider + "\n"
    + "    model: " + model + "\n";
}

function _isFallbackableStderr(stderr, exit_code = null, final_text = null) {
  const s = String(stderr || "");
  // v0.60.0-phase2.3.3 — broader empty-final fallback. Prior version only
  // fell back on non-zero exit + empty final. Silent model refusal
  // (reasoning_content returned, content empty, exit_code 0) stopped the
  // chain. Now: any empty final triggers fallback, regardless of exit_code.
  {
    const _hasFinal = final_text !== null && String(final_text || "").trim().length > 0;
    if (!_hasFinal && exit_code !== null) return true;
  }
  if (!s) {
    if (exit_code !== null && exit_code !== 0) return true;
    return false;
  }
  if (/PI_AI_ERROR/.test(s) && /40[0-9]/.test(s)) return true;
  if (/\bbalance\b|\bbilling\b|insufficient|quota|top.?up|depleted/i.test(s)) return true;
  if (/Authentication Fails|invalid.*api key|api key.*invalid/i.test(s)) return true;
  if (/\b402\b|\b403\b|\b429\b/.test(s) && /PI_AI|router|provider/i.test(s)) return true;
  if (/max.?tokens|context.?length/i.test(s)) return true;
  return false;
}

export default async function agentryAgentDsh(input, ctx) {
  const roles = Array.isArray(ctx?.principal?.roles) ? ctx.principal.roles : [];
  const localSystem = !ctx?.principal && (ctx?.tenant == null || ctx.tenant === "local");
  if (!localSystem && !roles.some(role => ["owner", "admin", "service"].includes(role))) {
    const error = new Error("headless DSH execution requires owner, admin or service authorization");
    error.code = "PERMISSION_DENIED";
    throw error;
  }
  const { prompt, timeout_ms, session_id, model_tier } = input || {};
  if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
    throw new Error("agentry.agent.dsh requires prompt (non-empty string)");
  }
  const { resolveTier } = await import("../model_tiers.mjs");
  const _tierCfg = resolveTier(model_tier, { prompt });
  const _tierName = _tierCfg.label || "agentry-medium";
  const _tierDefaultTimeouts = { "agentry-weak": 90000, "agentry-medium": 180000, "agentry-strong": 360000, "agentry-frontier": 480000, fast: 90000, balanced: 180000, strong: 360000 };
  const _tierKey = _tierCfg === (await import("../model_tiers.mjs")).TIERS["agentry-weak"] ? "agentry-weak"
    : _tierCfg === (await import("../model_tiers.mjs")).TIERS["agentry-strong"] ? "agentry-strong"
    : _tierCfg === (await import("../model_tiers.mjs")).TIERS["agentry-frontier"] ? "agentry-frontier"
    : "agentry-medium";
  let _tierPrompt = prompt;
  if (_tierCfg.dsh_prefix && _tierCfg.dsh_prefix.trim()) {
    _tierPrompt = _tierCfg.dsh_prefix + "\n\n" + prompt;
  }
  // Tier-aware model chain: build from _tierCfg.models first, then default fallback
  const _tierChain = (_tierCfg.models || []).slice(0, 3).map(m => ({ provider: m.provider, model: m.model }));
  if (typeof ctx.invoke !== "function") throw new Error("agentry.agent.dsh requires ctx.invoke");

  const events_out = ctx.events;
  const started = Date.now();
  const ksess = genSessionId();
  const _defaultTimeoutForTier = _tierDefaultTimeouts[_tierKey] || _tierCfg.timeout || DEFAULT_TIMEOUT_MS;
  const timeout = Math.max(5000, Math.min(600000, Number(timeout_ms) || _defaultTimeoutForTier));

  events_out.emit("agent.dsh.started", { ksess, prompt_len: prompt.length, timeout_ms: timeout });

  // ── 1. Create kernel session ──
  // v0.48.0 — check .ok AND verify with session.get. Prior version ignored
  // the result and proceeded to spawn in a session that never existed,
  // producing "INTERNAL: unknown session: <ksess>" on shell.spawn.
  try {
    const createRes = await ctx.invoke("agentry.os", { action: "session.create", id: ksess },
      {  by: "agentry.agent.dsh" });
    if (!createRes.ok) {
      throw new Error("session.create returned ok=false: " + (createRes.error?.message || "unknown"));
    }
    const verifyRes = await ctx.invoke("agentry.os", { action: "session.get", session: ksess },
      {  by: "agentry.agent.dsh" });
    if (!verifyRes.ok) {
      throw new Error("session.create succeeded but session.get failed: " + (verifyRes.error?.message || "unknown"));
    }
    ctx.events.emit("agent.dsh.session_ready", { ksess, verified: true });
  } catch (e) {
    ctx.events.emit("agent.dsh.session_failed", { ksess, error: e.message });
    throw new Error("agentry.agent.dsh: session setup failed: " + e.message);
  }

  // ── 2. Set env vars required by DSH bundles ──
  // v0.48.2 — DSH's llm-deepseek bundle checks for DEEPSEEK_API_KEY at
  // startup BEFORE atria config takes over model routing. Setting it to a
  // dummy value satisfies the gate; atria handles actual model calls. This
  // is the same workaround as the manual `DEEPSEEK_API_KEY=dummy dsh headless`
  // test that worked earlier in the session.
  const atriaKey = ATRIA_KEY || "antigravity-free";
  const shq = (x) => "'" + String(x).replace(/'/g, "'\\''") + "'";
  try {
    await ctx.invoke("agentry.os", { action: "session.env", session: ksess, key: "DEEPSEEK_API_KEY", value: "dummy-not-used" }, {  by: "agentry.agent.dsh" });
    await ctx.invoke("agentry.os", { action: "session.env", session: ksess, key: "ATRIA_API_KEY", value: atriaKey }, {  by: "agentry.agent.dsh" });
    events_out.emit("agent.dsh.env_set", { ksess, atria_key_present: atriaKey.length > 0 });
  } catch (e) {
    events_out.emit("agent.dsh.env_set_failed", { error: e.message });
  }

  // ── 3. Spawn dsh ──
  const args = ["--profile", DSH_PROFILE, "--json"];
  if (session_id) args.push("--session-id", String(session_id));
  args.push(_tierPrompt);

  // v0.48.2 — inline env prefix on sh -c to guarantee propagation
  const requestyKey = process.env.REQUESTYAI_API_KEY || "";
  // v0.52.23 — env base + command tail hoisted; cmdStr assembled per-attempt
  // inside the fallback loop so each groq attempt uses its own key.
  const _envBase = "DEEPSEEK_API_KEY='dummy-not-used'"
    + " ATRIA_API_KEY=" + shq(atriaKey)
    + " REQUESTYAI_API_KEY=" + shq(requestyKey);
  const _cmdTail = [shq(DSH_BIN), ...args.map(shq)].join(" ");
  // v0.48.3 — self-healing DSH profile. The headless profile's patch must
  // route agent-default-model to atria (unorouter). If it's been reset to
  // [] or default, DSH falls back to deepseek-official and AUTH fails
  // against the dummy key. Verify + fix on every invocation.
  const HEADLESS_PATCH_PATH = "/tmp/home/.dsh/profiles/headless/cordis.patch.yml";
  const REQUIRED_PATCH = `- id: llm-pi-ai
  config:
    providers:
      requesty:
        apiKeyEnv: REQUESTYAI_API_KEY
        api: openai-completions
        baseURL: https://router.requesty.ai/v1
        supportsDeveloperRole: false
        defaultMaxTokens: 2048
        models:
          - id: nemotron-3-ultra-550b-a55b
            displayName: nemotron-3-ultra-550b-a55b (requesty)
            maxTokens: 2048
          - id: gemma-4-31b-it
            displayName: gemma-4-31b-it (requesty)
            maxTokens: 2048
      unorouter:
        apiKeyEnv: ATRIA_API_KEY
        api: openai-completions
        baseURL: https://antigravity-seven-delta.vercel.app/v1
        supportsDeveloperRole: false
        defaultMaxTokens: 2048
        models:
          - id: qwen3.8-27b:free
            displayName: qwen3.8-27b:free (unorouter)
            maxTokens: 2048
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: requesty
    model: nemotron-3-ultra-550b-a55b
`;

  try {
    const HEADLESS_PROFILE_DIR = dirname(HEADLESS_PATCH_PATH);
    let needsFix = true;
    try {
      const current = readPrivateFile(HEADLESS_PATCH_PATH, { rootDirectory: HEADLESS_PROFILE_DIR, maxBytes: 1024 * 1024 });
      // v0.48.6 — require EXACT provider + model strings. Prior version just
      // matched "atria" substring and skipped even when the profile had
      // qwen3.8-27b (no suffix, which 404s on atria's routing).
      if (current.includes("provider: requesty") && current.includes("model: nemotron-3-ultra-550b-a55b")) {
        needsFix = false;
      }
    } catch (error) {
      if (error.code !== "FILE_NOT_FOUND") throw error;
    }
    if (needsFix) {
      ensurePrivateDirectory(HEADLESS_PROFILE_DIR);
      writePrivateFile(HEADLESS_PATCH_PATH, REQUIRED_PATCH, { rootDirectory: HEADLESS_PROFILE_DIR });
      events_out.emit("agent.dsh.profile_healed", { path: HEADLESS_PATCH_PATH });
    }
  } catch (e) {
    events_out.emit("agent.dsh.profile_heal_failed", { error: e.message });
  }

  // v0.52.23 — fallback loop. Each attempt writes its own profile (per-
  // provider/model) and its own cmdStr (per-attempt groq key). Only
  // provider-level failures (402 billing, 401 auth, 429 quota) trigger
  // fallback — task failures fall through to the final result.
  let _final_stdout = "";
  let _final_stderr = "";
  let _final_exit_code = null;
  let _final_timed_out = false;
  let _prev_stderr = "";

  const _effectiveChain = _tierFirstChain(_tierChain);
  for (let _ai = 0; _ai < _effectiveChain.length; _ai++) {
    const _att = _effectiveChain[_ai];
    events_out.emit("agent.dsh.attempt_started", {
      attempt: _ai + 1, total: _effectiveChain.length, tier: _tierKey,
      provider: _att.provider, model: _att.model,
      previous_error: _prev_stderr.slice(-300),
    });

    // v0.56.20 — skip write when unchanged. Saves 200-400ms per synthesis
    // when the profile already matches the attempt. Fallback chain often
    // re-writes identical profiles on every call.
    try {
      const HEADLESS_PROFILE_DIR = dirname(HEADLESS_PATCH_PATH);
      ensurePrivateDirectory(HEADLESS_PROFILE_DIR);
      const _nextPatch = _buildHeadlessPatch(_att.provider, _att.model);
      let _needsWrite = true;
      try {
        const _existing = readPrivateFile(HEADLESS_PATCH_PATH, { rootDirectory: HEADLESS_PROFILE_DIR, maxBytes: 1024 * 1024 });
        if (_existing === _nextPatch) _needsWrite = false;
      } catch (error) {
        if (error.code !== "FILE_NOT_FOUND") throw error;
      }
      if (_needsWrite) {
        writePrivateFile(HEADLESS_PATCH_PATH, _nextPatch, { rootDirectory: HEADLESS_PROFILE_DIR });
        events_out.emit("agent.dsh.profile_written", { attempt: _ai + 1, bytes: _nextPatch.length });
      } else {
        events_out.emit("agent.dsh.profile_skipped_unchanged", { attempt: _ai + 1 });
      }
    } catch (e) {
      events_out.emit("agent.dsh.patch_write_failed", { attempt: _ai + 1, error: e.message });
      _prev_stderr = "patch write failed: " + e.message;
      continue;
    }

    // Build per-attempt cmdStr (groq key differs per attempt)
    const _groqForAttempt = (_att.groqKey !== undefined)
      ? _att.groqKey
      : (process.env.GROQ_API_KEY || "");
    const cmdStr = _envBase + " GROQ_API_KEY=" + shq(_groqForAttempt) + " " + _cmdTail;

    events_out.emit("agent.dsh.spawn_started", {
      ksess, attempt: _ai + 1, provider: _att.provider, prompt_len: prompt.length, cmd_len: cmdStr.length,
    });

    let spawn;
    try {
      spawn = await ctx.invoke("agentry.os", {
        action: "shell.spawn", session: ksess, cmd: "sh", args: ["-c", cmdStr], timeout_ms: timeout,
      }, {  by: "agentry.agent.dsh" });
    } catch (e) {
      events_out.emit("agent.dsh.spawn_threw", { ksess, attempt: _ai + 1, error: e.message });
      _prev_stderr = "spawn threw: " + e.message;
      continue;
    }
    if (!spawn.ok) {
      _prev_stderr = "spawn not ok: " + (spawn.error?.message || "unknown");
      continue;
    }
    const pid = spawn.output.result.pid || spawn.output.result.proc_id;
    if (!pid) {
      _prev_stderr = "spawn no pid";
      continue;
    }

    // Read loop
    let acc_out = "";
    let acc_err = "";
    let last_snap = null;
    const read_deadline = Date.now() + timeout;
    while (Date.now() < read_deadline) {
      let chunk;
      try {
        chunk = await ctx.invoke("agentry.os", {
          action: "shell.read", session: ksess, pid, wait_ms: 25000,
        }, {  by: "agentry.agent.dsh" });
      } catch (e) {
        events_out.emit("agent.dsh.read_failed", { pid, attempt: _ai + 1, error: e.message });
        break;
      }
      if (!chunk.ok) {
        events_out.emit("agent.dsh.read_not_ok", { pid, attempt: _ai + 1, error: chunk.error?.message });
        break;
      }
      const snap = chunk.output.result || {};
      acc_out += String(snap.stdout || "");
      acc_err += String(snap.stderr || "");
      last_snap = snap;
      if (snap.done === true) break;
    }

    const _timed_out = !last_snap || last_snap.done !== true;
    if (_timed_out) {
      events_out.emit("agent.dsh.timeout_no_done", {
        ksess, pid, attempt: _ai + 1, ms: Date.now() - started, accumulated_bytes: acc_out.length,
      });
      try {
        await ctx.invoke("agentry.os", { action: "shell.kill", session: ksess, pid },
          {  by: "agentry.agent.dsh" });
      } catch (e) {
        events_out.emit("agent.dsh.kill_after_timeout_failed", { pid, error: e.message });
      }
    }

    _final_stdout = acc_out;
    _final_stderr = acc_err;
    _final_exit_code = last_snap?.exit_code ?? last_snap?.exitCode ?? null;
    _final_timed_out = _timed_out;

    const _evt_so_far = parseEvents(acc_out);
    const _final_evt_so_far = _evt_so_far.find(e => e.type === "final");
    const _final_text_so_far = _final_evt_so_far ? String(_final_evt_so_far.text || "") : null;
    const _fb = _isFallbackableStderr(acc_err, _final_exit_code, _final_text_so_far);
    events_out.emit("agent.dsh.attempt_completed", {
      attempt: _ai + 1, provider: _att.provider, model: _att.model,
      exit_code: _final_exit_code, fallbackable: _fb,
      stderr_preview: acc_err.slice(-200),
    });

    if (_fb && _ai + 1 < _effectiveChain.length) {
      _prev_stderr = acc_err;
      continue;
    }
    break;
  }

  const stdout = _final_stdout;
  const stderr = _final_stderr;
  const exit_code = _final_exit_code;
  const read_loop_timed_out = _final_timed_out;

  // ── 5. Parse + structure ──
  const events = parseEvents(stdout);
  const structured = structure(events);

  const elapsed = Date.now() - started;
  // v0.52.18 — if we timed out at wrapper level BUT a final event was
  // captured, treat as success. Prior logic required exit_code === 0,
  // which is null on timeout, so valid answers were discarded.
  const has_final = structured.final_text !== null && String(structured.final_text || "").trim().length > 0;
  const ok = (exit_code === 0 || (read_loop_timed_out && has_final))
    && structured.errors.length === 0
    && !structured.errors.some(e => e.code === "parse_error");

  events_out.emit("agent.dsh.completed", {
    ksess, ok, exit_code,
    tool_calls: structured.tool_calls.length,
    messages: structured.messages.length,
    tokens: structured.usage.totalTokens,
    ms: elapsed,
  });

  // v0.48.1 — enumerate files created during this call from THREE sources:
  //   1. explicit paths in tool_calls[].input (write tool file_path, bash
  //      command string parsed for /tmp/... paths)
  //   2. DSH's session cwd (kernel session workdir)
  //   3. /tmp/agentry-scratch/ (the shared scratch dir our prompt hints use)
  // Prior version only walked cwd, missing files at absolute paths.
  const discovered_files = [];
  const seen = new Set();
  const cutoff = started - 1000;

  try {
    const fs = await import("node:fs");
    const path = await import("node:path");

    const addFile = (p) => {
      if (!p || seen.has(p)) return;
      try {
        const st = fs.statSync(p);
        if (!st.isFile() || st.size === 0) return;
        if (st.mtimeMs < cutoff) return;
        const magic = fs.readFileSync(p).slice(0, 8).toString("hex");
        discovered_files.push({ path: p, bytes: st.size, magic });
        seen.add(p);
      } catch {}
    };

    // Source 1: explicit paths in tool_calls
    const explicitPaths = new Set();
    for (const tc of structured.tool_calls || []) {
      if (!tc.input) continue;
      if (tc.input.file_path) explicitPaths.add(String(tc.input.file_path));
      if (tc.input.path) explicitPaths.add(String(tc.input.path));
      if (tc.tool === "bash" && typeof tc.input.command === "string") {
        const cmd = tc.input.command;
        for (const m of cmd.matchAll(/(\/tmp\/[^\s"'`;|&<>)]+\.(?:pdf|png|jpg|jpeg|txt|json|csv|md|py|js|sh|html|mp4|mp3|wav))/g)) {
          explicitPaths.add(m[1]);
        }
      }
    }
    for (const p of explicitPaths) addFile(p);

    // Source 2 & 3: directory walks
    const scanDirs = new Set();
    if (structured.session_info.cwd) scanDirs.add(structured.session_info.cwd);
    scanDirs.add("/tmp/agentry-scratch");

    const walk = (dir, depth) => {
      if (depth > 3) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walk(full, depth + 1); continue; }
        if (e.isFile()) addFile(full);
      }
    };
    for (const dir of scanDirs) walk(dir, 0);

    ctx.events.emit("agent.dsh.files_discovered", {
      ksess,
      count: discovered_files.length,
      paths: discovered_files.map(f => f.path),
    });
  } catch (e) {
    ctx.events.emit("agent.dsh.discover_files_failed", { error: e.message });
  }

  return {
    output: {
      ok,
      exit_code,
      timed_out: read_loop_timed_out,
      duration_ms: elapsed,
      discovered_files,
      session_id: structured.session_info.sessionId,
      cwd: structured.session_info.cwd,
      final: structured.final_text,
      messages: structured.messages,
      tool_calls: structured.tool_calls,
      events_raw: events,
      usage: structured.usage,
      turn_count: structured.turn_count,
      step_count: structured.step_count,
      stderr: stderr.slice(0, 4000),
      errors: structured.errors,
    },
    cost: { time_ms: elapsed },
  };
}
