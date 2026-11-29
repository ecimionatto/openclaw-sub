# Release Checklist

## v1.0 Release Gate

v1.0 is tagged and promoted to `latest` on npm **only when `npm run gate:v1` exits 0**.

```
npm run gate:v1
```

The gate passes when every e2e scenario is either:
- **PASS** — scenario completed without error, or
- no longer **BLOCKED** (all `KNOWN_BLOCKER` tickets resolved and removed).

A single FAIL or BLOCKED scenario causes the gate to exit 1 and block the release.

### Open blockers before v1.0

| Blocker | Scenario | Description |
|---------|----------|-------------|
| CS-25 | 11c | Optional provider absent from PATH is skipped |

Remove a row when the linked ticket merges and the scenario's `KNOWN_BLOCKER` line is deleted.

### Steps to cut a release

1. Run `npm run gate:v1` — must exit 0.
2. Run `npm test` — all unit tests must pass.
3. Update `CHANGELOG.md` with release notes.
4. `git tag v1.0.0 && git push origin v1.0.0`
5. The `cd.yml` GitHub Actions workflow publishes to npm automatically.
