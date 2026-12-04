#!/usr/bin/env node
/**
 * Fails CI if any doc under docs/, templates/, README.md, CONTRIBUTING.md:
 *   1. Missing top-level H1 (ATX or Setext style, outside code blocks)
 *   2. Broken relative links (inline and reference-style, including fragments)
 *   3. Bare `npx openclaw-sub` while package is not on npm (same regex as CS-35)
 *   4. Contains a banned hype phrase (in prose only, not code or link URLs)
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

// Matches bare `npx openclaw-sub` (with optional flags, quotes, and version)
// but NOT `npx openclaw-sub-*` subpackages. Kept in sync with check-install-docs.mjs (CS-35).
const BAD_NPX_RE =
  /(?<![a-zA-Z0-9:/])npx(?:\s+-\S+)*\s+"?openclaw-sub(?:@[^"'\s)]*)?(?![-\w])/g;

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
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (stat.isFile() && full.endsWith(".md")) {
      files.push(full);
    } else if (stat.isDirectory()) {
      files.push(...walkDir(full));
    }
  }
  return files;
}

// Strip backtick- and tilde-fenced code blocks; replace content with spaces to preserve word boundaries.
function stripFencedCode(text) {
  return text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\1[^\n]*$/gm, (m) =>
    m.replace(/[^\n]/g, " ")
  );
}

// Derive a GitHub-compatible heading anchor from heading text.
function headingToAnchor(text) {
  return text
    .replace(/[`*_[\]]/g, "")
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// Extract all heading anchors from a Markdown string (outside code blocks).
function extractAnchors(content) {
  const noCode = stripFencedCode(content);
  const lines = noCode.split("\n");
  const anchors = new Set();
  for (let i = 0; i < lines.length; i++) {
    const atx = lines[i].match(/^#{1,6}\s+(.+)/);
    if (atx) {
      anchors.add(headingToAnchor(atx[1].replace(/\s+#+\s*$/, "")));
      continue;
    }
    if (i + 1 < lines.length && /^=+\s*$/.test(lines[i + 1]) && lines[i].trim()) {
      anchors.add(headingToAnchor(lines[i].trim()));
    }
  }
  return anchors;
}

const anchorCache = new Map();
function getAnchors(filepath) {
  if (!anchorCache.has(filepath)) {
    try {
      anchorCache.set(filepath, extractAnchors(readFileSync(filepath, "utf8")));
    } catch {
      anchorCache.set(filepath, new Set());
    }
  }
  return anchorCache.get(filepath);
}

function checkFile(filepath, published) {
  let content;
  try {
    content = readFileSync(filepath, "utf8");
  } catch (err) {
    return [`${filepath}: cannot read file: ${err.message}`];
  }

  const errors = [];
  const fileDir = dirname(filepath);
  const noCode = stripFencedCode(content);
  const lines = noCode.split("\n");

  // Check 1: missing H1 (ATX or Setext, outside code blocks)
  const hasAtxH1 = lines.some((l) => /^# .+/.test(l));
  const hasSetextH1 = lines.some(
    (l, i) => i > 0 && /^=+\s*$/.test(l) && lines[i - 1].trim().length > 0
  );
  if (!hasAtxH1 && !hasSetextH1) {
    errors.push(`${filepath}: missing top-level H1 (line starting with "# " or Setext underline)`);
  }

  // Check 2: broken relative links (inline and reference-style, including fragments)
  const refDefs = {};
  const REF_DEF_RE = /^\[([^\]]+)\]:\s+(\S+)/gm;
  let defMatch;
  while ((defMatch = REF_DEF_RE.exec(noCode)) !== null) {
    refDefs[defMatch[1].toLowerCase()] = defMatch[2];
  }

  const INLINE_LINK_RE = /\[(?:[^\]]*)\]\(([^)"'\s]+)(?:\s+"[^"]*")?\)/g;
  const REF_LINK_RE = /\[([^\]]+)\]\[([^\]]*)\]/g;

  const linkTargets = [];
  let m;
  INLINE_LINK_RE.lastIndex = 0;
  while ((m = INLINE_LINK_RE.exec(noCode)) !== null) {
    linkTargets.push({ display: m[0], target: m[1] });
  }
  REF_LINK_RE.lastIndex = 0;
  while ((m = REF_LINK_RE.exec(noCode)) !== null) {
    const refKey = (m[2] || m[1]).toLowerCase();
    if (refDefs[refKey]) {
      linkTargets.push({ display: m[0], target: refDefs[refKey] });
    }
  }

  for (const { display, target } of linkTargets) {
    if (target.startsWith("http") || target.startsWith("mailto:")) continue;
    if (target.startsWith("#")) continue;
    const hashIdx = target.indexOf("#");
    const pathPart = hashIdx >= 0 ? target.slice(0, hashIdx) : target;
    const fragment = hashIdx >= 0 ? target.slice(hashIdx + 1) : null;
    if (!pathPart) continue;
    const resolved = resolve(fileDir, pathPart);
    if (!existsSync(resolved)) {
      errors.push(`${filepath}: broken relative link: ${display}`);
      continue;
    }
    if (fragment && resolved.endsWith(".md")) {
      const anchors = getAnchors(resolved);
      if (!anchors.has(fragment)) {
        errors.push(`${filepath}: broken fragment #${fragment} in link: ${display}`);
      }
    }
  }

  // Check 3: bare npx openclaw-sub while not on npm (same regex as CS-35 check-install-docs.mjs)
  if (!published) {
    BAD_NPX_RE.lastIndex = 0;
    const badMatches = content.match(BAD_NPX_RE);
    if (badMatches) {
      for (const bm of badMatches) {
        errors.push(
          `${filepath}: bare "${bm.trim()}" found — package not on npm yet; use "npx github:ecimionatto/openclaw-sub" instead`
        );
      }
    }
  }

  // Check 4: banned hype phrases (prose only — not in code blocks, inline code, or link URLs)
  const prose = noCode
    .replace(/`[^`\n]+`/g, " ")
    .replace(/\[(?:[^\]]*)\]\((?:[^)"'\s]+)(?:\s+"[^"]*")?\)/g, (lm) => {
      const textOnly = lm.match(/^\[([^\]]*)\]/)?.[1] ?? "";
      return `[${textOnly}]`;
    });
  const lower = prose.toLowerCase();
  for (const phrase of BANNED_PHRASES) {
    if (lower.includes(phrase)) {
      errors.push(
        `${filepath}: banned phrase: "${phrase}" — replace with a concrete description`
      );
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
