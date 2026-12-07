import test from "node:test";
import assert from "node:assert/strict";
import { createRequestLimiter } from "../src/request_limiter.mjs";

test("request limiter caps active requests and releases idempotently", () => {
  const acquire = createRequestLimiter(2);
  const releaseA = acquire();
  const releaseB = acquire();
  assert.equal(typeof releaseA, "function");
  assert.equal(typeof releaseB, "function");
  assert.equal(acquire(), null);
  releaseA();
  releaseA();
  const releaseC = acquire();
  assert.equal(typeof releaseC, "function");
  assert.equal(acquire(), null);
  releaseB();
  releaseC();
  assert.equal(typeof acquire(), "function");
});
