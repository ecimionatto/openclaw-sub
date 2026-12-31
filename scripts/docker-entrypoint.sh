#!/usr/bin/env bash
set -euo pipefail

CLAWSUB_HOME="${CLAWSUB_HOME:-/home/node/.clawsub}"
CONFIG="$CLAWSUB_HOME/clawsub.json"

first_run() { [ ! -f "$CONFIG" ]; }

resolve_ollama_model_auto() {
  local mem_avail_kb cg_max cg_current cg_avail_kb ram_kb
  mem_avail_kb=$(grep -i 'MemAvailable' /proc/meminfo 2>/dev/null | awk '{print $2}' || echo "")
  cg_max=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo "max")
  cg_current=$(cat /sys/fs/cgroup/memory.current 2>/dev/null || echo "0")

  if [ "$cg_max" != "max" ] && [ -n "$cg_max" ] && [ "$cg_max" -gt 0 ] 2>/dev/null; then
    cg_avail_kb=$(( (cg_max - ${cg_current:-0}) / 1024 ))
    if [ -n "${mem_avail_kb:-}" ] && [ "${mem_avail_kb:-0}" -gt 0 ] 2>/dev/null; then
      ram_kb=$(( mem_avail_kb < cg_avail_kb ? mem_avail_kb : cg_avail_kb ))
    else
      ram_kb=$cg_avail_kb
    fi
  elif [ -n "${mem_avail_kb:-}" ] && [ "${mem_avail_kb:-0}" -gt 0 ] 2>/dev/null; then
    ram_kb=$mem_avail_kb
  else
    ram_kb=4194304
  fi
  local ram_gb=$(( ram_kb / 1048576 ))
  if   [ "$ram_gb" -ge 64 ]; then echo "qwen2.5-coder:32b"
  elif [ "$ram_gb" -ge 24 ]; then echo "qwen2.5-coder:14b"
  elif [ "$ram_gb" -ge 8  ]; then echo "qwen2.5-coder:7b"
  else                             echo "smollm2:135m"
  fi
}

has_credential_files() {
  [ -f "${HOME:-/home/node}/.claude/.credentials.json" ] || \
  [ -f "${HOME:-/home/node}/.config/anthropic/credentials.json" ] || \
  [ -f "${HOME:-/home/node}/.config/codex/auth.json" ]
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

write_config() {
  mkdir -p "$CLAWSUB_HOME"
  printf '{"mode":"%s","version":1}\n' "$1" > "$CONFIG"
}

if first_run; then
  mkdir -p "$CLAWSUB_HOME"
  echo "🦞 openclaw-sub — first run, detecting config mode..."

  if [ -n "${ANTHROPIC_API_KEY:-}" ] || [ -n "${OPENAI_API_KEY:-}" ] || [ -n "${GEMINI_API_KEY:-}" ]; then
    warn_metered_api
    write_config "api-keys"
    export CLAWSUB_ONBOARDING_MODE=api-keys
  elif [ -n "${CLAWSUB_LOCAL_OPENAI_URL:-}" ]; then
    write_config "local-openai"
    export CLAWSUB_ONBOARDING_MODE=local-openai
    echo "Local OpenAI-compatible mode: url=$CLAWSUB_LOCAL_OPENAI_URL"
  elif [ -n "${OLLAMA_HOST:-}" ] || [ "${CLAWSUB_DEFAULT_LOCAL:-0}" = "1" ]; then
    if has_credential_files; then
      echo "Subscription credential files found — using subscription CLI mode."
      write_config "subscription"
      export CLAWSUB_ONBOARDING_MODE=subscription
    else
      export OLLAMA_HOST="${OLLAMA_HOST:-http://ollama:11434}"
      if [ "${CLAWSUB_OLLAMA_MODEL:-}" = "auto" ]; then
        export CLAWSUB_OLLAMA_MODEL="$(resolve_ollama_model_auto)"
        echo "CLAWSUB_OLLAMA_MODEL=auto → resolved to $CLAWSUB_OLLAMA_MODEL"
      else
        export CLAWSUB_OLLAMA_MODEL="${CLAWSUB_OLLAMA_MODEL:-smollm2:135m}"
      fi
      write_config "local-ollama"
      export CLAWSUB_ONBOARDING_MODE=local-ollama
      echo "Local Ollama mode: host=$OLLAMA_HOST model=$CLAWSUB_OLLAMA_MODEL"
    fi
  else
    write_config "subscription"
    export CLAWSUB_ONBOARDING_MODE=subscription
    echo "Subscription CLI mode (default, \$0 extra bills)."
    echo "Mount your subscription CLI auth dirs via Docker volumes to authenticate."
    echo "See: https://github.com/ecimionatto/openclaw-sub#run-with-docker-30s"
    if [ -t 0 ]; then
      exec clawsub init --wizard
    fi
  fi
fi

if [ "${1:-}" = "clawsub" ]; then
  shift
fi

if [ $# -eq 0 ]; then
  exec clawsub
else
  exec clawsub "$@"
fi
