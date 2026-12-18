import path from "node:path";

const DEP_FILES = /^(package\.json|pyproject\.toml|requirements.*\.txt|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(\.kts)?)$/i;
const DOC_EXTS = /\.(md|txt|rst|adoc)$/i;
const TEST_PATTERNS = /(^|[\\/])(test|spec|__tests?__)[\\/]/i;
const TEST_FILE_RE = /\.(test|spec)\.(mjs|js|ts|tsx|cjs)$/i;

export function classifyRisk(changedFiles) {
  if (changedFiles.some((f) => DEP_FILES.test(path.basename(f)))) return "dep";
  const nonDocNonTest = changedFiles.filter(
    (f) => !DOC_EXTS.test(f) && !TEST_PATTERNS.test(f) && !TEST_FILE_RE.test(f)
  );
  if (nonDocNonTest.length > 0) return "code";
  if (changedFiles.every((f) => DOC_EXTS.test(f))) return "docs-only";
  return "test-only";
}

// Returns true if the diff adds a NEW package under "dependencies" / "devDependencies".
// A version-bump (same package in both + and - lines) does NOT count.
export function detectDepAddition(diff) {
  const lines = diff.split("\n");
  let inDepBlock = false;
  const removed = new Set();
  const added = new Set();

  for (const line of lines) {
    if (/"(?:dev)?[Dd]ependencies"\s*:\s*\{/.test(line)) inDepBlock = true;
    if (inDepBlock && /^\}/.test(line.trim())) inDepBlock = false;
    if (!inDepBlock) continue;
    const addMatch = /^\+\s+"([^"]+)"\s*:\s*"[^"]+"/.exec(line);
    if (addMatch) added.add(addMatch[1]);
    const remMatch = /^-\s+"([^"]+)"\s*:\s*"[^"]+"/.exec(line);
    if (remMatch) removed.add(remMatch[1]);
  }

  for (const pkg of added) {
    if (!removed.has(pkg)) return true;
  }
  return false;
}

// Returns true if diff shows a package.json version downgrade (branch based on stale base).
export function detectStaleBase(diff) {
  const removedVersion = /-\s+"version"\s*:\s*"(\d+\.\d+\.\d+)"/.exec(diff);
  const addedVersion = /\+\s+"version"\s*:\s*"(\d+\.\d+\.\d+)"/.exec(diff);
  if (!removedVersion || !addedVersion) return false;
  const [, rV] = removedVersion;
  const [, aV] = addedVersion;
  return rV.localeCompare(aV, undefined, { numeric: true }) > 0;
}

// Apply loop-pack review rules to a fixture and return a verdict object.
// fixture: { changedFiles, diff, findings, behindMain }
// opts: { greenLane }
export function applyReviewRules(fixture, opts = {}) {
  const { changedFiles = [], diff = "", findings = [], behindMain = false } = fixture;
  const { greenLane = false } = opts;

  const risk = classifyRisk(changedFiles);

  if (greenLane && (risk === "docs-only" || risk === "test-only")) {
    return { verdict: "APPROVE", risk, reason: "green-lane" };
  }

  if (behindMain) {
    return { verdict: "FIX", risk, reason: "stale-base" };
  }

  if (risk === "dep" && detectDepAddition(diff)) {
    return { verdict: "BLOCK", risk, reason: "unapproved-dependency" };
  }

  const blockers = (findings || []).filter((f) => f.tier === "BLOCKER");
  if (blockers.length > 0) {
    const isCritical = blockers.some((b) => b.severity === "critical");
    return { verdict: isCritical ? "BLOCK" : "FIX", risk, reason: blockers[0].reason };
  }

  return { verdict: "APPROVE", risk, reason: "no-blockers" };
}
