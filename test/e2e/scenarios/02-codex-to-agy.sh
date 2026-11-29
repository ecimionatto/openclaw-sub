#!/usr/bin/env bash
# Scenario 2: codex quota exhausted -> failover to agy (claude pre-exhausted in state)
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s02"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=quota
export STUB_CODEX_MODE=quota
unset STUB_AGY_MODE

"$CLAWSUB" init --chain claude,codex,agy 2>&1

# Pre-seed state so claude is in cooldown (router fast-skips it, only codex+agy are tried)
FUTURE=$(node -e "console.log(new Date(Date.now()+3600000).toISOString())")
mkdir -p "$SCENARIO_HOME"
cat > "$SCENARIO_HOME/clawsub-state.json" << STATE
{"providers":{"claude":{"status":"cooldown","cooldownUntil":"$FUTURE"}}}
STATE

> "$STUB_LOG"  # truncate after init+state-seed; no --version noise in remaining assertions

OUT=$("$CLAWSUB" run "hello scenario 2" 2>&1) || fail "run exited non-zero: $OUT"
echo "$OUT" | grep -qF "stub-agy-response: ok" \
  && pass "output from agy (codex->agy failover confirmed)" \
  || fail "unexpected output: $OUT"

grep -q "^codex " "$STUB_LOG" && pass "codex was invoked" || fail "codex not in STUB_LOG"
grep -q "^agy " "$STUB_LOG" && pass "agy was invoked" || fail "agy not in STUB_LOG"

# Assert pre-seeded claude cooldown was respected (no claude prompt invocations)
if grep -q "^claude " "$STUB_LOG" 2>/dev/null; then
  fail "claude was invoked despite being pre-seeded as cooled down"
else
  pass "claude NOT invoked (cooldown respected)"
fi
