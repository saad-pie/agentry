// agentry/src/index.mjs
// Public package API. Import from "agentry" for these stable exports.
export { errors, CODES, AgentryError, ok, fail } from "./errors.mjs";
export { CapabilityGraph } from "./graph.mjs";
export { EventLog } from "./events.mjs";
export { loadConfig, assertConfigured } from "./config.mjs";
export { invoke, registerInvoker, listInvokers } from "./invoke.mjs";
export { loadSeed } from "./seed.mjs";

// Register the trusted built-in in-process invoker for package consumers.
import "./invokers/in_process_js.mjs";
