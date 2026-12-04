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
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isPublished, makeBadNpxRe } from "./cs35-registry.mjs";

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

// Blank out fenced code blocks (backtick or tilde, optionally indented 1-3 spaces).
function stripFencedCode(text) {
  return text.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n {0,3}\1[^\n]*$/gm, (m) =>
    m.replace(/[^\n]/g, " ")
  );
}

// Blank out HTML comments (preserves line structure).
function stripHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
}

// Blank out inline code spans.
function stripInlineCode(text) {
  return text.replace(/`[^`\n]+`/g, (m) => m.replace(/[^\n]/g, " "));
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

// Extract all heading anchors from a Markdown string (outside code blocks and HTML comments).
// Handles ATX (with up to 3 leading spaces), Setext H1/H2, and GitHub duplicate-heading numbering.
function extractAnchors(content) {
  const noFenced = stripFencedCode(content);
  const noComments = stripHtmlComments(noFenced);
  const lines = noComments.split("\n");
  const counts = new Map();
  const anchors = new Set();

  const addAnchor = (text) => {
    const base = headingToAnchor(text);
    const n = counts.get(base) ?? 0;
    counts.set(base, n + 1);
    anchors.add(n === 0 ? base : `${base}-${n}`);
  };

  for (let i = 0; i < lines.length; i++) {
    const atx = lines[i].match(/^ {0,3}#{1,6}\s+(.+)/);
    if (atx) {
      addAnchor(atx[1].replace(/\s+#+\s*$/, ""));
      continue;
    }
    if (i + 1 < lines.length && lines[i].trim()) {
      if (/^=+\s*$/.test(lines[i + 1])) {
        addAnchor(lines[i].trim()); // Setext H1
      } else if (/^-+\s*$/.test(lines[i + 1])) {
        addAnchor(lines[i].trim()); // Setext H2
      }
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

  // Strip fenced code and HTML comments for structural checks.
  const noFenced = stripFencedCode(content);
  const noComments = stripHtmlComments(noFenced);
  const lines = noComments.split("\n");

  // Check 1: missing H1 (ATX with ≤3 leading spaces, or Setext — outside code/comments)
  const hasAtxH1 = lines.some((l) => /^ {0,3}# .+/.test(l));
  const hasSetextH1 = lines.some(
    (l, i) => i > 0 && /^=+\s*$/.test(l) && lines[i - 1].trim().length > 0
  );
  if (!hasAtxH1 && !hasSetextH1) {
    errors.push(`${filepath}: missing top-level H1 (line starting with "# " or Setext underline)`);
  }

  // Check 2: broken relative links — parse ref-defs first (fenced-stripped, full inline text)
  const refDefs = {};
  const REF_DEF_RE = /^\[([^\]]+)\]:\s+(\S+)/gm;
  let defMatch;
  while ((defMatch = REF_DEF_RE.exec(noFenced)) !== null) {
    refDefs[defMatch[1].toLowerCase()] = defMatch[2];
  }

  // Strip inline code and ref-def lines before scanning for links so link-shaped
  // text in code and ref-def labels are not treated as link targets.
  const noLinks = stripInlineCode(noFenced).replace(
    /^\[[^\]]+\]:\s+\S+.*$/gm,
    (m) => " ".repeat(m.length)
  );

  const INLINE_LINK_RE = /\[(?:[^\]]*)\]\(([^)"'\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g;
  const REF_LINK_RE = /\[([^\]]+)\]\[([^\]]*)\]/g;
  // Shortcut references: [Label] with no following [ or (
  const SHORTCUT_RE = /\[([^\]]+)\](?!\[|\()/g;

  const linkTargets = [];
  let m;
  INLINE_LINK_RE.lastIndex = 0;
  while ((m = INLINE_LINK_RE.exec(noLinks)) !== null) {
    linkTargets.push({ display: m[0], target: m[1] });
  }
  REF_LINK_RE.lastIndex = 0;
  while ((m = REF_LINK_RE.exec(noLinks)) !== null) {
    const refKey = (m[2] || m[1]).toLowerCase();
    if (refDefs[refKey]) {
      linkTargets.push({ display: m[0], target: refDefs[refKey] });
    }
  }
  SHORTCUT_RE.lastIndex = 0;
  while ((m = SHORTCUT_RE.exec(noLinks)) !== null) {
    const refKey = m[1].toLowerCase();
    if (refDefs[refKey]) {
      linkTargets.push({ display: m[0], target: refDefs[refKey] });
    }
  }

  for (const { display, target } of linkTargets) {
    if (target.startsWith("http") || target.startsWith("mailto:")) continue;
    if (target.startsWith("#")) {
      const frag = target.slice(1);
      const selfAnchors = getAnchors(filepath);
      if (!selfAnchors.has(frag)) {
        errors.push(`${filepath}: broken fragment #${frag} in link: ${display}`);
      }
      continue;
    }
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
    const badMatches = content.match(makeBadNpxRe());
    if (badMatches) {
      for (const bm of badMatches) {
        errors.push(
          `${filepath}: bare "${bm.trim()}" found — package not on npm yet; use "npx github:ecimionatto/openclaw-sub" instead`
        );
      }
    }
  }

  // Check 4: banned hype phrases — prose only, stripped of code, comments, ref-defs, link URLs
  const prose = noFenced
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/^(?: {4,}|\t).+$/gm, " ")
    .replace(/^\[[^\]]+\]:\s+\S+.*$/gm, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/\[(?:[^\]]*)\]\((?:[^)"'\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g, (lm) => {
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

const published = isPublished("check-docs");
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
