#!/usr/bin/env bash
# Live Ollama integration test for CI/CD.
# Expects ollama to be installed and smollm2:135m already pulled.
# OLLAMA_NUM_PARALLEL=1 and OLLAMA_MAX_LOADED_MODELS=1 must be set by the caller.
set -euo pipefail

TIMEOUT="${CLAWSUB_OLLAMA_TEST_TIMEOUT:-120}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
CLAWSUB="$REPO_ROOT/bin/clawsub.mjs"
MODEL="${OLLAMA_TEST_MODEL:-smollm2:135m}"

log() { echo "[test-ollama-live] $*"; }
fail() { echo "[test-ollama-live] FAIL: $*" >&2; exit 1; }

# --- 1. Start ollama serve (background) ---
log "Starting ollama serve..."
ollama serve &
OLLAMA_PID=$!
trap 'kill "$OLLAMA_PID" 2>/dev/null || true' EXIT

# Wait for ollama to be ready (up to 30s)
for i in $(seq 1 30); do
  if ollama list 2>/dev/null | grep -q "$MODEL"; then
    break
  fi
  if [ "$i" -eq 30 ]; then
    fail "ollama did not become ready within 30s"
  fi
  sleep 1
done
log "Ollama ready."

# --- 2. Verify model is available ---
log "Verifying $MODEL is available..."
ollama list | grep -q "$MODEL" || fail "Model $MODEL not found — was it pulled?"
log "Model $MODEL confirmed."

# --- 3. Isolated CLAWSUB_HOME for the test ---
TEST_HOME=$(mktemp -d /tmp/clawsub-ollama-live-XXXXXX)
trap 'kill "$OLLAMA_PID" 2>/dev/null || true; rm -rf "$TEST_HOME"' EXIT
export CLAWSUB_HOME="$TEST_HOME"
export HOME="$TEST_HOME"

# --- 4. Write a minimal ollama-only config ---
# CLAWSUB_HOME=$TEST_HOME, so loadConfig reads $TEST_HOME/clawsub.json
mkdir -p "$TEST_HOME"
cat > "$TEST_HOME/clawsub.json" <<EOF
{
  "chain": ["ollama:$MODEL"],
  "workspace": "/tmp",
  "quietWindows": [],
  "quotaReservationWindows": [],
  "enableSessionBaton": false,
  "providerOptions": {"ollama": {"numPredict": 50}}
}
EOF
log "Config written: ollama-only chain with $MODEL (numPredict=50)"

# --- 5. Run clawsub with a simple prompt (timeout guard) ---
log "Running clawsub run with ollama provider..."
PROMPT="Reply with exactly the word PONG and nothing else."
OUTPUT=$(timeout "$TIMEOUT" node "$CLAWSUB" run "$PROMPT" 2>&1) || fail "clawsub run exited non-zero"
log "clawsub run output: $OUTPUT"
# Verify dispatch reached ollama; do not assert exact model response text —
# smollm2:135m may not reliably echo "PONG" on every run.
echo "$OUTPUT" | grep -iq "provider=ollama" || fail "Expected dispatch to provider=ollama, got: $OUTPUT"
log "PASS: clawsub run with ollama."

# --- 6. Cloud-quota -> ollama failover test ---
log "Testing cloud-quota -> ollama failover..."
cat > "$TEST_HOME/clawsub.json" <<EOF
{
  "chain": ["claude", "ollama:$MODEL"],
  "workspace": "/tmp",
  "quietWindows": [],
  "quotaReservationWindows": [],
  "enableSessionBaton": false,
  "providerOptions": {"ollama": {"numPredict": 50}}
}
EOF

# Inject a fake claude binary that emits a quota error
FAKE_BIN_DIR=$(mktemp -d /tmp/clawsub-fake-bin-XXXXXX)
cat > "$FAKE_BIN_DIR/claude" <<'CLAUDE_EOF'
#!/usr/bin/env bash
echo "You've hit your 5-hour limit · resets 3:20pm (America/New_York)" >&2
exit 1
CLAUDE_EOF
chmod +x "$FAKE_BIN_DIR/claude"

FAILOVER_OUTPUT=$(timeout "$TIMEOUT" env PATH="$FAKE_BIN_DIR:$PATH" node "$CLAWSUB" run "$PROMPT" 2>&1) || fail "failover run exited non-zero"
# Verify failover occurred: dispatch must show provider=ollama (not claude).
# We do not assert the model's exact response text — smollm2:135m is a 135M-param
# model that may not reliably echo back "PONG", especially on a warm second call.
echo "$FAILOVER_OUTPUT" | grep -iq "provider=ollama" || fail "Expected failover to provider=ollama, got: $FAILOVER_OUTPUT"
rm -rf "$FAKE_BIN_DIR"
log "PASS: cloud-quota failover to ollama."

# --- 7. doctor --probe for ollama ---
# Reset to ollama-only config so doctor doesn't report issues for uninstalled cloud providers
cat > "$TEST_HOME/clawsub.json" <<EOF
{
  "chain": ["ollama:$MODEL"],
  "workspace": "/tmp",
  "quietWindows": [],
  "quotaReservationWindows": [],
  "enableSessionBaton": false,
  "providerOptions": {"ollama": {"numPredict": 50}}
}
EOF
log "Running doctor --probe for ollama..."
DOCTOR_EXIT=0
DOCTOR_OUTPUT=$(timeout 30 node "$CLAWSUB" doctor --probe 2>&1) || DOCTOR_EXIT=$?
log "doctor --probe output: $DOCTOR_OUTPUT"
echo "$DOCTOR_OUTPUT" | grep -iq "ollama" || fail "Expected 'ollama' in doctor --probe output"
# Verify the ollama probe itself was verified (not just that ollama was mentioned)
# doctor --probe outputs "auth OK" on success (not "authenticated"/"verified")
echo "$DOCTOR_OUTPUT" | grep -i "ollama" | grep -iq "auth OK\|authenticated\|verified" || fail "Expected ollama probe to show auth OK/authenticated/verified in doctor output"
if [ $DOCTOR_EXIT -ne 0 ]; then
  # In CI, 'openclaw' is not installed; that is the only expected non-zero cause.
  # Fail if any ✗ line is NOT about openclaw/OpenClaw.
  UNEXPECTED=$(echo "$DOCTOR_OUTPUT" | grep "✗" | grep -iv "openclaw" || true)
  [ -z "$UNEXPECTED" ] || fail "doctor --probe had unexpected failures: $UNEXPECTED"
  log "INFO: doctor exited non-zero — openclaw binary not installed in CI (expected)"
fi
log "PASS: doctor --probe for ollama."

log "All live ollama tests passed."
