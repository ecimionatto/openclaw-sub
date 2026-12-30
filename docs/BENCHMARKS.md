# `clawsub` Benchmarks & 30-Day Cost/Uptime Comparison

## `clawsub bench` — Reproducible Model Benchmark Harness

`clawsub bench` runs deterministic Software Factory micro-tasks against any model (local open-weights via Ollama or cloud subscription providers) and records measured pass/fail results, latency, and hardware metadata.

> **Never fabricated.** All numbers in `benchmarks.jsonl` are measured locally on your hardware. CI uses stub providers; no fabricated scores ship with the package.

### Quick start

**Local Ollama model** (requires `ollama serve` running):
```bash
# Run all 4 tasks against a local Ollama model
clawsub bench --models ollama/llama3.2 --suite all

# Run only the triage suite
clawsub bench --models ollama/llama3.2 --suite triage

# JSON output for scripting
clawsub bench --models ollama/llama3.2 --json
```

**Compare recorded runs** (works for both local and cloud):
```bash
# Human-readable table ranked by pass rate then latency
clawsub bench compare

# Machine-readable JSON (fields: rank, suite, model, provider, passRate, hardwareTier, …)
clawsub bench compare --json
```

Results are stored at `$CLAWSUB_HOME/benchmarks.jsonl` (defaults to `~/benchmarks.jsonl`).

### Benchmark tasks

| Task | Suite flag | What it tests |
|------|-----------|--------------|
| `triage-json` | `--suite triage` | Parse a failure log into strict `{error, file, line, type}` JSON |
| `bugfix-patch` | `--suite coding` | Fix a self-contained JS bug; graded by running the patched code |
| `blind-review` | `--suite review` | Detect a planted division-by-zero bug; emit `APPROVE`/`FIX` JSON verdict |
| `baton-summary` | `--suite summary` | Write a handoff summary under 400 chars containing key task context |

### Results file

Results are appended to `$CLAWSUB_HOME/benchmarks.jsonl` (default `~/benchmarks.jsonl`). Each line is a JSON object:

```json
{
  "model":           "<provider>/<model-name>",
  "provider":        "<provider>",
  "suite":           "all | triage | coding | review | summary",
  "passCount":       "<number of tasks passed>",
  "totalTasks":      "<total tasks in suite>",
  "passRate":        "<0.0–1.0>",
  "totalLatencyMs":  "<cumulative ms across all tasks>",
  "timestamp":       "<ISO 8601>",
  "hardware": {
    "platform": "<os>",
    "arch":     "<cpu arch>",
    "cpus":     "<core count>",
    "totalMemMb": "<total RAM in MB>",
    "hostname": "<machine hostname>"
  },
  "tasks": [
    { "taskId": "<task id>", "passed": true, "latencyMs": "<ms>" }
  ]
}
```

### Local vs. cloud models

`clawsub bench compare` tags each model as **local** (Ollama / `local-openai`) or **cloud** (Claude subscription, Codex, Antigravity/Gemini). Hardware tier is included in raw JSONL for fair comparison across machines.

---

Concrete numbers comparing three setups for running an always-on OpenClaw personal agent.

> **Methodology version:** 2026-12-27 · `clawsub` v0.3.0 (branch `main` @ 422ec93). Numbers derived from the reproduction commands in the [Reproduction Commands](#reproduction-commands) section using the token heuristic `CHARS_PER_TOKEN = 4` from `src/savings.mjs`. API prices sourced from provider documentation as of this date; they may change. Subscription costs are not included in the savings estimate — see [Savings Estimate Disclosure](#savings-estimate-disclosure).

---

## 30-Day Workload Model

A realistic 24/7 personal agent workload used as the benchmark baseline:

| Activity | Frequency | 30-Day Total |
| :--- | :--- | ---: |
| Heartbeats (health / memory polls) | 48/day (every 30 min) | **1,440** |
| Standups / reports | 2/day | **60** |
| Chat turns (Telegram / Discord) | 40/day | **1,200** |
| **Total turns** | | **2,700** |

### Token estimates per turn

| Turn type | Avg prompt tokens | Avg response tokens | Total tokens |
| :--- | ---: | ---: | ---: |
| Heartbeat | 200 | 100 | 300 |
| Standup / report | 1,500 | 800 | 2,300 |
| Chat turn | 800 | 400 | 1,200 |

### Monthly token totals (baseline)

| Turn type | Count | Input tokens | Output tokens |
| :--- | ---: | ---: | ---: |
| Heartbeats | 1,440 | 288,000 | 144,000 |
| Standups | 60 | 90,000 | 48,000 |
| Chat turns | 1,200 | 960,000 | 480,000 |
| **Total** | **2,700** | **1,338,000** | **672,000** |

---

## Cost Comparison

### Setup A: Raw API Keys

You pay per token on every turn. No subscription benefit, no failover — quota exhaustion
returns an error (and keeps charging if retried).

| Provider (API pricing) | Input $/M | Output $/M | 30-day bill (baseline workload) |
| :--- | ---: | ---: | ---: |
| Claude Opus API | $15.00 | $75.00 | **~$70.47** |
| OpenAI GPT/Codex API | $3.00 | $15.00 | **~$14.09** |
| Gemini API | $1.25 | $5.00 | **~$5.03** |

> These match the `PROVIDER_PRICING` constants in `src/savings.mjs` and are what
> `clawsub savings` reports as your estimated avoided spend.

### Setup B: Naive Single CLI (subscription, no failover)

One subscription CLI wired directly — `$0` extra API bill, but:

- **Uptime**: Each subscription CLI has a rolling 5-hour usage window; once the cap is
  reached the bot goes offline until the window resets — from minutes to hours later,
  depending on when in the window the cap was hit.
- **Recovery time** after quota hit: wait for the 5-hour window to reset (0 min – 5 hrs depending on when the cap was hit)
- **Overnight drain**: if heartbeats are not paused, overnight polling can drain the
  quota window before your morning standup, leaving zero turns for daytime use.

### Setup C: `clawsub` multi-subscription failover

| Metric | Value |
| :--- | :--- |
| Extra monthly API bill | **$0** (uses existing subscriptions) |
| Failover latency on quota hit | **Automatic, same-turn** (quota error detected in-turn; next provider used immediately — no manual wait) |
| Uptime across 2 providers | Higher than single CLI; both providers must exhaust their windows simultaneously to cause downtime |
| Uptime across 3 providers | Significantly higher; three independent 5-hour windows rarely overlap simultaneously |
| Overnight heartbeat drain | **Paused** during quiet/reservation windows; resumes on first active turn |
| Session continuity on failover | **Preserved** via Cross-Model Session Pass-Down Baton (`src/baton.mjs`) |

---

## Failure Recovery Timelines

| Setup | Event | Recovery path | Time to first successful turn |
| :--- | :--- | :--- | :--- |
| Raw API Keys | Budget exhausted | Add credit / raise limit | Minutes (human action required) |
| Naive Single CLI | 5-hour quota hit | Wait for window reset | 0 min – 5 hrs (depends on window) |
| Naive Single CLI | Weekly quota hit | Wait for weekly reset | 0 – 7 days |
| **`clawsub`** | Primary quota hit | Auto-failover to next provider | **Automatic, same-turn** |
| **`clawsub`** | All providers in quota | Heartbeats paused; exact reset time logged | Resumes at earliest provider reset |

### Scenario walk-through: 2 AM quota exhaustion

```
02:14  claude CLI hits 5-hour rolling cap → clawsub detects quota error
02:14  codex CLI activated (automatic same-turn failover) → turn completes
02:14  baton.mjs writes session context to ~/.openclaw/baton.json (codex inherits claude's state)
06:50  claude window resets → clawsub re-probes claude → primary restored automatically
```

Without `clawsub` (naive single CLI): bot offline from 02:14 until a human manually switches or the window resets — potentially missing your 08:30 standup.

---

## Reproduction Commands

Run these against a live `clawsub` installation to reproduce the numbers above.

```bash
# 1. Check live provider status and active cooldown timers
clawsub status --json

# 2. View accumulated savings vs. equivalent API bill (uses PROVIDER_PRICING constants)
clawsub savings

# 3. Full diagnostic: provider chain health, openclaw.json validity, session baton state
clawsub doctor --json

# 4. Reproduce the documented baseline numbers
#    Run from the repository root directory.
export BENCH_HOME=$(mktemp -d) && mkdir -p "$BENCH_HOME/.openclaw"

# Write a 30-day fixture (baseline workload split across providers by turn count)
node --input-type=module --eval "
  import fs from 'node:fs';
  const state = {
    providers: {},
    savings: {
      providers: {
        claude: { turnCount: 2000, promptChars: 3964000, responseChars: 1992000 },
        codex:  { turnCount: 500,  promptChars: 991000,  responseChars: 498000  },
        agy:    { turnCount: 200,  promptChars: 397000,  responseChars: 198000  },
      },
      firstRecordedAt: new Date(Date.now() - 30 * 86400000).toISOString(),
      lastRecordedAt:  new Date().toISOString(),
    },
  };
  fs.writeFileSync(process.env.BENCH_HOME + '/.openclaw/clawsub-state.json', JSON.stringify(state));
"

# Run savings against the fixture
HOME="$BENCH_HOME" node ./bin/clawsub.mjs savings

# 5. Check installed versions of clawsub, OpenClaw, and all subscription CLIs
clawsub version
```

### Expected `clawsub savings` output (baseline workload, 2000/500/200 split)

```
💰 clawsub savings (v0.3.0)

Total Turns Routed:  2700
Days Tracked:        30
Total API Cost Saved: $55.1973
Daily Average:        $1.8399/day
Monthly Projection:   $55.20/month

By Provider:
  • claude   (Claude Opus API (est.)): 2000 turns, 991,000 input + 498,000 output tokens → $52.2150 saved
  • codex    (OpenAI GPT/Codex API): 500 turns, 247,750 input + 124,500 output tokens → $2.6108 saved
  • agy      (Gemini API): 200 turns, 99,250 input + 49,500 output tokens → $0.3716 saved
```

For comparison, running all 2,700 turns through the Claude Opus API (1,338,000 input + 672,000 output tokens) would cost **~$70.47** — nearly $15 more than the mixed-provider savings shown above.

> Actual numbers depend on your subscription mix and turn sizes.
> `clawsub savings --json` outputs machine-readable values for scripting.

---

## Notes on Methodology

- Token estimates use `CHARS_PER_TOKEN = 4` (the constant in `src/savings.mjs`).
- Claude pricing uses Opus rates as a conservative upper bound; actual model may be cheaper.
- The 5-hour window model assumes uniform turn distribution; burst usage drains quota faster.
- Setup C uptime descriptions are qualitative — actual uptime depends on your subscription tier
  and usage pattern. Use `clawsub status --json` to observe real-world cooldown behavior.

## Savings Estimate Disclosure

`clawsub savings` outputs **estimated API-equivalent cost** — the amount you would have spent
at published API rates for the same token volume. It is not a measured net savings figure.

Excluded from the estimate:
- **Subscription fees** (Claude Pro, Codex subscription, Gemini Advanced, etc.) — these are fixed
  costs you pay regardless of usage and are not deducted from the estimate.
- **Cache and tool overhead** — API cache read/write tokens and tool-call overhead tokens are not
  tracked by `clawsub` and are not included.
- **Unknown providers** — if `clawsub` sees a provider ID it does not recognise, it reports
  `pricingKnown: false` and `savedUsd: null` in `--json` output rather than silently applying
  Codex rates; that provider's turns are excluded from `totalSavedUsd`.

The token heuristic (`chars ÷ 4`) is an approximation; real token counts vary by model and
content. Use `--json` output with `provenance.tokenHeuristic` and `provenance.disclaimer` to
programmatically surface these caveats in downstream tooling.

### Legacy JSON fields

The `--json` output includes these fields for backward compatibility:

| Field | Derives from |
|---|---|
| `dailyAvgUsd` | Priced-provider subtotal (`totalSavedUsd`) divided by `daysTracked` (full tracking period, idle time included) |
| `monthlyProjectionUsd` | `dailyAvgUsd × 30` |
| `turnsTracked` | Sum of `turnCount` across **all** providers, including those with `pricingKnown: false` |
