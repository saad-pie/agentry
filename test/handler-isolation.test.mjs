import test from "node:test";
import assert from "node:assert/strict";
import { handlerIsolationError } from "../src/invokers/handler_policy.mjs";

test("generated handler execution fails closed with a stable isolation error", () => {
  const error = handlerIsolationError("candidate.one", "/tmp/generated/candidate.one.mjs");
  assert.equal(error.code, "HANDLER_ISOLATION_UNAVAILABLE");
  assert.match(error.message, /cannot execute inside the Agentry process/);
  assert.equal(error.capability_id, "candidate.one");
});

