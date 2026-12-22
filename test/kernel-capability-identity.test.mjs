import test from "node:test";
import assert from "node:assert/strict";
import { resolveKernelCapabilityId } from "../src/handlers/agentry.os.mjs";

test("kernel assertion preserves the verified outer capability grant", () => {
  assert.equal(resolveKernelCapabilityId({
    principal: { capability_id: "generated.skill" },
    capability: { id: "agentry.os" },
  }), "generated.skill");
});

test("direct kernel invocation falls back to its own capability id", () => {
  assert.equal(resolveKernelCapabilityId({
    principal: {},
    capability: { id: "agentry.os" },
  }), "agentry.os");
});

test("kernel assertion has no capability identity without a trusted context", () => {
  assert.equal(resolveKernelCapabilityId({}), null);
});
