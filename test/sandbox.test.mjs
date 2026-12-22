import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { buildSandboxInvocation, getSandboxTempRoot } from "../src/kernel/sandbox.mjs";

test("sandbox invocation isolates namespaces, disables networking and limits writable mounts", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-sandbox-root-"));
  const fakeDir = mkdtempSync(join(tmpdir(), "agentry-sandbox-runtime-"));
  const fake = join(fakeDir, "bwrap");
  const privateTmp = join(dirname(root), ".agentry-tmp-" + basename(root));
  const previous = process.env.AGENTRY_BWRAP_PATH;
  writeFileSync(fake, "#!/bin/sh\nexit 0\n");
  chmodSync(fake, 0o700);
  process.env.AGENTRY_BWRAP_PATH = fake;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENTRY_BWRAP_PATH;
    else process.env.AGENTRY_BWRAP_PATH = previous;
    rmSync(root, { recursive: true, force: true });
    rmSync(privateTmp, { recursive: true, force: true });
    rmSync(fakeDir, { recursive: true, force: true });
  });
  const invocation = buildSandboxInvocation({
    cmd: "/usr/bin/node",
    args: ["script.mjs"],
    cwd: root,
    env: { LANG: "C.UTF-8" },
    sessionRoot: root,
    preserveFds: 1,
  });
  assert.equal(invocation.command, fake);
  assert.ok(invocation.args.includes("--unshare-all"));
  const usrLocalMount = invocation.args.findIndex((value, index) => value === "/usr/local" && invocation.args[index - 1] === "--ro-bind");
  assert.notEqual(usrLocalMount, -1, "Node and optional language runtimes under /usr/local must be visible read-only");
  assert.ok(invocation.args.includes("--cap-drop"));
  const preserveFds = invocation.args.findIndex((value, index) => value === "--preserve-fds" && invocation.args[index + 1] === "1");
  assert.notEqual(preserveFds, -1, "the isolated worker RPC channel on fd 3 must survive bubblewrap");
  const tmpMount = invocation.args.findIndex((value, index) => value === privateTmp && invocation.args[index - 1] === "--bind");
  assert.notEqual(tmpMount, -1, "sandbox /tmp must be backed by the private per-session temporary directory");
  assert.equal(invocation.args.includes("--tmpfs"), false);
  const fdInvocation = buildSandboxInvocation({ cmd: "/usr/bin/node", args: ["-v"], cwd: root, sessionRoot: root, preserveFds: 1 });
  const preserveIndex = fdInvocation.args.indexOf("--preserve-fds");
  assert.notEqual(preserveIndex, -1);
  assert.equal(fdInvocation.args[preserveIndex + 1], "1");
  assert.ok(invocation.args.includes("/tmp"));
  assert.ok(invocation.args.includes("--bind"));
  assert.ok(invocation.args.includes("/workspace"));
  assert.equal(invocation.args.includes("--share-net"), false);
  assert.equal(invocation.env.HOME, "/workspace");
  assert.equal(invocation.env.TMPDIR, "/tmp");
  const limits = invocation.args.find(value => value.includes("ulimit -t 300"));
  assert.ok(limits);
  assert.ok(limits.includes("umask 077"));
  assert.ok(limits.includes("ulimit -c 0"));
  assert.ok(limits.includes("ulimit -v 2097152"));
  assert.ok(limits.includes("ulimit -u 128"));
  assert.ok(limits.includes("ulimit -n 256"));
});

test("sandbox refuses working directories outside the session workspace", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-sandbox-root-"));
  const fakeDir = mkdtempSync(join(tmpdir(), "agentry-sandbox-runtime-"));
  const fake = join(fakeDir, "bwrap");
  const previous = process.env.AGENTRY_BWRAP_PATH;
  writeFileSync(fake, "#!/bin/sh\nexit 0\n");
  chmodSync(fake, 0o700);
  process.env.AGENTRY_BWRAP_PATH = fake;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENTRY_BWRAP_PATH;
    else process.env.AGENTRY_BWRAP_PATH = previous;
    rmSync(root, { recursive: true, force: true });
    rmSync(fakeDir, { recursive: true, force: true });
  });
  assert.throws(
    () => buildSandboxInvocation({ cmd: "sh", cwd: tmpdir(), sessionRoot: root }),
    error => error.code === "SANDBOX_PATH_DENIED"
  );
});


test("sandbox failure details preserve distinct preflight diagnostics", async () => {
  const { sandboxFailureDetails } = await import("../src/kernel/sandbox.mjs");
  assert.deepEqual(sandboxFailureDetails({
    status: 1,
    signal: null,
    stderr: "unshare: Operation not permitted",
    stdout: "",
    error: null,
  }), {
    status: 1,
    signal: null,
    stderr: "unshare: Operation not permitted",
    stdout: null,
    spawn_error_code: null,
  });
  assert.deepEqual(sandboxFailureDetails({
    status: null,
    signal: "SIGKILL",
    stderr: "",
    stdout: "partial output",
    error: Object.assign(new Error("spawn failed"), { code: "ENOENT" }),
  }), {
    status: null,
    signal: "SIGKILL",
    stderr: null,
    stdout: "partial output",
    spawn_error_code: "ENOENT",
  });
});

test("sandbox temporary storage is stable, private and outside the writable workspace", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-sandbox-private-tmp-"));
  const privateTmp = join(dirname(root), ".agentry-tmp-" + basename(root));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(privateTmp, { recursive: true, force: true });
  });
  const first = getSandboxTempRoot(root);
  const second = getSandboxTempRoot(root);
  assert.equal(first, privateTmp);
  assert.equal(second, first);
  assert.notEqual(first, join(root, ".tmp"));
  assert.equal(statSync(first).mode & 0o777, 0o700);
});

test("sandbox rejects a symlink configured as the bubblewrap executable", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-sandbox-config-"));
  const link = join(root, "bwrap-link");
  const previous = process.env.AGENTRY_BWRAP_PATH;
  symlinkSync("/bin/true", link);
  process.env.AGENTRY_BWRAP_PATH = link;
  try {
    assert.throws(
      () => buildSandboxInvocation({ cmd: "/usr/bin/true", sessionRoot: root }),
      error => error.code === "CONFIG_INVALID"
    );
  } finally {
    if (previous === undefined) delete process.env.AGENTRY_BWRAP_PATH;
    else process.env.AGENTRY_BWRAP_PATH = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
