#!/usr/bin/env node
/**
 * Shared registry-status helper and npx package-name matcher.
 * Imported by check-docs.mjs and check-install-docs.mjs (CS-35 / CS-40).
 */
import { execSync } from "node:child_process";

export function makeBadNpxRe() {
  return /(?<![a-zA-Z0-9:/])npx(?:\s+-\S+)*\s+['"]?openclaw-sub(?:@[^"'\s)]*)?['"]?(?![-\w./])/g;
}

export function isPublished(scriptName = "check") {
  const override = process.env.CLAWSUB_REGISTRY_STATUS;
  if (override) return override === "published";
  try {
    execSync("npm view openclaw-sub version", { stdio: "pipe" });
    return true;
  } catch (err) {
    const output = String(err.stderr ?? err.stdout ?? "");
    if (output.includes("E404") || output.includes("not in the npm registry")) return false;
    console.error(`${scriptName}: npm registry lookup failed: ${output.trim() || err.message}`);
    process.exit(1);
  }
}
