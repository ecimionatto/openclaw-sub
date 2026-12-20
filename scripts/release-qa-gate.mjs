#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = join(__dirname, '..');
const platform = process.platform;
const isLinux = platform === 'linux';

function run(cmd, extraEnv = {}) {
  console.log(`  > ${cmd}`);
  execSync(cmd, {
    cwd: repoRoot,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
}

function capture(cmd) {
  return execSync(cmd, { cwd: repoRoot, encoding: 'utf8' });
}

console.log(`\n=== release-qa-gate: platform=${platform} tmpdir=${tmpdir()} ===\n`);

// 1. npm pack validation
console.log('[1/3] Validating npm pack...');
const packOut = capture('npm pack --dry-run 2>&1');
console.log(packOut);
if (/was invalid and removed|auto-corrected/.test(packOut)) {
  console.error('FAIL: npm pack reported bin/field validation warnings');
  process.exit(1);
}
console.log('PASS: npm pack ok\n');

// 2. Ubuntu install script — Linux only
if (isLinux) {
  console.log('[2/3] Validating install-ubuntu.sh (DRY_RUN=1)...');
  run('bash scripts/install-ubuntu.sh', { DRY_RUN: '1' });
  console.log('PASS: install-ubuntu.sh ok\n');
} else {
  console.log(`[2/3] Skipping install-ubuntu.sh (platform=${platform})\n`);
}

// 3. Help command
console.log('[3/3] Validating bin entry...');
run('node ./bin/clawsub.mjs help');
console.log('PASS: bin entry ok\n');

console.log('=== release-qa-gate: ALL CHECKS PASSED ===\n');
