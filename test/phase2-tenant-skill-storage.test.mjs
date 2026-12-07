import test from "node:test";
import assert from "node:assert/strict";
import { renderSkillHandler } from "../src/handlers/synthesize/render/skill.mjs";

test("generated skill conversation storage uses the invoking runtime data directory", () => {
  const source = renderSkillHandler({
    capability: { id: "test.skill", kind: "agent_skill", accepts: {}, produces: {} },
    skill: { name: "test", body: "test body" },
    llm: {},
    input_map: {},
  });
  assert.match(source, /ctx\?\.config\?\.dir/);
  assert.match(source, /loadHistory\(conversationId, ctx\)/);
  assert.match(source, /appendTurn\(conversationId, .*ctx\)/);
  assert.doesNotMatch(source, /const CONV_DIR = join\(STATE_DIR/);
});
