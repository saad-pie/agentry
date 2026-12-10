import test from "node:test";
import assert from "node:assert/strict";
import {
  assertToolPermission,
  assertCapabilityPermission,
} from "../src/mcp/authorization.mjs";

const member = {
  tenant_id: "tenant-a",
  user_id: "user-a",
  roles: ["member"],
  allowed_services: ["calendar.read"],
};

test("member may use only the intended read tools and invoke entry point", () => {
  for (const tool of ["reason", "check", "search", "status", "trace", "invoke"]) {
    assert.doesNotThrow(() => assertToolPermission(member, tool));
  }
  for (const tool of ["promote", "delete", "admin", "unknown"]) {
    assert.throws(() => assertToolPermission(member, tool), { code: "FORBIDDEN" });
  }
});

test("member service access requires an exact service grant", () => {
  assert.doesNotThrow(() =>
    assertCapabilityPermission("calendar.read", { principal: member })
  );
  for (const service of [
    "calendar.write",
    "calendar",
    "calendar.read.extra",
    "other.read",
    "agentry.privileged",
  ]) {
    assert.throws(
      () => assertCapabilityPermission(service, { principal: member }),
      { code: "FORBIDDEN" },
      service
    );
  }
});

test("wildcard grants never authorize arbitrary services", () => {
  const wildcardPrincipal = { ...member, allowed_services: ["*"] };
  assert.throws(
    () => assertCapabilityPermission("calendar.read", { principal: wildcardPrincipal }),
    { code: "FORBIDDEN" }
  );
});

test("service role can invoke but cannot use general MCP tools", () => {
  const service = {
    tenant_id: "tenant-a",
    user_id: "service-a",
    roles: ["service"],
    allowed_services: ["calendar.read"],
  };
  assert.doesNotThrow(() => assertToolPermission(service, "invoke"));
  for (const tool of ["reason", "search", "promote"]) {
    assert.throws(() => assertToolPermission(service, tool), { code: "FORBIDDEN" });
  }
  assert.doesNotThrow(() =>
    assertCapabilityPermission("calendar.read", { principal: service })
  );
  assert.throws(
    () => assertCapabilityPermission("calendar.write", { principal: service }),
    { code: "FORBIDDEN" }
  );
});

test("unknown and empty roles fail closed; owner/admin retain privileged access", () => {
  for (const roles of [[], ["guest"], ["member", "guest"]]) {
    assert.throws(
      () => assertCapabilityPermission("calendar.read", {
        principal: { ...member, roles, allowed_services: [] },
      }),
      { code: "FORBIDDEN" }
    );
  }
  for (const role of ["owner", "admin"]) {
    const privileged = { ...member, roles: [role], allowed_services: [] };
    assert.doesNotThrow(() => assertToolPermission(privileged, "promote"));
    assert.doesNotThrow(() =>
      assertCapabilityPermission("calendar.write", { principal: privileged })
    );
  }
});
