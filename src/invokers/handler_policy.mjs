export function handlerIsolationError(capabilityId, handlerPath) {
  const error = new Error(
    `HANDLER_ISOLATION_UNAVAILABLE: generated handler "${String(capabilityId || "unknown")}" cannot execute inside the Agentry process`
  );
  error.code = "HANDLER_ISOLATION_UNAVAILABLE";
  error.capability_id = String(capabilityId || "");
  error.handler_path = String(handlerPath || "");
  return error;
}
