#!/usr/bin/env node
/**
 * Fails CI if any doc under docs/, templates/, README.md, CONTRIBUTING.md:
 *   1. Missing top-level H1
 *   2. Broken relative links
 *   3. Bare `npx openclaw-sub` while package is not on npm (reuses CS-35 env override)
 *   4. Contains a banned hype phrase
 *
 * Override registry status: CLAWSUB_REGISTRY_STATUS=published|404
 * Override root dir:        CLAWSUB_ROOT=<path> or first CLI argument
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT =
  process.env.CLAWSUB_ROOT ??
  process.argv[2] ??
  fileURLToPath(new URL("..", import.meta.url));

const DOC_GLOBS = ["README.md", "CONTRIBUTING.md", "docs", "templates"];

const BANNED_PHRASES = [
  "revolutionary",
  "game-changing",
  "game changer",
  "next-generation",
  "next generation",
  "state-of-the-art",
  "state of the art",
  "groundbreaking",
  "cutting-edge",
  "cutting edge",
  "world-class",
  "world class",
  "best-in-class",
  "best in class",
  "industry-leading",
  "industry leading",
  "unprecedented",
  "unparalleled",
  "paradigm shift",
  "disruptive",
  "transformative",
  "magical",
  "seamlessly",
  "harness the power",
  "unlock the potential",
  "the future of",
];

const BAD_NPX_RE = /(?<![a-zA-Z0-9:/])npx(?:\s+-\S+)*\s+openclaw-sub(?:@\S+)?/g;
const LINK_RE = /\[([^\]]*)\]\(([^)]+)\)/g;

function isPublished() {
  const override = process.env.CLAWSUB_REGISTRY_STATUS;
  if (override) return override === "published";
  try {
    execSync("npm view openclaw-sub version", { stdio: "pipe" });
    return true;
  } catch (err) {
    const output = String(err.stderr ?? err.stdout ?? "");
    if (output.includes("E404") || output.includes("not in the npm registry")) return false;
    console.error(`check-docs: npm registry lookup failed: ${output.trim() || err.message}`);
    process.exit(1);
  }
}

function walkDir(dir) {
  const files = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      files.push(...walkDir(full));
    } else if (e.isFile() && e.name.endsWith(".md")) {
      files.push(full);
    }
  }
  return files;
}

function collectDocFiles(root) {
  const files = [];
  for (const glob of DOC_GLOBS) {
    const full = join(root, glob);
    if (!existsSync(full)) continue;
    let stat;
    try { stat = statSync(full); } catch { continue; }
    if (stat.isFile() && full.endsWith(".md")) {
      files.push(full);
    } else if (stat.isDirectory()) {
      files.push(...walkDir(full));
    }
  }
  return files;
}

function checkFile(filepath, published) {
  let content;
  try {
    content = readFileSync(filepath, "utf8");
  } catch (err) {
    return [`${filepath}: cannot read file: ${err.message}`];
  }

  const errors = [];
  const lines = content.split("\n");
  const fileDir = dirname(filepath);

  // Check 1: missing H1
  const hasH1 = lines.some((l) => /^# .+/.test(l));
  if (!hasH1) {
    errors.push(`${filepath}: missing top-level H1 (line starting with "# ")`);
  }

  // Check 2: broken relative links
  LINK_RE.lastIndex = 0;
  let match;
  while ((match = LINK_RE.exec(content)) !== null) {
    const target = match[2];
    if (target.startsWith("http") || target.startsWith("mailto:") || target.startsWith("#")) continue;
    const [pathPart] = target.split("#");
    if (!pathPart) continue;
    const resolved = resolve(fileDir, pathPart);
    if (!existsSync(resolved)) {
      errors.push(`${filepath}: broken relative link: [${match[1]}](${target})`);
    }
  }

  // Check 3: bare npx openclaw-sub while not on npm
  if (!published) {
    BAD_NPX_RE.lastIndex = 0;
    const badMatches = content.match(BAD_NPX_RE);
    if (badMatches) {
      for (const m of badMatches) {
        errors.push(
          `${filepath}: bare "${m}" found — package not on npm yet; use "npx github:ecimionatto/openclaw-sub" instead`
        );
      }
    }
  }

  // Check 4: banned hype phrases (skip inline code spans and fenced code blocks)
  const stripped = content
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`\n]+`/g, "");
  const lower = stripped.toLowerCase();
  for (const phrase of BANNED_PHRASES) {
    if (lower.includes(phrase)) {
      errors.push(`${filepath}: banned phrase: "${phrase}" — replace with a concrete description`);
    }
  }

  return errors;
}

const published = isPublished();
const files = collectDocFiles(ROOT);

if (files.length === 0) {
  console.log("check-docs: no markdown files found — nothing to check");
  process.exit(0);
}

let totalErrors = 0;
for (const f of files) {
  const errs = checkFile(f, published);
  for (const e of errs) {
    console.error(e);
    totalErrors++;
  }
}

if (totalErrors > 0) {
  console.error(`\ncheck-docs: ${totalErrors} error(s) in ${files.length} file(s)`);
  process.exit(1);
}

console.log(`check-docs: ${files.length} file(s) OK`);
