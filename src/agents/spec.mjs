// Declarative agent contract. This module validates intent and policy only;
// it does not execute model output or grant capabilities.
const ID = /^[a-z][a-z0-9._-]{1,127}$/;
const TIERS = new Set(["auto", "fast", "balanced", "strong", "reasoning"]);
const APPROVAL_POLICIES = new Set(["never", "on_write", "on_external_effect", "always"]);
const CONSULT_TRIGGERS = new Set(["low_confidence", "high_impact", "disagreement", "verification_failed"]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function add(errors, path, message) {
  errors.push({ path, message });
}

export function validateAgentSpec(input) {
  const errors = [];
  if (!isRecord(input)) return { ok: false, errors: [{ path: "$", message: "agent spec must be an object" }] };

  if (typeof input.id !== "string" || !ID.test(input.id)) add(errors, "id", "must be a stable lowercase identifier");
  if (typeof input.version !== "string" || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(input.version)) add(errors, "version", "must be a semantic version");
  if (typeof input.goal !== "string" || !input.goal.trim() || input.goal.length > 2000) add(errors, "goal", "must be 1-2000 characters");

  const capabilities = input.capabilities;
  if (!Array.isArray(capabilities) || capabilities.length === 0) {
    add(errors, "capabilities", "must contain at least one exact capability ID");
  } else {
    if (capabilities.some(id => typeof id !== "string" || !ID.test(id))) add(errors, "capabilities", "must contain valid exact capability IDs; wildcards are forbidden");
    if (new Set(capabilities).size !== capabilities.length) add(errors, "capabilities", "must not contain duplicates");
  }

  const model = input.model_policy;
  if (!isRecord(model)) {
    add(errors, "model_policy", "is required");
  } else {
    if (!TIERS.has(model.tier)) add(errors, "model_policy.tier", "must be auto, fast, balanced, strong, or reasoning");
    if (model.fallback_models !== undefined) {
      if (!Array.isArray(model.fallback_models) || model.fallback_models.length > 5 ||
          model.fallback_models.some(m => typeof m !== "string" || !/^[a-zA-Z0-9._:/-]{2,160}$/.test(m))) {
        add(errors, "model_policy.fallback_models", "must be up to five provider/model identifiers");
      }
    }
    if (model.consultation !== undefined) {
      const c = model.consultation;
      if (!isRecord(c)) add(errors, "model_policy.consultation", "must be an object");
      else {
        if (typeof c.enabled !== "boolean") add(errors, "model_policy.consultation.enabled", "must be boolean");
        if (!Number.isInteger(c.max_models) || c.max_models < 0 || c.max_models > 3) add(errors, "model_policy.consultation.max_models", "must be an integer from 0 to 3");
        if (!Array.isArray(c.trigger_on) || c.trigger_on.some(x => !CONSULT_TRIGGERS.has(x))) add(errors, "model_policy.consultation.trigger_on", "contains an unsupported consultation trigger");
      }
    }
  }

  const limits = input.limits;
  if (!isRecord(limits)) add(errors, "limits", "is required");
  else {
    const ranges = { max_steps: [1, 100], max_parallel: [1, 8], max_retries: [0, 3], timeout_ms: [1000, 900000] };
    for (const [key, [min, max]] of Object.entries(ranges)) {
      if (!Number.isInteger(limits[key]) || limits[key] < min || limits[key] > max) add(errors, "limits." + key, `must be an integer from ${min} to ${max}`);
    }
  }

  const approvals = input.approvals;
  if (!isRecord(approvals) || !APPROVAL_POLICIES.has(approvals.policy)) add(errors, "approvals.policy", "must be never, on_write, on_external_effect, or always");
  if (isRecord(approvals) && approvals.require_for !== undefined &&
      (!Array.isArray(approvals.require_for) || approvals.require_for.some(x => typeof x !== "string" || !ID.test(x)))) {
    add(errors, "approvals.require_for", "must be a list of exact capability IDs");
  }

  const verification = input.verification;
  if (!isRecord(verification) || typeof verification.required !== "boolean") add(errors, "verification.required", "must be boolean");
  if (isRecord(verification) && verification.checks !== undefined &&
      (!Array.isArray(verification.checks) || verification.checks.some(x => typeof x !== "string" || !ID.test(x)))) {
    add(errors, "verification.checks", "must be a list of exact check IDs");
  }

  if (input.memory_scope !== undefined && !["task", "agent"].includes(input.memory_scope)) {
    add(errors, "memory_scope", "must be task or agent; tenant/user scope is assigned by the runtime");
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    value: {
      id: input.id,
      version: input.version,
      goal: input.goal.trim(),
      description: typeof input.description === "string" ? input.description.slice(0, 2000) : "",
      capabilities: [...capabilities],
      model_policy: {
        tier: model.tier,
        fallback_models: [...(model.fallback_models || [])],
        consultation: model.consultation ? {
          enabled: model.consultation.enabled,
          max_models: model.consultation.max_models,
          trigger_on: [...model.consultation.trigger_on],
        } : { enabled: false, max_models: 0, trigger_on: [] },
      },
      limits: { ...limits },
      approvals: {
        policy: approvals.policy,
        require_for: [...(approvals.require_for || [])],
      },
      verification: {
        required: verification.required,
        checks: [...(verification.checks || [])],
      },
      memory_scope: input.memory_scope || "task",
    },
  };
}
