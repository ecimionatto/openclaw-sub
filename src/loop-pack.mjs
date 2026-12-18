// Severity tiers for the loop-pack blind review gate.
// Reviewers must categorize every finding before deciding a verdict.
// Gate logic: BLOCK/FIX only on BLOCKER-tier findings; NITs must never block.
export const SEVERITY_TIERS = {
  BLOCKER: {
    label: "BLOCKER",
    description: "Real bugs, security issues, broken tests, or scope violations",
    verdictRule: "Must produce FIX or BLOCK — never APPROVE with an open BLOCKER",
  },
  MINOR: {
    label: "MINOR",
    description: "Non-critical correctness issues or missing low-risk coverage",
    verdictRule: "FIX only when fix is achievable in ≤5 tool calls; otherwise APPROVE",
  },
  NIT: {
    label: "NIT",
    description: "Cosmetic, stylistic, or speculative improvements",
    verdictRule: "Never block; note in review comment and APPROVE",
  },
};

// Risk classes for PR classification (green lane eligibility).
export const PR_RISK = {
  DOCS: "docs",   // docs-only → green lane
  TEST: "test",   // test-only (or test+docs) → green lane
  CODE: "code",   // any source code → standard review
  DEP: "dep",     // dependency manifest changes → standard review
};

const DEP_RE = [
  /^package\.json$/,
  /^package-lock\.json$/,
  /^yarn\.lock$/,
  /^pnpm-lock\.yaml$/,
  /^\.npmrc$/,
  /^Gemfile(\.lock)?$/,
  /^requirements.*\.txt$/,
  /^pyproject\.toml$/,
  /^Cargo\.lock$/,
  /^go\.sum$/,
];

const TEST_RE = [
  /[/\\]test[/\\]/,
  /^test[/\\]/,
  /\.test\.[mc]?[jt]sx?$/,
  /\.spec\.[mc]?[jt]sx?$/,
  /__tests__[/\\]/,
];

const DOCS_RE = [
  /\.md$/,
  /\.mdx$/,
  /\.txt$/,
  /\.rst$/,
  /^docs[/\\]/,
  /^README/i,
  /^CHANGELOG/i,
  /^LICENSE/i,
  /^CONTRIBUTING/i,
  /^\.well-known[/\\]/,
];

/**
 * Classify the risk tier of a PR from its changed file list.
 * Returns one of PR_RISK values.
 *
 * Green-lane eligible: PR_RISK.DOCS or PR_RISK.TEST.
 * Standard review required: PR_RISK.CODE or PR_RISK.DEP.
 */
export function classifyPRRisk(files) {
  if (!files || files.length === 0) return PR_RISK.DOCS;

  let hasDep = false;
  let hasCode = false;
  let allDocsOrTest = true;
  let hasTest = false;
  let hasNonTest = false;

  for (const f of files) {
    const isDep = DEP_RE.some((r) => r.test(f));
    const isTest = TEST_RE.some((r) => r.test(f));
    const isDocs = DOCS_RE.some((r) => r.test(f));

    if (isDep) {
      hasDep = true;
      allDocsOrTest = false;
    } else if (isTest) {
      hasTest = true;
    } else if (isDocs) {
      hasNonTest = true;
    } else {
      hasCode = true;
      allDocsOrTest = false;
    }
  }

  if (hasCode) return PR_RISK.CODE;
  if (hasDep) return PR_RISK.DEP;
  if (!allDocsOrTest) return PR_RISK.CODE;
  // Only docs and/or tests remain.
  if (hasTest) return PR_RISK.TEST;
  return PR_RISK.DOCS;
}

/**
 * Returns true when a PR qualifies for the green lane (auto-approve when CI passes).
 * Docs-only and test-only PRs are low-risk by definition; no logic change is needed.
 */
export function isGreenLaneEligible(files) {
  const risk = classifyPRRisk(files);
  return risk === PR_RISK.DOCS || risk === PR_RISK.TEST;
}
