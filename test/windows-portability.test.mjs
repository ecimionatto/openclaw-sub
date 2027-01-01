import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const CHECKER = fileURLToPath(new URL('../scripts/check-windows-portability.mjs', import.meta.url));

function runChecker(dir) {
  return spawnSync(process.execPath, [CHECKER, '--dir', dir], { encoding: 'utf8' });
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

// Pattern 1 fixture: URL .pathname anti-pattern.
// urlBase and pathnameFixtureLine are spaced >2 lines apart so the checker's
// 3-line window never sees both 'new URL(' and '.pathname' + 'path.join(' together.
const urlBase = "new URL('../fixtures', import.meta.url)";



const pathnameFixtureLine = `const p = path.join(${urlBase}` + `.pathname, 'foo.json');`;
const URL_PATHNAME_FIXTURE = [
  "import path from 'node:path';",
  "// line 2",
  pathnameFixtureLine,
].join('\n');

// Pattern 2 fixture: generated ESM import specifier with path.join.
// Split so that 'path' and '.join(' are on different lines in this source file,
// preventing the checker's window from joining them into 'path.join('.
const importFromPrefix = "import x from " + "${JSON.stringify(path";
const importFromSuffix = ".join(dir, 'foo.mjs'))}" + "`";
const IMPORT_FROM_FIXTURE = [
  "import path from 'node:path';",
  "const dir = '/some/dir';",
  "`" + importFromPrefix + importFromSuffix + ";",
].join('\n');

// Multiline dynamic import fixture: import( on one line, path.join( on the next.
const importCallOpen = 'const mod = await import(';
const pathJoinArg = "path.join(dir, 'plugin.mjs'));";
const IMPORT_PATH_JOIN_MULTILINE_FIXTURE = [
  "import path from 'node:path';",
  "const dir = '/some/dir';",
  importCallOpen,
  "  " + pathJoinArg,
].join('\n');

// Multiline import-from fixture: import x from on one line, path.join on the next.
// 'path.join(' is split below so this source file does not self-trigger.
const pathJoinOpen = 'path' + '.join(';
const IMPORT_FROM_MULTILINE_FIXTURE = [
  "import path from 'node:path';",
  "const dir = '/some/dir';",
  "import x from `${JSON.stringify(",
  "  " + pathJoinOpen + "dir, 'foo.mjs')",
  ")}`",
].join('\n');

// Multiline URL-pathname filesystem fixture: path.dirname wrapping a new URL(...).pathname call.
// 'path.dirname(' is split below so this source file does not self-trigger the url-pathname check.
const pathDirOpen = 'path.dirname' + '(';
const URL_PATHNAME_MULTILINE_FIXTURE = [
  "import path from 'node:path';",
  "const dir = '/some/dir';",
  "const f = " + pathDirOpen,
  "  new URL(",
  "    import.meta.url",
  "  ).pathname",
  ");",
].join('\n');

// Clean fixture: unrelated URL parsing on one line, path.join on a separate statement.
// The checker must NOT flag these because they are not part of the same expression.
const URL_NO_FS_FIXTURE = [
  "const route = new URL(input).pathname;",
  "const file = path.join(dir, 'foo');",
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

  it('import-from with URL href is not flagged', () => {
    const dir = makeFixtureDir({
      'test/clean-import-from.test.mjs': [
        "import path from 'node:path';",
        "const href = new URL('./foo.mjs', import.meta.url).href;",
        "const code = `import x from ${JSON.stringify(href)}`;",
      ].join('\n'),
    });
    try {
      const r = runChecker(dir);
      assert.equal(r.status, 0, `expected exit 0 but got:\n${r.stdout}\n${r.stderr}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('unrelated URL pathname parsing adjacent to path.join is not flagged', () => {
    const dir = makeFixtureDir({
      'test/clean-url-pathname-adjacent.test.mjs': URL_NO_FS_FIXTURE,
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

  it('url.pathname without filesystem path usage is not flagged', () => {
    const dir = makeFixtureDir({
      'test/safe-url-pathname.test.mjs': [
        "const url = new URL('https://example.com/api/v1');",
        "const segment = url.pathname.split('/')[2];",
      ].join('\n'),
    });
    try {
      const r = runChecker(dir);
      assert.equal(r.status, 0, `expected exit 0 but got:\n${r.stdout}\n${r.stderr}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects multiline url-pathname filesystem expression and reports start line', () => {
    const dir = makeFixtureDir({
      'test/bad-url-multiline.test.mjs': URL_PATHNAME_MULTILINE_FIXTURE,
    });
    try {
      const r = runChecker(dir);
      assert.notEqual(r.status, 0, 'expected non-zero exit for multiline url-pathname');
      assert.match(r.stderr, /bad-url-multiline\.test\.mjs:3/, 'should report line 3 (start of expression)');
      assert.match(r.stderr, /url-pathname/, 'should include pattern id');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('check-windows-portability: import-path-join anti-pattern', () => {
  it('detects generated ESM import specifier with path.join and reports correct line number', () => {
    const dir = makeFixtureDir({
      'scripts/bad-import-from.mjs': IMPORT_FROM_FIXTURE,
    });
    try {
      const r = runChecker(dir);
      assert.notEqual(r.status, 0, 'expected non-zero exit for generated import-from pattern');
      assert.match(r.stderr, /bad-import-from\.mjs:3/, 'should report line 3');
      assert.match(r.stderr, /import-path-join/, 'should include pattern id');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects multiline dynamic import with path.join as direct argument and reports start line', () => {
    const dir = makeFixtureDir({
      'scripts/bad-import-multiline.mjs': IMPORT_PATH_JOIN_MULTILINE_FIXTURE,
    });
    try {
      const r = runChecker(dir);
      assert.notEqual(r.status, 0, 'expected non-zero exit for multiline import-path-join');
      assert.match(r.stderr, /bad-import-multiline\.mjs:3/, 'should report line 3 (start of expression)');
      assert.match(r.stderr, /import-path-join/, 'should include pattern id');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects multiline import-from with path.join on a subsequent line and reports start line', () => {
    const dir = makeFixtureDir({
      'scripts/bad-import-from-multiline.mjs': IMPORT_FROM_MULTILINE_FIXTURE,
    });
    try {
      const r = runChecker(dir);
      assert.notEqual(r.status, 0, 'expected non-zero exit for multiline import-from with path.join');
      assert.match(r.stderr, /bad-import-from-multiline\.mjs:3/, 'should report line 3 (start of expression)');
      assert.match(r.stderr, /import-path-join/, 'should include pattern id');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('check-windows-portability: repo self-check', () => {
  it('the actual repo test/ and scripts/ directories pass cleanly', () => {
    const repoRoot = fileURLToPath(new URL('..', import.meta.url));
    const r = spawnSync(process.execPath, [CHECKER, '--dir', repoRoot], { encoding: 'utf8' });
    assert.equal(
      r.status, 0,
      `repo itself has Windows portability violations:\n${r.stderr}`,
    );
  });
});
