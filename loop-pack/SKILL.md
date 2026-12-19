# SDLC Loop Pack — Skill Procedure

## Purpose
Ship features continuously on flat-rate AI subscriptions with a reproducible backlog → worker → review → fix → merge gate → standup cycle, $0 extra API cost.

## Stages

### 1. Backlog
Edit `templates/BACKLOG.md` to list tasks. Each row: `| TASK-ID | description | priority | status |`. Keep one task per isolated worktree.

### 2. Isolated Worker
For each backlog task pick the next `todo` item, create a git worktree:
```
git worktree add -b feat/<TASK-ID> ../worktrees/<TASK-ID> main
```
Launch the worker agent using `templates/worker-prompt.md` with the task filled in. Worker commits, pushes, opens a draft PR.

### 3. Blind Review
Once the worker's PR is open, launch a **separate** agent session (no shared context with the worker) using `templates/review-prompt.md`. The reviewer:

1. **Classifies PR risk** from the changed file list (docs-only, test-only, code, or dep).
2. **Green-lane PRs** (docs-only or test-only): auto-APPROVE **only when `CLAWSUB_GREEN_LANE=1` is set**. If the env var is unset or not `1`, apply standard review regardless of risk tier. When enabled and CI is green with no BLOCKER findings, APPROVE immediately — no severity-tier analysis needed.
3. **Standard-review PRs** (code or dep): labels every finding BLOCKER / MINOR / NIT, then gates only on BLOCKER-tier findings.

The reviewer outputs one of:
- `APPROVE sha=<commit-sha> reviewer=<cli>:<model> coding=1;;` — passes merge gate
- `FIX <reason> sha=<commit-sha> reviewer=<cli>:<model> coding=1;;` — sends back for capped fixes (BLOCKER found)
- `BLOCK <reason> sha=<commit-sha> reviewer=<cli>:<model>;;` — closes PR, returns task to backlog

**Severity tiers (standard review only):**

| Tier | Covers | Verdict rule |
|------|--------|--------------|
| BLOCKER | Real bugs, security, broken tests, scope violations | Must FIX or BLOCK |
| MINOR | Non-critical correctness, low-risk gaps | Never block; note in comment and APPROVE |
| NIT | Cosmetic, stylistic | Never block; note in comment |

### 4. Capped Fixes
On `FIX`, launch one fix agent using `templates/fix-prompt.md`. The fix agent gets a **hard turn cap** (default: 15 tool calls). If not resolved within cap, the fix agent outputs `FIX_EXHAUSTED` and the caller escalates to `BLOCK`.

After the fix agent outputs `FIX_APPLIED sha=<new-sha>`, send the **new sha** back to **Blind Review** (step 3) with a fresh agent. Allow at most **2 fix rounds** per task; if a third review still returns `FIX`, escalate to `BLOCK` without another fix attempt.

### 5. Merge Gate
On `APPROVE sha=<sha>`, mark the PR ready, verify the branch HEAD matches the sha, then merge:
```
gh pr ready <PR>
gh pr merge <PR> --squash --delete-branch --match-head-commit <sha>
```

### 6. Standup
After each merge (or at cadence), append a row to `templates/standup.md` and optionally post to your team channel.

## Running with clawsub

Initialise a workspace:
```
clawsub loop init [--workspace <path>] [--dry-run] [--force]
```

Suggested cron comment lines are printed after init. Fill in `AGENT_CMD` and uncomment to activate. Add them to your crontab with `crontab -e`.

### Multi-Agent Role Invocations

Each stage in the SDLC loop should be launched via `clawsub run --role <role>`. This routes to the active subscription CLI and tags the session for SDLC metrics collection.

| Role | Invocation | Template |
|------|-----------|----------|
| `worker` | `clawsub run --role worker --session <id> "<rendered-prompt>"` | `templates/worker-prompt.md` |
| `reviewer` | `clawsub run --role reviewer --session <id> "<rendered-prompt>"` | `templates/review-prompt.md` |
| `pm` | `clawsub run --role pm --session <id> "<rendered-prompt>"` | `templates/standup.md` |
| `research` | `clawsub run --role research --session nightly "<rendered-prompt>"` | _(nightly research prompt)_ |

Actual launch commands (templates use `<<placeholder>>` syntax — render them before dispatching):

```bash
# Worker — produces the initial implementation
# Render: replace <<...>> placeholders with your values, then dispatch.
worker_prompt=$(sed \
  -e 's/<<TASK-ID>>/T-01/g' \
  -e 's/<<task description>>/implement feature X/g' \
  -e 's/<<absolute path to worktree>>/\/home\/user\/work\/T-01/g' \
  -e 's|<<owner/repo>>|org/repo|g' \
  -e 's/<<repo constraints>>/none/g' \
  templates/worker-prompt.md)
clawsub run --role worker --session T-01 "$worker_prompt"

# Blind reviewer — evaluates the worker's output; logs verdict with --log
reviewer_prompt=$(sed \
  -e 's/<<TASK-ID>>/T-01/g' \
  -e 's/<<PR_NUMBER>>/42/g' \
  -e 's|<<owner/repo>>|org/repo|g' \
  -e 's/<<paste acceptance criteria[^>]*>>/See task spec/g' \
  templates/review-prompt.md)
clawsub run --role reviewer --session T-01 --log work-tick.log --repo org/repo "$reviewer_prompt"

# Standup / PM — daily status and backlog triage (standup.md has no placeholders)
clawsub run --role pm --session standup "$(cat templates/standup.md)"

# Nightly research — background knowledge refresh
research_prompt=$(sed \
  -e 's|<<owner/repo>>|org/repo|g' \
  -e 's/<<comma-separated TASK-IDs currently in flight>>/T-01, T-02/g' \
  templates/research-prompt.md)
clawsub run --role research --session nightly "$research_prompt"
```

The dispatcher annotates reviewer verdicts with `reviewer=<cli>:<model>` and, for coding-eligible sessions (those with a prior successful worker dispatch), adds `coding=1`. The `;;` terminal marker enables the eval parser to distinguish authoritative dispatcher metadata from free-form reason text. This enables cross-family comparison via:

```bash
clawsub eval metrics --log <work-tick.log> --by-reviewer
clawsub eval dashboard --log <work-tick.log>
```

## Conventions
- One task per worktree — never share mutable state between workers.
- Workers must not modify files outside their task scope.
- Reviews are always blind — no access to the worker's conversation context.
- Fix cap is enforced by the caller (scheduler or human). The fix agent may also report `FIX_EXHAUSTED` when it reaches its own budget limit.
