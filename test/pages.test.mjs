import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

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

test('pages workflow calls check-links.sh', () => {
  const wf = readFileSync(join(root, '.github/workflows/pages.yml'), 'utf8');
  assert.ok(wf.includes('check-links.sh'), 'workflow must reference check-links.sh');
});

test('check-links.sh script exists', () => {
  assert.ok(existsSync(join(root, 'scripts/check-links.sh')), 'missing scripts/check-links.sh');
});

test('README links to GitHub Pages site', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  assert.ok(
    readme.includes('ecimionatto.github.io/openclaw-sub'),
    'README must link to the GitHub Pages site'
  );
});
