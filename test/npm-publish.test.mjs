import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/npm-publish.sh', import.meta.url));

function run(stubDir, extraEnv = {}) {
  return spawnSync('bash', [SCRIPT, '1.0.0-test'], {
    env: {
      ...process.env,
      PATH: `${stubDir}:${process.env.PATH}`,
      NODE_AUTH_TOKEN: 'secret-token',
      NPM_CONFIG_USERCONFIG: '/tmp/.npmrc-ci',
      npm_config_userconfig: '/tmp/.npmrc-ci',
      ...extraEnv,
    },
    encoding: 'utf8',
  });
}

describe('npm-publish.sh OIDC trusted publishing', () => {
  let dir, logFile, stateFile;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'npm-publish-test-'));
    logFile = join(dir, 'calls.log');
    stateFile = join(dir, 'state');
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('OIDC attempt receives neither NODE_AUTH_TOKEN nor NPM_CONFIG_USERCONFIG', () => {
    writeFileSync(logFile, '');
    const stub = join(dir, 'npm');
    writeFileSync(stub, `#!/usr/bin/env bash
printf '%s|ARGS=%s|TOKEN=%s|USERCONFIG=%s|lc=%s\n' "$1" "$*" "\${NODE_AUTH_TOKEN:-UNSET}" "\${NPM_CONFIG_USERCONFIG:-UNSET}" "\${npm_config_userconfig:-UNSET}" >> "${logFile}"
[ "$1" = "view" ] && exit 1
[ "$1" = "publish" ] && exit 0
`);
    chmodSync(stub, 0o755);

    const result = run(dir);

    assert.equal(result.status, 0, `stderr: ${result.stderr}\nstdout: ${result.stdout}`);
    const lines = readFileSync(logFile, 'utf8').trim().split('\n');
    const publishLine = lines.find(l => l.startsWith('publish|'));
    assert.ok(publishLine, 'npm publish must be called');
    assert.match(publishLine, /TOKEN=UNSET/, 'NODE_AUTH_TOKEN must be unset for OIDC attempt');
    assert.match(publishLine, /USERCONFIG=UNSET/, 'NPM_CONFIG_USERCONFIG must be unset for OIDC attempt');
    assert.match(publishLine, /lc=UNSET/, 'npm_config_userconfig must be unset for OIDC attempt');
    assert.match(publishLine, /ARGS=publish.*--loglevel verbose/, 'OIDC attempt must pass --loglevel verbose');
    assert.match(result.stdout, /Published via OIDC/);
  });

  it('fallback branch preserves NODE_AUTH_TOKEN and NPM_CONFIG_USERCONFIG when OIDC returns E404', () => {
    writeFileSync(logFile, '');
    writeFileSync(stateFile, '0');
    const stub = join(dir, 'npm');
    writeFileSync(stub, `#!/usr/bin/env bash
printf '%s|ARGS=%s|TOKEN=%s|USERCONFIG=%s|lc=%s\n' "$1" "$*" "\${NODE_AUTH_TOKEN:-UNSET}" "\${NPM_CONFIG_USERCONFIG:-UNSET}" "\${npm_config_userconfig:-UNSET}" >> "${logFile}"
[ "$1" = "view" ] && exit 1
if [ "$1" = "publish" ]; then
  COUNT=\$(cat "${stateFile}" 2>/dev/null || echo 0)
  echo \$((COUNT + 1)) > "${stateFile}"
  if [ "\$COUNT" = "0" ]; then
    echo "npm ERR! code E404"
    exit 1
  fi
  exit 0
fi
`);
    chmodSync(stub, 0o755);

    const result = run(dir);

    assert.equal(result.status, 0, `stderr: ${result.stderr}\nstdout: ${result.stdout}`);
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
    const publishLines = lines.filter(l => l.startsWith('publish|'));
    assert.equal(publishLines.length, 2, 'npm publish must be called twice (OIDC then fallback)');

    assert.match(publishLines[0], /TOKEN=UNSET/, 'OIDC attempt must not carry NODE_AUTH_TOKEN');
    assert.match(publishLines[0], /USERCONFIG=UNSET/, 'OIDC attempt must not carry NPM_CONFIG_USERCONFIG');

    assert.match(publishLines[1], /TOKEN=secret-token/, 'fallback must carry NODE_AUTH_TOKEN');
    assert.match(publishLines[1], /USERCONFIG=\/tmp\/.npmrc-ci/, 'fallback must carry NPM_CONFIG_USERCONFIG');
  });
});
