import test from "node:test";
import assert from "node:assert/strict";
import { createScopedEventLog } from "../src/invoke.mjs";

test("member event views are scoped to the verified tenant and user", () => {
  const rows = [
    { id: 1, tenant_id: "tenant-a", user_id: "alice" },
    { id: 2, tenant_id: "tenant-a", user_id: "bob" },
    { id: 3, tenant_id: "tenant-b", user_id: "alice" },
    { id: 4 },
  ];
  const written = [];
  const log = { all: () => rows, emit: (kind, fields) => written.push({ kind, ...fields }) };
  const scoped = createScopedEventLog(log, {
    tenant: "tenant-a",
    principal: { tenant_id: "tenant-a", user_id: "alice", roles: ["member"] },
  });
  assert.deepEqual(scoped.all(), [rows[0]]);
  scoped.emit("private.event", { value: 1, tenant_id: "spoofed", user_id: "bob" });
  assert.deepEqual(written[0], {
    kind: "private.event", value: 1, tenant_id: "tenant-a", user_id: "alice",
  });
});

test("owner and local system contexts can inspect the global event stream", () => {
  const rows = [{ tenant_id: "tenant-a" }, { tenant_id: "tenant-b" }, {}];
  const log = { all: () => rows, emit: () => null };
  assert.deepEqual(createScopedEventLog(log, {
    principal: { tenant_id: "tenant-a", user_id: "owner", roles: ["owner"] },
  }).all(), rows);
  assert.deepEqual(createScopedEventLog(log, {}).all(), rows);
});

test("tenant-only nonprivileged contexts cannot inspect other tenant events", () => {
  const rows = [{ tenant_id: "tenant-a", user_id: null }, { tenant_id: "tenant-b", user_id: null }];
  const log = { all: () => rows, emit: () => null };
  assert.deepEqual(createScopedEventLog(log, { tenant: "tenant-a" }).all(), [rows[0]]);
});

test("member event views are empty when signed user identity is incomplete", () => {
  const log = { all: () => [{ tenant_id: "tenant-a", user_id: null }], emit: () => null };
  assert.deepEqual(createScopedEventLog(log, {
    principal: { tenant_id: "tenant-a", roles: ["member"] },
  }).all(), []);
});
