import test from "node:test";
import assert from "node:assert/strict";
import { handlerIsolationError } from "../src/invokers/handler_policy.mjs";
import { loadHandlerFromFile } from "../src/invokers/in_process_js.mjs";
import agentryTrial from "../src/handlers/agentry.trial.mjs";

test("generated handler execution fails closed with a stable isolation error", () => {
  const error = handlerIsolationError("candidate.one", "/tmp/generated/candidate.one.mjs");
  assert.equal(error.code, "HANDLER_ISOLATION_UNAVAILABLE");
  assert.match(error.message, /cannot execute inside the Agentry process/);
  assert.equal(error.capability_id, "candidate.one");
});

test("dynamic generated-handler loading is refused instead of importing into Agentry", async () => {
  await assert.rejects(
    loadHandlerFromFile("candidate.one", "/tmp/generated/candidate.one.mjs"),
    error => error.code === "HANDLER_ISOLATION_UNAVAILABLE"
  );
});

test("trial refuses generated code before reading or importing the handler file", async () => {
  const events = [];
  const result = await agentryTrial(
    { capability_id: "candidate.trial", handler_path: "/tmp/untrusted/candidate.mjs" },
    { invoke: async () => ({ ok: true }), events: { emit: (name, data) => events.push({ name, data }) } },
  );
  assert.equal(result.output.ok, false);
  assert.equal(result.output.phase, "isolation");
  assert.equal(result.output.error_code, "HANDLER_ISOLATION_UNAVAILABLE");
  assert.equal(events[0].name, "trial.isolation_unavailable");
});
