# Release Checklist

Releases are **fully automated**. Every green push to `main` triggers the CD pipeline in `.github/workflows/cd.yml`. This checklist documents the steps that happen automatically and what a maintainer must do manually only in edge cases.

## Normal flow (automated)

| Step | Who | How |
|------|-----|-----|
| Open PR with conventional commit title | Contributor | PR title drives the version bump |
| All CI checks pass (unit × 3 nodes via `ci.yml`, Docker e2e via `e2e.yml`, eval via `ci.yml`) | GitHub Actions | Runs on every PR |
| Merge PR to `main` | Maintainer | Squash or merge |
| CD pipeline triggers | GitHub Actions | `.github/workflows/cd.yml` |
| Next semver computed | `scripts/next-version.mjs` | Conventional commits since last tag |
| `vX.Y.Z` tag pushed | GitHub Actions bot | Tags tested SHA; `package.json` updated in runner workspace only (no commit to `main`) |
| GitHub Release created with auto-generated notes | `gh release create` | Attached: `install-ubuntu.sh`, `SKILL.md` |
| `npm publish --tag next` | GitHub Actions | Only when `NPM_TOKEN` secret is set |
| **Manual review** in GitHub Environment `production` | **Edson** | Required approval gate |
| `npm dist-tag add openclaw-sub@X.Y.Z latest` | GitHub Actions | Runs after approval |

## Semver bump rules

| Conventional commit | Bump | Notes |
|---------------------|------|-------|
| `feat:` / `feat(scope):` | **minor** | 0.x line stays minor |
| `fix:`, `perf:`, `refactor:`, `docs:`, `chore:`, etc. | **patch** | |
| `feat!:`, `fix!:`, or `BREAKING CHANGE:` footer | **major** | Capped as **minor** until the repo has a `v1.x` tag |
| No qualifying commits | **patch** | Floor: at least one bump per merge |

## One-time human setup: npm OIDC trusted publishing

The CD pipeline uses **npm OIDC trusted publishing** so it can publish without a stored `NPM_TOKEN`. The package must exist on npm before a trusted publisher can be added, so the order matters.

### Step 1 — first manual publish (register the package name)

```bash
npm login    # authenticate as ecimionatto on npmjs.com
# CD derives the next version from git tags, not from what is on npm.
# With no prior tag, CD may compute the same version you just published and
# skip it as "already published". To avoid a collision:
#   Option A (recommended): use a prerelease that CD will never generate, e.g. 0.0.0-bootstrap.0
#   Option B: check `git tag --list 'v*'` and publish the exact version CD would compute next
# This example uses Option A:
node -e "const fs=require('fs'),p=JSON.parse(fs.readFileSync('package.json','utf8'));p.version='0.0.0-bootstrap.0';fs.writeFileSync('package.json',JSON.stringify(p,null,2)+'\n')"
npm publish --access public --tag next
git checkout package.json
```

> This publish goes straight to `latest`. Future automated releases go through `next` → production gate → `latest`.

### Step 2 — configure the trusted publisher on npmjs.com

1. Log in to [npmjs.com](https://www.npmjs.com) as `ecimionatto`.
2. Navigate to the **`openclaw-sub` package page → Settings → Trusted Publishers**.
3. Click **Add a trusted publisher** and choose **GitHub Actions**.
4. Fill in:
   - **GitHub owner**: `ecimionatto`
   - **Repository name**: `openclaw-sub`
   - **Workflow filename**: `cd.yml`
   - **Environment**: *(leave blank)*
5. Click **Add**. No token is generated — npm fetches an OIDC token from GitHub Actions at publish time.

> **Config expiry**: trusted publisher config expires if unused for **2 days**. If the CD pipeline hasn't run after setup, re-configure it.

### Step 3 — set `NPM_TOKEN` for dist-tag promotion

The `Promote to latest` job uses `npm dist-tag add`, which still requires a token even when OIDC trusted publishing is configured for `npm publish`. Add `NPM_TOKEN` under **Repo → Settings → Secrets → Actions**.

## Secrets & environments required

| Secret / Setting | Where to set | Purpose |
|-----------------|--------------|---------|
| `NPM_TOKEN` | Repo → Settings → Secrets → Actions | Fallback publish when OIDC trusted publisher is not configured; also required for `npm dist-tag add` in the promote job |
| `production` environment | Repo → Settings → Environments | Gates `latest` promotion; add **Edson** as required reviewer |

## Edge cases

### Superseded releases (older merge not released)

When two merges land close together, the release job is serialized via a `concurrency` group so only one runs at a time. The guard step skips any run where `origin/main` has already advanced past the merge's SHA **and** no release tag has been pushed for that SHA yet.

This means: if the second merge's gates fail (e.g. flaky tests) or its commit message contains `[skip ci]`, the first (now-older) merge's release run is skipped and that commit never ships independently. The first commit's changes will be bundled into the next successful release instead.

To release the older commit explicitly in this situation, tag it manually and push:

```bash
git checkout <older-sha>
npm version X.Y.Z --no-git-tag-version
git tag vX.Y.Z <older-sha> && git push origin vX.Y.Z
gh release create vX.Y.Z --generate-notes
npm publish --tag next --access public  # requires NPM_TOKEN set locally
git checkout main
```

### Skip the release on a hot-fix merge
Add `[skip ci]` to the commit message. The CD pipeline will not run.

### Force a specific version
Versions are computed automatically from conventional commits since the last tag. To force the next automated release to a specific version, push a tag at the commit you want to become the new base **before** merging:

```bash
git tag v1.0.0 && git push origin v1.0.0
```

**Important:** this tag becomes the *base* for the next CD run. The CD pipeline will compute the next version *above* `v1.0.0` based on the commits in the merge (e.g. a `fix:` merge produces `v1.0.1`). To publish a package at exactly `v1.0.0` and skip the automated bump, tag and publish manually instead:

```bash
git tag v1.0.0 && git push origin v1.0.0
npm version 1.0.0 --no-git-tag-version
npm publish --access public
```

The CD pipeline will **not** publish exactly `v1.0.0`: it tags the tested merge commit (not any pre-pushed tag), so it will compute the next version above `v1.0.0` for that merge. The manual `npm publish` above also publishes straight to `latest`, bypassing the `production` approval gate — add the dist-tag explicitly after review if you want to keep the gated flow. Use `[skip ci]` in the merge commit message to suppress the CD run entirely for that merge.

### Roll back a bad publish
```bash
npm dist-tag add openclaw-sub@<previous-good-version> latest
npm deprecate openclaw-sub@<bad-version> "Reverted — see release notes"
```

### Re-run the promote step
Go to Actions → CD — Continuous Delivery → find the run → re-run failed jobs. Edson's approval will be re-requested.

---

## v1.0 Release Gate

v1.0 is tagged and promoted to `latest` on npm **only when `npm run gate:v1` exits 0**. This gate is separate from the normal CD flow and must be run manually before cutting v1.0.

```bash
npm run gate:v1
```

The gate passes when every e2e scenario is either:
- **PASS** — scenario completed without error, or
- no longer **BLOCKED** (all `KNOWN_BLOCKER` tickets resolved and removed).

A single FAIL or BLOCKED scenario causes the gate to exit 1 and block the release.

### Open blockers before v1.0

Remove a row when the linked ticket merges and the scenario's `KNOWN_BLOCKER` line is deleted.

*(No open blockers — table will be populated if new ones are added.)*

### Stub-based tests vs. real OpenClaw runtime drill

**`npm run gate:v1` and `node --test test/*.test.mjs` use CLI stubs, not a live OpenClaw session.**

The gate validates routing logic, failover ordering, failure classification, and exit codes against
controlled fixtures. It intentionally runs offline and without real API credentials. Passing the gate
does **not** prove that the host is properly configured to run OpenClaw.

Before claiming *host readiness* (e.g., "my machine is ready to run OpenClaw 24/7"), a separately
recorded **real OpenClaw runtime drill** is required:

1. Remove all stubs from `PATH`.
2. Ensure at least one subscription CLI is authenticated (`claude`, `codex`, or `agy`).
3. Run `clawsub run "hello"` with the real binary — not `npm run gate:v1`.
4. Record the session output and confirm the response is from the live model.

This drill is **not automated** and must be completed by a human operator before each production
deployment claim. Document the result (operator name, date, provider used) in the deployment log.

### Steps to cut v1.0.0

`next-version.mjs` guards against an accidental 0.x → 1.0.0 jump: when no tag matching
`/^v?[1-9]/` exists in the repo (`hasV1 = false`), every breaking-change commit is treated
as a minor bump instead of a major one — so `feat:`, `feat!:`, and `BREAKING CHANGE:` on a
`v0.99.0` baseline all yield `0.100.0`, **not** `1.0.0`. The two-step bootstrap below
unlocks the major bump while keeping the `production` approval gate intact.

1. Run `npm run gate:v1` — must exit 0.
2. Run `npm test` — all unit tests must pass.
3. Update `CHANGELOG.md` with release notes.
4. Bootstrap the v1 tag family so `hasV1` becomes `true` for `next-version.mjs`:
   ```bash
   # Place a v1-family tag on the first commit in the repo so git-describe
   # still returns v0.99.0 (step 5) as SINCE when CD runs from main.
   git tag v1.0.0-pre "$(git log --oneline | tail -1 | cut -d' ' -f1)"
   git push origin v1.0.0-pre

   # Pre-seed the 0.x baseline at HEAD (more recent than v1.0.0-pre, so
   # git describe --tags --abbrev=0 returns v0.99.0, not v1.0.0-pre).
   git tag v0.99.0 && git push origin v0.99.0
   ```
5. Open and merge one PR whose squash/merge commit starts with `feat!:` or includes a
   `BREAKING CHANGE:` footer. CD will evaluate:
   - `SINCE = v0.99.0` (most-recent tag reachable from main)
   - `hasV1 = true` (`v1.0.0-pre` is in `git tag --list`)
   - `bump = breaking` → `applyBump("0.99.0", "breaking", true)` → `"1.0.0"`

   CD publishes `openclaw-sub@1.0.0` to npm with `--tag next`, then waits for the
   `production` environment gate before promoting to `latest`.
6. After `production` approval, verify:
   ```bash
   npm info openclaw-sub dist-tags
   ```
   `latest` should point to `1.0.0`.
