#!/usr/bin/env node
import { readFirebaseAuthConfig } from "../src/mcp/firebase_auth.mjs";

try {
  const config = readFirebaseAuthConfig(process.env);
  if (!config) {
    process.stderr.write("Firebase auth is not configured. Set AGENTRY_FIREBASE_PROJECT_ID and AGENTRY_FIREBASE_API_KEY together.\\n");
    process.exitCode = 1;
  } else {
    process.stdout.write("Firebase auth configuration is structurally valid for project " + config.projectId + ".\\n");
    process.stdout.write("Revocation checks: enabled. This preflight does not verify a live user token or production IAM/network access.\\n");
  }
} catch (error) {
  process.stderr.write((error.code || "FIREBASE_CONFIG_INVALID") + ": " + error.message + "\\n");
  process.exitCode = 1;
}
