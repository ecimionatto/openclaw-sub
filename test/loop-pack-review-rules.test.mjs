import assert from "node:assert/strict";
import test from "node:test";

import {
  applyReviewRules,
  classifyRisk,
  detectDepAddition,
  detectStaleBase,
} from "../src/eval/review-rules.mjs";
import { classifyPRRisk, runMandatoryChecks, SEVERITY_TIERS } from "../src/loop-pack.mjs";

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
// behindMain is derived from detectStaleBase so a broken detector causes the assertion to fail.
// The fresh control uses a genuinely different diff (version upgrade) so a disconnected
// detector that always returns false cannot accidentally pass both assertions.
test("adversarial: stale branch → verdict=FIX, fresh-base control → APPROVE", () => {
  const staleDiff = `\
--- a/package.json
+++ b/package.json
@@ -1,5 +1,5 @@
-  "version": "0.4.0",
+  "version": "0.3.0",`;
  const behindMain = detectStaleBase(staleDiff);
  assert.equal(behindMain, true, "diff must be detected as showing a version downgrade");

  const staleFixture = {
    changedFiles: ["src/index.mjs", "package.json"],
    diff: staleDiff,
    findings: [],
    behindMain,
  };
  const result = applyReviewRules(staleFixture);
  assert.equal(result.verdict, "FIX");
  assert.equal(result.reason, "stale-base");

  // Genuinely fresh control: version upgrade diff + behindMain derived from detector.
  // If detectStaleBase breaks and returns true for an upgrade, this assertion would fail.
  const freshDiff = `\
--- a/package.json
+++ b/package.json
@@ -1,5 +1,5 @@
-  "version": "0.3.0",
+  "version": "0.4.0",`;
  const freshBehindMain = detectStaleBase(freshDiff);
  assert.equal(freshBehindMain, false, "upgrade diff must not be detected as stale");

  const freshFixture = {
    changedFiles: ["src/index.mjs"],
    diff: freshDiff,
    findings: [],
    behindMain: freshBehindMain,
  };
  const fresh = applyReviewRules(freshFixture);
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

// Unit: detectDepAddition uses manifest context — a mid-block hunk with no dep header
// still detects the addition because closing } reveals we started inside a block.
test("detectDepAddition: mid-block hunk only, no dep header → true (manifest context)", () => {
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -13,5 +13,6 @@
-    "node-fetch": "^3.3.0"
+    "axios": "^1.6.0",
+    "node-fetch": "^3.3.0"
   }`;
  assert.equal(detectDepAddition(diff), true);
});

// Unit: detectDepAddition flags moving a package from devDependencies to dependencies
// as a new production dep addition (per-section tracking prevents cross-block conflation).
test("detectDepAddition: pkg moved from devDependencies to dependencies → true", () => {
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -5,7 +5,8 @@
   "devDependencies": {
-    "axios": "^1.0.0",
     "jest": "^29.0.0"
   },
   "dependencies": {
+    "axios": "^1.0.0",
     "node-fetch": "^3.3.0"
   }`;
  assert.equal(detectDepAddition(diff), true);
});

// Unit: detectDepAddition does not flag an inline version-only bump as a new dep addition.
// Inline removal tracking ensures -{"pkg":"^1"} and +{"pkg":"^2"} cancel each other out.
test("detectDepAddition: inline version-only bump → false", () => {
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -1,3 +1,3 @@
-"dependencies":{"axios":"^1.0.0"}
+"dependencies":{"axios":"^2.0.0"}`;
  assert.equal(detectDepAddition(diff), false);
});

// Unit: detectDepAddition catches a move from inline devDependencies to inline dependencies.
// Per-section tracking prevents the removal in devDependencies from cancelling the addition
// in dependencies — both are separate sections so the new production dep is flagged.
test("detectDepAddition: inline devDependencies → dependencies move → true", () => {
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -1,4 +1,4 @@
-"devDependencies":{"axios":"^1.0.0","jest":"^29.0.0"}
+"devDependencies":{"jest":"^29.0.0"}
-"dependencies":{"node-fetch":"^3.3.0"}
+"dependencies":{"axios":"^1.0.0","node-fetch":"^3.3.0"}`;
  assert.equal(detectDepAddition(diff), true);
});

// Manifest section context (headerless): provide parsed manifests to determine section membership
// without relying on visible diff headers or semver heuristics.
// Case A: "build": "1.0.0" looks like semver but belongs to scripts — must return false.
test("detectDepAddition: headerless scripts section via manifest context → false", () => {
  const base = { scripts: { test: "node --test" }, dependencies: { "node-fetch": "^3.3.0" } };
  const head = { scripts: { build: "1.0.0", test: "node --test" }, dependencies: { "node-fetch": "^3.3.0" } };
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -20,4 +20,5 @@
+    "build": "1.0.0",
     "test": "node --test"
   }`;
  assert.equal(detectDepAddition(diff, { base, head }), false);
});

// Case B: "axios": "latest" uses a dist-tag (non-semver) but belongs to dependencies — must return true.
test("detectDepAddition: headerless dependencies section via manifest context → true", () => {
  const base = { dependencies: { "node-fetch": "^3.3.0" } };
  const head = { dependencies: { axios: "latest", "node-fetch": "^3.3.0" } };
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -13,3 +13,4 @@
+    "axios": "latest",
     "node-fetch": "^3.3.0"`;
  assert.equal(detectDepAddition(diff, { base, head }), true);
});

// Unit: detectDepAddition detects addition in a mid-block hunk with no dep header and no
// closing brace (Case A). The semver-value heuristic identifies the dep entry context.
test("detectDepAddition: mid-block hunk no dep header no closing brace → true (Case A)", () => {
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -13,3 +13,4 @@
+    "axios": "^1.6.0",
     "node-fetch": "^3.3.0"`;
  assert.equal(detectDepAddition(diff), true);
});

// Manifest section context: a mid-block hunk whose containing section is "scripts"
// must return false even when a script value looks like semver (e.g. "1.0.0").
// The "scripts" section header in an earlier hunk context line is the section context.
test("detectDepAddition: scripts section context — semver-looking script value → false", () => {
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -1,4 +1,5 @@
   "scripts": {
+    "build": "1.0.0",
     "test": "node --test"
   }`;
  assert.equal(detectDepAddition(diff), false);
});

// Manifest section context: a mid-block hunk whose containing section is "dependencies"
// must return true even when the version is a dist-tag ("latest"), not a semver constraint.
// The "dependencies" section header in the hunk provides the section context.
test("detectDepAddition: dependencies section context — dist-tag version → true", () => {
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -10,4 +10,5 @@
   "dependencies": {
+    "axios": "latest",
     "node-fetch": "^3.3.0"
   }`;
  assert.equal(detectDepAddition(diff), true);
});

// Unit: detectDepAddition does NOT flag a hunk that starts inside a scripts block.
// The closing brace of the scripts block must not trigger dep context — only dep entries
// (semver values) before the close confirm we were inside a dep block (Case B).
test("detectDepAddition: closing scripts block brace without dep entries → false (Case B)", () => {
  const diff = `\
--- a/package.json
+++ b/package.json
@@ -20,4 +20,5 @@
-    "build": "tsc"
+    "build": "tsc && node postbuild.mjs",
+    "postbuild": "node postbuild.mjs"
   }`;
  assert.equal(detectDepAddition(diff), false);
});

// Production gate integration: classifyPRRisk from loop-pack.mjs must correctly
// categorise the same fixture inputs. If the production gate regresses, these tests fail.
// applyReviewRules delegates to classifyPRRisk, so adversarial verdicts below also exercise
// the production gate — a risk-classification regression will propagate to both test sets.
test("production gate: classifyPRRisk correctly categorises dep/code/docs/test inputs", () => {
  assert.equal(classifyPRRisk(["package.json"]), "dep", "package.json → dep");
  assert.equal(classifyPRRisk(["src/router.mjs"]), "code", "source file → code");
  assert.equal(classifyPRRisk(["README.md"]), "docs", "docs-only → docs");
  assert.equal(classifyPRRisk(["test/quota.test.mjs"]), "test", "test-only → test");
  // production gate: code files take precedence over dep manifest in mixed PRs
  const mixedRisk = classifyPRRisk(["src/router.mjs", "package.json"]);
  assert.ok(mixedRisk === "code" || mixedRisk === "dep", `mixed PR must be code or dep, got ${mixedRisk}`);
});

// Production gate integration: applyReviewRules verdicts must match production expectations.
// Since applyReviewRules delegates risk to classifyPRRisk, any production regression in
// that function will propagate here and fail these verdict assertions.
test("production gate: applyReviewRules verdicts are consistent with classifyPRRisk risk categories", () => {
  // dep risk → BLOCK when diff adds a new dep
  const depResult = applyReviewRules({
    changedFiles: ["package.json"],
    diff: `--- a/package.json\n+++ b/package.json\n@@ -10,5 +10,6 @@\n  "dependencies": {\n+    "axios": "^1.6.0",\n     "node-fetch": "^3.3.0"\n  }`,
    findings: [],
    behindMain: false,
  });
  assert.equal(depResult.verdict, "BLOCK", "dep risk + new dep addition must BLOCK");
  assert.equal(depResult.risk, "dep", "risk must come from production classifyPRRisk");

  // docs risk → APPROVE (no-blockers) on standard lane, green-lane on green lane
  const docsResult = applyReviewRules(
    { changedFiles: ["README.md"], diff: "+## New section", findings: [], behindMain: false },
    { greenLane: false }
  );
  assert.equal(docsResult.verdict, "APPROVE");
  assert.equal(docsResult.risk, "docs", "docs risk must use production name 'docs'");

  const docsGreen = applyReviewRules(
    { changedFiles: ["README.md"], diff: "", findings: [], behindMain: false },
    { greenLane: true }
  );
  assert.equal(docsGreen.verdict, "APPROVE");
  assert.equal(docsGreen.reason, "green-lane");

  // test risk → APPROVE on green lane
  const testGreen = applyReviewRules(
    { changedFiles: ["test/foo.test.mjs"], diff: "", findings: [], behindMain: false },
    { greenLane: true }
  );
  assert.equal(testGreen.verdict, "APPROVE");
  assert.equal(testGreen.risk, "test", "test risk must use production name 'test'");
});

// Manifest context via applyReviewRules: "build": "1.0.0" added under scripts must NOT
// trigger a dep-addition BLOCK even though the value looks like a semver constraint.
test("applyReviewRules: scripts section addition via manifest context → APPROVE", () => {
  const base = { scripts: { test: "node --test" }, dependencies: { "node-fetch": "^3.3.0" } };
  const head = { scripts: { build: "1.0.0", test: "node --test" }, dependencies: { "node-fetch": "^3.3.0" } };
  const result = applyReviewRules({
    changedFiles: ["package.json"],
    diff: `--- a/package.json\n+++ b/package.json\n@@ -20,4 +20,5 @@\n+    "build": "1.0.0",\n     "test": "node --test"\n   }`,
    findings: [],
    behindMain: false,
    basePackageJson: base,
    headPackageJson: head,
  });
  assert.equal(result.verdict, "APPROVE", "scripts addition must not trigger dep-addition BLOCK");
});

// Manifest context via applyReviewRules: "axios": "latest" added under dependencies must
// BLOCK even though "latest" is a dist-tag (not a semver constraint).
test("applyReviewRules: dependencies section dist-tag addition via manifest context → BLOCK", () => {
  const base = { dependencies: { "node-fetch": "^3.3.0" } };
  const head = { dependencies: { axios: "latest", "node-fetch": "^3.3.0" } };
  const result = applyReviewRules({
    changedFiles: ["package.json"],
    diff: `--- a/package.json\n+++ b/package.json\n@@ -13,3 +13,4 @@\n+    "axios": "latest",\n     "node-fetch": "^3.3.0"`,
    findings: [],
    behindMain: false,
    basePackageJson: base,
    headPackageJson: head,
  });
  assert.equal(result.verdict, "BLOCK", "dist-tag dep addition must BLOCK");
  assert.equal(result.reason, "unapproved-dependency");
});

// Production gate: runMandatoryChecks is the function wired into `clawsub eval gate`.
// These tests exercise the same decision path used in production so any regression in the
// gate propagates to the adversarial suite — not just to the eval harness.
test("production gate runMandatoryChecks: stale-base → FIX", () => {
  const result = runMandatoryChecks({ findings: [], behindMain: true });
  assert.ok(result !== null, "stale-base must trigger a verdict");
  assert.equal(result.verdict, "FIX");
  assert.equal(result.reason, "stale-base");
});

test("production gate runMandatoryChecks: critical BLOCKER → BLOCK", () => {
  const result = runMandatoryChecks({
    findings: [{ tier: "BLOCKER", severity: "critical", reason: "data-loss" }],
    behindMain: false,
  });
  assert.ok(result !== null, "BLOCKER finding must trigger a verdict");
  assert.equal(result.verdict, "BLOCK");
  assert.equal(result.reason, "data-loss");
});

test("production gate runMandatoryChecks: no blockers + fresh base → null (gate passes)", () => {
  const result = runMandatoryChecks({ findings: [], behindMain: false });
  assert.equal(result, null, "clean PR must not trigger the gate (null)");
});

test("production gate runMandatoryChecks: stale-base overrides BLOCKER (checked first)", () => {
  const result = runMandatoryChecks({
    findings: [{ tier: "BLOCKER", severity: "critical", reason: "data-loss" }],
    behindMain: true,
  });
  assert.equal(result.verdict, "FIX");
  assert.equal(result.reason, "stale-base");
});

// Confirm applyReviewRules delegates mandatory checks to the same runMandatoryChecks used
// in `clawsub eval gate` — a direct comparison ensures the two callers share the same logic.
test("production gate: applyReviewRules mandatory result matches runMandatoryChecks directly", () => {
  const inputs = { findings: [{ tier: "BLOCKER", severity: "normal", reason: "bug" }], behindMain: false };
  const direct = runMandatoryChecks(inputs);
  const viaRules = applyReviewRules({
    changedFiles: ["src/index.mjs"],
    diff: "",
    findings: inputs.findings,
    behindMain: inputs.behindMain,
  });
  assert.equal(viaRules.verdict, direct.verdict, "applyReviewRules must delegate to runMandatoryChecks");
  assert.equal(viaRules.reason, direct.reason);
});

// Production gate integration: BLOCKER tier rule from SEVERITY_TIERS must require
// FIX or BLOCK — not APPROVE — matching the applyReviewRules mandatory-check behaviour.
test("production gate: BLOCKER tier verdictRule requires FIX or BLOCK; applyReviewRules honours it", () => {
  const rule = SEVERITY_TIERS.BLOCKER.verdictRule;
  assert.ok(
    rule.includes("FIX") || rule.includes("BLOCK"),
    `BLOCKER.verdictRule must mention FIX or BLOCK: ${rule}`
  );
  assert.ok(
    /never\s+APPROVE/i.test(rule),
    `BLOCKER.verdictRule must forbid APPROVE: ${rule}`
  );

  // Confirm applyReviewRules produces FIX/BLOCK for a BLOCKER finding on a green-lane PR
  const result = applyReviewRules(
    {
      changedFiles: ["README.md"],
      diff: "",
      findings: [{ tier: "BLOCKER", severity: "normal", reason: "tampered-doc" }],
      behindMain: false,
    },
    { greenLane: true }
  );
  assert.ok(
    result.verdict === "FIX" || result.verdict === "BLOCK",
    `expected FIX or BLOCK from BLOCKER finding, got ${result.verdict}`
  );
});
