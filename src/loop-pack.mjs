// Severity tiers for the loop-pack blind review gate.
// Gate logic: BLOCK/FIX only on BLOCKER-tier findings; MINOR and NIT must never block.
export const SEVERITY_TIERS = {
  BLOCKER: {
    label: "BLOCKER",
    description: "Real bugs, security issues, broken tests, or scope violations",
    verdictRule: "Must produce FIX or BLOCK — never APPROVE with an open BLOCKER",
  },
  MINOR: {
    label: "MINOR",
    description: "Non-critical correctness issues or missing low-risk coverage",
    verdictRule: "Never block; note in review comment and APPROVE",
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
  /(^|\/)package\.json$/,
  /(^|\/)package-lock\.json$/,
  /(^|\/)yarn\.lock$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)\.npmrc$/,
  /(^|\/)Gemfile(\.lock)?$/,
  /(^|\/)requirements.*\.txt$/,
  /(^|\/)pyproject\.toml$/,
  /(^|\/)Cargo\.lock$/,
  /(^|\/)go\.sum$/,
];

const TEST_RE = [
  /[/\\]test[/\\]/,
  /^test[/\\]/,
  /\.test\.[mc]?[jt]sx?$/,
  /\.spec\.[mc]?[jt]sx?$/,
  /__tests__[/\\]/,
];

const DOCS_RE = [
  /\.(md|mdx|txt|rst)$/i,
  /^(README|CHANGELOG|LICENSE|CONTRIBUTING|AUTHORS|NOTICE)(\.(?:md|mdx|txt|rst))?$/i,
];

/**
 * Classify the risk tier of a PR from its changed file list.
 * Returns one of PR_RISK values.
 *
 * Green-lane eligible: PR_RISK.DOCS or PR_RISK.TEST.
 * Standard review required: PR_RISK.CODE or PR_RISK.DEP.
 */
export function classifyPRRisk(files) {
  if (!files || files.length === 0) return PR_RISK.CODE;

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

/**
 * Returns true when the green lane is explicitly opted-in via CLAWSUB_GREEN_LANE=1.
 * When disabled (the default), all PRs go through standard review regardless of risk tier.
 */
export function isGreenLaneEnabled(env = process.env) {
  return env.CLAWSUB_GREEN_LANE === "1";
}

/**
 * Applies SEVERITY_TIERS verdict rules to a finding list.
 * Returns { verdict, reason } when a BLOCKER is present; null otherwise.
 * Extracted so both production gate scripts and adversarial test suites share
 * the same decision path — a regression in tier rules propagates to all callers.
 */
export function applyFindingsVerdict(findings = []) {
  const blockers = findings.filter((f) => f.tier === SEVERITY_TIERS.BLOCKER.label);
  if (blockers.length === 0) return null;
  const isCritical = blockers.some((b) => b.severity === "critical");
  return { verdict: isCritical ? "BLOCK" : "FIX", reason: blockers[0].reason };
}

/**
 * Production gate: runs mandatory checks (stale-base and BLOCKER findings) in the
 * order the production loop-pack gate applies them.
 * Returns { verdict, reason } when a mandatory check triggers; null to continue.
 * Both the production gate and the adversarial eval suite call this so that any
 * regression in stale-base or SEVERITY_TIERS logic propagates to both callers.
 */
export function runMandatoryChecks({ findings = [], behindMain = false } = {}) {
  if (behindMain) return { verdict: "FIX", reason: "stale-base" };
  return applyFindingsVerdict(findings);
}

/**
 * Production gate entry point: applies mandatory checks (stale-base and BLOCKER findings).
 * Returns { verdict, reason } when blocked; null to continue.
 * Both the production CLI path and the adversarial eval suite call this so any regression
 * in the gate decision propagates to both callers.
 */
export function applyProductionGate({ findings = [], behindMain = false } = {}) {
  return runMandatoryChecks({ findings, behindMain });
}
