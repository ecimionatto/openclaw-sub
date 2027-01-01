# Formal Orchestration Specification

Zero-Mathlib, zero-sorry, zero-custom-axiom Lean 4 machine-verified specification of the
deterministic agentic loop control plane for `openclaw-sub`.

## What is verified

`Orchestration.lean` encodes a Labeled Transition System `(State, Event, step, Invariant)`
and proves **7 theorems** covering every safety-critical property of the agent loop:

| # | Theorem | What it guarantees |
|---|---|---|
| 1 | `mergeGateSafety` | A task reaches `Merged` only when CI is green **and** reviewer ≠ worker family |
| 2 | `dvGateSafety` | A task with `dv=true` and `deviceVerified=false` can never be `Merged` |
| 3 | `boundedRetry` + `exhaustionLeadsToRescope` | `fixAttempts ≤ maxFix`; exhaustion → `Rescope` |
| 4 | `concurrencyBound` + `mustPreemptsLower` | `inflight ≤ maxInflight`; `Must` preempts `Should/Could` |
| 5 | `reserveWindowQuota` | Zero background spawns during reserve window |
| 6 | `noPaidApiFallback` | Paid-API provider never selected without explicit opt-in |
| 7 | `rsiComposition` + `rsiInductivePreservation` | Any sequence of allowed self-improve steps preserves invariants 1–6 |

## Running locally

```sh
# Install elan (Lean version manager)
curl https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh -sSf | sh
source ~/.elan/env

cd formal/
lake build
```

`lake build` will type-check and proof-check `Orchestration.lean`.  A successful build
with no output confirms zero `sorry` and zero custom `axiom` statements.

## CI

`.github/workflows/formal.yml` runs automatically on any push that touches `formal/**`
or the workflow file itself.  It installs `elan`, runs `lake build`, and asserts that
`Orchestration.lean` contains no `sorry` or custom `axiom` occurrences.

## Design notes

- **Zero Mathlib** — uses only Lean 4 core; keeps `lake build` fast and the dependency
  footprint zero for the `openclaw-sub` npm package.
- **Standalone extraction** — the `formal/` directory is self-contained and can be moved
  to a `verified-agent-loop` community repo without modification.
- **No `package.json` changes** — `formal/` is not included in the npm `files` list; it
  ships only through git/GitHub, not npm.
