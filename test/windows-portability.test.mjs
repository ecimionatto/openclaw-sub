import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const CHECKER = fileURLToPath(new URL('../scripts/check-windows-portability.mjs', import.meta.url));

function runChecker(dir) {
  return spawnSync('node', [CHECKER, '--dir', dir], { encoding: 'utf8' });
}

function makeFixtureDir(files) {
  const base = mkdtempSync(join(tmpdir(), 'wp-fixture-'));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(base, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return base;
}

// Fixture content is assembled via concatenation so the anti-patterns do not
// appear as single literal strings on a source line in this test file.

// Pattern 1 fixture: URL .pathname anti-pattern — assembled via variables to avoid triggering this checker.
const urlBase = "new URL('../fixtures', import.meta.url)";
const pathnameFixtureLine = `const p = path.join(${urlBase}` + `.pathname, 'foo.json');`;
const URL_PATHNAME_FIXTURE = [
  "import path from 'node:path';",
  "// line 2",
  pathnameFixtureLine,
].join('\n');

// Pattern 2 fixture: dynamic import with path.join — split similarly.
const importCallPrefix = 'const mod = await import(';
const pathJoinSuffix = "path.join(dir, 'plugin.mjs'));";
const IMPORT_PATH_JOIN_FIXTURE = [
  "import path from 'node:path';",
  "const dir = '/some/dir';",
  importCallPrefix + pathJoinSuffix,
].join('\n');

describe('check-windows-portability: clean code passes', () => {
  it('correct fileURLToPath usage produces no violations', () => {
    const dir = makeFixtureDir({
      'test/clean.test.mjs': [
        "import { fileURLToPath } from 'node:url';",
        "import path from 'node:path';",
        "const __dirname = path.dirname(fileURLToPath(import.meta.url));",
        "const mod = await import(new URL('../src/foo.mjs', import.meta.url).href);",
      ].join('\n'),
    });
    try {
      const r = runChecker(dir);
      assert.equal(r.status, 0, `expected exit 0 but got:\n${r.stdout}\n${r.stderr}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('check-windows-portability: url-pathname anti-pattern', () => {
  it('detects the url-pathname anti-pattern and reports correct line number', () => {
    const dir = makeFixtureDir({
      'test/bad-url.test.mjs': URL_PATHNAME_FIXTURE,
    });
    try {
      const r = runChecker(dir);
      assert.notEqual(r.status, 0, 'expected non-zero exit for url-pathname pattern');
      assert.match(r.stderr, /bad-url\.test\.mjs:3/, 'should report line 3');
      assert.match(r.stderr, /url-pathname/, 'should include pattern id');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('check-windows-portability: import-path-join anti-pattern', () => {
  it('detects the import-path-join anti-pattern and reports correct line number', () => {
    const dir = makeFixtureDir({
      'scripts/bad-import.mjs': IMPORT_PATH_JOIN_FIXTURE,
    });
    try {
      const r = runChecker(dir);
      assert.notEqual(r.status, 0, 'expected non-zero exit for import-path-join pattern');
      assert.match(r.stderr, /bad-import\.mjs:3/, 'should report line 3');
      assert.match(r.stderr, /import-path-join/, 'should include pattern id');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('check-windows-portability: repo self-check', () => {
  it('the actual repo test/ and scripts/ directories pass cleanly', () => {
    const repoRoot = fileURLToPath(new URL('..', import.meta.url));
    const r = spawnSync('node', [CHECKER, '--dir', repoRoot], { encoding: 'utf8' });
    assert.equal(
      r.status, 0,
      `repo itself has Windows portability violations:\n${r.stderr}`,
    );
  });
});
