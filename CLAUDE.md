# CLAUDE.md — `openclaw-sub` (`clawsub`) Repository Guide

## Mission
`openclaw-sub` (`clawsub`) is an open-source CLI, Ubuntu bootstrapper, OpenClaw plugin, and agent skill that lets users run [OpenClaw](https://openclaw.ai) 24/7 on flat-rate AI subscriptions (`claude`, `codex`, `agy` / `gemini`, `ollama`) with **$0 extra API bills** and automatic 0ms quota failover.

## Repository Constraints (Non-Negotiable)
1. **Zero External Runtime Dependencies:** Use Node.js (>=18) built-in ESM modules only (`node:fs`, `node:path`, `node:os`, `node:child_process`, `node:test`, `node:assert/strict`). Never add runtime `dependencies` to `package.json` so `npx openclaw-sub` executes instantaneously.
2. **No Hardcoded User Paths or Secrets:** Never hardcode `/home/ecimio` or real tokens in source code; use `os.homedir()`, `process.env.CLAWSUB_HOME`, or explicit function parameters with unit-testable overrides.
3. **Test Suite Must Pass:** Run `node --test test/*.test.mjs` and `node ./bin/clawsub.mjs help` before committing. Every new feature or file must have unit test coverage in `test/clawsub.test.mjs`.
4. **Package Exports & Files:** When adding new top-level files or directories (e.g. `plugins/`, `llms.txt`, `.well-known/`, `openclaw.plugin.json`), ensure `package.json` `"files"` includes them if they should ship in the npm package.

## Cross-OS / Windows Test Guardrails

Four of the last six rescopes failed on `cross-os-qa (windows-latest)` from the same preventable mistakes. Before every commit touching `test/` or `scripts/`, run `node scripts/check-windows-portability.mjs` and fix any violations.

| Anti-pattern | Problem | Fix |
|---|---|---|
| `new URL(...).pathname` | Adds leading `/` on Windows (`/C:/foo`) | `fileURLToPath(new URL(...))` for filesystem paths |
| `import(path.join(...))` | Backslashes break ESM on Windows | `import(new URL(..., import.meta.url).href)` |
| POSIX-only bash / extensionless stub tests | Fail on `windows-latest` — do NOT add `shell: true` as a workaround | Add `{ skip: process.platform === 'win32' }` to the `it()` call |
| Raw `path.join` for `PATH` delimiter or interpreter | Wrong separator / executable | Use `path.delimiter` for PATH and `process.execPath` for the Node binary |

The static checker (`scripts/check-windows-portability.mjs`) enforces the first two rules automatically in CI on all three OSes.
