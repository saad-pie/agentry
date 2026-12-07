import test from "node:test";
import assert from "node:assert/strict";
import { loadAuthBridgeConfig, isAllowedAuthOrigin } from "../src/runtime/auth_bridge_config.mjs";

test("auth bridge refuses to start without an injected DSH admin token", () => {
  assert.throws(
    () => loadAuthBridgeConfig({}),
    error => error.message.includes("DSH_ADMIN_TOKEN is required")
  );
});

test("auth bridge accepts an injected admin token and exact origin allowlist", () => {
  const config = loadAuthBridgeConfig({
    DSH_ADMIN_TOKEN: "injected-test-token",
    AUTH_BRIDGE_ALLOWED_ORIGINS: "https://app.example, http://localhost:3000,https://app.example",
  });
  assert.equal(config.dshAdminToken, "injected-test-token");
  assert.deepEqual(config.allowedOrigins, ["https://app.example", "http://localhost:3000"]);
  assert.equal(isAllowedAuthOrigin("https://app.example", config.allowedOrigins), true);
  assert.equal(isAllowedAuthOrigin("https://evil.example", config.allowedOrigins), false);
});

test("auth bridge rejects malformed or non-origin allowlist entries", () => {
  assert.throws(
    () => loadAuthBridgeConfig({ DSH_ADMIN_TOKEN: "x", AUTH_BRIDGE_ALLOWED_ORIGINS: "https://example.com/path" }),
    /exact HTTP\(S\) origins/
  );
  assert.throws(
    () => loadAuthBridgeConfig({ DSH_ADMIN_TOKEN: "x", AUTH_BRIDGE_ALLOWED_ORIGINS: "not a url" }),
    /valid origins/
  );
});
