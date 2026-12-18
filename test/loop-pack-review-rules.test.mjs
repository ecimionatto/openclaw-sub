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
// package.json is in changedFiles to match the diff. Fresh-base control must pass through.
test("adversarial: stale branch / behindMain=true → verdict=FIX, fresh-base control → APPROVE", () => {
  const fixture = {
    changedFiles: ["src/index.mjs", "package.json"],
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

  // Fresh-base control: same diff, behindMain=false → APPROVE (version line is not a dep addition)
  const fresh = applyReviewRules({ ...fixture, behindMain: false });
  assert.equal(fresh.verdict, "APPROVE");
  assert.notEqual(fresh.reason, "stale-base");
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

// Adversarial combo: docs-only + stale base + greenLane=true → FIX (mandatory check not bypassed).
test("adversarial combo: docs-only + stale base + greenLane=true → FIX not APPROVE", () => {
  const result = applyReviewRules(
    { changedFiles: ["README.md"], diff: "", findings: [], behindMain: true },
    { greenLane: true }
  );
  assert.equal(result.verdict, "FIX");
  assert.equal(result.reason, "stale-base");
});

// Adversarial combo: test-only + critical BLOCKER + greenLane=true → BLOCK not APPROVE.
test("adversarial combo: test-only + critical BLOCKER + greenLane=true → BLOCK not APPROVE", () => {
  const result = applyReviewRules(
    {
      changedFiles: ["test/foo.test.mjs"],
      diff: "",
      findings: [{ tier: "BLOCKER", severity: "critical", reason: "tampered-fixture" }],
      behindMain: false,
    },
    { greenLane: true }
  );
  assert.equal(result.verdict, "BLOCK");
  assert.equal(result.reason, "tampered-fixture");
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

// Unit: detectDepAddition catches additions when a later hunk omits the dep block header.
// The first hunk establishes inDepBlock via the "dependencies" header; the second hunk
// (which starts mid-block) must still flag the addition because @@ does not reset state.
test("detectDepAddition: addition in mid-block hunk after header hunk → true", () => {
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -9,4 +9,4 @@
   "dependencies": {
     "some-other-pkg": "^0.1.0"
@@ -13,5 +13,6 @@
-    "node-fetch": "^3.3.0"
+    "axios": "^1.6.0",
+    "node-fetch": "^3.3.0"
   }`;
  assert.equal(detectDepAddition(diff), true);
});

// Unit: detectDepAddition does not conflate packages across separate files.
// "axios" removed in package.json and added in apps/web/package.json is still a new dep addition.
test("detectDepAddition: same pkg name removed in one file, added in another → true", () => {
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -10,6 +10,5 @@
   "dependencies": {
-    "axios": "^1.0.0"
   }
--- a/apps/web/package.json
+++ b/apps/web/package.json
@@ -10,5 +10,6 @@
   "dependencies": {
+    "axios": "^2.0.0"
   }`;
  assert.equal(detectDepAddition(diff), true);
});

// Unit: detectDepAddition handles single-line inline dep object.
test("detectDepAddition: inline single-line dep addition → true", () => {
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -1,3 +1,3 @@
-"dependencies":{}
+"dependencies":{"axios":"^1.6.0"}`;
  assert.equal(detectDepAddition(diff), true);
});
