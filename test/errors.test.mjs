import test from "node:test";
import assert from "node:assert/strict";
import { AgentryError, CODES, errors, fail } from "../src/errors.mjs";

test("AgentryError JSON preserves retry and HTTP status fields at top level", () => {
  const error = new AgentryError(CODES.RATE_LIMITED, "slow down", {
    retryable: true,
    retry_after_ms: 1500,
    status: 429,
    provider: "test",
  });
  assert.deepEqual(JSON.parse(JSON.stringify(error)), {
    error: {
      code: CODES.RATE_LIMITED,
      message: "slow down",
      retryable: true,
      retry_after_ms: 1500,
      status: 429,
      meta: {
        retryable: true,
        retry_after_ms: 1500,
        status: 429,
        provider: "test",
      },
    },
  });
});

test("AgentryError JSON omits optional top-level fields when absent", () => {
  const error = new AgentryError(CODES.INVALID_REQUEST, "bad input");
  assert.deepEqual(JSON.parse(JSON.stringify(error)), {
    error: { code: CODES.INVALID_REQUEST, message: "bad input" },
  });
});

test("known error helpers retain stable codes and metadata", () => {
  const error = errors.rateLimited("provider-x", 2500, { status: 429 });
  const json = JSON.parse(JSON.stringify(error));
  assert.equal(json.error.code, CODES.RATE_LIMITED);
  assert.equal(json.error.retry_after_ms, 2500);
  assert.equal(json.error.status, 429);
  assert.equal(json.error.meta.source, "provider-x");
});

test("fail wraps unexpected errors without losing the cause message", () => {
  const result = fail(new Error("upstream broke"));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, CODES.INTERNAL);
  assert.match(result.error.message, /upstream broke/);
});

test("invoker errors preserve the underlying failure code in metadata", () => {
  const error = errors.invokerFailed("invoker.generated_worker", new Error("worker timed out"), {
    cause_code: "HANDLER_WORKER_TIMEOUT",
  });
  assert.equal(error.toJSON().meta.cause_code, "HANDLER_WORKER_TIMEOUT");
});
