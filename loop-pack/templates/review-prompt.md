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
2. Classify PR risk tier using the changed file list (see **Risk Classification** below).
   - If `CLAWSUB_GREEN_LANE=1` is set **and** the PR is **green-lane eligible** (docs-only or test-only), skip to step 2b immediately.
   - If `CLAWSUB_GREEN_LANE` is unset or not `1`, always use standard review regardless of risk tier.
3. For standard-review PRs, check each finding against the **Severity Tiers** table. Label every finding BLOCKER, MINOR, or NIT before deciding a verdict.
4. Check: correctness, test coverage, adherence to repo constraints: <<repo constraints>>.
2b. Confirm CI checks pass: `gh pr checks <<PR_NUMBER>>` — green-lane PRs APPROVE automatically if all required checks are green and there are no BLOCKER findings.
5. Output exactly ONE of the following verdicts as the **last line** of your response:

```
APPROVE sha=<HEAD commit sha of the reviewed branch> reviewer=<your-cli>:<model>
FIX <concise reason (one line)> sha=<HEAD commit sha> reviewer=<your-cli>:<model>
BLOCK <concise reason (one line)> sha=<HEAD commit sha> reviewer=<your-cli>:<model>
```

When launched via `clawsub run --role reviewer`, the dispatcher sets `CLAWSUB_CLI` and `CLAWSUB_MODEL`. Use these to populate the tag: `reviewer=$CLAWSUB_CLI:$CLAWSUB_MODEL`. When running manually, substitute your CLI and model directly (e.g. `claude:opus`). The `reviewer=` tag is parsed by `clawsub eval metrics --by-reviewer` to compare cross-family review effectiveness.

## Risk Classification

Classify the PR by its changed files before reviewing:

| Risk class | Changed files | Review path |
|------------|--------------|-------------|
| `docs`     | Only `.md`, `.txt`, `.rst` files (classified by extension, not directory — `docs/build.mjs` is `code`) | **Green lane** — APPROVE if CI is green |
| `test`     | Only test files (`*.test.*`, `*.spec.*`, `test/`) + optional docs | **Green lane** — APPROVE if CI is green |
| `code`     | Any source file (non-test, non-docs) | **Standard review** — apply severity tiers |
| `dep`      | Any dependency manifest (`package.json`, lockfiles) | **Standard review** — apply severity tiers |

Mixed docs + test → treat as `test` (still green lane).  
Any `code` or `dep` file in the diff forces standard review regardless of other files.

## Severity Tiers

Every finding in a standard review must be labelled with one of these tiers:

| Tier | What it covers | Verdict rule |
|------|---------------|--------------|
| **BLOCKER** | Real bugs, security issues, broken tests, scope violations, missing acceptance criteria | Must produce `FIX` or `BLOCK` — never `APPROVE` with an open BLOCKER |
| **MINOR** | Non-critical correctness, missing low-risk coverage, minor logic issues | Never block; note in comment and `APPROVE` |
| **NIT** | Cosmetic, stylistic, or speculative improvements | Never block; note in comment and `APPROVE` |

**Key rule:** Gate only on BLOCKER findings. MINORs and NITs must not change `APPROVE` to `FIX` or `BLOCK`.

## Verdict criteria
- **APPROVE** — all acceptance criteria met; no open BLOCKER findings; CI is green.
- **FIX** — one or more BLOCKER findings that a capped fix agent can resolve in ≤15 tool calls.
- **BLOCK** — fundamental design problem, out-of-scope changes, or repeated FIX failures.

## Do not
- Suggest cosmetic or speculative improvements as a reason to FIX or BLOCK.
- Access the worker's conversation history.
- Merge or modify the PR.
- Downgrade a BLOCKER to MINOR to avoid issuing a FIX.
