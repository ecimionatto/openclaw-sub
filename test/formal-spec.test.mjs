import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const REQUIRED_FILES = [
  'formal/Orchestration.lean',
  'formal/README.md',
  '.github/workflows/formal.yml',
];

const REQUIRED_THEOREMS = [
  'mergeGateSafety',
  'dvGateSafety',
  'boundedRetry',
  'exhaustionLeadsToRescope',
  'concurrencyBound',
  'mustPreemptsLower',
  'reserveWindowQuota',
  'noPaidApiFallback',
  'rsiComposition',
  'rsiInductivePreservation',
];

describe('formal-spec', () => {
  it('required files exist', () => {
    for (const f of REQUIRED_FILES) {
      const full = path.join(root, f);
      let content;
      try {
        content = readFileSync(full, 'utf8');
      } catch {
        assert.fail(`Missing required file: ${f}`);
      }
      assert.ok(content.length > 0, `File is empty: ${f}`);
    }
  });

  it('Orchestration.lean declares all 7 theorem groups (10 theorem names)', () => {
    const lean = readFileSync(path.join(root, 'formal/Orchestration.lean'), 'utf8');
    for (const name of REQUIRED_THEOREMS) {
      assert.ok(lean.includes(`theorem ${name}`), `Missing theorem: ${name}`);
    }
  });

  it('Orchestration.lean contains zero sorry occurrences', () => {
    const lean = readFileSync(path.join(root, 'formal/Orchestration.lean'), 'utf8');
    // Match `sorry` only as a standalone Lean keyword (not inside hyphenated words like "zero-sorry")
    const matches = lean.match(/(?<![A-Za-z0-9_-])sorry(?![A-Za-z0-9_-])/g);
    assert.equal(matches, null, `Found sorry in Orchestration.lean: ${matches}`);
  });

  it('Orchestration.lean contains zero custom axiom declarations', () => {
    const lean = readFileSync(path.join(root, 'formal/Orchestration.lean'), 'utf8');
    const matches = lean.match(/^axiom /m);
    assert.equal(matches, null, `Found custom axiom in Orchestration.lean`);
  });

  it('formal.yml workflow triggers on formal/** path filter', () => {
    const yml = readFileSync(path.join(root, '.github/workflows/formal.yml'), 'utf8');
    assert.ok(yml.includes("'formal/**'"), 'formal.yml missing formal/** path filter');
  });

  it('formal.yml asserts zero sorry and zero axiom', () => {
    const yml = readFileSync(path.join(root, '.github/workflows/formal.yml'), 'utf8');
    assert.ok(yml.includes('sorry'), 'formal.yml does not check for sorry');
    assert.ok(yml.includes('axiom'), 'formal.yml does not check for axiom');
  });

  it('README.md mentions all 7 theorem numbers', () => {
    const readme = readFileSync(path.join(root, 'formal/README.md'), 'utf8');
    for (let i = 1; i <= 7; i++) {
      assert.ok(readme.includes(`| ${i} |`), `README missing theorem #${i}`);
    }
  });
});
