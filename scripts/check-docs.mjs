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

// Blank out fenced code blocks (line-by-line per CommonMark rules).
// Handles empty fences, EOF-unclosed fences, and closing fences longer than opening.
function stripFencedCode(text) {
  const lines = text.split("\n");
  const out = [];
  let fenceChar = null;
  let fenceMinLen = 0;

  for (const line of lines) {
    if (fenceChar === null) {
      const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (m) {
        const marker = m[1][0];
        const rest = line.slice(m[0].length);
        // Backtick fence: info string must not contain backticks
        if (marker === "`" && rest.includes("`")) {
          out.push(line);
          continue;
        }
        fenceChar = marker;
        fenceMinLen = m[1].length;
        out.push(" ".repeat(line.length));
      } else {
        out.push(line);
      }
    } else {
      out.push(" ".repeat(line.length));
      // Closing fence: same type, >= opening length, no trailing text
      const closeRe =
        fenceChar === "`"
          ? new RegExp(`^ {0,3}\`{${fenceMinLen},}\\s*$`)
          : new RegExp(`^ {0,3}~{${fenceMinLen},}\\s*$`);
      if (closeRe.test(line)) {
        fenceChar = null;
        fenceMinLen = 0;
      }
    }
  }
  return out.join("\n");
}

// Blank out HTML comments (preserves line structure).
function stripHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
}

// Blank out code spans (single and multi-backtick).
function stripCodeSpans(text) {
  return text
    .replace(/(`{2,})([\s\S]*?)\1/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/`[^`\n]*`/g, (m) => m.replace(/[^\n]/g, " "));
}

// Derive a GitHub-compatible heading anchor from heading text.
function headingToAnchor(text) {
  return (
    text
      // Strip inline images and links: keep display text
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      // Strip backtick code spans
      .replace(/`[^`]*`/g, "")
      .toLowerCase()
      // Keep Unicode letters/numbers, spaces, hyphens, underscores; drop rest
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s+/g, "-")
      .replace(/^-+|-+$/g, "")
  );
}

// Extract all heading anchors from a Markdown string (outside code blocks and HTML comments).
// Handles ATX (up to 3 leading spaces, space or tab separator), Setext H1/H2,
// and GitHub duplicate-heading numbering with collision avoidance.
function extractAnchors(content) {
  const noFenced = stripFencedCode(content);
  const noComments = stripHtmlComments(noFenced);
  const lines = noComments.split("\n");
  const counts = new Map();
  const anchors = new Set();

  const addAnchor = (text) => {
    const base = headingToAnchor(text);
    let n = counts.get(base) ?? 0;
    counts.set(base, n + 1);
    let slug = n === 0 ? base : `${base}-${n}`;
    // Avoid collision with an already-emitted slug (e.g. explicit "-1" suffix heading)
    while (anchors.has(slug)) {
      n++;
      counts.set(base, n + 1);
      slug = `${base}-${n}`;
    }
    anchors.add(slug);
  };

  for (let i = 0; i < lines.length; i++) {
    // ATX heading: 1-3 leading spaces, 1-6 #, then space or tab
    const atx = lines[i].match(/^ {0,3}#{1,6}[\t ](.+)/);
    if (atx) {
      addAnchor(atx[1].replace(/\s+#+\s*$/, ""));
      continue;
    }
    // Setext: current line must be non-empty, non-indented-code
    if (i + 1 < lines.length) {
      const cur = lines[i];
      if (cur.trim().length > 0 && !/^ {4,}/.test(cur) && !/^\t/.test(cur)) {
        if (/^=+\s*$/.test(lines[i + 1])) {
          addAnchor(cur.trim()); // Setext H1
        } else if (/^-+\s*$/.test(lines[i + 1])) {
          addAnchor(cur.trim()); // Setext H2
        }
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

  // Check 1: missing H1 (ATX with ≤3 leading spaces and space/tab separator, or Setext — outside code/comments)
  const hasAtxH1 = lines.some((l) => /^ {0,3}#[\t ].+/.test(l));
  const hasSetextH1 = lines.some((l, i) => {
    if (i === 0) return false;
    return (
      /^=+\s*$/.test(l) &&
      lines[i - 1].trim().length > 0 &&
      !/^ {4,}/.test(lines[i - 1]) &&
      !/^\t/.test(lines[i - 1])
    );
  });
  if (!hasAtxH1 && !hasSetextH1) {
    errors.push(`${filepath}: missing top-level H1 (line starting with "# " or Setext underline)`);
  }

  // Check 2: broken relative links — parse from noComments (excludes fenced code and HTML comments).
  // Also strip code spans so link-shaped text in code is not checked.
  const noCodeSpans = stripCodeSpans(noComments);

  // Parse ref defs (handles 0-3 leading spaces per CommonMark)
  const refDefs = Object.create(null);
  const REF_DEF_RE = /^ {0,3}\[([^\]]+)\]:\s+(\S+)/gm;
  let defMatch;
  while ((defMatch = REF_DEF_RE.exec(noCodeSpans)) !== null) {
    refDefs[defMatch[1].toLowerCase()] = defMatch[2];
  }

  // Blank ref-def lines before scanning for links
  const noRefDefs = noCodeSpans.replace(
    /^ {0,3}\[[^\]]+\]:\s+\S+.*$/gm,
    (m) => " ".repeat(m.length)
  );

  const INLINE_LINK_RE = /\[(?:[^\]]*)\]\(([^)"'\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g;
  const REF_LINK_RE = /\[([^\]]+)\]\[([^\]]*)\]/g;
  const SHORTCUT_RE = /\[([^\]]+)\](?!\[|\()/g;

  const linkTargets = [];
  let m;

  INLINE_LINK_RE.lastIndex = 0;
  while ((m = INLINE_LINK_RE.exec(noRefDefs)) !== null) {
    linkTargets.push({ display: m[0], target: m[1] });
  }

  // Track full ref link ranges so shortcut RE does not double-resolve the second [ref]
  const consumedRanges = [];
  REF_LINK_RE.lastIndex = 0;
  while ((m = REF_LINK_RE.exec(noRefDefs)) !== null) {
    consumedRanges.push([m.index, m.index + m[0].length]);
    const refKey = (m[2] || m[1]).toLowerCase();
    if (refDefs[refKey] !== undefined) {
      linkTargets.push({ display: m[0], target: refDefs[refKey] });
    }
  }

  SHORTCUT_RE.lastIndex = 0;
  while ((m = SHORTCUT_RE.exec(noRefDefs)) !== null) {
    // Skip if this bracket is part of an already-consumed full reference link
    const inConsumed = consumedRanges.some(
      ([s, e]) => m.index >= s && m.index + m[0].length <= e
    );
    if (inConsumed) continue;
    const refKey = m[1].toLowerCase();
    if (refDefs[refKey] !== undefined) {
      linkTargets.push({ display: m[0], target: refDefs[refKey] });
    }
  }

  for (const { display, target } of linkTargets) {
    if (target.startsWith("http") || target.startsWith("mailto:")) continue;
    if (target.startsWith("#")) {
      let frag;
      try {
        frag = decodeURIComponent(target.slice(1));
      } catch {
        frag = target.slice(1);
      }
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
      let frag;
      try {
        frag = decodeURIComponent(fragment);
      } catch {
        frag = fragment;
      }
      const anchors = getAnchors(resolved);
      if (!anchors.has(frag)) {
        errors.push(`${filepath}: broken fragment #${frag} in link: ${display}`);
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

  // Check 4: banned hype phrases — prose only, stripped of code, comments, ref-defs, link URLs.
  // Normalize whitespace so multi-word phrases spanning line breaks are caught.
  const prose = noFenced
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/^(?: {4,}|\t).+$/gm, " ")
    .replace(/^ {0,3}\[[^\]]+\]:\s+\S+.*$/gm, " ")
    .replace(/(`{2,})([\s\S]*?)\1/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/\[(?:[^\]]*)\]\((?:[^)"'\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g, (lm) => {
      const textOnly = lm.match(/^\[([^\]]*)\]/)?.[1] ?? "";
      return `[${textOnly}]`;
    });
  const lower = prose.toLowerCase().replace(/\s+/g, " ");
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
