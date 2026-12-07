// agentry/src/model_registry.mjs
// The live model registry.
//
// Refreshes from the provider's /v1/models on boot and on demand.
// Exposes predicates and selectors. NOT a static allowlist — the whole
// point is that the provider is dynamic, and this mirrors its current
// state instead of freezing it.
//
// "Free" classification:
//   - limit_type "per_week"          → free-tier unlimited (unorouter, atria, ...)
//   - limit_type "fixed_token_quota" → free but bounded
//   - limit_type "per_minute"        → Google's free tier (RPM-limited)
//   - anything else                  → NOT allowed by default
//
// A model is acceptable if it's in the current snapshot AND its limit_type
// is in the accepted set.

const ACCEPTED_LIMIT_TYPES = new Set(["per_week", "fixed_token_quota", "per_minute"]);
const MAX_REGISTRY_BYTES = 5 * 1024 * 1024;
const MAX_MODELS = 10_000;

function positiveInteger(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function triState(value) {
  return typeof value === "boolean" ? value : null;
}

function normalizeModel(model, fetchedAt) {
  if (!model || typeof model.id !== "string" || !model.id.trim() || model.id.length > 256) return null;
  return {
    id: model.id,
    provider: typeof model.provider === "string" && model.provider ? model.provider : "unknown",
    limit_type: typeof model.limit_type === "string" ? model.limit_type : null,
    rpm: positiveInteger(model.rpm),
    tpm: positiveInteger(model.tpm),
    rpd: positiveInteger(model.rpd),
    context_window: positiveInteger(model.context_window ?? model.context_length ?? model.max_context_tokens),
    max_output_tokens: positiveInteger(model.max_output_tokens ?? model.max_output),
    supports_tools: triState(model.supports_tools ?? model.tool_calling ?? model.supports_tool_calling),
    supports_structured_output: triState(model.supports_structured_output ?? model.structured_output),
    modalities: Array.isArray(model.modalities)
      ? [...new Set(model.modalities.filter(value => typeof value === "string").map(value => value.slice(0, 32)))].slice(0, 16)
      : [],
    metadata_updated_at: model.metadata_updated_at !== null && model.metadata_updated_at !== undefined && Number.isFinite(Number(model.metadata_updated_at))
      ? Number(model.metadata_updated_at)
      : fetchedAt,
  };
}

export class ModelRegistry {
  constructor({ baseUrl, apiKey, timeoutMs = 15000, maxAgeMs = 6 * 60 * 60 * 1000 }) {
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
    this.timeoutMs = Math.max(1000, Math.min(60_000, Number(timeoutMs) || 15000));
    this.maxAgeMs = Math.max(60_000, Number(maxAgeMs) || 6 * 60 * 60 * 1000);
    this.models = new Map();      // id → normalized provider metadata
    this.fetchedAt = null;
    this.fetchError = null;
  }

  async refresh() {
    const url = `${this.baseUrl.replace(/\/+$/, "")}/models`;
    try {
      const res = await fetch(url, {
        headers: { authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) {
        this.fetchError = `HTTP ${res.status}`;
        return { ok: false, error: this.fetchError };
      }
      const declaredLength = Number(res.headers?.get?.("content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > MAX_REGISTRY_BYTES) {
        throw new Error("provider model registry response exceeds 5 MiB");
      }
      const raw = await res.text();
      if (Buffer.byteLength(raw, "utf8") > MAX_REGISTRY_BYTES) {
        throw new Error("provider model registry response exceeds 5 MiB");
      }
      const data = JSON.parse(raw);
      if (!data || !Array.isArray(data.data) || data.data.length > MAX_MODELS) {
        throw new Error("provider returned an invalid model registry payload");
      }
      const fetchedAt = Date.now();
      const nextModels = new Map();
      for (const rawModel of data.data) {
        const model = normalizeModel(rawModel, fetchedAt);
        if (!model) continue;
        nextModels.set(model.id, model);
      }
      if (nextModels.size === 0) {
        throw new Error("provider returned an empty or unusable model registry");
      }
      this.models = nextModels;
      this.fetchedAt = fetchedAt;
      this.fetchError = null;
      return { ok: true, count: this.models.size };
    } catch (e) {
      this.fetchError = e.message;
      return { ok: false, error: e.message };
    }
  }

  /** Is this exact model id present and free-classified? */
  accepts(modelId) {
    const m = this.models.get(modelId);
    if (!m) return false;
    if (!m.limit_type) return false;
    return ACCEPTED_LIMIT_TYPES.has(m.limit_type);
  }

  /** Filter helper: all models matching a predicate. */
  candidates(predicate = () => true) {
    const out = [];
    for (const m of this.models.values()) {
      if (!m.limit_type) continue;
      if (!ACCEPTED_LIMIT_TYPES.has(m.limit_type)) continue;
      if (predicate(m)) out.push(m);
    }
    return out;
  }

  fromProvider(provider) {
    return this.candidates(m => m.provider === provider);
  }

  pick(predicate) {
    for (const m of this.models.values()) {
      if (!m.limit_type) continue;
      if (!ACCEPTED_LIMIT_TYPES.has(m.limit_type)) continue;
      if (predicate(m)) return m;
    }
    return null;
  }

  metadata(modelId) {
    return this.models.get(modelId) || null;
  }

  supports(modelId, feature) {
    const model = this.models.get(modelId);
    if (!model) return null;
    if (feature === "tools") return model.supports_tools;
    if (feature === "structured_output") return model.supports_structured_output;
    return null;
  }

  validateChain(chain = [], { requireTools = false, requiredContext = 0 } = {}) {
    return chain.map(entry => {
      const model = this.models.get(entry.model) || null;
      if (!model) return { ...entry, eligible: false, reason: "model_not_in_snapshot" };
      if (model.provider !== entry.provider) return { ...entry, eligible: false, reason: "provider_mismatch" };
      if (!ACCEPTED_LIMIT_TYPES.has(model.limit_type)) return { ...entry, eligible: false, reason: "quota_class_not_accepted" };
      if (requireTools && model.supports_tools === false) return { ...entry, eligible: false, reason: "tools_unsupported" };
      if (requiredContext > 0 && model.context_window !== null && model.context_window < requiredContext) {
        return { ...entry, eligible: false, reason: "context_window_too_small" };
      }
      return {
        ...entry,
        eligible: true,
        reason: model.supports_tools === null && requireTools ? "eligible_feature_support_unknown" : null,
        metadata: model,
      };
    });
  }

  snapshot() {
    const ageMs = this.fetchedAt === null ? null : Math.max(0, Date.now() - this.fetchedAt);
    return {
      fetched_at: this.fetchedAt,
      age_ms: ageMs,
      stale: ageMs === null || ageMs > this.maxAgeMs,
      count: this.models.size,
      error: this.fetchError,
      missing_context_window: [...this.models.values()].filter(model => model.context_window === null).length,
      unknown_tool_support: [...this.models.values()].filter(model => model.supports_tools === null).length,
      by_provider: this.candidates().reduce((acc, m) => {
        acc[m.provider] = (acc[m.provider] || 0) + 1;
        return acc;
      }, {}),
    };
  }
}
