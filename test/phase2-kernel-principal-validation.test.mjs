import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/kernel/sessions.mjs";

test("principal-scoped session identity rejects control characters and oversized identifiers", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-kernel-principal-validation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new SessionStore({ root });
  assert.throws(() => store.forPrincipal({ tenant_id: "tenant\nA", user_id: "alice" }));
  assert.throws(() => store.forPrincipal({ tenant_id: "tenant-a", user_id: "x".repeat(257) }));
});
