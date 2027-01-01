#!/usr/bin/env node
/**
 * Static checker for Windows portability anti-patterns in ESM source files.
 * Scans test/**\/*.mjs and scripts/**\/*.mjs (or a --dir override).
 * Exit 0 = clean; non-zero = violations found (file:line diagnostics on stderr).
 *
 * Run: node scripts/check-windows-portability.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const dirArgIdx = args.indexOf('--dir');
const scanRoot = dirArgIdx !== -1 ? args[dirArgIdx + 1] : ROOT;

const SCAN_DIRS = ['test', 'scripts'];

// Token strings split far apart so this file never self-triggers on its own lines.
const NEW_URL_TOKEN = 'new URL(';


const PATHNAME_TOKEN = '.pathname';


const PATH_JOIN_TOKEN = 'path.join(';

const PATTERNS = [
  {
    id: 'url-pathname',
    // Only flag filesystem-path usage: new URL(...).pathname combined with path.join/dirname/resolve.
    // Anchored to lines containing new URL( or path.join( to preserve accurate line numbers.
    shouldCheck(line) {
      return line.includes(NEW_URL_TOKEN) ||
             line.includes(PATH_JOIN_TOKEN) ||
             line.includes('path.dirname(') ||
             line.includes('path.resolve(');
    },
    test(window, _anchorLine) {
      return window.includes(NEW_URL_TOKEN) &&
             window.includes(PATHNAME_TOKEN) &&
             (window.includes(PATH_JOIN_TOKEN) ||
              window.includes('path.dirname(') ||
              window.includes('path.resolve('));
    },
    message:
      'use fileURLToPath(new URL(...)) for filesystem paths — ' +
      'avoid .pathname (adds leading slash on Windows)',
  },
  {
    id: 'import-path-join',
    // Detect dynamic import with path.join as direct argument, or generated import-from specifiers.
    // Anchored to lines with the import keyword to preserve accurate line numbers.
    shouldCheck(line) {
      return /\bimport\b/.test(line);
    },
    test(window, anchorLine) {
      if (!window.includes(PATH_JOIN_TOKEN)) return false;
      // Dynamic import with path.join as direct argument (possibly multiline).
      if (/\bimport\s*\(\s*path\.join\(/.test(window)) return true;
      // Generated ESM specifier: import...from on anchor line, path.join anywhere in the expression window.
      if (/\bimport\b/.test(anchorLine) && /\bfrom\b/.test(anchorLine) && window.includes(PATH_JOIN_TOKEN)) return true;
      return false;
    },
    message:
      'use new URL(..., import.meta.url).href for ESM dynamic imports — ' +
      'path.join() produces backslashes on Windows',
  },
];

/**
 * Collect lines starting at startIdx until parentheses balance (depth returns to 0),
 * or until maxLines is reached. Only () parens are tracked as a simple expression-extent heuristic.
 * This handles deeply nested multiline expressions and avoids false positives from adjacent statements.
 */
function collectExpressionWindow(lines, startIdx, maxLines = 10) {
  let depth = 0;
  const collected = [];
  for (let i = startIdx; i < Math.min(startIdx + maxLines, lines.length); i++) {
    const line = lines[i];
    collected.push(line);
    for (const ch of line) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
    }
    if (depth <= 0) break;
  }
  return collected.join('\n');
}

function collectMjs(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectMjs(full));
    } else if (entry.isFile() && entry.name.endsWith('.mjs')) {
      results.push(full);
    }
  }
  return results;
}

// Exclude this file itself; it contains pattern fragments that would self-trigger.
const SELF = path.resolve(fileURLToPath(import.meta.url));
const files = SCAN_DIRS.flatMap((d) => collectMjs(path.join(scanRoot, d)))
  .filter((f) => path.resolve(f) !== SELF);

let failures = 0;

for (const file of files) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const reported = new Set();

  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trimStart().startsWith('//')) continue;

    for (const p of PATTERNS) {
      const key = `${p.id}:${i}`;
      if (reported.has(key)) continue;
      // Anchor: only start a multiline scan at lines containing a key token.
      if (!p.shouldCheck(lines[i])) continue;

      // Collect until parens balance to capture the full expression regardless of nesting depth.
      const win = collectExpressionWindow(lines, i);
      const winLineCount = win.split('\n').length;
      if (p.test(win, lines[i])) {
        reported.add(key);
        for (let k = 1; k < winLineCount; k++) reported.add(`${p.id}:${i + k}`);
        const rel = path.relative(scanRoot, file);
        process.stderr.write(`${rel}:${i + 1}: [${p.id}] ${p.message}\n`);
        failures++;
      }
    }
  }
}

if (failures > 0) {
  process.stderr.write(`\n${failures} Windows portability violation(s) found.\n`);
  process.exit(1);
} else {
  console.log('Windows portability check passed.');
  process.exit(0);
}
