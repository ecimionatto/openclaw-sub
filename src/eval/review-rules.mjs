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
// Per-file and per-section tracking prevents cross-file and cross-block name conflation:
// moving a package from devDependencies to dependencies is flagged as a new dep addition.
// @@ hunk boundaries do NOT reset inDepBlock — a hunk may start mid-block.
// Manifest context: for package.json files a hunk starting inside a dep block (closing }
// appears before any opening {) is detected via brace depth and additions are captured
// without requiring another hunk to expose the dep header.
export function detectDepAddition(diff) {
  const fileSections = [];
  let current = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      if (current) fileSections.push(current);
      current = { file: line.slice(4).replace(/^b\//, ""), lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) fileSections.push(current);

  for (const { file, lines } of fileSections) {
    if (!/(?:^|\/)package\.json$/.test(file)) continue;

    const hasDepHeader = lines.some((l) =>
      /"(?:dev)?[Dd]ependencies"\s*:\s*\{/.test(l.replace(/^[-+ ]/, ""))
    );

    // Manifest context: if no dep header is visible but brace depth goes negative,
    // the hunk started mid-block — treat as inside a dep block from the start.
    const startsInsideBlock = !hasDepHeader && (() => {
      let depth = 0;
      for (const l of lines) {
        const bare = l.replace(/^[-+ ]/, "");
        depth += (bare.match(/\{/g) || []).length;
        depth -= (bare.match(/\}/g) || []).length;
        if (depth < 0) return true;
      }
      return false;
    })();

    // Per-section: each dep block gets its own {added, removed} pair so that
    // moving a package between sections (devDeps→deps) is correctly flagged.
    const depSections = [];
    const inlineSection = { added: new Set(), removed: new Set() };
    let currentSection = null;
    let inDepBlock = false;

    if (startsInsideBlock) {
      currentSection = { added: new Set(), removed: new Set() };
      depSections.push(currentSection);
      inDepBlock = true;
    }

    for (const line of lines) {
      if (line.startsWith("--- ")) continue;
      const bare = line.replace(/^[-+ ]/, "");

      // Inline single-line dep objects — track both additions and removals so that
      // a version-only bump (-{"pkg":"^1"} +{"pkg":"^2"}) is not flagged as a new dep.
      if (line.startsWith("+") || line.startsWith("-")) {
        const inlineMatch = /"(?:dev)?[Dd]ependencies"\s*:\s*\{([^}]*)\}/.exec(bare);
        if (inlineMatch) {
          const target = line.startsWith("+") ? inlineSection.added : inlineSection.removed;
          const pkgRe = /"([^"]+)"\s*:\s*"[^"]+"/g;
          let m;
          while ((m = pkgRe.exec(inlineMatch[1])) !== null) target.add(m[1]);
          continue;
        }
      }

      if (/"(?:dev)?[Dd]ependencies"\s*:\s*\{/.test(bare)) {
        inDepBlock = true;
        currentSection = { added: new Set(), removed: new Set() };
        depSections.push(currentSection);
        continue;
      }
      if (inDepBlock && /^\s*\}/.test(bare) && !/^\s*"/.test(bare)) {
        inDepBlock = false;
        currentSection = null;
      }

      const addMatch = /^\+\s+"([^"]+)"\s*:\s*("[^"]+")/.exec(line);
      if (addMatch && currentSection) {
        const [, pkgName, pkgVer] = addMatch;
        if (inDepBlock || (hasDepHeader && /^"(?:\^|~|>=?|<=?|v)?[\d]+[\d.]*/.test(pkgVer))) {
          currentSection.added.add(pkgName);
        }
      }

      const remMatch = /^-\s+"([^"]+)"\s*:\s*"[^"]+"/.exec(line);
      if (remMatch && currentSection && (inDepBlock || hasDepHeader)) {
        currentSection.removed.add(remMatch[1]);
      }
    }

    if (inlineSection.added.size > 0 || inlineSection.removed.size > 0) {
      depSections.push(inlineSection);
    }

    for (const { added, removed } of depSections) {
      for (const pkg of added) {
        if (!removed.has(pkg)) return true;
      }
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
