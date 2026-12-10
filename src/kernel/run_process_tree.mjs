import { spawn } from "node:child_process";
import { signalProcessTree } from "./process_tree.mjs";
import { buildChildEnv } from "./child_env.mjs";

export function runProcessTree(command, args = [], options = {}) {
  const requestedTimeout = Number(options.timeout);
  const timeoutMs = requestedTimeout > 0
    ? Math.min(requestedTimeout, 10 * 60 * 1000)
    : 60_000;
  const maxOutputBytes = Math.max(1024, Number(options.maxOutputBytes) || 1024 * 1024);
  const graceMs = Math.max(100, Number(options.graceMs) || 2000);

  return new Promise(resolve => {
    let child;
    let spawnError = null;
    let timedOut = false;
    let outputLimit = false;
    let totalOutputBytes = 0;
    const stdout = [];
    const stderr = [];
    let timeoutTimer = null;
    let killTimer = null;
    let settled = false;

    const finish = result => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      // Do not cancel escalation merely because the direct child exited:
      // descendants may still be alive in the detached process group.
      if (killTimer && !timedOut && !outputLimit) clearTimeout(killTimer);
      resolve({
        stdout: Buffer.concat(stdout).toString(options.encoding || "utf8"),
        stderr: Buffer.concat(stderr).toString(options.encoding || "utf8"),
        exit_code: timedOut || outputLimit ? null : result.code,
        signal: result.signal,
        error: spawnError ? spawnError.message : (timedOut ? "process timed out" : outputLimit ? "process output exceeded limit" : null),
        timed_out: timedOut,
        output_limited: outputLimit,
      });
    };

    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env || buildChildEnv({ hostEnv: process.env }),
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      spawnError = error;
      finish({ code: null, signal: null });
      return;
    }

    const terminate = reason => {
      if (reason === "timeout") timedOut = true;
      else outputLimit = true;
      signalProcessTree(child, "SIGTERM");
      if (!killTimer) {
        killTimer = setTimeout(() => {
          signalProcessTree(child, "SIGKILL");
          killTimer = null;
        }, graceMs);
        if (typeof killTimer.unref === "function") killTimer.unref();
      }
    };

    const collect = (stream, chunks) => {
      stream.on("data", chunk => {
        if (outputLimit) return;
        const remaining = Math.max(0, maxOutputBytes - totalOutputBytes);
        if (remaining > 0) chunks.push(Buffer.from(chunk.subarray(0, remaining)));
        totalOutputBytes += chunk.length;
        if (totalOutputBytes > maxOutputBytes && !outputLimit) terminate("output");
      });
    };

    collect(child.stdout, stdout);
    collect(child.stderr, stderr);
    child.once("error", error => { spawnError = error; });
    child.once("close", (code, signal) => finish({ code, signal }));

    if (timeoutMs > 0) {
      timeoutTimer = setTimeout(() => terminate("timeout"), timeoutMs);
      if (typeof timeoutTimer.unref === "function") timeoutTimer.unref();
    }
  });
}
