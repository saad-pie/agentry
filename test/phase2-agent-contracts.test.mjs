import test from "node:test";
import assert from "node:assert/strict";
import { validateAgentSpec } from "../src/agents/spec.mjs";
import { orderTaskPlan } from "../src/agents/task_plan.mjs";

function validSpec(overrides = {}) {
  return {
    id: "research.agent",
    version: "1.0.0",
    goal: "Research a question and verify the answer.",
    capabilities: ["web.search", "web.fetch", "report.write"],
    model_policy: {
      tier: "balanced",
      fallback_models: ["groq/model-a", "requesty/model-b"],
      consultation: { enabled: true, max_models: 2, trigger_on: ["disagreement", "verification_failed"] },
    },
    limits: { max_steps: 12, max_parallel: 2, max_retries: 1, timeout_ms: 120000 },
    approvals: { policy: "on_external_effect", require_for: ["report.write"] },
    verification: { required: true, checks: ["source.cross_check"] },
    memory_scope: "task",
    ...overrides,
  };
}

test("agent specs normalize into explicit bounded policy", () => {
  const result = validateAgentSpec(validSpec());
  assert.equal(result.ok, true);
  assert.deepEqual(result.value.capabilities, ["web.search", "web.fetch", "report.write"]);
  assert.equal(result.value.model_policy.consultation.max_models, 2);
  assert.equal(result.value.memory_scope, "task");
});

test("agent specs reject wildcard permissions and unsafe/unbounded limits", () => {
  const result = validateAgentSpec(validSpec({
    capabilities: ["*"],
    limits: { max_steps: 10000, max_parallel: 64, max_retries: 99, timeout_ms: 99999999 },
  }));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(e => e.path === "capabilities"));
  assert.ok(result.errors.some(e => e.path === "limits.max_steps"));
  assert.ok(result.errors.some(e => e.path === "limits.max_parallel"));
});

test("agent specs reject unsupported consultation triggers and approval policy", () => {
  const result = validateAgentSpec(validSpec({
    model_policy: { tier: "balanced", consultation: { enabled: true, max_models: 9, trigger_on: ["always"] } },
    approvals: { policy: "auto_approve_everything" },
  }));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(e => e.path === "model_policy.consultation.max_models"));
  assert.ok(result.errors.some(e => e.path === "model_policy.consultation.trigger_on"));
  assert.ok(result.errors.some(e => e.path === "approvals.policy"));
});

test("task DAG orders dependencies and caps parallel batches", () => {
  const agent = validateAgentSpec(validSpec()).value;
  const result = orderTaskPlan(agent, {
    nodes: [
      { id: "search_a", capability_id: "web.search" },
      { id: "search_b", capability_id: "web.search" },
      { id: "fetch", capability_id: "web.fetch", depends_on: ["search_a"] },
      { id: "report", capability_id: "report.write", depends_on: ["fetch", "search_b"] },
    ],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.layers, [["search_a", "search_b"], ["fetch"], ["report"]]);
});

test("task DAG rejects undeclared capabilities, unknown dependencies and cycles", () => {
  const agent = validateAgentSpec(validSpec()).value;
  const forbidden = orderTaskPlan(agent, { nodes: [{ id: "x", capability_id: "shell.exec" }] });
  assert.equal(forbidden.ok, false);
  const cycle = orderTaskPlan(agent, {
    nodes: [
      { id: "first", capability_id: "web.search", depends_on: ["second"] },
      { id: "second", capability_id: "web.fetch", depends_on: ["first"] },
    ],
  });
  assert.equal(cycle.ok, false);
  assert.match(cycle.errors[0].message, /cycle/);
});

test("task DAG rejects oversized or non-JSON inputs", () => {
  const agent = validateAgentSpec(validSpec()).value;
  const result = orderTaskPlan(agent, {
    nodes: [{ id: "search", capability_id: "web.search", input: { payload: "x".repeat(70000) } }],
  });
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /64 KiB/);
});

test("task DAG rejects non-JSON values and prototype-sensitive keys", () => {
  const agent = validateAgentSpec(validSpec()).value;
  const nonJson = orderTaskPlan(agent, {
    nodes: [{ id: "search", capability_id: "web.search", input: { callback() {} } }],
  });
  assert.equal(nonJson.ok, false);
  const unsafeKey = JSON.parse('{"nodes":[{"id":"search","capability_id":"web.search","input":{"__proto__":{"polluted":true}}}]}');
  const forbidden = orderTaskPlan(agent, unsafeKey);
  assert.equal(forbidden.ok, false);
  assert.match(forbidden.errors[0].message, /forbidden object key/);
});
