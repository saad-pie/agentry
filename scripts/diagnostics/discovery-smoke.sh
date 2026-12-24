#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/../.." && pwd)"
cd "$REPO_ROOT"

TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/agentry-discovery-test.XXXXXX")"
trap 'rm -rf "$TEST_DIR"' EXIT
export AGENTRY_DIR="$TEST_DIR"

node --check src/handlers/discovery.github_search.mjs
node --check src/handlers/discovery.web_search.mjs
echo "syntax OK"

GITHUB_TOKEN="" node --input-type=module <<'NODE'
import { Runtime } from "./src/runtime.mjs";

const rt = new Runtime();
try {
  await rt.boot();
  const gh = await rt.invoke("discovery.github_search", {
    query: { q: "mcp server language:typescript", sort: "stars", order: "desc" },
    limit: 5,
  });
  console.log("github_search ok?", gh.ok);
  if (gh.ok) {
    console.log("  count:", gh.output.candidates.length);
    console.log("  meta:", JSON.stringify(gh.output.meta, null, 2));
    for (const c of gh.output.candidates.slice(0, 3)) {
      console.log(`  ⭐ ${c.stars}  ${c.name}  —  ${c.description?.slice(0, 60) || ""}`);
    }
  } else {
    console.log("  error:", gh.error.code, gh.error.message);
    process.exitCode = 1;
  }
  console.log("event counts:", JSON.stringify(rt.events.counts(), null, 2));
} finally {
  rt.stop();
}
NODE
