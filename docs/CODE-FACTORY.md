# Code Factory Mode

Run a fully autonomous software factory on the flat-rate AI subscriptions you already pay for — zero extra API bills.

**You need 1+ subscription to start.** Claude OR Codex OR Gemini OR Ollama is enough to run the factory solo. Adding a 2nd subscription unlocks cross-provider failover and cross-family blind review (worker on one model family, reviewer on another).

## Install by Platform

**Linux (Ubuntu/Debian):**

```bash
CLAWSUB_CHAIN=claude bash <(curl -fsSL https://raw.githubusercontent.com/ecimionatto/openclaw-sub/main/scripts/install-ubuntu.sh)
# Replace 'claude' with 'codex', 'agy', or 'claude,codex' for multi-provider failover
```

**macOS:**

```bash
npx openclaw-sub   # wizard runs on first launch; uses whichever subscription CLI(s) you have installed
```

**Windows (WSL2):**

```bash
# Inside WSL2 Ubuntu shell:
CLAWSUB_CHAIN=claude bash <(curl -fsSL https://raw.githubusercontent.com/ecimionatto/openclaw-sub/main/scripts/install-ubuntu.sh)
```

## 3-Command Setup

```bash
# 1. Install / verify clawsub runtime (guided wizard on first run)
npx openclaw-sub

# 2. Initialize the factory loop in your workspace
clawsub loop init

# 3. Inspect reviewer metrics after your first cycle
clawsub eval metrics --log .clawsub-loop/worker.log
```

`clawsub loop init` writes the factory scaffolding into `.clawsub-loop/` inside your workspace and prints the cron lines to wire up the task queue. No extra npm packages are required.

## Architecture

```mermaid
flowchart TD
    BACKLOG["Backlog (BACKLOG.md)"] --> WORKER["worker agent (clawsub run)"]
    WORKER -->|"pre-push self-check"| CHECK["scripts/pre-push-check.sh"]
    CHECK -->|"pass"| REVIEWER["blind reviewer agent (clawsub run)"]
    REVIEWER -->|"severity / green-lane gate"| GATE{"Green Lane?"}
    GATE -->|"yes: low-risk auto-merge"| OIDC["OIDC release (gh workflow)"]
    GATE -->|"no: human review required"| HUMAN["Human Review Queue"]
    WORKER -->|"quota failover"| BATON["cross-model baton (src/baton.mjs)"]
    BATON --> WORKER
```

## Role Separation

| Role | What it does |
| :--- | :--- |
| `worker` | Pulls task from BACKLOG.md, edits code, runs tests, opens a branch + PR |
| `pre-push self-check` | Validates scope, runs `npm test`, blocks out-of-scope changes before push |
| blind `reviewer` | Reviews the PR diff without seeing the worker's reasoning — prevents rationalization bias |
| Severity / green-lane gate | Classifies findings as `GREEN` / `YELLOW` / `RED`; auto-merges `GREEN` PRs |
| OIDC release | Triggers GitHub Actions OIDC release pipeline on merge to `main` — no token rotation |

The `worker` and blind `reviewer` are separate `clawsub run` invocations so the reviewer never sees the worker's internal chain-of-thought. The severity gate (`src/loop-pack.mjs`) classifies PR risk and applies the green-lane policy independently.

## Verifiable Real-Repo Receipts

`openclaw-sub` builds itself using Code Factory Mode — every PR in this repository is a live receipt:

- **Autonomous PRs:** Each `feat/cs-*` branch is opened by a `worker` agent running on flat-rate subscriptions, reviewed by a blind `reviewer`, and gated by the severity classifier. See [pull requests](https://github.com/ecimionatto/openclaw-sub/pulls) for the full history.
- **Zero-touch OIDC releases:** When the green-lane gate approves a merge to `main`, the `cd.yml` workflow triggers an OIDC-authenticated `npm publish` — no human token rotation required. See [releases](https://github.com/ecimionatto/openclaw-sub/releases).
- **Self-healing failover:** Each factory cycle runs through the `clawsub` subscription chain (`claude → codex → agy`). If the worker's primary CLI hits a quota limit mid-turn, the cross-model baton (`src/baton.mjs`) hands off context and the next CLI continues without restarting the task.

## What Code Factory Mode Is (and Is Not)

Code Factory Mode is the **`loop-pack` layer** — task queue, blind reviewer, severity gate — bundled under `loop-pack/` in this repository. It wraps `clawsub`:

```
loop-pack/  (autonomous PR-loop — bundled, optional)
  reads task queue → calls clawsub per turn → opens / merges PRs
    ↓
clawsub  (this package — the runtime layer)
  routes each turn: claude → codex → agy → …
  hands off cross-model context baton on every failover
    ↓
Your existing flat-rate subscriptions  ($0 extra API bills)
```

`clawsub` runs standalone. You do not need Code Factory Mode to use it. When you are ready to wire up the factory loop, run `clawsub loop init` to initialize the scaffolding in your workspace.

## See Also

- [Technical Architecture & Failover Internals](ARCHITECTURE.md)
- [Agent Skill Definition](../SKILL.md)
- [Community & Launch Guide](SOCIALIZATION.md)
