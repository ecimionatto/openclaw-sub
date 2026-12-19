# Multi-Agent SDLC Architecture

This document describes the role-based multi-agent architecture used in the `clawsub` SDLC loop pack.

## Role Overview

Each stage of the SDLC loop assigns a distinct role, launched via `clawsub run --role <role>`:

| Role | Purpose | Invocation |
|------|---------|-----------|
| `worker` | Implements a task in an isolated worktree | `clawsub run --role worker` |
| `reviewer` | Performs a blind code review of the worker's PR | `clawsub run --role reviewer` |
| `pm` | Runs standup, tracks metrics, posts summaries | `clawsub run --role pm` |
| `research` | Nightly research and backlog enrichment | `clawsub run --role research` |

Role invocations tag the session so the work-tick log captures which subscription CLI and model handled each stage. This enables cross-family effectiveness measurement.

## Reviewer Tagging

Reviewers emit a `reviewer=<cli>:<model>` tag on every verdict line:

```
APPROVE sha=<sha> reviewer=claude:opus
FIX <reason> sha=<sha> reviewer=codex:gpt-4o
BLOCK <reason> sha=<sha> reviewer=gemini:flash
```

The `clawsub eval` commands parse these tags to compare reviewer families.

## Metrics Commands

```bash
# Standard per-repo metrics
clawsub eval metrics --log <work-tick.log> [--board <backlog.md>] [--json]

# Add per-reviewer-family breakdown
clawsub eval metrics --log <work-tick.log> --by-reviewer

# Full dashboard (per-repo + per-reviewer in one view)
clawsub eval dashboard --log <work-tick.log> [--board <backlog.md>] [--json]
```

### Metrics Collected Per Reviewer Family

| Metric | Description |
|--------|-------------|
| `reviewCount` | Total reviews emitted by this family |
| `firstPassApproveRate` | % of reviews that were APPROVE on the first attempt |
| `fixConvergenceRate` | % of FIX verdicts that later reached APPROVE + merge |
| `avoidedFix` | Count of first-pass APPROVE verdicts by coding-eligible reviewers (`coding=1` in dispatch metadata) with no preceding fix events |

### avoidedFix Eligibility Rules

A verdict increments `avoidedFix` only when **all** of the following hold:
- The verdict is `APPROVE` on the first review of the task (index 0 in the review sequence).
- No `fix attempt N` event precedes the APPROVE in the task event list.
- The verdict metadata includes `coding=1`, which is **set by the dispatcher** (`clawsub run`) based on the primary coding dispatch:
  - `--role worker` receives `coding=1` only when dispatched on a **coding family** provider (`claude` or `codex`). A worker that runs on a non-coding provider (e.g. `agy`/Gemini) is not a coding dispatch and does not set eligibility.
  - `--role reviewer` receives `coding=1` only when the same session had a prior successful `--role worker` dispatch on a coding family (tracked via the session baton). A reviewer dispatched without a qualifying worker is ineligible and receives no `coding=1`.
  - Non-coding roles (`pm`, `research`) are always ineligible.
  - `coding=1` is never set by the reviewer itself.

## Loop-Pack Templates

| Template | Role | Location |
|----------|------|----------|
| Worker | `worker` | `loop-pack/templates/worker-prompt.md` |
| Reviewer | `reviewer` | `loop-pack/templates/review-prompt.md` |
| Fix agent | _(stateless)_ | `loop-pack/templates/fix-prompt.md` |
| Standup/PM | `pm` | `loop-pack/templates/standup.md` |
| Backlog | _(human-edited)_ | `loop-pack/templates/BACKLOG.md` |

## Architecture Principles

- **Blind review:** Reviewers have no access to the worker's conversation context — launched as a fresh agent session.
- **Fix cap:** Fix agents operate under a hard 15 tool-call budget; exceeding it surfaces `FIX_EXHAUSTED` and escalates to `BLOCK`.
- **Role isolation:** Each role runs in its own subscription CLI session via `clawsub run --role <role>`, preventing quota interference between stages.
- **Cross-family comparison:** The `reviewer=` tag enables measuring whether different AI families (claude, codex, gemini) produce different review quality outcomes.
