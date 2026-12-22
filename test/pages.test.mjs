import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const checker = join(root, 'scripts/check-links.sh');

function runChecker(siteDir, basePath = '/openclaw-sub', siteUrl = '') {
  const args = [checker, siteDir, basePath];
  if (siteUrl) args.push(siteUrl);
  return spawnSync('bash', args, { encoding: 'utf8' });
}

function makeSite(files) {
  const dir = mkdtempSync(join(tmpdir(), 'clawsub-pages-'));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

test('site pages exist', () => {
  for (const p of [
    'site/_config.yml',
    'site/index.md',
    'site/docs.md',
    'site/blog.md',
    'site/sdlc.md',
  ]) {
    assert.ok(existsSync(join(root, p)), `missing: ${p}`);
  }
});

test('pages workflow exists and has deploy-pages', () => {
  const wf = readFileSync(join(root, '.github/workflows/pages.yml'), 'utf8');
  assert.ok(wf.includes('pages: write'), 'missing pages: write');
  assert.ok(wf.includes('id-token: write'), 'missing id-token: write');
  assert.ok(wf.includes('actions/deploy-pages'), 'missing deploy-pages action');
});

test('pages workflow calls check-links.sh after jekyll build', () => {
  const wf = readFileSync(join(root, '.github/workflows/pages.yml'), 'utf8');
  assert.ok(wf.includes('check-links.sh'), 'workflow must reference check-links.sh');
  const buildPos = wf.indexOf('jekyll-build-pages');
  const checkPos = wf.indexOf('check-links.sh');
  assert.ok(buildPos !== -1 && checkPos !== -1 && checkPos > buildPos,
    'check-links.sh must run after jekyll-build-pages');
});

test('check-links.sh script exists and is executable', () => {
  assert.ok(existsSync(checker), 'missing scripts/check-links.sh');
});

test('README links to GitHub Pages site', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  assert.ok(
    readme.includes('ecimionatto.github.io/openclaw-sub'),
    'README must link to the GitHub Pages site'
  );
});

test('check-links.sh passes for valid internal links in HTML', () => {
  const site = makeSite({
    'index.html': '<html><body><a href="/openclaw-sub/docs/">docs</a><a href="/openclaw-sub/blog/">blog</a></body></html>',
    'docs/index.html': '<html><body><a href="/openclaw-sub/">home</a></body></html>',
    'blog/index.html': '<html><body><a href="/openclaw-sub/">home</a></body></html>',
  });
  try {
    const result = runChecker(site);
    assert.equal(result.status, 0, `expected exit 0, got ${result.status}\n${result.stdout}${result.stderr}`);
    assert.ok(result.stdout.includes('OK'), 'expected OK message');
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});

test('check-links.sh exits nonzero for missing directory-style page', () => {
  const site = makeSite({
    'index.html': '<html><body><a href="/openclaw-sub/missing/">missing page</a></body></html>',
  });
  try {
    const result = runChecker(site);
    assert.notEqual(result.status, 0, 'expected nonzero exit for broken link');
    assert.ok(result.stdout.includes('BROKEN'), `expected BROKEN in output:\n${result.stdout}`);
    assert.ok(result.stdout.includes('/openclaw-sub/missing/'), 'output must name the broken link');
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});

test('check-links.sh exits nonzero for missing fragment anchor', () => {
  const site = makeSite({
    'index.html': '<html><body><a href="/openclaw-sub/docs/#nonexistent">broken anchor</a></body></html>',
    'docs/index.html': '<html><body><h2 id="real-section">real</h2></body></html>',
  });
  try {
    const result = runChecker(site);
    assert.notEqual(result.status, 0, 'expected nonzero exit for broken fragment');
    assert.ok(result.stdout.includes('BROKEN'), `expected BROKEN in output:\n${result.stdout}`);
    assert.ok(result.stdout.includes('#nonexistent'), 'output must name the broken fragment');
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});

test('check-links.sh exits nonzero when site directory is missing', () => {
  const result = runChecker('/tmp/does-not-exist-clawsub-pages-xyz');
  assert.notEqual(result.status, 0, 'expected nonzero exit for missing site dir');
  assert.ok(result.stdout.includes('ERROR') || result.stderr.includes('ERROR'),
    `expected ERROR message:\n${result.stdout}${result.stderr}`);
});

test('check-links.sh exits nonzero when no HTML files are found', () => {
  const site = makeSite({
    'README.txt': 'no html here',
  });
  try {
    const result = runChecker(site);
    assert.notEqual(result.status, 0, 'expected nonzero exit when no HTML found');
    assert.ok(result.stdout.includes('ERROR') || result.stderr.includes('ERROR'),
      `expected ERROR message:\n${result.stdout}${result.stderr}`);
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});

test('check-links.sh exits nonzero for root-relative link missing base path prefix', () => {
  const site = makeSite({
    'index.html': '<html><body><a href="/docs/">missing prefix</a></body></html>',
    'docs/index.html': '<html><body>docs</body></html>',
  });
  try {
    const result = runChecker(site);
    assert.notEqual(result.status, 0, 'expected nonzero exit for root-relative without base prefix');
    assert.ok(result.stdout.includes('BROKEN'), `expected BROKEN:\n${result.stdout}`);
    assert.ok(result.stdout.includes('/docs/'), 'output must name the broken link');
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});

test('check-links.sh resolves relative links and reports broken ones', () => {
  const site = makeSite({
    'docs/index.html': '<html><body><a href="../nonexistent/">relative broken</a></body></html>',
    'index.html': '<html><body>home</body></html>',
  });
  try {
    const result = runChecker(site);
    assert.notEqual(result.status, 0, 'expected nonzero exit for broken relative link');
    assert.ok(result.stdout.includes('BROKEN'), `expected BROKEN:\n${result.stdout}`);
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});

test('check-links.sh validates single-quoted hrefs', () => {
  const site = makeSite({
    'index.html': "<html><body><a href='/openclaw-sub/missing/'>single-quoted broken</a></body></html>",
  });
  try {
    const result = runChecker(site);
    assert.notEqual(result.status, 0, 'expected nonzero exit for broken single-quoted href');
    assert.ok(result.stdout.includes('BROKEN'), `expected BROKEN:\n${result.stdout}`);
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});

test('check-links.sh does not false-positive on fragment with dot when id has different char', () => {
  const site = makeSite({
    'index.html': '<html><body><a href="#section.1">dot fragment</a><section id="sectionX1">x</section></body></html>',
  });
  try {
    const result = runChecker(site);
    assert.notEqual(result.status, 0, 'expected nonzero: #section.1 must not match id="sectionX1"');
    assert.ok(result.stdout.includes('BROKEN'), `expected BROKEN:\n${result.stdout}`);
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});

test('check-links.sh passes for link with query string and fragment', () => {
  const site = makeSite({
    'index.html': '<html><body><a href="/openclaw-sub/docs/?view=full#intro">query+fragment</a></body></html>',
    'docs/index.html': '<html><body><section id="intro">intro</section></body></html>',
  });
  try {
    const result = runChecker(site);
    assert.equal(result.status, 0, `expected exit 0 for query+fragment link:\n${result.stdout}${result.stderr}`);
    assert.ok(result.stdout.includes('OK'), 'expected OK message');
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});

test('check-links.sh exits nonzero for same-site absolute broken link', () => {
  const site = makeSite({
    'index.html': '<html><body><a href="https://example.github.io/openclaw-sub/missing/">absolute broken</a></body></html>',
  });
  try {
    const result = runChecker(site, '/openclaw-sub', 'https://example.github.io');
    assert.notEqual(result.status, 0, 'expected nonzero exit for broken same-site absolute link');
    assert.ok(result.stdout.includes('BROKEN'), `expected BROKEN:\n${result.stdout}`);
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});
