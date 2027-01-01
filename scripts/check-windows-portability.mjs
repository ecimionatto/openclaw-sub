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

// Token strings split across assignments so the checker does not self-trigger.
const NEW_URL_TOKEN = 'new URL(';
const PATHNAME_TOKEN = '.pathname';
const PATH_JOIN_TOKEN = 'path.join(';

const PATTERNS = [
  {
    id: 'url-pathname',
    test(line) {
      return line.includes(NEW_URL_TOKEN) && line.includes(PATHNAME_TOKEN);
    },
    message:
      'use fileURLToPath(new URL(...)) for filesystem paths — ' +
      'avoid .pathname (adds leading slash on Windows)',
  },
  {
    id: 'import-path-join',
    test(line) {
      return /\bimport\s*\(/.test(line) && line.includes(PATH_JOIN_TOKEN);
    },
    message:
      'use new URL(..., import.meta.url).href for ESM dynamic imports — ' +
      'path.join() produces backslashes on Windows',
  },
];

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

const files = SCAN_DIRS.flatMap((d) => collectMjs(path.join(scanRoot, d)));

let failures = 0;

for (const file of files) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const p of PATTERNS) {
      if (line.trimStart().startsWith('//')) continue;
      if (p.test(line)) {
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
