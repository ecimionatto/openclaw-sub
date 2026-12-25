#!/usr/bin/env node
/**
 * Fails CI if any doc still uses bare `npx openclaw-sub` while the package
 * is not yet published to npm (npm view returns E404).
 *
 * Before first publish, docs must use `npx github:ecimionatto/openclaw-sub`.
 * After publish, bare `npx openclaw-sub` is fine and this check is a no-op.
 *
 * Override for tests: set CLAWSUB_REGISTRY_STATUS=published|404
 * Override root dir:  set CLAWSUB_ROOT=<path> or pass as first argument
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT =
  process.env.CLAWSUB_ROOT ??
  process.argv[2] ??
  fileURLToPath(new URL("..", import.meta.url));

const DOC_FILES = [
  "README.md",
  "SKILL.md",
  "llms.txt",
  "llms-full.txt",
  "docs/SOCIALIZATION.md",
  "skills/clawsub/SKILL.md",
];

// Matches bare `npx openclaw-sub` (with optional flags and version) but not `npx github:...`
// Allows backticks, quotes, punctuation, and open-parens before `npx`.
const BAD_RE = /(?<![a-zA-Z0-9:/])npx(?:\s+-\S+)*\s+openclaw-sub(?:@\S+)?/g;

function isPublished() {
  const override = process.env.CLAWSUB_REGISTRY_STATUS;
  if (override) return override === "published";
  try {
    execSync("npm view openclaw-sub version", { stdio: "pipe" });
    return true;
  } catch (err) {
    const output = String(err.stderr ?? err.stdout ?? "");
    if (output.includes("E404") || output.includes("not in the npm registry")) return false;
    console.error(
      `check-install-docs: npm registry lookup failed: ${output.trim() || err.message}`
    );
    process.exit(1);
  }
}

function findBadLines(root) {
  const findings = [];
  for (const rel of DOC_FILES) {
    let content;
    try {
      content = readFileSync(join(root, rel), "utf8");
    } catch (err) {
      if (err.code !== "ENOENT") {
        console.error(`check-install-docs: skipping ${rel}: ${err.message}`);
      }
      continue;
    }
    content.split("\n").forEach((line, idx) => {
      if (BAD_RE.test(line)) {
        findings.push({ file: rel, line: idx + 1, text: line.trim() });
      }
      BAD_RE.lastIndex = 0;
    });
  }
  return findings;
}

// Extracts the repo-relative path from a raw.githubusercontent.com URL.
// e.g. https://raw.githubusercontent.com/owner/repo/main/scripts/foo.sh → scripts/foo.sh
function extractRepoPath(url) {
  const m = url.match(/\/(?:main|master|HEAD)\/(.+?)(?:\s|$)/);
  return m ? m[1] : null;
}

function checkManifest(root) {
  const findings = [];
  const agentJsonPath = join(root, ".well-known", "agent.json");
  let agentData;
  try {
    agentData = JSON.parse(readFileSync(agentJsonPath, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") {
      findings.push(`agent.json unreadable: ${err.message}`);
    }
    return findings;
  }

  let pkgVersion;
  try {
    pkgVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  } catch {}
  if (pkgVersion && agentData.version !== pkgVersion) {
    findings.push(
      `agent.json version "${agentData.version}" does not match package.json version "${pkgVersion}"`
    );
  }

  const bootstrapUrl = agentData?.install?.ubuntu_bootstrapper;
  if (bootstrapUrl) {
    const repoPath = extractRepoPath(bootstrapUrl);
    if (repoPath && !existsSync(join(root, repoPath))) {
      findings.push(`ubuntu_bootstrapper target missing: ${repoPath} (from ${bootstrapUrl})`);
    }
  }

  for (const skillPath of agentData.agent_skill_paths ?? []) {
    if (!existsSync(join(root, skillPath))) {
      findings.push(`agent_skill_paths entry missing on disk: ${skillPath}`);
    }
  }

  return findings;
}

const manifestFindings = checkManifest(ROOT);
if (manifestFindings.length > 0) {
  console.error("check-install-docs: FAIL — agent.json manifest has broken local targets:");
  for (const msg of manifestFindings) console.error(`  ${msg}`);
  process.exit(1);
}

if (isPublished()) {
  console.log("check-install-docs: package is published on npm — OK");
  process.exit(0);
}

const findings = findBadLines(ROOT);
if (findings.length === 0) {
  console.log(
    "check-install-docs: package not yet published; no bare `npx openclaw-sub` found — OK"
  );
  process.exit(0);
}

console.error(
  "check-install-docs: FAIL — package not published (npm view E404) but docs use bare `npx openclaw-sub`:"
);
for (const f of findings) {
  console.error(`  ${f.file}:${f.line}: ${f.text}`);
}
console.error(
  "Fix: replace with `npx github:ecimionatto/openclaw-sub` until first `npm publish`."
);
process.exit(1);
