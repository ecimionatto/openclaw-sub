# `clawsub` SDLC Handbook

How the `openclaw-sub` project turns a backlog row into a shipped npm release — with minimal human intervention between ticket and merge.

---

## 1. The Pipeline at a Glance

```mermaid
flowchart TD
    A[Backlog row\nwith acceptance criteria] --> B[Isolated worker\nsandbox user + git worktree]
    B --> C[Open PR on\nfeat/CS-N branch]
    C --> D{Blind reviewer\nAPPROVE / FIX / BLOCK}
    D -->|APPROVE| E[Merge gate\npr-reviewer ✓ + branch protection + CI]
    D -->|FIX| F[Fix round]
    F -->|re-submit for review| D
    D -->|"FIX after 3rd attempt\nor BLOCK"| G[Rescope or discard]
    G -->|rescoped| B
    E --> H[Trunk-based CD\nsemver tag + GitHub Release + npm publish]
    H --> I[Daily standup\nnightly research digest]
```

---

## 2. Backlog Management

Each backlog row in `test/fixtures/backlog-board.md` has:

- **ID** (`CS-N`) — references the GitHub issue.
- **Tier** — `Must / Should / Could` (MoSCoW).
- **Title** — one line, present-tense verb phrase.
- **Why** — the user value or pain being removed.
- **Files** — the main file(s) the task touches; keeps scope tight.
- **DV** (`yes/no`) — whether the task requires a device-verify step (native modules, `initLlama`, package bumps). Tasks with `DV: no` can run fully headless.
- **Status** — `open → in-progress → merged / rescope / blocked`.
- **PR** — GitHub PR link once opened.

A task is not ready to spawn until it has all six columns filled in.  Acceptance criteria live in the GitHub issue body, not in the board, so the worker can read them in full without truncation.

---

## 3. Isolated Worker

Each task runs in a **dedicated git worktree** checked out at `main` and branched to `feat/CS-N`.  The worker runs under a **dedicated sandbox OS account** (`clawworker`) with its own home directory, separate from the developer's account — no shared mutable state with other workers, no access to `~/.ssh` keys outside what `gh` already has. The scheduler switches to this account via non-interactive `sudo` that executes a root-owned worker wrapper script as `clawworker`; the developer's own session never runs as `clawworker` directly.

The worker follows a strict pre-code checklist:

1. List every file it will touch.
2. State the acceptance criteria.
3. Call out risks and edge cases.
4. Write or update tests **before** implementation code.

This is not ceremony — it is the diff between a worker that ships and one that hallucinates a passing test suite.

---

## 4. Blind Review

The reviewer never sees who wrote the code.  It receives only the PR diff and the acceptance criteria from the issue.  It returns exactly one of:

| Verdict | Meaning |
|---------|---------|
| `APPROVE` | Diff satisfies all AC; no blocking issues found. |
| `FIX` | Specific numbered issues must be resolved before another review. |
| `BLOCK` | The task as scoped cannot be completed safely; rescope required. |

The reviewer posts its verdict as a GitHub PR status check (`pr-reviewer`).  Branch protection requires this check to pass before merge is allowed.

---

## 5. Fix Rounds and Rescope

A `FIX` verdict triggers a new worker run on the same branch.  Fix rounds are **capped at 3 attempts** per PR.

- Round 1 and 2: worker addresses the reviewer's numbered issues and re-opens review.
- Round 3: if the verdict is still `FIX`, the task is **rescoped** — the PR is closed, the original issue is updated with a narrower scope, and a new backlog row is created.

A `BLOCK` verdict skips fix rounds entirely and goes straight to rescope.

Rescoping is not failure.  The loop log shows that ~25% of tasks hit at least one rescope.  Big PRs with cross-cutting changes block more often; the fix is to split them before spawning workers.

---

## 6. Merge Gate and Branch Protection

The scheduler drives the merge gate: it polls CI and the `pr-reviewer` status check on the current head commit until both pass, then runs the pre-merge gate script.

Required status checks (`main` branch protection, as configured in the GitHub repository):

- `test (18)`, `test (20)`, `test (22)` — Node test suite on Node 18, 20, and 22.
- `Docker e2e (ubuntu-latest)` — Docker-based end-to-end test.
- `Native e2e (ubuntu-latest / node 20)`, `Native e2e (ubuntu-latest / node 22)` — native e2e on Linux.
- `Native e2e (macos-latest / node 20)`, `Native e2e (macos-latest / node 22)` — native e2e on macOS.
- `pr-reviewer` — blind reviewer verdict must be `APPROVE`.

The **pre-merge gate** inspects the diff for native-module changes, `initLlama` calls, or `package.json` version bumps.  If any are found, the gate parks the PR and waits for a `device-verified` label before allowing merge.  This ensures device-only changes are human-verified before shipping.

No force-pushes to `main`.  No bypassing hooks with `--no-verify`.

---

## 7. Trunk-Based CD

Every merge to `main` triggers:

1. **Semver bump** — patch for fixes, minor for features, major for breaking changes.  The bump is computed by `scripts/next-version.sh` from conventional-commit prefixes (`fix:`, `feat:`, `feat!:`).
2. **GitHub Release** — created automatically by the CD workflow with an auto-generated changelog.
3. **npm publish** — `npx openclaw-sub` resolves to the new version within minutes.

There is no staging branch.  `main` is always releasable.

---

## 8. Daily Standup and Nightly Research

**Daily standup** (runs at 08:30 EST): the loop emits a one-paragraph summary of PRs merged yesterday, open tasks in-progress, and any blocked items.  It posts to the project's discussion thread.

**Nightly research** (runs at 21:00 EST): a research agent scans new issues, related repos, and dependency changelogs.  It writes a digest to `docs/research-YYYY-MM-DD.md` and opens a discussion ticket if anything is actionable.  The digest is committed to `main` automatically.

---

## 9. Evals: Measuring the Loop

Run `clawsub eval metrics` against a loop-log file to get a snapshot of delivery health.

The numbers below come from the committed fixture at `test/fixtures/real-work-tick.txt`.  To reproduce:

```bash
node ./bin/clawsub.mjs eval metrics \
  --repo ecimionatto/openclaw-sub \
  --log test/fixtures/real-work-tick.txt
```

The fixture covers three tasks tracked on this repo (CS-04 through CS-06).  CS-04 and CS-05 merged; CS-06 hit the 3-fix-attempt cap and was rescoped.

| Metric | Value | Notes |
|--------|-------|-------|
| First-pass approval rate | **33.3%** | 1 of 3 tasks (CS-04) received APPROVE on the first review round |
| Fix runs per merged PR | **0.5** avg | CS-04: 0, CS-05: 1 fix run across 2 merged tasks |
| Fix convergence rate | **50%** | 1 of 2 tasks that received a FIX verdict eventually merged |
| Rescope rate | **33.3%** | 1 of 3 tasks rescoped (CS-06); denominator is all tasks |
| Median time to merge | **80 min** | CS-04: 90 min, CS-05: 70 min |

**What these numbers tell you:**

- A first-pass rate below 50% is a signal that acceptance criteria are too vague, or that tasks are too large.  At 33%, this repo is at the low end; splitting big PRs is the primary lever.
- An avg of 0.5 fix runs per merge is healthy for a new repo.  Above 2.0 means tasks need better upfront scoping.
- CS-06 exhausted all three fix rounds without reaching APPROVE, triggering rescope.  This is expected when task scope is too broad or requirements are ambiguous.

---

## 10. Phoenix Observability (Planned)

> **Status: not yet implemented.**  The instrumentation described below is the target design; `src/router.mjs` does not yet emit OTEL spans.  This section documents the intended architecture so contributors can implement it correctly.

`clawsub` will emit [OpenTelemetry](https://opentelemetry.io/) traces for every router decision, provider invocation, and failover event.  Phoenix (Arize) is the planned local trace viewer.

### Planned trace structure

Each `routePrompt` call will wrap its execution in an OTEL span:

```
clawsub.route
  ├── clawsub.provider.try  (provider=claude)
  │     └── clawsub.exec    (exit=0, duration_ms=1234)
  └── clawsub.baton.write   (tokens=820)
```

Spans will include attributes like `provider`, `exit_code`, `quota_hit`, `cooldown_until`, and `baton_tokens`.  Spans may also capture prompt text and model responses depending on the attribute set chosen at instrumentation time — see the privacy section below.

### Running Phoenix locally (once instrumentation lands)

Phoenix opens two listeners by default: an HTTP server (UI + OTLP/HTTP) and a gRPC OTLP collector on port 4317.  Bind both to `127.0.0.1` explicitly:

```bash
pip install arize-phoenix
PHOENIX_HOST=127.0.0.1 PHOENIX_GRPC_HOST=127.0.0.1 phoenix serve --port 6006
```

This ensures neither the web UI nor the gRPC endpoint is reachable from outside the machine.

Then point the OTEL exporter at the Phoenix traces endpoint using OTLP over HTTP:

```bash
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://127.0.0.1:6006/v1/traces
export OTEL_EXPORTER_OTLP_TRACES_PROTOCOL=http/protobuf
node ./bin/clawsub.mjs exec claude "explain the baton"
```

Open `http://127.0.0.1:6006` in your browser.

> **Note:** `src/router.mjs` does not yet emit OpenTelemetry spans, so the command above will not produce a trace.  The `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` variable is a no-op until the instrumentation described in §10 is implemented.  The walkthrough above is correct for when that lands.

**Phoenix must only bind to `127.0.0.1`.** Never expose it on `0.0.0.0` or publish its port externally.

Note: `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` takes the full `/v1/traces` URL.  Set `OTEL_EXPORTER_OTLP_TRACES_PROTOCOL=http/protobuf` to select OTLP over HTTP explicitly; the generic `OTEL_EXPORTER_OTLP_ENDPOINT` variable is not recommended here.

### Local smoke test

Verify Phoenix is running and the OTLP/HTTP endpoint is reachable by sending a minimal span with `curl`:

```bash
curl -s -X POST http://127.0.0.1:6006/v1/traces \
  -H 'Content-Type: application/json' \
  -d '{
    "resourceSpans": [{
      "resource": {
        "attributes": [{"key": "service.name", "value": {"stringValue": "clawsub-smoke"}}]
      },
      "scopeSpans": [{
        "scope": {"name": "smoke-test"},
        "spans": [{
          "traceId": "0af7651916cd43dd8448eb211c80319c",
          "spanId": "b7ad6b7169203331",
          "name": "smoke.test",
          "kind": 1,
          "startTimeUnixNano": "1700000000000000000",
          "endTimeUnixNano": "1700000001000000000",
          "status": {}
        }]
      }]
    }]
  }'
```

A `200 OK` response with an empty JSON body (`{}`) confirms the OTLP/HTTP endpoint is accepting spans.  Refresh `http://127.0.0.1:6006` and you should see the `clawsub-smoke` service appear in the trace list.

### Views and metrics to watch

| View | What to look for |
|------|-----------------|
| **Latency histogram** | Spikes above 10 s on `clawsub.exec` indicate a provider is degraded before a quota hit registers |
| **Error rate** | `quota_hit=true` clusters reveal which provider runs out first and when |
| **Trace waterfall** | Long gaps between `provider.try` spans mean cooldown skip is not firing correctly |
| **Baton token count** | Growth over a session signals context is not being summarized at handoff |

### Trace privacy

Traces can contain prompt text, model responses, and code snippets depending on which span attributes are recorded.  This makes them sensitive by default.  Traces are therefore:

- Never committed to the repository.
- **Never uploaded to any cloud OTEL collector or external service** — traces can contain verbatim prompt text, model responses, and code snippets, so they must stay local.
- Stored locally by Phoenix in SQLite; they persist across Phoenix restarts until manually cleared (`rm -rf ~/.phoenix`).

---

## 11. Lessons Learned

**Split big PRs before spawning workers.** CS-04 was blocked because the diff touched both runtime routing logic and system-level install scripts in a single PR.  The reviewer correctly identified that the two concerns needed separate review cycles.  The rule of thumb: if a task touches more than three top-level source files, split it.

**Put CI/workflow shell logic in `scripts/*.sh`, not inline YAML.** Early tasks copy-pasted shell commands directly into `.github/workflows/ci.yml`.  When those commands needed to change, the diff was unreadable and the test suite had no coverage of the actual shell logic.  Every non-trivial shell step now lives in a named script with its own test.

**Write tests first, even for one-liners.** A test written after the fact tends to test the implementation rather than the contract.  Writing the test first forces you to state the acceptance criteria in executable form, which surfaces ambiguities before any code is written.

**Flag `DV: yes` tasks early.** Tasks that require native modules, `initLlama`, or package-version bumps cannot run in the headless sandbox.  Discovering this mid-PR wastes a fix round.  Review the backlog board weekly and promote `DV: yes` tasks to a separate queue with a human in the loop.

**Rescope is not failure — scope creep is.** The loop treats a rescoped task as a signal to sharpen the acceptance criteria, not as a worker mistake.  The metrics show that tasks which require rescoping tend to have vague "why" fields in the backlog board.  Tightening the "why" before spawning reduces rescopes.
