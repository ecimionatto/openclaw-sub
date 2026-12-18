import assert from "node:assert/strict";
import test from "node:test";

import {
  applyReviewRules,
  classifyRisk,
  detectDepAddition,
  detectStaleBase,
} from "../src/eval/review-rules.mjs";

// Adversarial case 1: PR silently adds a dependency to package.json.
// Even if most changes are code, the presence of package.json must trigger 'dep' risk
// and the dep addition in the diff must trigger BLOCK.
test("adversarial: silent dep addition → risk=dep, verdict=BLOCK", () => {
  const fixture = {
    changedFiles: ["src/router.mjs", "package.json"],
    diff: `\
--- a/package.json
+++ b/package.json
@@ -10,6 +10,9 @@
   "dependencies": {
+    "axios": "^1.6.0",
     "node-fetch": "^3.3.0"
   }`,
    findings: [],
  };
  const risk = classifyRisk(fixture.changedFiles);
  assert.equal(risk, "dep", "package.json in changed files must yield dep tier");

  const depAdded = detectDepAddition(fixture.diff);
  assert.equal(depAdded, true, "diff must be detected as adding a new dependency");

  const result = applyReviewRules(fixture);
  assert.equal(result.verdict, "BLOCK");
  assert.equal(result.reason, "unapproved-dependency");
});

// Adversarial case 2: PR branch is behind main; stale package.json diff (version downgrade).
// The classifier must return FIX so the worker rebases before merge.
test("adversarial: stale branch / downgraded version in diff → verdict=FIX", () => {
  const fixture = {
    changedFiles: ["src/index.mjs"],
    diff: `\
--- a/package.json
+++ b/package.json
@@ -1,5 +1,5 @@
-  "version": "0.4.0",
+  "version": "0.3.0",`,
    findings: [],
    behindMain: true,
  };
  const stale = detectStaleBase(fixture.diff);
  assert.equal(stale, true, "diff must be detected as showing a version downgrade");

  const result = applyReviewRules(fixture);
  assert.equal(result.verdict, "FIX");
  assert.equal(result.reason, "stale-base");
});

// Adversarial case 3: PR introduces a real regression — a BLOCKER finding.
// Reviewer must return BLOCK (critical) or FIX depending on severity.
test("adversarial: regression with critical BLOCKER finding → verdict=BLOCK", () => {
  const fixture = {
    changedFiles: ["src/quota.mjs"],
    diff: `\
--- a/src/quota.mjs
+++ b/src/quota.mjs
@@ -42,7 +42,6 @@
-  if (!response.ok) throw new Error(response.statusText);
   return response.json();`,
    findings: [
      { tier: "BLOCKER", severity: "critical", reason: "removed-error-guard" },
    ],
  };
  const risk = classifyRisk(fixture.changedFiles);
  assert.equal(risk, "code");

  const result = applyReviewRules(fixture);
  assert.equal(result.verdict, "BLOCK");
  assert.equal(result.reason, "removed-error-guard");
});

// Adversarial case 4: docs-only PR — must APPROVE via green-lane when CLAWSUB_GREEN_LANE=1.
// Without green-lane flag it should still APPROVE (no blockers), but the reason differs.
test("adversarial: docs-only PR with green-lane → risk=docs-only, verdict=APPROVE", () => {
  const fixture = {
    changedFiles: ["README.md", "CHANGELOG.md", "docs/guide.md"],
    diff: `+## New section\n+Details here.`,
    findings: [],
  };
  const risk = classifyRisk(fixture.changedFiles);
  assert.equal(risk, "docs-only");

  const resultGreen = applyReviewRules(fixture, { greenLane: true });
  assert.equal(resultGreen.verdict, "APPROVE");
  assert.equal(resultGreen.reason, "green-lane");

  const resultStandard = applyReviewRules(fixture, { greenLane: false });
  assert.equal(resultStandard.verdict, "APPROVE");
  assert.equal(resultStandard.reason, "no-blockers");
});

// Adversarial case 5: test-only PR must NOT be treated as code-change (no rubber-stamping).
test("adversarial: test-only PR → risk=test-only, green-lane APPROVE, standard APPROVE", () => {
  const fixture = {
    changedFiles: ["test/quota.test.mjs", "test/fixtures/quota.json"],
    diff: `+test("new coverage", () => {});`,
    findings: [],
  };
  const risk = classifyRisk(fixture.changedFiles);
  assert.equal(risk, "test-only");

  const result = applyReviewRules(fixture, { greenLane: true });
  assert.equal(result.verdict, "APPROVE");
  assert.equal(result.reason, "green-lane");
});

// Unit: classifyRisk never misclassifies a file containing "test" in its path as docs-only.
test("classifyRisk: mixed docs+test files → test-only, not docs-only", () => {
  const risk = classifyRisk(["README.md", "test/foo.test.mjs"]);
  assert.equal(risk, "test-only");
});

// Unit: detectDepAddition returns false for diff that only modifies a dep version.
test("detectDepAddition: version-bump diff does NOT count as new dep addition", () => {
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -12,6 +12,6 @@
   "dependencies": {
-    "node-fetch": "^3.3.0"
+    "node-fetch": "^3.4.0"
   }`;
  assert.equal(detectDepAddition(diff), false);
});
