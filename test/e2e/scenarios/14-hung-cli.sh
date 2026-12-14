#!/usr/bin/env bash
# Scenario 14: hung primary CLI times out -> failover to secondary; assert timed_out status and bounded retry
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s14"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=hung
export STUB_CODEX_MODE=success

"$CLAWSUB" init --chain claude,codex 2>&1
> "$STUB_LOG"

# Patch clawsub.json to use a short per-attempt timeout so the hung stub is killed quickly
node -e "
  const fs = require('fs');
  const f = process.env.CLAWSUB_HOME + '/clawsub.json';
  const cfg = JSON.parse(fs.readFileSync(f, 'utf8'));
  cfg.perAttemptTimeoutMs = 500;
  fs.writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n');
"

OUT=$("$CLAWSUB" run "hello scenario 14" 2>&1) || fail "run exited non-zero (expected codex fallback): $OUT"

echo "$OUT" | grep -qF "stub-codex-response: ok" \
  && pass "output from codex (hung-CLI failover confirmed)" \
  || fail "unexpected output: $OUT"

CLAUDE_COUNT=$(grep -c "^claude " "$STUB_LOG" 2>/dev/null || true)
CODEX_COUNT=$(grep -c "^codex " "$STUB_LOG" 2>/dev/null || true)

[ "$CLAUDE_COUNT" -eq 1 ] && pass "claude attempted exactly once before timeout" || fail "claude count: $CLAUDE_COUNT"
[ "$CODEX_COUNT" -eq 1 ] && pass "codex invoked exactly once" || fail "codex count: $CODEX_COUNT"

echo "$OUT" | grep -qiE "timed_out|timeout|timed out" \
  && pass "output contains timed_out status for hung provider" \
  || fail "output lacks timed_out status: $OUT"
