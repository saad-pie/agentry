import test from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter } from "../src/rate_limiter.mjs";

test("rate limiter enforces per-key windows and expires old buckets", () => {
  const allow = createRateLimiter({ limit: 2, windowMs: 1000, maxKeys: 100 });
  assert.equal(allow("client-a", 1000), true);
  assert.equal(allow("client-a", 1100), true);
  assert.equal(allow("client-a", 1200), false);
  assert.equal(allow("client-b", 1200), true);
  assert.equal(allow("client-a", 2100), true);
});

test("rate limiter bounds its key map", () => {
  const allow = createRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 100 });
  for (let i = 0; i < 200; i++) allow("client-" + i, 1000);
  assert.equal(allow("client-199", 1001), false);
  assert.equal(allow("client-199", 2500), true);
});
