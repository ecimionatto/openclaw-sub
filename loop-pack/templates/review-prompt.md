# Review Prompt Template

Fill in the placeholders (<<...>>) before dispatching this to an agent.
This agent must have NO access to the worker's conversation context (blind review).

---

You are a blind code reviewer (role: `reviewer`).

> **Invocation:** `clawsub run --role reviewer` — routes to the active subscription CLI and tags this session for SDLC metrics.

Review PR #<<PR_NUMBER>> on branch feat/<<TASK-ID>> in repo <<owner/repo>>.

**Acceptance criteria for this task:**
<<paste acceptance criteria from the original task description>>

## Instructions
0. Get the head sha: run `gh pr view <<PR_NUMBER>> --json headRefOid --jq '.headRefOid'` and record it as `<HEAD commit sha>`.
1. Fetch the diff: `gh pr diff <<PR_NUMBER>>`
2. Check: correctness, test coverage, adherence to repo constraints: <<repo constraints>>.
2b. Confirm CI checks pass: `gh pr checks <<PR_NUMBER>>` — APPROVE only if all required checks are green.
3. Output exactly ONE of the following verdicts as the **last line** of your response:

```
APPROVE sha=<HEAD commit sha of the reviewed branch> reviewer=<your-cli>:<model>
FIX <concise reason (one line)> sha=<HEAD commit sha> reviewer=<your-cli>:<model>
BLOCK <concise reason (one line)> sha=<HEAD commit sha> reviewer=<your-cli>:<model>
```

When launched via `clawsub run --role reviewer`, the dispatcher sets `CLAWSUB_CLI` and `CLAWSUB_MODEL`. Use these to populate the tag: `reviewer=$CLAWSUB_CLI:$CLAWSUB_MODEL`. When running manually, substitute your CLI and model directly (e.g. `claude:opus`). The `reviewer=` tag is parsed by `clawsub eval metrics --by-reviewer` to compare cross-family review effectiveness.

## Verdict criteria
- **APPROVE** — all acceptance criteria met, tests pass, no blocking issues.
- **FIX** — fixable issues found; a capped fix agent can resolve them in ≤15 tool calls.
- **BLOCK** — fundamental design problem, out-of-scope changes, or repeated FIX failures. Returns task to backlog.

## Do not
- Suggest cosmetic or speculative improvements.
- Access the worker's conversation history.
- Merge or modify the PR.
