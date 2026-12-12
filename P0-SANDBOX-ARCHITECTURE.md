# P0 Sandbox Architecture

**Status:** design baseline; implementation and runtime verification are not claimed.  
**Working branch:** `fix/p0-firebase-kernel-auth`  
**Production:** `main` remains untouched. No deployment or merge is authorized by this document.

## Decision

Use a separate Linux OCI worker, managed through an explicitly configured Docker or Podman runtime, with an immutable image pinned by digest. Do not treat a Node child process, worker thread, environment-variable filtering, or path validation as a security boundary.

The worker is the execution boundary for generated handlers and untrusted build/install work. The Agentry control plane remains outside the worker and retains identity, policy, graph, audit, and lifecycle authority.

If the deployment cannot provide a supported OCI runtime and the required isolation features, execution must remain disabled. There is no in-process or unrestricted-host fallback.

## Threats and security objectives

The design must contain:
- generated or synthesized JavaScript that attempts to read host credentials, alter Agentry state, access another tenant, or escape its workspace;
- package install scripts and compiler/runtime subprocesses that attempt the same;
- resource exhaustion through CPU, memory, process/thread count, file descriptors, disk use, output volume, or execution duration;
- network access to loopback services, cloud metadata endpoints, private address ranges, or arbitrary external destinations;
- symlink and concurrent path replacement attacks against session workspaces.

The design does not claim that a container alone is a complete VM boundary. The host kernel and OCI runtime remain trusted components. Higher-risk workloads may require a dedicated VM-backed worker.

## Worker lifecycle and mounts

Use one isolated worker container per authenticated tenant/user/session scope (or a stricter per-invocation container where lifecycle semantics require it).

Required container properties:
- non-root UID/GID; all Linux capabilities dropped; no-new-privileges enabled;
- read-only root filesystem; bounded tmpfs for temporary data;
- PID namespace and PID limit; CPU, memory, file-size, open-file and wall-clock limits;
- no host PID, IPC, or network namespace; never mount the container-engine socket;
- only the owning session workspace is writable; handler source and immutable dependencies are read-only;
- no host home, Agentry data directory, credentials, provider keys, Firebase material, or unrelated session paths mounted;
- a minimal pinned image containing only the runtimes and libraries required by the selected execution profile.

Mount paths must be constructed by the trusted control plane from canonical roots and principal-owned session records, never accepted as arbitrary caller-supplied host paths.

## Network policy

Default egress is **none**. In particular, workers must not use host networking or unrestricted bridge networking.

If a capability genuinely requires network access, it must declare an explicit egress profile. The first implementation should keep such profiles disabled until an egress proxy/firewall can enforce destination and port allowlists, block loopback/private/link-local/metadata ranges, and prevent direct DNS or alternate-route bypass. Do not expose the control-plane listener to workers as an unrestricted network route.

Package installation is a separate, controlled operation. It must not inherit application secrets and must use an explicitly reviewed package-registry egress policy. An install script is untrusted code.

## Filesystem containment and TOCTOU

Existing Node realpath/lstat/symlink checks remain useful defense in depth, but do not establish race-free containment.

For filesystem operations inside a worker, use a small Linux helper based on directory file descriptors and `openat2` with `RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS` (and appropriate flags for each operation). Where `openat2` is unavailable, a carefully audited component-by-component `openat(O_DIRECTORY | O_NOFOLLOW)` implementation may be used; do not silently fall back to string-based path checks.

The helper must anchor every operation to an already-open workspace directory descriptor. It must not accept absolute paths, parent traversal, symlink traversal, magic links, or a path whose parent changes during the operation. Writes should use safe temporary files, atomic replacement, and directory fsync where supported.

The host control plane must not perform attacker-controlled workspace file operations using a check-then-open path sequence.

## Control-plane contract

The control plane is authoritative for:
- resolving the signed tenant/user/session principal;
- mapping that principal to exactly one workspace and worker;
- enforcing capability grants before starting work;
- applying immutable resource and egress policy;
- recording bounded, redacted audit events;
- stopping the whole process tree/container on timeout, cancellation, session revocation, or worker failure.

Worker input is a bounded, versioned JSON contract. Worker output is bounded structured JSON plus capped stdout/stderr. Never pass the full host environment or secrets into a worker. Nested capability calls must be brokered through an authenticated, narrowly allowlisted IPC contract that preserves the original principal; until that broker exists, worker code must not receive a general-purpose host `invoke` function.

## Integration sequence

1. Add an OCI runtime/provider abstraction with explicit Docker/Podman selection, immutable image-digest validation, preflight checks, and fail-closed behavior.
2. Add a minimal worker image and a one-shot execution contract; test argument construction and policy with a fake runtime before any real runtime is enabled.
3. Move generated-handler trial and invocation to the worker. Keep generated execution denied until the real-runtime integration test passes.
4. Move package installation and all authenticated/remote kernel process execution behind the same isolation boundary. Keep authenticated/remote kernel startup denied until every exposed route is covered.
5. Add default-deny network policy and a separately reviewed egress broker; do not enable general egress as part of the first cut.
6. Move workspace filesystem operations to the worker-side directory-descriptor helper and add deterministic concurrent symlink-swap tests.
7. Verify the actual deployment host supports the required OCI runtime, namespaces, limits, and filesystem helper. If the hosted Space cannot provide them, use a dedicated worker host rather than weakening the policy.

## Required verification gates

- unit tests for runtime selection, digest pinning, argument escaping, mount allowlists, environment scrubbing, limits, and fail-closed startup;
- real Docker and/or Podman smoke tests on Linux, not only mocked subprocess tests;
- adversarial tests proving workers cannot read host secrets, other tenants' workspaces, or control-plane files;
- network tests proving default egress is unavailable and blocked destinations cannot be reached;
- resource tests for CPU, memory, process count, file descriptors, disk, output, and timeout enforcement;
- process-tree/container termination tests for timeout, cancellation, session deletion, and revocation;
- repeated concurrent symlink-swap tests against read, write, list, create, rename, and delete;
- full Node 20/22 regression, syntax, dependency audit, and package checks on the exact commit;
- deployment-level smoke verification before any production enablement.

A green unit suite or a successful container start is not sufficient by itself. Each gate must have observable evidence, and generated execution stays fail-closed until all applicable gates pass.
