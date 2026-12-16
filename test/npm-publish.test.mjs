import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/npm-publish.sh', import.meta.url));
const PROMOTE_SCRIPT = fileURLToPath(new URL('../scripts/npm-promote.sh', import.meta.url));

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

  it('fallback writes a scoped npmrc with auth token when OIDC returns E404', () => {
    writeFileSync(logFile, '');
    writeFileSync(stateFile, '0');
    const stub = join(dir, 'npm');
    writeFileSync(stub, `#!/usr/bin/env bash
# Capture --userconfig path and log its contents alongside other env
UC_PATH=""
args=("$@")
for ((i=0; i<\${#args[@]}; i++)); do
  if [[ "\${args[i]}" == "--userconfig" ]]; then UC_PATH="\${args[i+1]}"; fi
done
UC_CONTENT=""
[ -n "$UC_PATH" ] && [ -f "$UC_PATH" ] && UC_CONTENT=$(cat "$UC_PATH")
printf '%s|ARGS=%s|TOKEN=%s|USERCONFIG=%s|lc=%s|UCONTENT=%s\n' "$1" "$*" "\${NODE_AUTH_TOKEN:-UNSET}" "\${NPM_CONFIG_USERCONFIG:-UNSET}" "\${npm_config_userconfig:-UNSET}" "$UC_CONTENT" >> "${logFile}"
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

    assert.match(publishLines[1], /TOKEN=secret-token/, 'fallback must carry NODE_AUTH_TOKEN in env');
    assert.match(publishLines[1], /ARGS=publish.*--userconfig /, 'fallback must pass --userconfig to configure auth');
    assert.match(publishLines[1], /UCONTENT=\/\/registry\.npmjs\.org\/:_authToken=secret-token/, 'fallback npmrc must contain scoped auth token');
  });

  it('emits a notice and exits 0 when OIDC fails and NODE_AUTH_TOKEN is absent', () => {
    writeFileSync(logFile, '');
    const stub = join(dir, 'npm');
    writeFileSync(stub, `#!/usr/bin/env bash
printf '%s|ARGS=%s\n' "$1" "$*" >> "${logFile}"
[ "$1" = "view" ] && exit 1
if [ "$1" = "publish" ]; then
  echo "npm ERR! code E401"
  exit 1
fi
`);
    chmodSync(stub, 0o755);

    const result = run(dir, { NODE_AUTH_TOKEN: '' });

    assert.equal(result.status, 0, `should exit 0 when no token: stderr: ${result.stderr}`);
    assert.match(result.stdout, /::notice::/, 'should emit a workflow notice');
    assert.match(result.stdout, /skipping npm publish/, 'should mention skipping');
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
    const publishLines = lines.filter(l => l.startsWith('publish|'));
    assert.equal(publishLines.length, 1, 'must not retry publish when no token is available');
  });

  it('propagates non-authentication failures with exit 1', () => {
    writeFileSync(logFile, '');
    const stub = join(dir, 'npm');
    writeFileSync(stub, `#!/usr/bin/env bash
printf '%s|ARGS=%s\n' "$1" "$*" >> "${logFile}"
[ "$1" = "view" ] && exit 1
if [ "$1" = "publish" ]; then
  echo "npm ERR! code ECONNREFUSED"
  exit 1
fi
`);
    chmodSync(stub, 0o755);

    const result = run(dir);

    assert.equal(result.status, 1, 'must exit 1 on non-auth npm publish failure');
    assert.match(result.stdout, /::error::npm publish failed/, 'must emit error annotation');
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
    const publishLines = lines.filter(l => l.startsWith('publish|'));
    assert.equal(publishLines.length, 1, 'must not retry on non-auth error');
  });
});

describe('npm-promote.sh promotion workflow', () => {
  let dir, logFile, stateFile;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'npm-promote-test-'));
    logFile = join(dir, 'calls.log');
    stateFile = join(dir, 'state');
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  function runPromote(extraEnv = {}) {
    return spawnSync('bash', [PROMOTE_SCRIPT, '1.0.0'], {
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        NODE_AUTH_TOKEN: 'secret-token',
        ...extraEnv,
      },
      encoding: 'utf8',
    });
  }

  it('promotes via OIDC when dist-tag add succeeds', () => {
    writeFileSync(logFile, '');
    const stub = join(dir, 'npm');
    writeFileSync(stub, `#!/usr/bin/env bash
printf '%s|ARGS=%s|TOKEN=%s\n' "$1" "$*" "\${NODE_AUTH_TOKEN:-UNSET}" >> "${logFile}"
[ "$1" = "view" ] && echo "0.9.9" && exit 0
[ "$1" = "dist-tag" ] && exit 0
`);
    chmodSync(stub, 0o755);

    const result = runPromote();

    assert.equal(result.status, 0, `stderr: ${result.stderr}\nstdout: ${result.stdout}`);
    assert.match(result.stdout, /Promoted.*via OIDC/);
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
    const distTagLine = lines.find(l => l.startsWith('dist-tag|'));
    assert.ok(distTagLine, 'npm dist-tag must be called');
    assert.match(distTagLine, /TOKEN=UNSET/, 'OIDC attempt must not carry NODE_AUTH_TOKEN');
  });

  it('falls back to scoped npmrc when OIDC dist-tag returns E401', () => {
    writeFileSync(logFile, '');
    writeFileSync(stateFile, '0');
    const stub = join(dir, 'npm');
    writeFileSync(stub, `#!/usr/bin/env bash
UC_PATH=""
args=("$@")
for ((i=0; i<\${#args[@]}; i++)); do
  if [[ "\${args[i]}" == "--userconfig" ]]; then UC_PATH="\${args[i+1]}"; fi
done
UC_CONTENT=""
[ -n "$UC_PATH" ] && [ -f "$UC_PATH" ] && UC_CONTENT=$(cat "$UC_PATH")
printf '%s|ARGS=%s|TOKEN=%s|UCONTENT=%s\n' "$1" "$*" "\${NODE_AUTH_TOKEN:-UNSET}" "$UC_CONTENT" >> "${logFile}"
[ "$1" = "view" ] && echo "0.9.9" && exit 0
if [ "$1" = "dist-tag" ]; then
  COUNT=\$(cat "${stateFile}" 2>/dev/null || echo 0)
  echo \$((COUNT + 1)) > "${stateFile}"
  if [ "\$COUNT" = "0" ]; then
    echo "npm ERR! code E401"
    exit 1
  fi
  exit 0
fi
`);
    chmodSync(stub, 0o755);

    const result = runPromote();

    assert.equal(result.status, 0, `stderr: ${result.stderr}\nstdout: ${result.stdout}`);
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
    const distTagLines = lines.filter(l => l.startsWith('dist-tag|'));
    assert.equal(distTagLines.length, 2, 'dist-tag must be called twice (OIDC then fallback)');
    assert.match(distTagLines[0], /TOKEN=UNSET/, 'OIDC attempt must not carry NODE_AUTH_TOKEN');
    assert.match(distTagLines[1], /UCONTENT=\/\/registry\.npmjs\.org\/:_authToken=secret-token/, 'fallback npmrc must contain scoped auth token');
  });

  it('emits notice and exits 0 when OIDC fails and NODE_AUTH_TOKEN is absent', () => {
    writeFileSync(logFile, '');
    const stub = join(dir, 'npm');
    writeFileSync(stub, `#!/usr/bin/env bash
printf '%s|ARGS=%s\n' "$1" "$*" >> "${logFile}"
[ "$1" = "view" ] && echo "0.9.9" && exit 0
if [ "$1" = "dist-tag" ]; then
  echo "npm ERR! code E401"
  exit 1
fi
`);
    chmodSync(stub, 0o755);

    const result = runPromote({ NODE_AUTH_TOKEN: '' });

    assert.equal(result.status, 0, `should exit 0 when no token: stderr: ${result.stderr}`);
    assert.match(result.stdout, /::notice::/, 'should emit workflow notice');
    assert.match(result.stdout, /skipping dist-tag/, 'should mention skipping');
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
    const distTagLines = lines.filter(l => l.startsWith('dist-tag|'));
    assert.equal(distTagLines.length, 1, 'must not retry dist-tag when no token available');
  });

  it('propagates non-auth dist-tag failures with exit 1', () => {
    writeFileSync(logFile, '');
    const stub = join(dir, 'npm');
    writeFileSync(stub, `#!/usr/bin/env bash
printf '%s|ARGS=%s\n' "$1" "$*" >> "${logFile}"
[ "$1" = "view" ] && echo "0.9.9" && exit 0
if [ "$1" = "dist-tag" ]; then
  echo "npm ERR! code ECONNREFUSED"
  exit 1
fi
`);
    chmodSync(stub, 0o755);

    const result = runPromote();

    assert.equal(result.status, 1, 'must exit 1 on non-auth dist-tag failure');
    assert.match(result.stdout, /::error::npm dist-tag failed/, 'must emit error annotation');
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
    const distTagLines = lines.filter(l => l.startsWith('dist-tag|'));
    assert.equal(distTagLines.length, 1, 'must not retry on non-auth error');
  });
});
