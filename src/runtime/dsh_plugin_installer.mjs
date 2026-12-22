// DSH plugin installation is deliberately fail-closed until it can run
// inside an isolated profile workspace with controlled package egress.
// The previous implementation spawned the DSH CLI in the trusted Agentry
// process and inherited application secrets while executing package scripts.

export async function installDshPlugin({ profile = "headless", spec } = {}) {
  if (typeof spec !== "string" || !spec.trim() || spec.length > 512) {
    return {
      ok: false,
      reason: "INVALID_SPEC",
      detail: "plugin spec must be a non-empty string no longer than 512 characters",
      retried: false,
    };
  }
  if (typeof profile !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(profile)) {
    return {
      ok: false,
      reason: "CONFIG_INVALID",
      detail: "DSH profile name must contain only letters, numbers, underscores or hyphens",
      retried: false,
    };
  }
  return {
    ok: false,
    reason: "PLUGIN_INSTALL_ISOLATION_UNAVAILABLE",
    detail: "refusing to execute DSH plugin package scripts in the trusted Agentry process; isolated profile execution and controlled registry egress are not yet available",
    retried: false,
  };
}
