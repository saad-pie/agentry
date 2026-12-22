// agentry/src/seed.mjs
// Load seed capabilities into the graph on first run.
// Idempotent: re-running skips anything already in the graph.

import { readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { errors } from "./errors.mjs";
import { readPrivateFile } from "./util/private_file.mjs";

export function loadSeed({ graph, events, seedDir }) {
  let seedDirStat;
  try { seedDirStat = lstatSync(seedDir); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    events.emit("seed.missing_dir", { dir: seedDir });
    return { loaded: 0, skipped: 0, missing: seedDir };
  }
  if (seedDirStat.isSymbolicLink() || !seedDirStat.isDirectory()) {
    events.emit("seed.invalid_dir", { dir: seedDir, error_code: "STORAGE_PATH_INVALID" });
    return { loaded: 0, skipped: 0, missing: seedDir };
  }

  const files = readdirSync(seedDir).filter(f => f.endsWith(".json")).sort();
  let loaded = 0, skipped = 0;

  // v0.60.0-phase2 — single read of capabilities.jsonl.
  const _everExisted = new Set();
  try {
    const capsText = readPrivateFile(graph.capsFile, { rootDirectory: graph.dir, maxBytes: 16 * 1024 * 1024 });
    for (const line of capsText.split("\n")) {
      if (!line) continue;
      try { const o = JSON.parse(line); if (o.id) _everExisted.add(o.id); } catch {}
    }
  } catch (error) {
    if (error.code !== "FILE_NOT_FOUND") {
      events.emit("seed.graph_read_failed", { error_code: error.code || "FILE_READ_FAILED", error: error.message });
    }
  }

  for (const file of files) {
    const path = join(seedDir, file);
    let spec;
    try {
      spec = JSON.parse(readPrivateFile(path, { rootDirectory: seedDir, maxBytes: 2 * 1024 * 1024 }));
    } catch (e) {
      events.emit("seed.parse_failed", { file, error: e.message });
      continue;
    }
    if (!spec.id) {
      events.emit("seed.invalid", { file, reason: "no id" });
      continue;
    }

    if (_everExisted.has(spec.id)) { skipped++; continue; }
    const existing = graph.getCapability(spec.id);
    if (existing) { skipped++; continue; }

    try {
      const node = graph.putCapability({ ...spec, tier: spec.tier || "bootstrap", source: spec.source || `seed:${file}` });
      events.emit("seed.loaded", { file, capability_id: node.id, version: node.version });
      loaded++;
    } catch (e) {
      events.emit("seed.put_failed", { file, capability_id: spec.id, error: e.message });
    }
  }

  return { loaded, skipped, files: files.length };
}
