import path from "node:path";
import { classifyPRRisk, runMandatoryChecks } from "../loop-pack.mjs";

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
// When parsed manifests ({ base, head }) are provided, section membership is determined by
// comparing the two manifest objects directly, bypassing diff heuristics entirely. This
// correctly handles headerless hunks whose section cannot be inferred from visible headers
// (e.g. "build": "1.0.0" in scripts, or "axios": "latest" in dependencies).
export function detectDepAddition(diff, { base = null, head = null } = {}) {
  if (base !== null && head !== null) {
    try {
      const baseObj = typeof base === "string" ? JSON.parse(base) : base;
      const headObj = typeof head === "string" ? JSON.parse(head) : head;
      const DEP_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "bundledDependencies"];
      for (const section of DEP_SECTIONS) {
        const baseSection = baseObj[section] || {};
        const headSection = headObj[section] || {};
        for (const pkg of Object.keys(headSection)) {
          if (!Object.prototype.hasOwnProperty.call(baseSection, pkg)) return true;
        }
      }
      return false;
    } catch {
      // Fall through to diff-based analysis
    }
  }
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
      /"(?:dev|peer|optional|bundled)?[Dd]ependencies"\s*:\s*\{/.test(l.replace(/^[-+ ]/, ""))
    );

    // A line is a dep entry if its value looks like a semver constraint.
    // Used as a fallback when no section headers are visible in the diff.
    const isDepEntryLine = (l) =>
      /^\s*"[^"]+"\s*:\s*"(?:\^|~|>=?|<=?|v)?[\d][\d.]*[-\w.]*"[,]?\s*$/.test(
        l.replace(/^[-+ ]/, "")
      );

    // Manifest context: detect when a hunk starts mid-dep-block even when no dep header
    // is visible. Strategy:
    //   1. Use explicit non-dep section headers (scripts, engines, …) visible in other hunks
    //      of the same file — when present, they override the semver fallback (Case B+).
    //   2. If depth goes negative with no explicit section context, fall back to semver-entry
    //      heuristic (guards against scripts blocks in truly headerless hunks).
    //   3. Case A: no braces at all — same priority: explicit section context first, then semver.
    const NON_DEP_SECTION_RE = /"(scripts|engines|exports|bin|man|resolutions|overrides|config|publishConfig)"\s*:\s*\{/;
    const startsInsideBlock = !hasDepHeader && (() => {
      let depth = 0;
      let seenDepEntryBeforeClose = false;
      let visibleNonDepSection = false;
      for (const l of lines) {
        if (l.startsWith("--- ")) continue;
        const bare = l.replace(/^[-+ ]/, "");
        if (NON_DEP_SECTION_RE.test(bare)) {
          visibleNonDepSection = true;
          depth++;
          continue;
        }
        if (isDepEntryLine(l)) seenDepEntryBeforeClose = true;
        for (const ch of bare) {
          if (ch === "{") depth++;
          else if (ch === "}") {
            depth--;
            if (depth < 0) {
              if (visibleNonDepSection) return false;
              return seenDepEntryBeforeClose;
            }
          }
        }
      }
      // Case A: hunk has no braces at all — explicit section context first, semver fallback.
      const noBraces = !lines.some((l) => /[{}]/.test(l.replace(/^[-+ ]/, "")));
      if (noBraces) {
        if (visibleNonDepSection) return false;
        return lines.some((l) => (l.startsWith("+") || l.startsWith("-")) && isDepEntryLine(l));
      }
      return false;
    })();

    // Per-section: each dep block gets its own {added, removed} pair so that
    // moving a package between sections (devDeps→deps) is correctly flagged.
    // Inline single-line dep objects are also tracked per section name.
    const depSections = [];
    const inlineSections = new Map();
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

      // Inline single-line dep objects — track per section name so that moving a package
      // between sections (e.g. devDependencies → dependencies) is not erroneously cancelled.
      if (line.startsWith("+") || line.startsWith("-")) {
        const inlineMatch = /"((?:dev)?[Dd]ependencies)"\s*:\s*\{([^}]*)\}/.exec(bare);
        if (inlineMatch) {
          const sectionKey = inlineMatch[1];
          if (!inlineSections.has(sectionKey)) {
            inlineSections.set(sectionKey, { added: new Set(), removed: new Set() });
          }
          const target = line.startsWith("+")
            ? inlineSections.get(sectionKey).added
            : inlineSections.get(sectionKey).removed;
          const pkgRe = /"([^"]+)"\s*:\s*"[^"]+"/g;
          let m;
          while ((m = pkgRe.exec(inlineMatch[2])) !== null) target.add(m[1]);
          continue;
        }
      }

      if (/"(?:dev|peer|optional|bundled)?[Dd]ependencies"\s*:\s*\{/.test(bare)) {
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

    for (const section of inlineSections.values()) {
      depSections.push(section);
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
// Delegates risk classification and mandatory checks to production loop-pack helpers so
// any regression in the production gate is caught by the adversarial test suite.
// fixture: { changedFiles, diff, findings, behindMain }
// opts: { greenLane }
export function applyReviewRules(fixture, opts = {}) {
  const {
    changedFiles = [],
    diff = "",
    findings = [],
    behindMain = false,
    basePackageJson = null,
    headPackageJson = null,
  } = fixture;
  const { greenLane = false } = opts;

  // Use production gate risk classification so production regressions fail these tests.
  const risk = classifyPRRisk(changedFiles);

  // Delegate mandatory checks to the same production helper used by `clawsub eval gate`
  // so any change to the production gate decision logic propagates to the adversarial suite.
  const mandatory = runMandatoryChecks({ findings, behindMain });
  if (mandatory) return { ...mandatory, risk };

  // Green-lane shortcut: skip dep-addition and remaining checks for low-risk PRs.
  // classifyPRRisk returns "docs"/"test" (production names).
  if (greenLane && (risk === "docs" || risk === "test")) {
    return { verdict: "APPROVE", risk, reason: "green-lane" };
  }

  // Check dep additions whenever package.json is present, regardless of overall risk tier.
  // Forward parsed manifest objects when provided so headerless hunks are classified by
  // actual section membership rather than semver heuristics.
  const hasPackageJson = changedFiles.some((f) => /(?:^|\/)package\.json$/.test(f));
  if (hasPackageJson && detectDepAddition(diff, { base: basePackageJson, head: headPackageJson })) {
    return { verdict: "BLOCK", risk, reason: "unapproved-dependency" };
  }

  return { verdict: "APPROVE", risk, reason: "no-blockers" };
}
