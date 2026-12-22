import test from "node:test";
import assert from "node:assert/strict";
import { handlerIsolationError } from "../src/invokers/handler_policy.mjs";
import { loadHandlerFromFile } from "../src/invokers/in_process_js.mjs";
import { runGeneratedHandler } from "../src/invokers/handler_worker.mjs";

test("legacy in-process generated-handler loading remains disabled", () => {
  const error = handlerIsolationError("candidate.one", "/tmp/generated/candidate.one.mjs");
  assert.equal(error.code, "HANDLER_ISOLATION_UNAVAILABLE");
  assert.match(error.message, /cannot execute inside the Agentry process/);
  assert.equal(error.capability_id, "candidate.one");
});

test("direct dynamic import of generated handlers is refused", async () => {
  await assert.rejects(
    loadHandlerFromFile("candidate.one", "/tmp/generated/candidate.one.mjs"),
    error => error.code === "HANDLER_ISOLATION_UNAVAILABLE"
  );
});

test("isolated worker validates capability and execution mode before touching files", async () => {
  await assert.rejects(
    runGeneratedHandler({}),
    error => error.code === "VALIDATION_FAILED"
  );
  await assert.rejects(
    runGeneratedHandler({ capability: { id: "candidate.one" }, mode: "debug" }),
    error => error.code === "VALIDATION_FAILED"
  );
});

test("worker capability grants are explicit and limited to the supported bridge", async () => {
  const { validateWorkerCapabilityGrants } = await import("../src/invokers/handler_worker.mjs");
  assert.deepEqual(
    Array.from(validateWorkerCapabilityGrants({
      id: "skill.one", kind: "agent_skill",
      requires: { capability: ["agentry.os", "llm.openai_compat"] },
    })).sort(),
    ["agentry.os", "llm.openai_compat"]
  );
  assert.throws(
    () => validateWorkerCapabilityGrants({
      id: "skill.two", kind: "agent_skill",
      requires: { capability: ["agentry.os", "agentry.promote", "llm.openai_compat"] },
    }),
    error => error.code === "HANDLER_CAPABILITY_DENIED"
  );
  assert.throws(
    () => validateWorkerCapabilityGrants({
      id: "skill.three", kind: "agent_skill",
      requires: { capability: ["agentry.os"] },
    }),
    error => error.code === "HANDLER_CAPABILITY_DENIED"
  );
  assert.throws(
    () => validateWorkerCapabilityGrants({
      id: "plan.external", kind: "tool",
      requires: { capability: ["agentry.os", "discovery.web_search"] },
    }),
    error => error.code === "HANDLER_CAPABILITY_DENIED"
  );
});
