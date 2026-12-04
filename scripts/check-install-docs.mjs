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
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isPublished, makeBadNpxRe } from "./cs35-registry.mjs";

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
      const re = makeBadNpxRe();
      if (re.test(line)) {
        findings.push({ file: rel, line: idx + 1, text: line.trim() });
      }
    });
  }
  return findings;
}

if (isPublished("check-install-docs")) {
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
