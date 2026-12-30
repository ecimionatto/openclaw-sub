#!/usr/bin/env bash
set -euo pipefail

CLAWSUB_HOME="${CLAWSUB_HOME:-/home/node/.clawsub}"
CONFIG="$CLAWSUB_HOME/clawsub.json"

first_run() {
  [ ! -f "$CONFIG" ]
}

warn_metered_api() {
  echo ""
  echo "┌──────────────────────────────────────────────────────────────────────┐"
  echo "│  OPT-IN: Metered API keys detected.                                  │"
  echo "│  These keys bill per-token and incur charges beyond your subscription.│"
  echo "│  Only use them if you explicitly intend metered API billing.          │"
  echo "└──────────────────────────────────────────────────────────────────────┘"
  echo ""
}

if first_run; then
  mkdir -p "$CLAWSUB_HOME"
  echo "🦞 openclaw-sub — first run, detecting config mode..."

  if [ -n "${ANTHROPIC_API_KEY:-}" ] || [ -n "${OPENAI_API_KEY:-}" ] || [ -n "${GEMINI_API_KEY:-}" ]; then
    # (c) Opt-in metered API keys — explicit warning required
    warn_metered_api
    export CLAWSUB_ONBOARDING_MODE=api-keys
  elif [ -n "${OLLAMA_HOST:-}" ] || [ "${CLAWSUB_DEFAULT_LOCAL:-0}" = "1" ]; then
    # (b) Zero-login local Ollama model
    export OLLAMA_HOST="${OLLAMA_HOST:-http://ollama:11434}"
    export CLAWSUB_OLLAMA_MODEL="${CLAWSUB_OLLAMA_MODEL:-smollm2:135m}"
    export CLAWSUB_ONBOARDING_MODE=local-ollama
    echo "Local Ollama mode: host=$OLLAMA_HOST model=$CLAWSUB_OLLAMA_MODEL"
  else
    # (a) Subscription CLIs — default, $0 extra bills
    export CLAWSUB_ONBOARDING_MODE=subscription
    echo "Subscription CLI mode (default, \$0 extra bills)."
    echo "Mount your subscription CLI auth dirs via Docker volumes to authenticate."
    echo "See: https://github.com/ecimionatto/openclaw-sub#run-with-docker-30s"
    if [ -t 0 ]; then
      exec clawsub init --wizard
    fi
  fi
fi

# Allow `docker run img clawsub --version` by stripping the leading "clawsub" arg
if [ "${1:-}" = "clawsub" ]; then
  shift
fi

if [ $# -eq 0 ]; then
  exec clawsub
else
  exec clawsub "$@"
fi
