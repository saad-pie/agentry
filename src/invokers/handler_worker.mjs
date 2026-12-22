// Execute generated handlers in a Bubblewrap workspace. Only explicitly
// declared capability calls cross the RPC boundary; app state and secrets
// are never mounted into the worker.
import {
  constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, rmdirSync,
  readFileSync, realpathSync, unlinkSync, writeFileSync,
} from "node:fs";
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { getSandboxTempRoot, spawnSandboxed } from "../kernel/sandbox.mjs";
import { SessionStore } from "../kernel/sessions.mjs";
import { HANDLERS_DIR } from "../handlers/synthesize/config.mjs";
import { redactSensitiveText } from "../kernel/child_env.mjs";

const MAX_HANDLER_BYTES = 1024 * 1024;
const MAX_RPC_BYTES = 256 * 1024;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_RPC_CALLS = 1000;
const MAX_RPC_IN_FLIGHT = 16;
const WORKER_TIMEOUT_MS = 180_000;
// Core bridges are always explicit. Other grants are limited to generated
// helper tools, which are recursively validated and run in their own worker.
const WORKER_CORE_CAPABILITIES = new Set(["agentry.os", "llm.openai_compat"]);

function isWorkerCapabilityAllowed(id, graph) {
  if (WORKER_CORE_CAPABILITIES.has(id)) return true;
  if (typeof id !== "string" || !id.startsWith("helper.") || !graph
      || typeof graph.getCapability !== "function") return false;
  const dependency = graph.getCapability(id);
  return Boolean(dependency && dependency.id === id && dependency.kind === "tool"
    && dependency.invoked_via === "invoker.in_process_js"
    && typeof dependency.handler_file === "string" && dependency.handler_file.length > 0);
}
const WORKER_SOURCE = String.raw`
import { writeSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
const pending = new Map();
let nextId = 0;
function send(value) {
  writeSync(3, Buffer.from(JSON.stringify(value) + "\n", "utf8"));
}
function rpc(method, payload) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ type: "rpc", id, method, payload });
  });
}
async function execute(message) {
  try {
    const mod = await import(pathToFileURL(message.handlerPath).href + "?worker=" + Date.now());
    const skillRunner = message.skillRunnerPath
      ? await import(pathToFileURL(message.skillRunnerPath).href + "?worker=" + Date.now())
      : null;
    const events = { emit: (name, payload) => rpc("event", { name, payload }) };
    const ctx = {
      capability: message.capability,
      tenant: message.context.tenant,
      task_id: message.context.task_id,
      events,
      invoke: (...args) => rpc("invoke", { args }),
      runSkill: args => {
        if (!skillRunner || typeof skillRunner.runSkill !== "function") {
          throw Object.assign(new Error("skill runner is unavailable in this worker"), { code: "HANDLER_SKILL_RUNNER_UNAVAILABLE" });
        }
        return skillRunner.runSkill({
          ...args, ctx, capId: message.capability.id, session: message.session,
        });
      },
    };
    const result = message.mode === "accept"
      ? await mod.accept(ctx, { session: message.session })
      : await mod.default(message.input, ctx);
    send({ type: "result", result });
    process.exit(0);
  } catch (error) {
    send({ type: "failure", error: { code: error?.code || "HANDLER_EXECUTION_FAILED", message: String(error?.message || error).slice(0, 2000) } });
    process.exit(1);
  }
}
let started = false;
const input = createInterface({ input: process.stdin });
input.on("line", line => {
  let message;
  try { message = JSON.parse(line); } catch { process.exit(2); }
  if (message.type === "start" && !started) {
    started = true;
    void execute(message);
    return;
  }
  if (message.type === "rpc_result") {
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    if (message.error) item.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
    else item.resolve(message.result);
  }
});
`;

export function validateWorkerRequirements(capability, graph) {
  const allowed = validateWorkerCapabilityGrants(capability, graph);
  if (!graph || typeof graph.getCapability !== "function") {
    throw workerError("HANDLER_CONTEXT_INVALID", "generated-handler dependency validation requires the capability graph");
  }
  const visited = new Set();
  const visit = current => {
    if (!current || typeof current.id !== "string" || visited.has(current.id)) return;
    if (visited.size >= 256) {
      throw workerError("HANDLER_DEPENDENCY_LIMIT", "generated-handler dependency graph exceeds 256 capabilities");
    }
    visited.add(current.id);
    const requires = current.requires && typeof current.requires === "object" ? current.requires : {};
    for (const [key, value] of Object.entries(requires)) {
      if (key === "capability") continue;
      if (key === "npm" || key === "pip") {
        if (Array.isArray(value) && value.length > 0) {
          throw workerError("NETWORK_DISABLED", "generated package dependencies require the controlled egress installer");
        }
        if (value != null && !Array.isArray(value)) {
          throw workerError("VALIDATION_FAILED", "generated package requirements must be arrays");
        }
        continue;
      }
      if (key === "post_install") {
        if (value != null && (typeof value !== "string" || value.length > 4000)) {
          throw workerError("VALIDATION_FAILED", "generated post-install command is invalid or too long");
        }
        continue;
      }
      if (key === "post_install_timeout_ms") {
        if (value != null && (!Number.isInteger(value) || value < 1000 || value > 120000)) {
          throw workerError("VALIDATION_FAILED", "generated post-install timeout must be between 1000 and 120000 ms");
        }
        continue;
      }
      const nonempty = Array.isArray(value) ? value.length > 0
        : typeof value === "string" ? value.length > 0
        : value !== null && value !== undefined && value !== false;
      if (nonempty) {
        throw workerError("HANDLER_DEPENDENCY_UNSUPPORTED", "generated handlers cannot install or execute host-level dependencies: " + key);
      }
    }
    const dependencies = requires.capability;
    if (dependencies !== undefined && (!Array.isArray(dependencies) || dependencies.length > 64)) {
      throw workerError("HANDLER_CAPABILITY_DENIED", "generated-handler dependency list must be a bounded array");
    }
    for (const innerId of dependencies || []) {
      if (typeof innerId !== "string" || !innerId.trim() || innerId.length > 256
          || !isWorkerCapabilityAllowed(innerId, graph)) {
        throw workerError("HANDLER_CAPABILITY_DENIED", "generated handler requested an unsupported capability dependency");
      }
      allowed.add(innerId);
      const inner = graph.getCapability(innerId);
      if (!inner) {
        const error = workerError("COMPOSED_DEPENDENCY_MISSING", "generated handler dependency is missing: " + innerId);
        error.phase = "composed_dep_missing";
        error.missing_capability_id = innerId;
        error.outer_capability_id = current.id;
        throw error;
      }
      visit(inner);
    }
  };
  visit(capability);
  return allowed;
}

export function validateWorkerCapabilityGrants(capability, graph = null) {
  const declared = capability?.requires?.capability;
  if (!Array.isArray(declared) || declared.length > 64
      || declared.some(id => typeof id !== "string" || !id.trim() || id.length > 256)) {
    throw workerError("HANDLER_CAPABILITY_DENIED", "generated handler capability grants must be a bounded list of capability IDs");
  }

  if (declared.some(id => !isWorkerCapabilityAllowed(id, graph))) {
    throw workerError("HANDLER_CAPABILITY_DENIED", "generated handler requested a capability outside the worker allowlist");
  }
  const allowed = new Set(declared);
  if (!allowed.has("agentry.os")) {
    throw workerError("HANDLER_CAPABILITY_DENIED", "generated handlers require an explicit agentry.os grant");
  }
  if (capability?.kind === "agent_skill" && !allowed.has("llm.openai_compat")) {
    throw workerError("HANDLER_CAPABILITY_DENIED", "agent_skill requires an explicit llm.openai_compat grant");
  }
  return allowed;
}

const WORKER_OS_FIELDS = {
  "fs.read": ["path"],
  "fs.write": ["path", "content"],
  "fs.list": ["path"],
  "fs.mkdir": ["path"],
  "fs.stat": ["path"],
  "fs.head": ["path", "bytes"],
  "shell.spawn": ["cmd", "args", "cwd", "env", "timeout_ms"],
  "shell.read": ["pid", "wait_ms"],
  "shell.kill": ["pid"],
  "node.run": ["code", "env", "timeout_ms"],
  "python.run": ["code", "env", "timeout_ms"],
  "rust.run": ["code", "env", "timeout_ms"],
  "go.run": ["code", "env", "timeout_ms"],
  "java.run": ["code", "env", "timeout_ms"],
  "dotnet.run": ["code", "env", "timeout_ms"],
};

export function sanitizeWorkerEventPayload(value, depth = 0) {
  if (depth > 5) return "[depth-limited]";
  if (typeof value === "string") return redactSensitiveText(value).slice(0, 2048);
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (Array.isArray(value)) return value.slice(0, 64).map(item => sanitizeWorkerEventPayload(item, depth + 1));
  if (value && typeof value === "object") {
    const output = Object.create(null);
    for (const [key, item] of Object.entries(value).slice(0, 64)) {
      const safeKey = key.slice(0, 128);
      output[safeKey] = /(?:secret|token|password|authorization|api[_-]?key|private[_-]?key)/i.test(safeKey)
        ? "[redacted]"
        : sanitizeWorkerEventPayload(item, depth + 1);
    }
    return output;
  }
  return String(value).slice(0, 256);
}

export function getFinishedWorkerProcessId(action, input, result) {
  if (!result || result.ok !== true) return null;
  const pid = getWorkerProcessId(input?.pid);
  if (!pid) return null;
  if (action === "shell.kill") return pid;
  if (action === "shell.read") {
    const payload = result.output?.result || result.output || {};
    if (payload.done === true) return pid;
  }
  return null;
}

export function getWorkerProcessId(value) {
  const pid = value && typeof value === "object" ? value.pid : value;
  return typeof pid === "string" && /^proc_[a-f0-9]{12}$/.test(pid) ? pid : null;
}

export function normalizeWorkerOsInput(input, sessionId) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw workerError("HANDLER_RPC_INVALID", "generated handler OS input must be an object");
  }
  const action = input.action;
  if (action === "session.create") return { action, id: sessionId };
  const fields = Object.hasOwn(WORKER_OS_FIELDS, action) ? WORKER_OS_FIELDS[action] : null;
  if (!fields) {
    throw workerError("HANDLER_CAPABILITY_DENIED", "generated handler requested a disallowed operating-system action");
  }
  const safe = { action, session: sessionId };
  for (const key of fields) {
    if (Object.hasOwn(input, key)) safe[key] = input[key];
  }
  return safe;
}

function workerError(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

function resolveSession(sessionId, context) {
  const root = process.env.AGENTRY_KERNEL_ROOT || "/tmp/home/.dsh/agentry-kernel";
  const store = new SessionStore({ root });
  let view;
  if (context.principal) view = store.forPrincipal(context.principal);
  else {
    const tenant = typeof context.tenant === "string" && context.tenant ? context.tenant : "local";
    if (tenant !== "local") {
      throw workerError("HANDLER_PRINCIPAL_REQUIRED", "authenticated generated handlers require a verified tenant and user principal");
    }
    view = store.forTenant("local");
  }
  let session = view.get(sessionId);
  if (!session) session = view.create({ id: sessionId }).session;
  if (!session || typeof session.root !== "string") {
    throw workerError("SESSION_NOT_FOUND", "generated handler workspace could not be resolved");
  }
  return session;
}

export function resolveGeneratedSessionId(session, capabilityId) {
  const defaultSession = String(capabilityId || "generated-handler").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 110) + "-default";
  const sessionId = session == null || session === "" ? defaultSession : session;
  if (typeof sessionId !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(sessionId)
      || sessionId === "." || sessionId === "..") {
    throw workerError("INVALID_REQUEST", "generated handler session id is invalid");
  }
  return sessionId;
}

export function getGeneratedHandlerSessionRoot(sessionId, context = {}) {
  return resolveSession(sessionId, context).root;
}

export function getGeneratedHandlerTempRoot(sessionId, context = {}) {
  return getSandboxTempRoot(resolveSession(sessionId, context).root);
}

function createStageDirectory(sessionRoot) {
  if (!Number.isInteger(constants.O_DIRECTORY) || !Number.isInteger(constants.O_NOFOLLOW)) {
    throw workerError("STORAGE_NOFOLLOW_UNAVAILABLE", "filesystem lacks safe directory descriptor support");
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const stageDir = join(sessionRoot, ".agentry-generated-" + randomBytes(16).toString("hex"));
    try { mkdirSync(stageDir, { mode: 0o700 }); }
    catch (error) { if (error?.code === "EEXIST") continue; throw error; }
    let fd;
    try {
      const createdStat = lstatSync(stageDir);
      if (createdStat.isSymbolicLink() || !createdStat.isDirectory()) {
        throw workerError("HANDLER_WORKSPACE_INVALID", "generated-handler staging path is not a real directory");
      }
      fd = openSync(stageDir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      const openedStat = fstatSync(fd);
      if (!openedStat.isDirectory() || openedStat.dev !== createdStat.dev || openedStat.ino !== createdStat.ino) {
        throw workerError("HANDLER_WORKSPACE_INVALID", "generated-handler staging directory changed during open");
      }
      return { path: stageDir, fd };
    } catch (error) {
      if (fd !== undefined) closeSync(fd);
      try { rmdirSync(stageDir); } catch {}
      throw error;
    }
  }
  throw workerError("HANDLER_WORKSPACE_BUSY", "could not allocate a private generated-handler staging directory");
}

function assertStageDirectory(stageDir, stageDirFd) {
  const pathStat = lstatSync(stageDir);
  const fdStat = fstatSync(stageDirFd);
  if (pathStat.isSymbolicLink() || !pathStat.isDirectory()
      || pathStat.dev !== fdStat.dev || pathStat.ino !== fdStat.ino) {
    throw workerError("HANDLER_WORKSPACE_INVALID", "generated-handler staging directory changed before worker launch");
  }
}

function writeStagedFile(stageDir, stageDirFd, name, source) {
  const descriptorPath = "/proc/self/fd/" + stageDirFd + "/" + name;
  const fd = openSync(descriptorPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, source); }
  catch (error) {
    try { unlinkSync(descriptorPath); } catch {}
    throw error;
  } finally { closeSync(fd); }
  return join(stageDir, name);
}

export function assertGeneratedHandlerPath(handlerPath, handlersRoot = HANDLERS_DIR) {
  if (typeof handlerPath !== "string" || !isAbsolute(handlerPath)) {
    throw workerError("HANDLER_PATH_INVALID", "generated handler path must be absolute");
  }
  const root = resolve(handlersRoot);
  const target = resolve(handlerPath);
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
    throw workerError("HANDLER_PATH_DENIED", "generated handler must remain inside the configured handlers directory");
  }
  try {
    if (realpathSync(root) !== root || realpathSync(target) !== target) {
      throw workerError("HANDLER_PATH_DENIED", "generated handler path contains a symbolic link");
    }
  } catch (error) {
    if (error.code === "HANDLER_PATH_DENIED") throw error;
    if (error.code === "ENOENT") throw workerError("FILE_NOT_FOUND", "generated handler file was not found", error);
    throw workerError("FILE_READ_FAILED", "generated handler path could not be resolved", error);
  }
  return target;
}

function stageHandler(handlerPath, stageDir, stageDirFd) {
  handlerPath = assertGeneratedHandlerPath(handlerPath);
  let sourceStat;
  try { sourceStat = lstatSync(handlerPath); }
  catch (cause) {
    if (cause?.code === "ENOENT") throw workerError("FILE_NOT_FOUND", "generated handler file was not found", cause);
    throw workerError("FILE_READ_FAILED", "generated handler file could not be inspected", cause);
  }
  if (sourceStat.isSymbolicLink() || !sourceStat.isFile() || sourceStat.nlink > 1 || sourceStat.size > MAX_HANDLER_BYTES) {
    throw workerError("HANDLER_FILE_INVALID", "generated handler must be a regular file no larger than 1 MiB");
  }
  const handlersRootStat = lstatSync(HANDLERS_DIR);
  if (handlersRootStat.isSymbolicLink() || !handlersRootStat.isDirectory()
      || realpathSync(HANDLERS_DIR) !== resolve(HANDLERS_DIR)) {
    throw workerError("HANDLER_DIRECTORY_INVALID", "configured generated-handler directory must be a real directory");
  }
  const sourceReal = realpathSync(handlerPath);
  const handlersRoot = realpathSync(HANDLERS_DIR);
  const sourceRel = relative(handlersRoot, sourceReal);
  if (sourceRel === ".." || sourceRel.startsWith(".." + sep) || isAbsolute(sourceRel)) {
    throw workerError("HANDLER_PATH_DENIED", "generated handler must reside in the configured handlers directory");
  }
  if (!Number.isInteger(constants.O_NOFOLLOW)) {
    throw workerError("STORAGE_NOFOLLOW_UNAVAILABLE", "filesystem does not support safe generated-handler reads");
  }
  let sourceFd;
  try {
    sourceFd = openSync(sourceReal, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = fstatSync(sourceFd);
    if (!opened.isFile() || opened.nlink > 1 || opened.size > MAX_HANDLER_BYTES
        || opened.dev !== sourceStat.dev || opened.ino !== sourceStat.ino) {
      throw workerError("HANDLER_FILE_INVALID", "generated handler changed or is not the inspected regular file");
    }
    const source = readFileSync(sourceFd);
    if (source.byteLength > MAX_HANDLER_BYTES) {
      throw workerError("HANDLER_FILE_INVALID", "generated handler grew beyond the staging size limit");
    }
    return writeStagedFile(stageDir, stageDirFd, "handler-" + randomBytes(16).toString("hex") + ".mjs", source);
  } finally {
    if (sourceFd !== undefined) closeSync(sourceFd);
  }
}

function stageTrustedSkillRunner(stageDir, stageDirFd) {
  const sourcePath = fileURLToPath(new URL("../runtime/skill_runner.mjs", import.meta.url));
  const sourceStat = lstatSync(sourcePath);
  if (sourceStat.isSymbolicLink() || !sourceStat.isFile() || sourceStat.nlink > 1 || sourceStat.size > MAX_HANDLER_BYTES) {
    throw workerError("HANDLER_SKILL_RUNNER_INVALID", "trusted skill runner is not a regular bounded file");
  }
  const sourceFd = openSync(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(sourceFd);
    if (!opened.isFile() || opened.nlink > 1 || opened.size > MAX_HANDLER_BYTES
        || opened.dev !== sourceStat.dev || opened.ino !== sourceStat.ino) {
      throw workerError("HANDLER_SKILL_RUNNER_INVALID", "trusted skill runner changed during staging");
    }
    const source = readFileSync(sourceFd);
    if (source.byteLength > MAX_HANDLER_BYTES) {
      throw workerError("HANDLER_SKILL_RUNNER_INVALID", "trusted skill runner grew beyond the staging size limit");
    }
    return writeStagedFile(stageDir, stageDirFd, "skill-runner-" + randomBytes(12).toString("hex") + ".mjs", source);
  } finally {
    closeSync(sourceFd);
  }
}

function writeRpc(child, message) {
  const encoded = JSON.stringify(message);
  if (Buffer.byteLength(encoded) > MAX_RPC_BYTES) {
    throw workerError("HANDLER_RPC_LIMIT", "generated-handler RPC message exceeds the size limit");
  }
  if (!child.stdin.writable) throw workerError("HANDLER_WORKER_CLOSED", "generated-handler worker input is closed");
  child.stdin.write(encoded + "\n");
}

async function invokeFromWorker({ method, payload, child, capability, context, sessionId, allowed, childProcesses, isStopping }) {
  if (method === "event") {
    const name = typeof payload?.name === "string" ? payload.name.slice(0, 100) : "unknown";
    const safeName = name.replace(/[^a-zA-Z0-9_.-]/g, "_");
    let data = sanitizeWorkerEventPayload(payload?.payload);
    try {
      if (Buffer.byteLength(JSON.stringify(data ?? null)) > 16_384) data = { truncated: true };
    } catch { data = { unavailable: true }; }
    context.events?.emit("handler." + capability.id + "." + safeName, data);
    return null;
  }

  const invokeAllowed = async (id, input = {}) => {
    if (typeof id !== "string" || !allowed.has(id)) {
      throw workerError("HANDLER_CAPABILITY_DENIED", "generated handler is not granted capability: " + String(id));
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw workerError("HANDLER_RPC_INVALID", "generated handler capability input must be an object");
    }
    const safeInput = id === "agentry.os" ? normalizeWorkerOsInput(input, sessionId) : input;
    if (id === "agentry.os" && safeInput.action === "shell.spawn"
        && childProcesses.size >= MAX_TRACKED_CHILD_PROCESSES) {
      throw workerError("HANDLER_PROCESS_LIMIT", "generated handler exceeded its background process limit");
    }
    // Do not accept caller-supplied tenant, principal, task or role context
    // from generated code. The parent invocation owns these identity fields.
    const result = await context.invoke(id, safeInput, {
      tenant: context.principal?.tenant_id || context.tenant || "local",
      principal: context.principal || null,
      task_id: context.task_id || null,
      by: "generated-handler:" + capability.id,
    });
    if (id === "agentry.os" && safeInput.action === "shell.spawn" && result?.ok) {
      const response = result.output?.result || result.output || {};
      const pid = getWorkerProcessId(response);
      if (pid) {
        if (isStopping()) {
          try {
            await context.invoke("agentry.os", { action: "shell.kill", session: sessionId, pid }, {
              tenant: context.principal?.tenant_id || context.tenant || "local",
              principal: context.principal || null,
              task_id: context.task_id || null,
              by: "generated-handler-cleanup:" + capability.id,
            });
          } catch {}
        } else {
          childProcesses.add(pid);
        }
      }
    } else if (id === "agentry.os") {
      const finishedPid = getFinishedWorkerProcessId(safeInput.action, safeInput, result);
      if (finishedPid) childProcesses.delete(finishedPid);
    }
    return result;
  };

  if (method === "invoke") {
    const args = payload?.args;
    if (!Array.isArray(args) || args.length < 1 || args.length > 3) {
      throw workerError("HANDLER_RPC_INVALID", "generated handler invoke arguments are invalid");
    }
    return invokeAllowed(args[0], args[1] || {});
  }

  throw workerError("HANDLER_RPC_DENIED", "unknown generated-handler RPC method");
}

export async function runGeneratedHandler({
  capability, handlerPath, input = {}, context = {}, mode = "run", session,
} = {}) {
  if (!capability || typeof capability.id !== "string") {
    throw workerError("VALIDATION_FAILED", "generated-handler capability is required");
  }
  if (!["run", "accept"].includes(mode)) throw workerError("VALIDATION_FAILED", "generated-handler mode is invalid");
  if (typeof context.invoke !== "function") throw workerError("HANDLER_CONTEXT_INVALID", "generated-handler execution requires the trusted invoke bridge");
  const allowed = validateWorkerRequirements(capability, context.graph);
  const sessionId = resolveGeneratedSessionId(context.session || session || input?.session, capability.id);
  const sessionRecord = resolveSession(sessionId, context);
  const { path: stageDir, fd: stageDirFd } = createStageDirectory(sessionRecord.root);
  let stagedPath;
  let stagedSkillRunner;
  let child;
  let protocol;
  let timer;
  let workerStopping = false;
  const childProcesses = new Set();
  try {
    stagedPath = stageHandler(handlerPath || capability.handler_file, stageDir, stageDirFd);
    stagedSkillRunner = capability.kind === "agent_skill" ? stageTrustedSkillRunner(stageDir, stageDirFd) : null;
    const workspaceBase = "/workspace/" + relative(sessionRecord.root, stageDir).split(sep).join("/");
    const workspacePath = workspaceBase + "/" + basename(stagedPath);
    const workspaceSkillRunner = stagedSkillRunner ? workspaceBase + "/" + basename(stagedSkillRunner) : null;

    assertStageDirectory(stageDir, stageDirFd);
    const publicCapability = {
      id: capability.id,
      kind: capability.kind,
      accepts: capability.accepts || {},
      produces: capability.produces || {},
      requires: capability.requires || {},
    };
    child = spawnSandboxed(process.execPath, ["--input-type=module", "-e", WORKER_SOURCE], {
      sessionRoot: sessionRecord.root,
      cwd: sessionRecord.root,
      env: { LANG: "C.UTF-8" },
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      preserveFds: 1,
    });

    let stderr = "";
    let workerLogBytes = 0;
    let workerLogOverflow = null;
    const trackWorkerLog = chunk => {
      workerLogBytes += chunk.length;
      if (workerLogBytes > MAX_OUTPUT_BYTES) {
        workerLogOverflow = workerError("HANDLER_OUTPUT_LIMIT", "generated-handler worker exceeded its stdout/stderr limit");
        child.kill("SIGKILL");
      }
    };
    child.stdout?.on("data", trackWorkerLog);
    child.stderr?.on("data", chunk => {
      trackWorkerLog(chunk);
      stderr = (stderr + chunk.toString("utf8")).slice(-16_384);
    });
    protocol = createInterface({ input: child.stdio[3] });
    const timeoutMs = Math.max(1_000, Math.min(Number(capability.timeout_ms) || WORKER_TIMEOUT_MS, WORKER_TIMEOUT_MS));
    let protocolResult;
    let hasProtocolResult = false;
    let protocolFailure = null;
    let protocolBytes = 0;
    let rpcCount = 0;
    let rpcInFlight = 0;
    const completed = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(workerError("HANDLER_WORKER_TIMEOUT", "generated handler exceeded its execution time limit"));
      }, timeoutMs);
      child.once("error", error => reject(workerError("HANDLER_WORKER_FAILED", "generated-handler worker could not start", error)));
      child.stdio[3].on("data", chunk => {
        protocolBytes += chunk.length;
        if (protocolBytes > MAX_OUTPUT_BYTES * 2) {
          child.kill("SIGKILL");
          reject(workerError("HANDLER_OUTPUT_LIMIT", "generated-handler worker exceeded its total output limit"));
        }
      });
      child.once("close", code => {
        if (workerLogOverflow) reject(workerLogOverflow);
        else if (protocolFailure) reject(workerError(protocolFailure.code || "HANDLER_EXECUTION_FAILED", redactSensitiveText(String(protocolFailure.message || "generated handler failed"))));
        else if (hasProtocolResult) resolve(protocolResult);
        else reject(workerError("HANDLER_WORKER_FAILED", "generated-handler worker exited without a result (exit " + code + ")"
          + (stderr ? ": " + redactSensitiveText(stderr).slice(0, 1000) : "")));
      });
      protocol.on("line", async line => {
        if (Buffer.byteLength(line) > MAX_OUTPUT_BYTES) {
          child.kill("SIGKILL");
          reject(workerError("HANDLER_OUTPUT_LIMIT", "generated-handler worker output exceeded the size limit"));
          return;
        }
        let message;
        try { message = JSON.parse(line); }
        catch {
          child.kill("SIGKILL");
          reject(workerError("HANDLER_PROTOCOL_INVALID", "generated-handler worker returned invalid protocol data"));
          return;
        }
        if (message.type === "result") {
          protocolResult = message.result;
          hasProtocolResult = true;
          return;
        }
        if (message.type === "failure") {
          protocolFailure = message.error || {};
          return;
        }
        if (message.type === "rpc" && Number.isInteger(message.id)) {
          rpcCount++;
          if (rpcCount > MAX_RPC_CALLS || rpcInFlight >= MAX_RPC_IN_FLIGHT) {
            child.kill("SIGKILL");
            reject(workerError("HANDLER_RPC_LIMIT", "generated handler exceeded RPC count or concurrency limits"));
            return;
          }
          rpcInFlight++;
          try {
            const result = await invokeFromWorker({
              method: message.method, payload: message.payload, child,
              capability, context, sessionId, allowed, childProcesses,
              isStopping: () => workerStopping,
            });
            writeRpc(child, { type: "rpc_result", id: message.id, result });
          } catch (error) {
            try { writeRpc(child, { type: "rpc_result", id: message.id, error: { code: error.code || "HANDLER_RPC_FAILED", message: redactSensitiveText(String(error.message || error)).slice(0, 1000) } }); }
            catch { child.kill("SIGKILL"); }
          } finally {
            rpcInFlight--;
          }
        }
      });
      writeRpc(child, {
        type: "start",
        mode,
        handlerPath: workspacePath,
        skillRunnerPath: workspaceSkillRunner,
        input,
        session: sessionId,
        capability: publicCapability,
        context: {
          tenant: context.principal?.tenant_id || context.tenant || "local",
          task_id: context.task_id || null,
        },
      });
    });
    return await completed;
  } finally {
    workerStopping = true;
    clearTimeout(timer);
    protocol?.close();
    if (child && child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGKILL"); } catch {}
    }
    for (const pid of childProcesses) {
      try {
        const cleanup = await Promise.race([
          context.invoke("agentry.os", { action: "shell.kill", session: sessionId, pid }, {
            tenant: context.principal?.tenant_id || context.tenant || "local",
            principal: context.principal || null,
            task_id: context.task_id || null,
            by: "generated-handler-cleanup:" + capability.id,
          }),
          new Promise(resolve => setTimeout(() => resolve(null), 2_000)),
        ]);
        if (cleanup?.ok === false
            && !["PROCESS_NOT_FOUND", "PROCESS_ALREADY_EXITED"].includes(cleanup.error?.code)) {
          context.events?.emit("handler.worker_process_cleanup_failed", {
            capability_id: capability.id, pid, error_code: cleanup.error?.code || "PROCESS_CLEANUP_FAILED",
          });
        }
      } catch (error) {
        context.events?.emit("handler.worker_process_cleanup_failed", {
          capability_id: capability.id,
          pid,
          error_code: error.code || "PROCESS_CLEANUP_FAILED",
        });
      }
    }
    childProcesses.clear();
    if (stagedPath) { try { unlinkSync("/proc/self/fd/" + stageDirFd + "/" + basename(stagedPath)); } catch {} }
    if (stagedSkillRunner) { try { unlinkSync("/proc/self/fd/" + stageDirFd + "/" + basename(stagedSkillRunner)); } catch {} }
    try { closeSync(stageDirFd); } catch {}
    try { rmdirSync(stageDir); } catch {}
  }
}
