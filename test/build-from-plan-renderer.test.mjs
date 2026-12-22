import test from "node:test";
import assert from "node:assert/strict";
import { renderHandlerFromPlan } from "../src/handlers/agentry.build_from_plan.mjs";

test("build_from_plan renders worker-compatible handlers without host installer imports", () => {
  const source = renderHandlerFromPlan({
    capability: {
      id: "candidate.one", kind: "tool",
      accepts: {}, produces: { result: { type: "string" } },
      requires: { npm: ["left-pad"], capability: ["helper.one"] },
    },
    plan: [{ step: 1, verb: "emit", code: 'console.log(JSON.stringify({result:"ok"}));' }],
    glue: { pre_invoke: { lookup: { capability: "helper.two" } } },
    kernel_language: "node",
  });
  assert.doesNotMatch(source, /prepareSession|INSTALLER_PATH|node_modules\/agentry\/src\/runtime/);
  assert.match(source, /"agentry\.os"/);
  assert.match(source, /"helper\.one"/);
  assert.match(source, /"helper\.two"/);
  assert.match(source, /ctx\.invoke\("agentry\.os"/);
});
