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

## How `loop-pack` Prevents Architectural Drift

If you are evaluating Code Factory Mode and wondering *"won't unsupervised overnight agents make a mess of my codebase?"* — here is exactly how that is prevented.

**Bounded, well-scoped single-PR chunks.** Each factory cycle pulls one task card from `BACKLOG.md` and opens exactly one PR. Task cards specify scope explicitly: which files may be touched, what the acceptance criteria are, and what is out of scope. As a recommended practice, `scripts/pre-push-check.sh` can be wired as a git hook to flag out-of-scope files before the diff reaches the reviewer — though enforcement is advisory, not automatic.

**Separate reviewer invocation.** The reviewer agent is a separate `clawsub run` invocation. It receives the task card, PR description, and the diff — not the worker's internal reasoning chain. This structural separation reduces rationalization bias. Findings from the reviewer conventionally feed a severity label (`GREEN` / `YELLOW` / `RED`), which teams use to gate merges.

**Recommended human checkpoints.** The green-lane policy is a *convention*, not an enforced gate. Teams typically auto-merge only `GREEN` PRs (low-risk, all tests pass, scope clean) and route `YELLOW` and `RED` to a human review queue. Changes to `package.json` dependencies, CI/CD pipeline files, and authentication handling are conventionally treated as `RED` regardless of reviewer findings — configure your merge policies accordingly.

**One task, one PR per cycle.** Each cycle is a discrete, reviewable unit: one task → one branch → one PR → one reviewer verdict → one gate decision. The recommended practice is for agents to avoid chaining architectural changes across a single turn or accumulating unbounded scope, which keeps every PR independently auditable and rollback-safe.

The result: interactive builders can audit every PR independently, roll back any single cycle without affecting others, and add or tighten scope constraints in `BACKLOG.md` at any time.

## Role Recommendations (`clawsub recommend`)

`clawsub recommend` selects the best model for each agent role using inventory evidence, provider capability scores, and account-pool isolation checks.

```bash
# Show recommendations from cached inventory (dry-run, no changes)
clawsub recommend

# Apply immediately
clawsub recommend --apply

# Automatically apply on each inventory refresh
clawsub recommend --mode auto

# Reset auto-assigned roles to current recommended defaults (preserves manual pins)
clawsub recommend --reset-to-recommended

# Cap local Ollama selection to 16 GB RAM budget (useful on shared hosts)
clawsub recommend --max-local-ram 16

# Apply a named preset
clawsub recommend --preset single-sub-tiered

# JSON output: recommendations + "why each choice won" evidence
clawsub recommend --json
```

**Automatic defaults on fresh init:** `clawsub init` auto-applies recommended role defaults from cached inventory without requiring a separate `recommend --apply`. Explicit pins are always preserved.

**Point-release upgrade hints:** When a pinned model has a newer point release in inventory (e.g. `claude-sonnet-4-5` → `claude-sonnet-4-6`), `recommend` surfaces an advisory notice without touching the pin.

**Audit log:** Every automatic role change is appended to `~/.clawsub/recommend-audit.jsonl` with a policy version, timestamp, and "why" evidence for each role.

**Config fields:**
| Field | Description |
| :--- | :--- |
| `maxLocalRamGb` | RAM cap (GB) for Ollama model selection — set via `--max-local-ram` |
| `eligibleRoutes` | Array of provider IDs to consider (e.g. `["claude","ollama"]`) |
| `roles.<role>.pinned` | Set `true` to prevent `recommend` from ever overwriting a role |
| `roles.<role>.source` | `"auto"` = set by recommend; `"manual"` = never overwritten |

## See Also

- [Technical Architecture & Failover Internals](ARCHITECTURE.md)
- [Agent Skill Definition](../SKILL.md)
- [Community & Launch Guide](SOCIALIZATION.md)
