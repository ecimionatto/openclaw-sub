# 🦞 `openclaw-sub` (`clawsub`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![GitHub release](https://img.shields.io/github/v/release/ecimionatto/openclaw-sub)](https://github.com/ecimionatto/openclaw-sub/releases)
[![npm version](https://img.shields.io/npm/v/openclaw-sub.svg)](https://www.npmjs.com/package/openclaw-sub)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-success.svg)](package.json)
[![Benchmarks](https://img.shields.io/badge/benchmarks-30--day%20cost%20model-orange.svg)](docs/BENCHMARKS.md)

---

## Start 100% local & free in 30s via Ollama or any OpenAI-compatible local server, and plug in any flat-rate subscription for frontier coding — $0 extra API bills either way.

**The Problem:**

You are paying $20–$200/mo for Claude Pro, Codex, or Gemini. But running agents 24/7 on them is broken:
- Overnight drain silently burns your 5-hour allowance while you sleep
- Raw subscription CLIs hang in headless/CI — waiting for a TTY permission prompt that never arrives
- When one CLI hits its limit, your agent hard-stops and loses all context
- Single-model autonomy means one provider's failure takes down your entire pipeline

You end up paying $100–$500+/mo in metered API bills just to keep agents reliably running around the clock.

**The Solution:**

`openclaw-sub` works with **any 1+ subscription** (Claude OR Codex OR Gemini OR Ollama) and adds:
- **Quota/overnight protection** — quiet windows pause heartbeats; your allowance is there when you need it
- **0ms failover + context baton** — reads the CLI's exact reset timestamp, switches instantly, hands off context so the next CLI picks up mid-task
- **Headless guardrails + live probes** — no TUI prompts hanging a Telegram/Discord turn
- **Optional Code Factory Mode** (`loop-pack`) — task queue → PR → blind review → auto-merge → OIDC release

> **Adding a 2nd subscription unlocks cross-provider failover and cross-family review** (e.g. Claude worker + Codex reviewer). But 1 is enough to start.

---

## Quickstart

```bash
# Just run this — no flags, no decisions:
npx openclaw-sub
# No config found → guided setup wizard (non-interactive safe, works in headless/CI).
# Already configured → live status + next-action hint.
```

### Install by Platform

**Linux (Ubuntu/Debian) — full VPS bootstrap:**

```bash
# Installs Node.js 22 LTS, OpenClaw, and your chosen subscription CLI(s), then configures clawsub.
# 1 subscription is enough — set CLAWSUB_CHAIN to whichever you have:
CLAWSUB_CHAIN=claude bash <(curl -fsSL https://raw.githubusercontent.com/ecimionatto/openclaw-sub/main/scripts/install-ubuntu.sh)
# or CLAWSUB_CHAIN=codex / CLAWSUB_CHAIN=agy / CLAWSUB_CHAIN=claude,codex (for failover)
```

**macOS:**

```bash
# Requires Node >=18 (brew install node) and your subscription CLI(s) already installed.
npx openclaw-sub   # wizard runs on first launch
```

**Windows (WSL2):**

```bash
# Inside your WSL2 Ubuntu shell — same as Linux:
CLAWSUB_CHAIN=claude bash <(curl -fsSL https://raw.githubusercontent.com/ecimionatto/openclaw-sub/main/scripts/install-ubuntu.sh)
```

**Docker (30s — Windows / VPS / no Node required):**

```bash
# Default: subscription CLI mode ($0 extra bills)
docker run -it --rm \
  -v clawsub-config:/home/node/.clawsub \
  ghcr.io/ecimionatto/openclaw-sub:latest

# Recommended: docker compose (persistent volumes + optional local Ollama)
docker compose up                         # subscription CLI mode
docker compose --profile local up         # + tiny local Ollama (smollm2:135m, free)
```

> No Node.js required. First run opens a guided setup wizard.
> Copy [`.env.example`](.env.example) → `.env` to configure local Ollama, opt-in API keys, or Telegram notifications.

**Telegram notifications (optional):**
```sh
# Interactive setup (saves token securely, verifies bot)
npx openclaw-sub telegram setup --wire-openclaw

# Docker: set in .env then restart
# TELEGRAM_BOT_TOKEN=123456:YourBotToken
# TELEGRAM_CHAT_ID=your_chat_id

# Test the connection
npx openclaw-sub telegram test

# Send a one-off notification from scripts
npx openclaw-sub notify --event quota-warning --message "disk at 90%"
```

**Zero terminal?** Tell your OpenClaw bot to install the clawsub skill — see [SKILL.md](SKILL.md) for the one-line bot command.

`clawsub` routes every OpenClaw turn through your subscription CLIs (e.g. `claude → codex → agy`), hands off context on failover, and pauses heartbeats overnight. Full advanced options below.

> **Going further — Code Factory Mode:** To run a fully autonomous software factory (task queue → PR → blind review → auto-merge → OIDC release) on your existing subscriptions, see [docs/CODE-FACTORY.md](docs/CODE-FACTORY.md).

---

## What `clawsub` Is Not

- **Not a way to bypass or circumvent provider limits.** When a provider hits its subscription
  cap, `clawsub` reads the exact reset timestamp (`usage_limit_reached: resets 6:50pm`) and
  immediately skips that provider — routing remaining turns to your other subscriptions under
  their own terms. It does not get around the limited provider's cap; it skips it and routes
  elsewhere until the reset. It never retries, hammers, or spoofs requests.
- **Not a subscription sharer.** Each CLI must be authenticated under *your own* account. Do not
  use another person's session, credentials, or OAuth token.
- **Not a compliance guarantee.** You are responsible for staying within each provider's terms
  of use. See [docs/TERMS-OF-USE.md](docs/TERMS-OF-USE.md).
- **Not a cost-savings exploit.** The flat-rate subscriptions are products you already pay for;
  `clawsub` just routes between them reliably. See [docs/BENCHMARKS.md](docs/BENCHMARKS.md) for
  a full 30-day cost model and comparison.
- **Model Benchmarking** (`clawsub bench`): run reproducible Software Factory micro-tasks against local open-weights (Ollama) or cloud models; compare by pass rate + latency with `clawsub bench compare`. See [docs/BENCHMARKS.md](docs/BENCHMARKS.md) for the benchmark workflow.

---

## Cost & Reliability Comparison

> See [docs/BENCHMARKS.md](docs/BENCHMARKS.md) for a full 30-day workload model, per-provider cost breakdown, failure recovery timelines, and copy-pasteable reproduction commands.

| Setup | Extra Monthly API Bill | When Primary Hits 5h/Weekly Limit | Overnight Heartbeat Drain |
| :--- | :--- | :--- | :--- |
| **Raw API Keys** | **$50 – $300+/mo** (metered tokens) | Keeps charging your card | Burns $1–$5/night on idle polls |
| **Naive Single CLI** | **$0** (uses subscription) | **Bot goes offline** for hours/days | Exhausts 5h quota before you wake up |
| **`openclaw-sub` (`clawsub`)** | **$0** (uses existing subscriptions) | **0ms auto-failover** (`claude` → `codex` → `agy`) | **Paused during quiet & reservation windows** |

---

## Architecture

```mermaid
flowchart TD
    U["User (Telegram / Discord / WhatsApp / Heartbeat)"] --> OC["OpenClaw Gateway"]
    OC --> CS["clawsub Cooldown Router & Guardrails"]
    CS -->|1. Primary healthy| P1["claude CLI (Claude Pro / Max)"]
    CS -->|"2. Primary in 5h/weekly cooldown (0ms skip)"| P2["codex CLI (ChatGPT Plus / Pro)"]
    CS -->|"3. Fallback #1 in cooldown (0ms skip)"| P3["agy / gemini CLI (Google AI / Free Tier)"]
    CS -->|4. Optional offline fallback| P4["ollama CLI (Local Hardware)"]
    CS -->|All in cooldown| PAUSE["Auto-Pause Heartbeats (NO_REPLY) + Exact Reset Notice"]
```

---

## Agentic Orchestration & Loops

```mermaid
flowchart TD
    H["Human / Orchestrator"] -->|"priorities"| B["BACKLOG.md"]
    B -->|"every 20 min"| WL["Work Loop"]
    WL --> W["Worker (isolated worktree)"]
    W --> PR["Pull Request"]
    PR --> QG["Quality & Merge Gate"]
    QG --> CI["CI / CD"]
    CI -->|"pass"| BR["Blind Reviewer (cross-family)"]
    BR -->|"APPROVE"| SM["Squash-merge & Release"]
    BR -->|"FIX"| FW["Fix Worker (bounded loop)"]
    FW -->|"revised PR"| QG
    BR -->|"BLOCK"| H
    CS["clawsub (failover & quota guardrails)"] -.->|"guards"| WL
    CS -.->|"guards"| FW
    HB["Heartbeat (every 30 min)"] -.-> CS
    SOK["Dogfood Soak (4x / day)"] -.-> CS
    STD["Daily Standup (08:30)"] -.-> H
    NR["Nightly Research (21:00)"] -.-> B
```

### Roles, Tasks & Cadence

| Role / Loop | Core Tasks | Ownership Boundary | Cadence |
| :--- | :--- | :--- | :--- |
| **Orchestrator** | Set priorities, triage backlog, approve BLOCKs | Writes to `BACKLOG.md`; final escalation authority | On demand |
| **Work Loop / Worker** | Pick next task, open isolated worktree, implement, open PR | From backlog task pick to PR open; no merge authority | Every 20 min |
| **Blind Reviewer** | Cross-family code review — APPROVE / FIX / BLOCK | Reviews only; never the same provider family as Worker | Per PR |
| **Fix Worker** | Apply reviewer FIX notes in bounded retry loop | Same worktree as Worker; exits after max fix iterations | Per FIX cycle |
| **Heartbeat** | Probe subscription health, rotate `clawsub` chain if needed | Subscription CLI layer; no code changes | Every 30 min |
| **Dogfood Soak** | Run `clawsub` end-to-end against real tasks | Integration test; writes pass/fail to `BACKLOG.md` | 4× / day |
| **Daily Standup** | Summarise overnight activity, surface blockers | Read-only report to Orchestrator | Daily 08:30 |
| **Nightly Research** | Scrape release notes, benchmark new models, propose backlog items | Writes proposals to `BACKLOG.md`; no auto-merge | Daily 21:00 |

---

## Context Baton

**What the context baton provides:** a bounded text recap of the most recent turns across providers,
injected as a system prompt on every failover. It does **not** restore native tool state (open files,
shell history, IDE context); that depends on the receiving provider's own session mechanism. Use
`clawsub` worktree snapshots and mid-turn handoffs (`--capture-worktree`) to preserve
file-level state across switches.

**Compaction is lossy.** `clawsub baton --compact` replaces older turns with a count marker; the
original content is irrecoverably discarded — no LLM summarizer or transcript harvester is invoked.
Handoff coverage reports accurately reflect how many compacted turns a receiving provider has not seen
(relative to that provider's watermark), so you know when decisions may be missing from the recap.

---

## Install

> **Node.js prerequisites**
>
> | Path | Minimum Node |
> | :--- | :--- |
> | `npx skills add` (vercel-labs/skills skill installer) | **≥ 22.20** |
> | `clawsub install-skill` and all runtime `clawsub` commands | **≥ 18** |
>
> If your machine runs Node 18–22.19, skip `npx skills add` and install the skill via
> `clawsub install-skill` or the Option A bootstrapper (which installs Node 22 LTS).

### Option A: One-Line Ubuntu 22.04 / 24.04 Bootstrapper

Installs Ubuntu system dependencies, Node.js 22+ LTS, OpenClaw, the subscription CLIs
(`claude`, `codex`, `gemini`), and wires the `clawsub` failover shims in one command:

```bash
curl -fsSL https://raw.githubusercontent.com/ecimionatto/openclaw-sub/main/scripts/install-ubuntu.sh | bash
```

Pin a specific OpenClaw version or customize your chain:
```bash
OPENCLAW_VERSION=2026.11.0 CLAWSUB_CHAIN=claude,codex,agy \
  curl -fsSL https://raw.githubusercontent.com/ecimionatto/openclaw-sub/main/scripts/install-ubuntu.sh | bash
```

#### VPS / headless systemd setup

After `openclaw gateway install` creates `~/.config/systemd/user/openclaw-gateway.service`,
install the clawsub PATH drop-in so the failover chain resolves `claude`, `codex`, `agy`,
`gemini` correctly under systemd (which does not inherit your login shell's PATH).

> **XDG_CONFIG_HOME:** If `XDG_CONFIG_HOME` is set to an absolute path, `clawsub` resolves all
> systemd paths under that directory instead of `~/.config`. If `XDG_CONFIG_HOME` is unset,
> empty, or a relative path, it falls back to `~/.config`.

```bash
# Dry-run to preview the drop-in and PATH
npx openclaw-sub install-systemd --dry-run

# If you have a legacy openclaw-sub.service from a previous install, use --migrate
# (run this INSTEAD of --enable alone — prevents a port 18789 conflict):
npx openclaw-sub install-systemd --enable --migrate

# Fresh install (no legacy service): write the drop-in and restart openclaw-gateway
npx openclaw-sub install-systemd --enable
```

The drop-in is written to `~/.config/systemd/user/openclaw-gateway.service.d/clawsub.conf`
(or `$XDG_CONFIG_HOME/systemd/user/openclaw-gateway.service.d/clawsub.conf` when
`XDG_CONFIG_HOME` is set to an absolute path) and contains only:

```ini
[Service]
Environment="PATH=/home/user/.local/bin:/home/user/.nvm/versions/node/v22/bin:/usr/local/bin:/usr/bin:/bin"
```

**Linger** (auto-start on boot without a login session) must be enabled once per user:
```bash
loginctl enable-linger $USER
```

clawsub warns automatically when linger is off or `XDG_RUNTIME_DIR` is unset.

### Option B: Existing Node.js / OpenClaw Machine (`npx`)

```bash
claude login && codex login && agy
npx openclaw-sub init --chain claude,codex,agy --install-openclaw --install-skill --probe
```

### Native Config Patching via Gateway

During `clawsub init`, if OpenClaw is running, `clawsub` tries to patch `sessionCatalog` settings in
OpenClaw's live native config via `openclaw gateway call config.patch`. This is a best-effort step —
it is skipped silently when the OpenClaw gateway binary is absent or the gateway is not running.

**If the gateway call times out**, `clawsub` performs a single bounded `config.get` readback to
classify the patch state before reporting one of three outcomes:

| `verifyResult` | Meaning | What to do |
|---|---|---|
| `committed` | Desired values are saved. | Restart OpenClaw or reload its config to apply changes at runtime. |
| `unchanged` | Patch did not commit. Saved values are unchanged. | Inspect `~/.openclaw/openclaw.json` and retry `clawsub init`. |
| `unknown` | State indeterminate (readback also timed out or returned unexpected data). | Inspect `~/.openclaw/openclaw.json` manually before retrying. |

> **Important:** readback only observes saved values in the config file — it never verifies that
> OpenClaw has applied the changes at runtime. Even a `committed` result means you should restart
> OpenClaw (or run `openclaw reload`) before assuming the new settings are live.

---

### Option C: Native OpenClaw Plugin Install

If you already have OpenClaw installed and prefer its native plugin system:

```bash
openclaw plugins install openclaw-sub
```

This registers `openclaw-sub` in `plugins.entries["openclaw-sub"]` inside `~/.openclaw/openclaw.json`. `clawsub doctor` detects this install automatically — no manual `plugins.load.paths` entry needed. If `plugins.deny` or a non-empty `plugins.allow` list blocks the plugin, `clawsub doctor` will report the issue with a remediation recommendation.

### Option D: Native Claude Code Plugin Install

If you use Claude Code and want the `clawsub` skill available via the plugin marketplace:

```bash
# From the Claude Code CLI
/plugin marketplace add ecimionatto/openclaw-sub
/plugin install openclaw-sub@openclaw-sub
```

Or manually via npx:

```bash
npx openclaw-sub init --install-skill
```

The `.claude-plugin/plugin.json` manifest (included in the npm package) registers the bundled `skills/clawsub/SKILL.md` skill so Claude Code can discover it automatically via `/plugin marketplace add ecimionatto/openclaw-sub`.

---

## CLI Commands

| Command | What it does |
| :--- | :--- |
| `clawsub status` | Live provider health, cooldown timers, next reset |
| `clawsub status --short` | Compact one-line summary + countdown |
| `clawsub doctor` | Diagnose headless traps or expired OAuth logins |
| `clawsub test` | Live failover smoke tests |
| `clawsub run "…"` | Route a prompt through the chain manually |
| `clawsub version` | Installed versions of clawsub, OpenClaw, and all CLIs |
| `clawsub reset [provider]` | Clear all or one provider's cooldown state |
| `clawsub statusline [--record] [--json]` | Parse Claude Code `statusLine` hook input; render short status + live 5h/7d quota % |
| `clawsub uninstall` | Restore original `openclaw.json`; remove clawsub shims |
| `clawsub recommend` | Show evidence-based role recommendations from cached inventory |
| `clawsub recommend --apply` | Apply recommendations (skips explicit pins) |
| `clawsub recommend --mode auto` | Apply automatically (same as `--apply`) |
| `clawsub recommend --reset-to-recommended` | Re-apply recommendations, resetting auto-assigned roles (pins kept) |
| `clawsub recommend --max-local-ram <GB>` | Cap Ollama model selection to this RAM budget (persisted in config) |
| `clawsub recommend --preset <name>` | Apply a named preset (`single-sub-tiered`, `multi-sub-failover`, `hybrid-local-fallback`) |
| `clawsub recommend --json` | JSON output including effective config and "why each choice won" evidence |

### `clawsub statusline` — passive Claude rate-limit telemetry

Claude Code fires `statusLine` hooks after every response and passes live quota data as JSON on stdin.
Wire `clawsub statusline` as a Claude Code status-line hook to surface quota usage in your terminal
and optionally persist it to `~/.openclaw/clawsub-state.json` for CS-53's quota telemetry pipeline.

**`~/.claude/settings.json` snippet:**

```json
{
  "statusLine": {
    "type": "command",
    "command": "clawsub statusline --record"
  }
}
```

With `--record`, each call atomically persists `rate_limits` (`five_hour`, `seven_day` —
`used_percentage`, `resets_at`, `checkedAt`, `source: "claude_statusline"`) into
`~/.openclaw/clawsub-state.json`.  Omit `--record` for read-only display.  Add `--json` to get
machine-readable output.

### `clawsub status` example output

```text
🦞 clawsub status (v0.3.0)

Chain:               claude -> codex -> agy
Workspace:           /home/user/clawbot/workspace
Last Active CLI:     codex
Quiet Windows:       23:00-08:00
Quota Reservation:   06:30-08:45, 19:00-21:30

Providers:
  • [primary]     claude (Claude Pro / Max): cooling_down (resets 2026-11-25T23:55:00.000Z, ~42m)
  • [fallback-#1] codex (ChatGPT Plus / Pro): ready (1840ms)
  • [fallback-#2] agy (Google AI Pro / Ultra / Free Tier): ready (2110ms)
```

### Run end-to-end tests

The e2e suite packs the package as a tarball, installs it into a temp directory, and verifies
the full init → doctor → failover → baton → install-skill flow using stub CLIs (no real
Claude/Codex required).

```bash
npm run test:e2e
```

**Docker variant** (clean Ubuntu environment, mirrors CI):
```bash
docker build -t clawsub-e2e -f test/e2e/Dockerfile . && docker run --rm clawsub-e2e
```

**CI matrix** (`.github/workflows/e2e.yml`) runs on every push and pull request to `main`: a
Docker job on `ubuntu-latest` (node:22-slim) plus a native matrix across `ubuntu-latest` and
`macos-latest` × Node 20 and 22.

---

## Built-In Agent Skill (`skills/clawsub/SKILL.md`)

`clawsub init` installs a `SKILL.md` into OpenClaw and Antigravity / Claude Code so your bot
can manage its own subscriptions from chat:

- *"What's our subscription quota status?"* → `clawsub status --json`
- *"Switch primary to Codex"* → `clawsub init --chain codex,claude,agy`
- *"Why did failover fail?"* → `clawsub doctor --json`

Install or refresh the skill manually:
```bash
clawsub install-skill --workspace ~/clawbot/workspace
```

---

## Subscription-Saver Guardrails (`~/.openclaw/clawsub.json`)

```json
{
  "chain": ["claude", "codex", "agy"],
  "workspace": "/home/user/clawbot/workspace",
  "defaultCooldownMinutes": 60,
  "cooldownBufferMinutes": 5,
  "pauseHeartbeatsWhenAllCoolingDown": true,
  "quietWindows": ["23:00-08:00"],
  "quotaReservationWindows": ["06:30-08:45", "19:00-21:30"]
}
```

- **`quietWindows`** — heartbeats return `NO_REPLY` overnight; direct messages still work 24/7
- **`quotaReservationWindows`** — reserves allowance ahead of your morning standup and evening reports
- **Smart reset parsing** — parses `usage_limit_reached: resets 6:50pm` to an exact timestamp
  and skips that CLI in 0ms until it resets

### Chain timeout budget

| Setting | Default | Description |
| :--- | :--- | :--- |
| `perAttemptTimeoutMs` | `900000` (15 min) | Maximum ms to wait for a single provider attempt. If the CLI hangs, it is killed and the next provider is tried. |
| `chainDeadlineMs` | *(none)* | Optional wall-clock budget for the entire fallback chain. Once elapsed, remaining providers are skipped. The per-attempt timeout is capped to the remaining budget. |

Example `.clawsubrc`:
```json
{
  "perAttemptTimeoutMs": 30000,
  "chainDeadlineMs": 90000
}
```

---

## Versioning & Safe Upgrades

```bash
clawsub version                                    # check all installed versions
clawsub install-ubuntu --openclaw-version 2026.11.0  # pin OpenClaw on Ubuntu
```

Example output:
```text
🦞 clawsub v0.3.0 (linux-x64, node v24.22.2)

OpenClaw:  ✓ OpenClaw 2026.11.14 (516722b)
Providers:
  • claude  (claude): ✓ 2.1.74 (Claude Code)
  • codex   (codex): ✓ codex-cli 0.114.0
  • agy     (agy): ✓ 0.1.0
  • ollama  (ollama): ✗ not installed
```

---

## Run a Solo Software Factory on Your Existing Subscriptions (`loop-pack`)

`clawsub` is the **core runtime layer** — zero-dependency failover router + cross-model context
baton. That is the complete scope of this package for `v1.0.0 GA`.

For engineers who want an autonomous PR-loop on top — pulling tasks from an issue tracker,
opening branches, running the agent chain, and merging pull requests with no human in the loop —
`loop-pack` is bundled in this repository under `loop-pack/` and wraps `clawsub`:

```
loop-pack/  (autonomous PR-loop — bundled, optional)
  │  reads task queue → calls clawsub per turn → opens / merges PRs
  ▼
clawsub  (this package — the runtime layer)
  │  routes each turn: claude → codex → agy → …
  │  hands off cross-model context baton on every failover
  ▼
Your existing flat-rate subscriptions  ($0 extra API bills)
```

`clawsub` runs standalone. You do not need `loop-pack` to use it. When you are ready to wire up
the factory loop, run `clawsub loop init` to set up the factory loop.

---

## Documentation

- [Technical Architecture & Failover Internals](docs/ARCHITECTURE.md)
- [30-Day Cost Model & Benchmarks](docs/BENCHMARKS.md)
- [Troubleshooting](TROUBLESHOOTING.md) — headless SSH OAuth, systemd D-Bus, WSL2, Ollama RAM, expired-auth recovery
- [Terms of Use Guidance](docs/TERMS-OF-USE.md)
- [Community & Launch Guide](docs/SOCIALIZATION.md) — includes [awesome-claude-code submission handoff](docs/SOCIALIZATION.md#awesome-claude-code)
- [Agent Skill Definition](skills/clawsub/SKILL.md)
- [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE) © 2026 Edson Cimionatto
