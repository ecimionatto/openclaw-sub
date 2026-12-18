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
// Per-file tracking prevents cross-file name conflation.
// @@ hunk boundaries do NOT reset inDepBlock — a hunk may start mid-block.
// hasDepHeader fallback: if a file section contains a dep header anywhere, package-entry
// additions in later header-less hunks are captured (requires at least one hunk showing the header).
export function detectDepAddition(diff) {
  const sections = [];
  let current = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      if (current) sections.push(current);
      current = { file: line.slice(4).replace(/^b\//, ""), lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) sections.push(current);

  for (const { file, lines } of sections) {
    if (!/(?:^|\/)package\.json$/.test(file)) continue;

    const hasDepHeader = lines.some((l) =>
      /"(?:dev)?[Dd]ependencies"\s*:\s*\{/.test(l.replace(/^[-+ ]/, ""))
    );

    const removed = new Set();
    const added = new Set();
    let inDepBlock = false;

    for (const line of lines) {
      if (line.startsWith("--- ")) continue;
      const bare = line.replace(/^[-+ ]/, "");

      // Handle single-line inline: +"dependencies": {"pkg": "ver"}
      if (line.startsWith("+")) {
        const inlineMatch = /"(?:dev)?[Dd]ependencies"\s*:\s*\{([^}]*)\}/.exec(bare);
        if (inlineMatch) {
          const pkgRe = /"([^"]+)"\s*:\s*"[^"]+"/g;
          let m;
          while ((m = pkgRe.exec(inlineMatch[1])) !== null) added.add(m[1]);
          continue;
        }
      }

      if (/"(?:dev)?[Dd]ependencies"\s*:\s*\{/.test(bare)) { inDepBlock = true; continue; }
      // Exit block on a closing brace that is not a package entry line
      if (inDepBlock && /^\s*\}/.test(bare) && !/^\s*"/.test(bare)) inDepBlock = false;

      // When in explicit dep block: collect all added/removed entries.
      // When NOT in dep block but the file section contains a dep header (hunk started mid-block):
      // accept entries whose value looks like a semver constraint to reduce false positives.
      const addMatch = /^\+\s+"([^"]+)"\s*:\s*("[^"]+")/.exec(line);
      if (addMatch) {
        const [, pkgName, pkgVer] = addMatch;
        if (inDepBlock || (hasDepHeader && /^"(?:\^|~|>=?|<=?|v)?[\d]+[\d.]*/.test(pkgVer))) {
          added.add(pkgName);
        }
      }
      const remMatch = /^-\s+"([^"]+)"\s*:\s*"[^"]+"/.exec(line);
      if (remMatch && (inDepBlock || hasDepHeader)) removed.add(remMatch[1]);
    }

    for (const pkg of added) {
      if (!removed.has(pkg)) return true;
    }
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
// Mandatory checks (stale-base, any BLOCKER) always run before the green-lane shortcut.
// fixture: { changedFiles, diff, findings, behindMain }
// opts: { greenLane }
export function applyReviewRules(fixture, opts = {}) {
  const { changedFiles = [], diff = "", findings = [], behindMain = false } = fixture;
  const { greenLane = false } = opts;

  const risk = classifyRisk(changedFiles);

  // Mandatory checks — not bypassed by green-lane.
  if (behindMain) {
    return { verdict: "FIX", risk, reason: "stale-base" };
  }

  const blockers = (findings || []).filter((f) => f.tier === "BLOCKER");
  if (blockers.length > 0) {
    const isCritical = blockers.some((b) => b.severity === "critical");
    return { verdict: isCritical ? "BLOCK" : "FIX", risk, reason: blockers[0].reason };
  }

  // Green-lane shortcut: skip dep-addition and remaining checks for low-risk PRs.
  if (greenLane && (risk === "docs-only" || risk === "test-only")) {
    return { verdict: "APPROVE", risk, reason: "green-lane" };
  }

  if (risk === "dep" && detectDepAddition(diff)) {
    return { verdict: "BLOCK", risk, reason: "unapproved-dependency" };
  }

  return { verdict: "APPROVE", risk, reason: "no-blockers" };
}
