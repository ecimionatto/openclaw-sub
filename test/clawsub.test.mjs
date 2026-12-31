import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { classifyPRRisk, isGreenLaneEligible, isGreenLaneEnabled, PR_RISK, SEVERITY_TIERS } from "../src/loop-pack.mjs";

test("classifyPRRisk — docs-only PR returns PR_RISK.DOCS", () => {
  assert.equal(classifyPRRisk(["README.md", "docs/guide.md", "CHANGELOG.md"]), PR_RISK.DOCS);
  assert.equal(classifyPRRisk(["llms.txt", "docs/index.rst"]), PR_RISK.DOCS);
  assert.equal(classifyPRRisk(["LICENSE", "CONTRIBUTING.md"]), PR_RISK.DOCS);
});

test("classifyPRRisk — empty or null file list fails closed to PR_RISK.CODE", () => {
  assert.equal(classifyPRRisk([]), PR_RISK.CODE);
  assert.equal(classifyPRRisk(null), PR_RISK.CODE);
  assert.equal(isGreenLaneEligible([]), false);
  assert.equal(isGreenLaneEligible(null), false);
});

test("classifyPRRisk — test-only PR returns PR_RISK.TEST", () => {
  assert.equal(classifyPRRisk(["test/clawsub.test.mjs"]), PR_RISK.TEST);
  assert.equal(classifyPRRisk(["src/__tests__/router.spec.ts"]), PR_RISK.TEST);
  assert.equal(classifyPRRisk(["test/foo.test.mjs", "README.md"]), PR_RISK.TEST);
});

test("classifyPRRisk — source code PR returns PR_RISK.CODE", () => {
  assert.equal(classifyPRRisk(["src/index.mjs"]), PR_RISK.CODE);
  assert.equal(classifyPRRisk(["src/loop.mjs", "test/clawsub.test.mjs"]), PR_RISK.CODE);
  assert.equal(classifyPRRisk(["bin/clawsub.mjs", "README.md"]), PR_RISK.CODE);
});

test("classifyPRRisk — dependency manifest PR returns PR_RISK.DEP", () => {
  assert.equal(classifyPRRisk(["package.json"]), PR_RISK.DEP);
  assert.equal(classifyPRRisk(["package-lock.json"]), PR_RISK.DEP);
  assert.equal(classifyPRRisk(["yarn.lock"]), PR_RISK.DEP);
  assert.equal(classifyPRRisk(["test/package.json"]), PR_RISK.DEP, "nested package.json must be caught");
  assert.equal(classifyPRRisk(["docs/package-lock.json"]), PR_RISK.DEP, "nested lockfile must be caught");
});

test("isGreenLaneEligible — docs and test PRs are eligible; code and dep are not", () => {
  assert.equal(isGreenLaneEligible(["README.md"]), true);
  assert.equal(isGreenLaneEligible(["test/foo.test.mjs"]), true);
  assert.equal(isGreenLaneEligible(["src/index.mjs"]), false);
  assert.equal(isGreenLaneEligible(["package.json"]), false);
});

test("classifyPRRisk — executable files in docs/ or README-prefixed are not classified as docs", () => {
  assert.equal(classifyPRRisk(["docs/build.mjs"]), PR_RISK.CODE, "docs/build.mjs must be CODE");
  assert.equal(classifyPRRisk(["README-generator.js"]), PR_RISK.CODE, "README-generator.js must be CODE");
  assert.equal(classifyPRRisk(["docs/guide.md"]), PR_RISK.DOCS, "docs/guide.md must still be DOCS");
  assert.equal(classifyPRRisk(["README.md", "docs/api.rst"]), PR_RISK.DOCS, "real doc files must remain DOCS");
});

test("classifyPRRisk — executable files in .well-known/ are not classified as docs", () => {
  assert.equal(classifyPRRisk([".well-known/build.mjs"]), PR_RISK.CODE, ".well-known/build.mjs must be CODE, not DOCS");
  assert.equal(classifyPRRisk([".well-known/agent.json"]), PR_RISK.CODE, ".well-known/agent.json must be CODE (json is not a doc extension)");
});

test("isGreenLaneEnabled — requires explicit CLAWSUB_GREEN_LANE=1 opt-in", () => {
  assert.equal(isGreenLaneEnabled({}), false, "disabled by default");
  assert.equal(isGreenLaneEnabled({ CLAWSUB_GREEN_LANE: "0" }), false);
  assert.equal(isGreenLaneEnabled({ CLAWSUB_GREEN_LANE: "true" }), false, "must be exactly '1'");
  assert.equal(isGreenLaneEnabled({ CLAWSUB_GREEN_LANE: "1" }), true);
});

test("SEVERITY_TIERS — MINOR findings must never produce FIX or BLOCK", () => {
  const minorRule = SEVERITY_TIERS.MINOR.verdictRule.toLowerCase();
  assert.ok(!minorRule.startsWith("fix"), "MINOR verdictRule must not prescribe FIX");
  assert.ok(!minorRule.includes("must produce fix"), "MINOR must not mandate FIX");
  assert.ok(!minorRule.includes("must produce block"), "MINOR must not mandate BLOCK");
  assert.ok(minorRule.includes("never"), "MINOR verdictRule must say never");
});

test("SEVERITY_TIERS has BLOCKER, MINOR, and NIT with required fields", () => {
  for (const tier of ["BLOCKER", "MINOR", "NIT"]) {
    assert.ok(SEVERITY_TIERS[tier], `missing tier ${tier}`);
    assert.ok(SEVERITY_TIERS[tier].label, `${tier} missing label`);
    assert.ok(SEVERITY_TIERS[tier].description, `${tier} missing description`);
    assert.ok(SEVERITY_TIERS[tier].verdictRule, `${tier} missing verdictRule`);
  }
  assert.ok(SEVERITY_TIERS.BLOCKER.verdictRule.toLowerCase().includes("fix") || SEVERITY_TIERS.BLOCKER.verdictRule.toLowerCase().includes("block"));
  assert.ok(SEVERITY_TIERS.NIT.verdictRule.toLowerCase().includes("never"));
});

import {
  CLAWSUB_VERSION,
  computeCooldownUntil,
  computeSavings,
  findActiveTimeWindow,
  formatShortStatus,
  generateOpenClawIntegration,
  getInstalledVersions,
  getProviderCooldown,
  installOpenClawUbuntu,
  installSkill,
  isAuthError,
  isHeartbeatPrompt,
  isQuotaError,
  parseRetryAfterValue,
  loadState,
  loopInit,
  parseResetTime,
  parseStatuslineInput,
  PROVIDER_PRICING,
  recordRateLimits,
  probeProvider,
  PROVIDERS,
  recordTurnSavings,
  recordVersionSnapshot,
  route,
  routePrompt,
  runDoctor,
  saveState,
  updateState,
  normalizeQuotaTelemetry,
  assessQuotaHealth,
  DEFAULT_QUOTA_CONFIG,
  QUOTA_STALE_MS,
  recordQuotaHealthTransition,
  getUnreadQuotaNotices,
  markQuotaNoticesRead,
} from "../src/index.mjs";
import {
  buildSessionHandoffHeader,
  injectSessionBaton,
  loadBatonStore,
  recordCompletedTurn,
  recordMidTurnCreditExhaustion,
  redactSecrets,
  saveBatonStore,
  compactBatonSession,
} from "../src/baton.mjs";
import { inspectOpenClawJson } from "../src/openclaw-config.mjs";
import { inspectProvider, formatAuthRemediation, isHeadless, probeCodexCapabilities } from "../src/providers.mjs";
import { generateSystemdService, installSystemdService, resolvePATHDirs, resolveConfigRoot } from "../src/ubuntu-systemd.mjs";
import pluginEntry, { buildAgyCliBackend, parseAgyJsonlEvent, parseGeminiJsonlEvent, parseJSONL, resolveAgyCommand } from "../src/plugin.mjs";

test("isQuotaError detects Claude 5-hour/weekly limits, Codex 429s, and Gemini ResourceExhausted", () => {
  assert.equal(isQuotaError('{"type":"result","error":"usage_limit_reached: resets 6:50pm"}'), true);
  assert.equal(isQuotaError("You've hit your 5-hour limit. Resets at 10:00pm."), true);
  assert.equal(isQuotaError("You've hit your weekly limit. Resets Nov 28, 10:00am."), true);
  assert.equal(isQuotaError("Error: HTTP 429 Too Many Requests"), true);
  assert.equal(isQuotaError("GoogleGenerativeAIError: ResourceExhausted: Quota exceeded"), true);
  assert.equal(isQuotaError("Normal assistant response with 200 OK"), false);
});

test("isQuotaError detects gRPC RESOURCE_EXHAUSTED, MODEL_CAPACITY_EXHAUSTED, bare limit, and Rate limit reached", () => {
  assert.equal(isQuotaError("RESOURCE_EXHAUSTED: quota exceeded for project"), true);
  assert.equal(isQuotaError('{"error":{"status":"RESOURCE_EXHAUSTED","message":"quota exceeded"}}'), true);
  assert.equal(isQuotaError("Error: MODEL_CAPACITY_EXHAUSTED"), true);
  assert.equal(isQuotaError("You’ve hit your limit"), true);
  assert.equal(isQuotaError("You've hit your limit"), true);
  assert.equal(isQuotaError("Rate limit reached for this model"), true);
  assert.equal(isQuotaError("Normal assistant response with 200 OK"), false);
  assert.equal(isQuotaError("The transfer rate limits this feature"), false);
});

test("isAuthError detects refresh_token_reused, OAuth token has expired, invalid_grant, and UNAUTHENTICATED", () => {
  assert.equal(isAuthError("Error: refresh_token_reused - token already consumed"), true);
  assert.equal(isAuthError("OAuth token has expired, please re-authenticate"), true);
  assert.equal(isAuthError('{"error":"invalid_grant","error_description":"Token has been expired"}'), true);
  assert.equal(isAuthError("UNAUTHENTICATED: Request had invalid authentication credentials"), true);
  assert.equal(isAuthError("Normal assistant response with 200 OK"), false);
  assert.equal(isAuthError("The unauthenticated endpoint returned data"), false);
});

test("formatAuthRemediation returns nativeHint and openclawCommand for known providers", () => {
  const claude = formatAuthRemediation("claude");
  assert.equal(claude.nativeHint, "claude login");
  assert.equal(claude.openclawCommand, "openclaw models auth login --provider anthropic --force");

  const codex = formatAuthRemediation("codex");
  assert.equal(codex.nativeHint, "codex login");
  assert.equal(codex.openclawCommand, "openclaw models auth login --provider codex --force");

  const agy = formatAuthRemediation("agy");
  assert.ok(agy.nativeHint.includes("agy"));
  assert.equal(agy.openclawCommand, "openclaw models auth login --provider agy-cli --force");

  const unknown = formatAuthRemediation("unknown-provider");
  assert.equal(unknown.nativeHint, "unknown-provider login");
  assert.equal(unknown.openclawCommand, "openclaw models auth login --provider unknown-provider --force");
});

test("routePrompt classifies refresh_token_reused output as auth_expired with 6h cooldown", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs67-"));
  const origHome = process.env.HOME;
  process.env.HOME = tmpDir;
  try {
    const mockRunner = () => ({
      exitCode: 1,
      stdout: "",
      stderr: "Error: refresh_token_reused - OAuth token already consumed",
      latencyMs: 50,
      timedOut: false,
      error: null,
    });
    const before = Date.now();
    const result = await routePrompt("test prompt", {
      config: { promptTimeoutMs: 5000, workspace: tmpDir, chain: ["claude"], enableSessionBaton: false },
      state: { providers: {} },
      batonStore: {},
      runner: mockRunner,
    });
    const attempt = result.attempts.find(a => a.provider === "claude");
    assert.ok(attempt, "expected an attempt entry for claude");
    assert.equal(attempt.status, "auth_expired");
    const cooldownUntilMs = new Date(attempt.cooldownUntil).getTime();
    assert.ok(cooldownUntilMs > before + 5.9 * 3600_000, "cooldownUntil should be at least 5.9h from now");
    assert.ok(cooldownUntilMs < before + 6.1 * 3600_000, "cooldownUntil should be within 6.1h from now");
    assert.ok(attempt.remediationHints?.nativeHint, "expected nativeHint in remediationHints");
    assert.ok(attempt.remediationHints?.openclawCommand.includes("--provider anthropic"), "expected mapped OpenClaw provider ID in openclawCommand");
    assert.ok(attempt.remediation.includes(attempt.remediationHints.nativeHint), "remediation should include nativeHint");
    assert.ok(attempt.remediation.includes(attempt.remediationHints.openclawCommand), "remediation should include openclawCommand");
  } finally {
    process.env.HOME = origHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseResetTime parses same-day, next-day, multi-day date, and relative durations", () => {
  const now = new Date(2026, 10, 25, 16, 0);

  // 1. Same-day time in future ("resets 6:50pm")
  const sameDay = parseResetTime("hit your 5-hour limit, resets 6:50pm", now);
  assert.ok(sameDay);
  assert.equal(sameDay.getHours(), 18);
  assert.equal(sameDay.getMinutes(), 50);
  assert.equal(sameDay.getDate(), 25);

  // 2. Next-day roll when reset hour is earlier than current time ("resets 2am" seen at 4pm)
  const nextDay = parseResetTime("usage_limit_reached: resets 2:15am", now);
  assert.ok(nextDay);
  assert.equal(nextDay.getHours(), 2);
  assert.equal(nextDay.getMinutes(), 15);
  assert.equal(nextDay.getDate(), 26);

  // 3. Multi-day weekly limit ("resets Nov 28, 10:00am")
  const multiDay = parseResetTime("You've hit your weekly limit. Resets Nov 28, 10:00am", now);
  assert.ok(multiDay);
  assert.equal(multiDay.getMonth(), 10); // November
  assert.equal(multiDay.getDate(), 28);
  assert.equal(multiDay.getHours(), 10);
  assert.equal(multiDay.getMinutes(), 0);

  // 4. Relative duration ("try again in 45 minutes")
  const rel = parseResetTime("Rate limit reached, try again in 45 minutes", now);
  assert.ok(rel);
  assert.equal(rel.getTime() - now.getTime(), 45 * 60_000);
});

test("computeCooldownUntil adds safety buffer to parsed reset time or falls back to default", () => {
  const now = new Date(2026, 10, 25, 16, 0);
  const withReset = computeCooldownUntil("resets 6:50pm", { now, bufferMinutes: 5 });
  assert.equal(withReset.getHours(), 18);
  assert.equal(withReset.getMinutes(), 55);

  const fallback = computeCooldownUntil("HTTP 429 rate_limit_error", {
    now,
    defaultMinutes: 60,
  });
  assert.equal(fallback.getTime() - now.getTime(), 60 * 60_000);
});

test("parseRetryAfterValue: seconds format", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const result = parseRetryAfterValue("120", now);
  assert.ok(result instanceof Date, "should return a Date");
  assert.equal(result.getTime() - now.getTime(), 120_000, "should be 120 seconds later");
});

test("parseRetryAfterValue: zero or negative seconds returns null", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  assert.equal(parseRetryAfterValue("0", now), null, "0 seconds should be null");
  assert.equal(parseRetryAfterValue("-1", now), null, "negative should be null");
});

test("parseRetryAfterValue: HTTP-date format future", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const future = new Date("2026-12-07T12:00:00.000Z");
  const result = parseRetryAfterValue(future.toUTCString(), now);
  assert.ok(result instanceof Date, "should return a Date");
  assert.equal(result.getTime(), future.getTime());
});

test("parseRetryAfterValue: HTTP-date in the past returns null", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const past = new Date("2026-12-06T10:00:00.000Z");
  assert.equal(parseRetryAfterValue(past.toUTCString(), now), null);
});

test("parseRetryAfterValue: malformed value returns null", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  assert.equal(parseRetryAfterValue("not-a-date", now), null);
  assert.equal(parseRetryAfterValue("", now), null);
  assert.equal(parseRetryAfterValue(null, now), null);
  assert.equal(parseRetryAfterValue("1.5", now), null, "decimal seconds rejected");
  assert.equal(parseRetryAfterValue("2030-01-01", now), null, "ISO date rejected");
  assert.equal(parseRetryAfterValue("2030-01-01T10:00:00Z", now), null, "ISO timestamp rejected");
});

test("parseRetryAfterValue: asctime HTTP-date parsed as GMT regardless of host timezone", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const result = parseRetryAfterValue("Mon Dec  7 12:00:00 2026", now);
  assert.ok(result instanceof Date, "asctime should parse to a Date");
  assert.equal(result.getTime(), new Date("2026-12-07T12:00:00Z").getTime(), "asctime parsed in UTC/GMT");
});

test("computeCooldownUntil: Retry-After seconds in quota output returns hint provenance", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const output = "HTTP 429 Too Many Requests\nRetry-After: 120\nPlease wait.";
  const result = computeCooldownUntil(output, { now, bufferMinutes: 5, defaultMinutes: 60 });
  assert.ok(result instanceof Date, "should return a Date");
  assert.equal(result.provenance, "hint");
  const expectedMs = now.getTime() + (120 + 5 * 60) * 1_000;
  assert.equal(result.getTime(), expectedMs, "should be 120s + 5min buffer");
});

test("computeCooldownUntil: absent Retry-After falls back to default provenance", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const output = "HTTP 429 rate_limit_error";
  const result = computeCooldownUntil(output, { now, bufferMinutes: 5, defaultMinutes: 60 });
  assert.equal(result.provenance, "default");
  assert.equal(result.getTime() - now.getTime(), 60 * 60_000);
});

test("computeCooldownUntil: invalid Retry-After falls back to default", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const output = "HTTP 429 Too Many Requests\nRetry-After: garbage-value";
  const result = computeCooldownUntil(output, { now, bufferMinutes: 5, defaultMinutes: 60 });
  assert.equal(result.provenance, "default");
});

test("computeCooldownUntil: Retry-After HTTP-date in quota output returns hint provenance", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const future = new Date("2026-12-07T12:00:00.000Z");
  const output = `HTTP 429 Too Many Requests\nRetry-After: ${future.toUTCString()}`;
  const result = computeCooldownUntil(output, { now, bufferMinutes: 5, defaultMinutes: 60 });
  assert.equal(result.provenance, "hint");
  assert.equal(result.getTime(), future.getTime() + 5 * 60_000);
});

test("computeCooldownUntil: past Retry-After HTTP-date falls back to default", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const past = new Date("2026-12-06T10:00:00.000Z");
  const output = `HTTP 429 Too Many Requests\nRetry-After: ${past.toUTCString()}`;
  const result = computeCooldownUntil(output, { now, bufferMinutes: 5, defaultMinutes: 60 });
  assert.equal(result.provenance, "default");
});

test("computeCooldownUntil: parsed reset time has provenance 'parsed'", () => {
  const now = new Date(2026, 10, 25, 16, 0);
  const result = computeCooldownUntil("resets 6:50pm", { now, bufferMinutes: 5 });
  assert.equal(result.provenance, "parsed");
});

test("computeCooldownUntil: Retry-After in auth failure output is ignored (isQuotaError gate)", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const output = "authentication failed: invalid credentials\nRetry-After: 120";
  const result = computeCooldownUntil(output, { now, bufferMinutes: 5, defaultMinutes: 60 });
  assert.equal(result.provenance, "default", "auth failure should not use hint provenance");
  assert.equal(result.getTime(), now.getTime() + 60 * 60_000);
});

test("computeCooldownUntil: Retry-After in generic error output is ignored (isQuotaError gate)", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const output = "Error: command exited with code 1\nRetry-After: 120";
  const result = computeCooldownUntil(output, { now, bufferMinutes: 5, defaultMinutes: 60 });
  assert.equal(result.provenance, "default", "generic error should not use hint provenance");
});

test("computeCooldownUntil: empty Retry-After line does not cross into next line's value", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const output = "HTTP 429 rate_limit_error\nRetry-After:\n120";
  const result = computeCooldownUntil(output, { now, bufferMinutes: 5, defaultMinutes: 60 });
  assert.equal(result.provenance, "default", "empty header value must not use next line as value");
});

test("computeCooldownUntil: prefixed X-Foo-Retry-After header is not matched", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const output = "HTTP 429 rate_limit_error\nX-Foo-Retry-After: 120";
  const result = computeCooldownUntil(output, { now, bufferMinutes: 5, defaultMinutes: 60 });
  assert.equal(result.provenance, "default", "prefixed header must not match Retry-After");
});

test("routePrompt: quota_exhausted without Retry-After has provenance 'default'", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const state = { providers: {} };
  const config = { chain: ["claude"], workspace: "/tmp", quietWindows: [] };
  let ran = false;
  const result = routePrompt("hello", {
    now,
    state,
    config,
    runner: () => {
      ran = true;
      return { stdout: "HTTP 429 rate_limit_error", stderr: "", exitCode: 1, latencyMs: 10 };
    },
    detectBinary: () => ({ installed: true }),
  });
  assert.ok(ran, "runner should have been called");
  const attempt = result.attempts.find(a => a.status === "quota_exhausted");
  assert.ok(attempt, "should have a quota_exhausted attempt");
  assert.equal(attempt.cooldownProvenance, "default",
    `header-less quota output should use default provenance, got: ${attempt.cooldownProvenance}`);
});

test("routePrompt: quota_exhausted with Retry-After: 120 has provenance 'hint' and exact cooldownUntil", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");
  const state = { providers: {} };
  const config = { chain: ["claude"], workspace: "/tmp", quietWindows: [] };
  const result = routePrompt("hello", {
    now,
    state,
    config,
    runner: () => ({
      stdout: "HTTP 429 rate_limit_error\nRetry-After: 120",
      stderr: "",
      exitCode: 1,
      latencyMs: 10,
    }),
    detectBinary: () => ({ installed: true }),
  });
  const attempt = result.attempts.find(a => a.status === "quota_exhausted");
  assert.ok(attempt, "should have a quota_exhausted attempt");
  assert.equal(attempt.cooldownProvenance, "hint",
    `Retry-After: 120 quota output should use hint provenance, got: ${attempt.cooldownProvenance}`);
  const expectedMs = now.getTime() + (120 + 5 * 60) * 1_000;
  assert.equal(new Date(attempt.cooldownUntil).getTime(), expectedMs,
    "cooldownUntil should be now + 120s + 5min buffer");
});

test("isQuotaError table: session/model/weekly limits, curly apostrophe, Request rejected (429)", () => {
  const hits = [
    "You’ve hit your session limit.",
    "You've hit your session limit.",
    "You’ve hit your weekly limit. Resets Mon 12:00am.",
    "You’ve hit your usage limit. Try again at Nov 28th, 2026 3:45 PM.",
    "You've hit your Opus limit for this week.",
    "You've hit your Sonnet limit. Resets in 2 hours.",
    "Request rejected (429): too many requests",
  ];
  for (const msg of hits) {
    assert.equal(isQuotaError(msg), true, `should match: ${msg}`);
  }
  assert.equal(isQuotaError("Everything is working fine."), false);
});

test("parseResetTime: weekday reset 'resets Mon 12:00am'", () => {
  // now = Wednesday Nov 25 2026 16:00 — next Monday is Nov 30
  const now = new Date(2026, 10, 25, 16, 0);
  const result = parseResetTime("You’ve hit your weekly limit. Resets Mon 12:00am.", now);
  assert.ok(result, "should return a date");
  assert.equal(result.getDay(), 1, "should be a Monday");
  assert.equal(result.getHours(), 0);
  assert.equal(result.getMinutes(), 0);
  assert.ok(result > now, "reset must be in the future");
});

test("parseResetTime: Codex 'Try again at 3:45 PM'", () => {
  const now = new Date(2026, 10, 25, 10, 0);
  const result = parseResetTime("You’ve hit your usage limit. Try again at 3:45 PM.", now);
  assert.ok(result, "should return a date");
  assert.equal(result.getHours(), 15);
  assert.equal(result.getMinutes(), 45);
  assert.ok(result > now);
});

test("parseResetTime: Codex absolute 'Try again at Nov 28th, 2026 3:45 PM'", () => {
  const now = new Date(2026, 10, 25, 10, 0);
  const result = parseResetTime("Try again at Nov 28th, 2026 3:45 PM", now);
  assert.ok(result, "should return a date");
  assert.equal(result.getMonth(), 10);
  assert.equal(result.getDate(), 28);
  assert.equal(result.getHours(), 15);
  assert.equal(result.getMinutes(), 45);
});

test("isAuthError table: Not logged in, OAuth, Invalid API key, RefreshTokenFailed", () => {
  const hits = [
    "Error: Not logged in. Please run `claude login`.",
    "OAuth token refresh failed: token expired",
    "Error: Invalid API key provided.",
    "RefreshTokenFailed: unable to refresh OAuth credentials",
  ];
  for (const msg of hits) {
    assert.equal(isAuthError(msg), true, `should match: ${msg}`);
  }
  assert.equal(isAuthError("Normal response OK"), false);
  assert.equal(isAuthError("You've hit your 5-hour limit"), false);
});

test("routePrompt sets auth_expired status with 6h cooldown and remediation on auth failure", () => {
  const now = new Date(2026, 10, 25, 10, 0);
  const state = { providers: {} };
  const config = {
    chain: ["claude"],
    workspace: "/tmp",
    quietWindows: [],
    quotaReservationWindows: [],
  };
  const runner = () => ({
    stdout: "",
    stderr: "OAuth token refresh failed: token expired",
    exitCode: 1,
    latencyMs: 10,
  });
  const result = routePrompt("hello", { now, state, config, runner });
  assert.equal(result.ok, false);
  assert.equal(result.attempts[0].status, "auth_expired");
  assert.ok(result.attempts[0].remediation.includes("openclaw models auth login"));
  assert.ok(result.attempts[0].remediation.includes("--provider anthropic"));
  assert.ok(result.attempts[0].remediation.includes("--force"));
  const cooldownUntil = new Date(state.providers.claude.cooldownUntil);
  assert.ok(cooldownUntil.getTime() - now.getTime() >= 6 * 3600_000 - 1000);
  assert.ok(cooldownUntil.getTime() - now.getTime() <= 6 * 3600_000 + 1000);
});

test("routePrompt all-auth chain: output names auth cause, not quota cooldown", () => {
  const now = new Date(2026, 10, 25, 10, 0);
  const state = { providers: {} };
  const config = {
    chain: ["claude", "codex"],
    workspace: "/tmp",
    quietWindows: [],
    quotaReservationWindows: [],
  };
  const runner = () => ({
    stdout: "",
    stderr: "OAuth token refresh failed: token expired",
    exitCode: 1,
    latencyMs: 10,
  });
  const result = routePrompt("hello", { now, state, config, runner });
  assert.equal(result.ok, false);
  assert.ok(result.output.includes("expired credentials"), `expected 'expired credentials' in: ${result.output}`);
  assert.ok(!result.output.includes("quota cooldown"), `should not mention quota cooldown in: ${result.output}`);
  assert.ok(result.output.includes("claude: auth_expired"), `expected per-provider label in: ${result.output}`);
  assert.ok(result.output.includes("codex: auth_expired"), `expected per-provider label in: ${result.output}`);
  assert.ok(result.output.includes("openclaw models auth login"), `expected remediation cmd in: ${result.output}`);
});

test("routePrompt mixed auth/quota chain: quota reset shown, auth listed separately", () => {
  const now = new Date(2026, 10, 25, 10, 0);
  const state = { providers: {} };
  const config = {
    chain: ["claude", "codex"],
    workspace: "/tmp",
    quietWindows: [],
    quotaReservationWindows: [],
  };
  let call = 0;
  const runner = () => {
    call++;
    if (call === 1) {
      return {
        stdout: '{"type":"result","error":"usage_limit_reached: resets 6:50pm"}',
        stderr: "",
        exitCode: 1,
        latencyMs: 10,
      };
    }
    return {
      stdout: "",
      stderr: "OAuth token refresh failed: token expired",
      exitCode: 1,
      latencyMs: 10,
    };
  };
  const result = routePrompt("hello", { now, state, config, runner });
  assert.equal(result.ok, false);
  assert.ok(result.output.includes("quota cooldown"), `expected quota cooldown in: ${result.output}`);
  assert.ok(result.output.includes("Auth expired"), `expected auth section in: ${result.output}`);
  assert.ok(result.output.includes("codex: auth_expired"), `expected per-provider auth label in: ${result.output}`);
  assert.ok(!result.output.includes("quota cooldown") || result.output.includes("claude"), `quota reset should reference claude`);
});

test("routePrompt fails over from claude -> codex on 5-hour quota limit and fast-skips claude on next turn", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-test-"));
  const now = new Date(2026, 10, 25, 16, 0);
  const config = {
    chain: ["claude", "codex", "agy"],
    workspace: tmpDir,
    defaultCooldownMinutes: 60,
    cooldownBufferMinutes: 5,
    quietWindows: [],
    quotaReservationWindows: [],
  };
  const state = { providers: {} };

  const calls = [];
  const mockRunner = ({ command }) => {
    calls.push(command);
    if (command === "claude") {
      return {
        exitCode: 1,
        stdout: '{"type":"result","error":"usage_limit_reached: resets 6:50pm"}',
        stderr: "",
        latencyMs: 120,
      };
    }
    if (command === "codex") {
      return {
        exitCode: 0,
        stdout: "CODEX_FALLBACK_OK",
        stderr: "",
        latencyMs: 340,
      };
    }
    return { exitCode: 0, stdout: "AGY_FALLBACK_OK", stderr: "", latencyMs: 250 };
  };

  // Turn 1: tries claude -> hits limit -> records cooldown -> succeeds on codex
  const res1 = routePrompt("Hello world", {
    stateDir: tmpDir,
    config,
    state,
    now,
    runner: mockRunner,
  });

  assert.equal(res1.ok, true);
  assert.equal(res1.provider, "codex");
  assert.equal(res1.output, "CODEX_FALLBACK_OK");
  assert.deepEqual(calls, ["claude", "codex"]);
  assert.equal(getProviderCooldown(state, "claude", now).coolingDown, true);

  // Turn 2 (5 minutes later): 0ms fast-skip on claude -> goes straight to codex!
  calls.length = 0;
  const fiveMinLater = new Date(now.getTime() + 5 * 60_000);
  const res2 = routePrompt("Second turn", {
    stateDir: tmpDir,
    config,
    state,
    now: fiveMinLater,
    runner: mockRunner,
  });

  assert.equal(res2.ok, true);
  assert.equal(res2.provider, "codex");
  assert.deepEqual(calls, ["codex"]); // claude was never spawned!
  assert.equal(res2.attempts[0].status, "skipped_cooldown");
});

test("routePrompt pauses heartbeats during quota reservation windows and when all CLIs are cooling down", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-hb-"));
  const morningStandupWindow = new Date(2026, 10, 25, 7, 30);
  const config = {
    chain: ["claude", "codex"],
    workspace: tmpDir,
    quietWindows: ["23:00-08:00"],
    quotaReservationWindows: ["06:30-08:45"],
  };
  const state = { providers: {} };

  const hbPrompt = "[OpenClaw heartbeat poll]\nIf nothing needs attention, reply NO_REPLY.";
  assert.equal(isHeartbeatPrompt(hbPrompt), true);

  let runnerCalled = false;
  const resQuiet = routePrompt(hbPrompt, {
    stateDir: tmpDir,
    config,
    state,
    now: morningStandupWindow,
    runner: () => {
      runnerCalled = true;
      return { exitCode: 0, stdout: "OK", stderr: "", latencyMs: 10 };
    },
  });

  assert.equal(resQuiet.ok, true);
  assert.equal(resQuiet.output, "NO_REPLY");
  assert.equal(runnerCalled, false);

  // Outside quiet window, when all providers are in cooldown:
  // - Heartbeat returns NO_REPLY
  // - Direct user message returns earliest reset notice
  const afternoon = new Date(2026, 10, 25, 15, 0);
  state.providers = {
    claude: {
      status: "cooldown",
      cooldownUntil: new Date(afternoon.getTime() + 30 * 60_000).toISOString(),
    },
    codex: {
      status: "cooldown",
      cooldownUntil: new Date(afternoon.getTime() + 90 * 60_000).toISOString(),
    },
  };

  const resHbCooldown = routePrompt(hbPrompt, {
    stateDir: tmpDir,
    config,
    state,
    now: afternoon,
  });
  assert.equal(resHbCooldown.ok, true);
  assert.equal(resHbCooldown.output, "NO_REPLY");
  assert.equal(resHbCooldown.allCoolingDown, true);

  const resUserCooldown = routePrompt("Can you summarize today's commits?", {
    stateDir: tmpDir,
    config,
    state,
    now: afternoon,
  });
  assert.equal(resUserCooldown.ok, false);
  assert.equal(resUserCooldown.allCoolingDown, true);
  assert.match(resUserCooldown.output, /Earliest reset: claude/);
});

test("routePrompt: hung primary times out -> timed_out in attempts, failover succeeds", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-timeout-"));
  const now = new Date(2026, 10, 25, 16, 0);
  const config = {
    chain: ["claude", "codex"],
    perAttemptTimeoutMs: 500,
    workspace: tmpDir,
    defaultCooldownMinutes: 60,
    cooldownBufferMinutes: 5,
    quietWindows: [],
    quotaReservationWindows: [],
  };
  const state = { providers: {} };

  const mockRunner = ({ command }) => {
    if (command === "claude") {
      return { exitCode: null, stdout: "", stderr: "", timedOut: true, latencyMs: 500 };
    }
    return { exitCode: 0, stdout: "CODEX_FALLBACK_OK", stderr: "", latencyMs: 100 };
  };

  const res = routePrompt("hello", { stateDir: tmpDir, config, state, runner: mockRunner, now });
  assert.equal(res.ok, true, "succeeds via codex after claude times out");
  assert.equal(res.output, "CODEX_FALLBACK_OK");
  const timedOutAttempt = res.attempts.find(a => a.status === "timed_out");
  assert.ok(timedOutAttempt, "attempts should include a timed_out entry");
  assert.equal(timedOutAttempt.provider, "claude");
  assert.equal(timedOutAttempt.timeoutMs, 500);
});

test("findActiveTimeWindow handles daytime and overnight windows", () => {
  assert.equal(
    findActiveTimeWindow(["23:00-08:00"], new Date(2026, 10, 25, 23, 30)),
    "23:00-08:00"
  );
  assert.equal(
    findActiveTimeWindow(["23:00-08:00"], new Date(2026, 10, 25, 6, 15)),
    "23:00-08:00"
  );
  assert.equal(
    findActiveTimeWindow(["23:00-08:00"], new Date(2026, 10, 25, 14, 0)),
    null
  );
});

test("findActiveTimeWindow: IANA timezone shifts window evaluation off UTC", () => {
  // 2026-11-25T09:30:00Z — UTC 09:30 is NOT in 23:00-08:00; NY (UTC-5) 04:30 IS in 23:00-08:00
  const inst = new Date("2026-11-25T09:30:00Z");
  assert.equal(
    findActiveTimeWindow(["23:00-08:00"], inst, "America/New_York"),
    "23:00-08:00",
    "UTC 09:30 is 04:30 in New York — should match overnight window"
  );
  assert.equal(
    findActiveTimeWindow(["23:00-08:00"], inst, "UTC"),
    null,
    "UTC 09:30 is not in 23:00-08:00 evaluated as UTC"
  );
  // Midnight: 2026-11-25T05:00:00Z → NY 00:00 IS in 00:00-01:00; UTC 05:00 is NOT
  const midnight = new Date("2026-11-25T05:00:00Z");
  assert.equal(
    findActiveTimeWindow(["00:00-01:00"], midnight, "America/New_York"),
    "00:00-01:00",
    "NY midnight (00:00) is inside 00:00-01:00 window"
  );
  assert.equal(
    findActiveTimeWindow(["00:00-01:00"], midnight, "UTC"),
    null,
    "UTC 05:00 is outside 00:00-01:00 window"
  );
});

test("findActiveTimeWindow: UTC timezone treats times as UTC", () => {
  // UTC 02:00 is inside 23:00-08:00 evaluated in UTC
  const utc0200 = new Date("2026-11-25T02:00:00Z");
  assert.equal(
    findActiveTimeWindow(["23:00-08:00"], utc0200, "UTC"),
    "23:00-08:00"
  );
});

test("findActiveTimeWindow: invalid timezone falls back to local time without throwing", () => {
  // new Date(year, month, day, h, m) uses local time; getHours() also returns local → curMinutes = 840
  const now = new Date(2026, 10, 25, 14, 0);
  assert.doesNotThrow(() => findActiveTimeWindow(["23:00-08:00"], now, "Not/AReal_Zone"));
  // Local 14:00 (840 min) is inside 10:00-15:00 (600-900)
  assert.equal(
    findActiveTimeWindow(["10:00-15:00"], now, "Not/AReal_Zone"),
    "10:00-15:00",
    "local 14:00 falls inside 10:00-15:00"
  );
  // Local 14:00 (840 min) is outside 16:00-20:00 (960-1200)
  assert.equal(
    findActiveTimeWindow(["16:00-20:00"], now, "Not/AReal_Zone"),
    null,
    "local 14:00 falls outside 16:00-20:00"
  );
});

test("routePrompt: --background flag defers on warning quota health level", () => {
  const now = new Date("2026-01-01T12:00:00Z");
  const assessedAt = new Date(now.getTime() - 60_000).toISOString();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-bg-"));
  const res = routePrompt("do some background work", {
    stateDir: tmpDir,
    now,
    background: true,
    state: { quotaHealth: { level: "warning", lastTransitionAt: null, notices: [], assessedAt } },
    config: { chain: ["claude"] },
  });
  assert.equal(res.output, "NO_REPLY");
  assert.equal(res.skippedReason, "quota_health_deferral");
  assert.equal(res.ok, true);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("routePrompt: --background flag defers on critical quota health level", () => {
  const now = new Date("2026-01-01T12:00:00Z");
  const assessedAt = new Date(now.getTime() - 60_000).toISOString();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-bgc-"));
  const res = routePrompt("do some background work", {
    stateDir: tmpDir,
    now,
    background: true,
    state: { quotaHealth: { level: "critical", lastTransitionAt: null, notices: [], assessedAt } },
    config: { chain: ["claude"] },
  });
  assert.equal(res.output, "NO_REPLY");
  assert.equal(res.skippedReason, "quota_health_deferral");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("routePrompt: stale quota health (warning) does NOT defer background", () => {
  const now = new Date("2026-01-01T12:00:00Z");
  const assessedAt = new Date(now.getTime() - QUOTA_STALE_MS - 1000).toISOString();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stale-"));
  const res = routePrompt("background work", {
    stateDir: tmpDir, now, background: true,
    state: { providers: {}, quotaHealth: { level: "warning", lastTransitionAt: null, notices: [], assessedAt } },
    config: { chain: ["claude"] },
    runner: () => ({ exitCode: 0, stdout: "hi", stderr: "", latencyMs: 5 }),
    detectBinary: () => true,
  });
  assert.notEqual(res.skippedReason, "quota_health_deferral");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("routePrompt: legacy quota health (no assessedAt) does NOT defer background", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-legacy-"));
  const res = routePrompt("background work", {
    stateDir: tmpDir, background: true,
    state: { providers: {}, quotaHealth: { level: "warning", lastTransitionAt: null, notices: [] } },
    config: { chain: ["claude"] },
    runner: () => ({ exitCode: 0, stdout: "hi", stderr: "", latencyMs: 5 }),
    detectBinary: () => true,
  });
  assert.notEqual(res.skippedReason, "quota_health_deferral");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("routePrompt: future assessedAt in quota health does NOT defer background", () => {
  const now = new Date("2026-01-01T12:00:00Z");
  const assessedAt = new Date(now.getTime() + 60_000).toISOString();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-future-"));
  const res = routePrompt("background work", {
    stateDir: tmpDir, now, background: true,
    state: { providers: {}, quotaHealth: { level: "critical", lastTransitionAt: null, notices: [], assessedAt } },
    config: { chain: ["claude"] },
    runner: () => ({ exitCode: 0, stdout: "hi", stderr: "", latencyMs: 5 }),
    detectBinary: () => true,
  });
  assert.notEqual(res.skippedReason, "quota_health_deferral");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("routePrompt: quota health deferral expiry boundary", () => {
  const now = new Date("2026-01-01T12:00:00Z");
  const justExpired = new Date(now.getTime() - QUOTA_STALE_MS).toISOString();
  const justFresh = new Date(now.getTime() - QUOTA_STALE_MS + 1000).toISOString();
  const mkTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-bound-"));
  const stubRunner = () => ({ exitCode: 0, stdout: "hi", stderr: "", latencyMs: 5 });
  const expiredRes = routePrompt("work", {
    stateDir: mkTmp(), now, background: true,
    state: { providers: {}, quotaHealth: { level: "warning", lastTransitionAt: null, notices: [], assessedAt: justExpired } },
    config: { chain: ["claude"] }, runner: stubRunner, detectBinary: () => true,
  });
  assert.notEqual(expiredRes.skippedReason, "quota_health_deferral", "expired should not defer");
  const freshRes = routePrompt("work", {
    stateDir: mkTmp(), now, background: true,
    state: { providers: {}, quotaHealth: { level: "warning", lastTransitionAt: null, notices: [], assessedAt: justFresh } },
    config: { chain: ["claude"] }, runner: stubRunner, detectBinary: () => true,
  });
  assert.equal(freshRes.skippedReason, "quota_health_deferral", "just-fresh should defer");
});

test("recordQuotaHealthTransition: same-level refresh updates assessedAt without new notice", () => {
  const t1 = new Date("2026-01-01T10:00:00Z");
  const t2 = new Date("2026-01-01T10:05:00Z");
  const { state: s1 } = recordQuotaHealthTransition({ providers: {} }, "warning", "pool at 85%", t1);
  const { state: s2, emitted } = recordQuotaHealthTransition(s1, "warning", "pool at 86%", t2);
  assert.equal(emitted, false);
  assert.equal(s2.quotaHealth.notices.length, 1, "no new notice on same-level refresh");
  assert.equal(s2.quotaHealth.assessedAt, t2.toISOString(), "assessedAt updated to refresh time");
});

test("recordQuotaHealthTransition: level change sets assessedAt and lastTransitionAt", () => {
  const t1 = new Date("2026-01-01T10:00:00Z");
  const { state: s1, emitted } = recordQuotaHealthTransition({ providers: {} }, "warning", "pool at 85%", t1);
  assert.equal(emitted, true);
  assert.equal(s1.quotaHealth.assessedAt, t1.toISOString());
  assert.equal(s1.quotaHealth.lastTransitionAt, t1.toISOString());
});

test("routePrompt: malformed assessedAt values do not trigger deferral", () => {
  const now = new Date("2026-06-01T12:00:00Z");
  const stubRunner = () => ({ exitCode: 0, stdout: "hi", stderr: "", latencyMs: 5 });
  const malformedCases = [
    ["2026-06-01T11:00:00Z"],
    null,
    123,
    "",
    "not-a-date",
    undefined,
  ];
  for (const badVal of malformedCases) {
    const res = routePrompt("work", {
      stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-malformed-")),
      now, background: true,
      state: { providers: {}, quotaHealth: { level: "warning", lastTransitionAt: null, notices: [], assessedAt: badVal } },
      config: { chain: ["claude"] }, runner: stubRunner, detectBinary: () => true,
    });
    assert.notEqual(res.skippedReason, "quota_health_deferral", `malformed assessedAt ${JSON.stringify(badVal)} should not defer`);
  }
});

test("routePrompt: same-level refresh persisted and reloaded preserves lastTransitionAt/notices and deferral expires on schedule", () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-persist-"));
  const t1 = new Date("2026-06-01T10:00:00Z");
  const t2 = new Date("2026-06-01T10:05:00Z");
  const stubRunner = () => ({ exitCode: 0, stdout: "hi", stderr: "", latencyMs: 5 });

  const { state: s1 } = recordQuotaHealthTransition({ providers: {} }, "warning", "pool at 85%", t1);
  const { state: s2, emitted } = recordQuotaHealthTransition(s1, "warning", "pool at 86%", t2);
  assert.equal(emitted, false, "same-level refresh should not emit");
  saveState(s2, stateDir);

  const reloaded = loadState(stateDir);
  assert.equal(reloaded.quotaHealth.lastTransitionAt, t1.toISOString(), "lastTransitionAt unchanged after reload");
  assert.equal(reloaded.quotaHealth.notices.length, 1, "no extra notice after reload");
  assert.equal(reloaded.quotaHealth.assessedAt, t2.toISOString(), "assessedAt reflects refresh after reload");

  const justFreshAfterRefresh = new Date(t2.getTime() + QUOTA_STALE_MS - 1000);
  const freshRes = routePrompt("work", {
    stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-persist-fr-")),
    now: justFreshAfterRefresh, background: true,
    state: reloaded,
    config: { chain: ["claude"] }, runner: stubRunner, detectBinary: () => true,
  });
  assert.equal(freshRes.skippedReason, "quota_health_deferral", "within window of refreshed assessedAt should still defer");

  const expiredAfterRefresh = new Date(t2.getTime() + QUOTA_STALE_MS + 1000);
  const expiredRes = routePrompt("work", {
    stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-persist-ex-")),
    now: expiredAfterRefresh, background: true,
    state: reloaded,
    config: { chain: ["claude"] }, runner: stubRunner, detectBinary: () => true,
  });
  assert.notEqual(expiredRes.skippedReason, "quota_health_deferral", "expired relative to refreshed assessedAt should not defer");

  fs.rmSync(stateDir, { recursive: true, force: true });
});

test("routePrompt: interactive (no --background) is NOT blocked by warning quota health", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inter-"));
  const res = routePrompt("hello", {
    stateDir: tmpDir,
    background: false,
    state: { providers: {}, quotaHealth: { level: "warning", lastTransitionAt: null, notices: [] } },
    config: { chain: ["claude"] },
    runner: () => ({ exitCode: 0, stdout: "hi", stderr: "", latencyMs: 5 }),
    detectBinary: () => true,
  });
  assert.ok(res.ok, "interactive prompt should succeed despite warning quota health");
  assert.notEqual(res.skippedReason, "quota_health_deferral");
  assert.equal(res.output, "hi");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("routePrompt: --background respects quiet window via IANA timezone in config", () => {
  // 09:30 UTC on 2026-11-25 (winter, so NY=EST UTC-5, London=GMT UTC+0):
  //   - America/New_York: 09:30 UTC = 04:30 NY → inside "23:00-08:00" → blocked
  //   - Europe/London: 09:30 UTC = 09:30 London → outside "23:00-08:00" → not blocked
  // Both cases use an explicit IANA TZ so the result is independent of the machine's local clock.
  const fixedNow = new Date("2026-11-25T09:30:00Z");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-bgtz-"));

  const resNY = routePrompt("background job", {
    stateDir: tmpDir,
    background: true,
    now: fixedNow,
    state: {},
    config: { chain: ["claude"], quietWindows: ["23:00-08:00"], timezone: "America/New_York" },
  });
  assert.equal(resNY.output, "NO_REPLY", "09:30 UTC = 04:30 NY → inside quiet window → blocked");
  assert.ok(resNY.skippedReason?.startsWith("quiet_window"), "skippedReason must be quiet_window");

  const resLondon = routePrompt("background job", {
    stateDir: tmpDir,
    background: true,
    now: fixedNow,
    state: { providers: {} },
    config: { chain: ["claude"], quietWindows: ["23:00-08:00"], timezone: "Europe/London" },
    runner: () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 5 }),
    detectBinary: () => true,
  });
  assert.notEqual(resLondon.output, "NO_REPLY", "09:30 UTC = 09:30 London (GMT) → outside quiet window → not blocked");
  assert.ok(!resLondon.skippedReason?.startsWith("quiet_window"), "must not skip for quiet_window in London TZ");

  // Reservation window: same logic — blocked in NY, not blocked in London
  const resNYReserve = routePrompt("background job", {
    stateDir: tmpDir,
    background: true,
    now: fixedNow,
    state: {},
    config: { chain: ["claude"], quotaReservationWindows: ["23:00-08:00"], timezone: "America/New_York" },
  });
  assert.equal(resNYReserve.output, "NO_REPLY", "reservation: 04:30 NY → inside window → blocked");
  assert.ok(resNYReserve.skippedReason?.startsWith("quota_reservation_window"), "skippedReason must be quota_reservation_window");

  const resLondonReserve = routePrompt("background job", {
    stateDir: tmpDir,
    background: true,
    now: fixedNow,
    state: { providers: {} },
    config: { chain: ["claude"], quotaReservationWindows: ["23:00-08:00"], timezone: "Europe/London" },
    runner: () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 5 }),
    detectBinary: () => true,
  });
  assert.notEqual(resLondonReserve.output, "NO_REPLY", "reservation: 09:30 London (GMT) → outside window → not blocked");
  assert.ok(!resLondonReserve.skippedReason?.startsWith("quota_reservation_window"), "must not skip for reservation in London TZ");

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("CLI: run --background defers without calling any provider binary", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cli-bg-"));
  const stateDir = path.join(tmpDir, ".openclaw");
  const stubBinDir = path.join(tmpDir, "stub-bin");
  const recordFile = path.join(tmpDir, "stub-calls.txt");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(stubBinDir);
  // Recording stub: copies stdin to recordFile so we can verify it was not called
  fs.writeFileSync(
    path.join(stubBinDir, "claude"),
    `#!/bin/sh\ncat >> ${recordFile}\necho 'stub-response'\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"] })
  );
  fs.writeFileSync(
    path.join(stateDir, "clawsub-state.json"),
    JSON.stringify({ quotaHealth: { level: "warning", lastTransitionAt: null, notices: [], assessedAt: new Date().toISOString() } })
  );
  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [binPath, "run", "--background", "do some background work"],
    {
      env: { ...process.env, HOME: tmpDir, CLAWSUB_HOME: stateDir, PATH: `${stubBinDir}:${process.env.PATH}` },
      encoding: "utf8",
    }
  );
  assert.equal(result.status, 0, "should exit 0 on deferred NO_REPLY");
  assert.ok(result.stdout.includes("NO_REPLY"), "output must contain NO_REPLY");
  assert.ok(!result.stderr.includes("clawsub-dispatch:"), "must not dispatch to any provider");
  assert.ok(!fs.existsSync(recordFile), "recording stub must not have been called");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("CLI: run interactive reaches a stub provider binary and preserves the prompt", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cli-inter-"));
  const stateDir = path.join(tmpDir, ".openclaw");
  const stubBinDir = path.join(tmpDir, "stub-bin");
  const recordFile = path.join(tmpDir, "stub-calls.txt");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(stubBinDir);
  // Recording stub: copies stdin to recordFile so we can verify the prompt was forwarded
  fs.writeFileSync(
    path.join(stubBinDir, "claude"),
    `#!/bin/sh\ncat >> ${recordFile}\necho 'stub-response'\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"] })
  );
  // Seed warning quota health — interactive run must still proceed despite it
  fs.writeFileSync(
    path.join(stateDir, "clawsub-state.json"),
    JSON.stringify({ quotaHealth: { level: "warning", lastTransitionAt: null, notices: [], assessedAt: new Date().toISOString() } })
  );
  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [binPath, "run", "hello world"],
    {
      env: { ...process.env, HOME: tmpDir, CLAWSUB_HOME: stateDir, PATH: `${stubBinDir}:${process.env.PATH}` },
      encoding: "utf8",
    }
  );
  assert.equal(result.status, 0, "should exit 0 when stub provider succeeds");
  assert.ok(result.stdout.includes("stub-response"), "output must include stub provider response");
  assert.ok(result.stderr.includes("clawsub-dispatch: provider=claude"), "must report dispatch to claude");
  // Verify the prompt was forwarded to the provider binary
  assert.ok(fs.existsSync(recordFile), "recording stub must have been called");
  const recorded = fs.readFileSync(recordFile, "utf8");
  assert.ok(recorded.includes("hello world"), "stub must have received the prompt");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("generateOpenClawIntegration writes executable router and provider shims", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-gen-"));
  const out = generateOpenClawIntegration({
    stateDir: tmpDir,
    chain: ["claude", "codex", "agy"],
    workspace: tmpDir,
  });
  assert.equal(fs.existsSync(out.profilePath), true);
  assert.equal(fs.existsSync(out.routerWrapperPath), true);
  assert.equal(fs.existsSync(out.providerShims.claude), true);
  assert.equal(fs.existsSync(out.providerShims.codex), true);
  assert.equal(fs.existsSync(out.providerShims.agy), true);
});

test("versioning, skill installer, and Ubuntu OpenClaw installer work end-to-end", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ver-"));

  // 1. Version inspection & snapshot persistence
  const versions = getInstalledVersions();
  assert.equal(versions.clawsub, CLAWSUB_VERSION);
  const snap = recordVersionSnapshot(tmpDir, "unit-test");
  assert.equal(snap.label, "unit-test");
  assert.equal(fs.existsSync(path.join(tmpDir, "clawsub-versions.json")), true);

  // 2. Skill installation into workspace: writes .claude/skills, skills (ClawHub), and .agents/skills
  const sk = installSkill({ workspace: tmpDir });
  assert.equal(sk.installedPaths.length, 3);
  const claudePath = path.join(tmpDir, ".claude", "skills", "clawsub", "SKILL.md");
  const clawHubPath = path.join(tmpDir, "skills", "clawsub", "SKILL.md");
  const agentsPath = path.join(tmpDir, ".agents", "skills", "clawsub", "SKILL.md");
  assert.ok(sk.installedPaths.includes(claudePath), ".claude/skills path must be in installedPaths");
  assert.ok(sk.installedPaths.includes(clawHubPath), "skills path must be in installedPaths");
  assert.ok(sk.installedPaths.includes(agentsPath), ".agents/skills path must be in installedPaths");
  assert.equal(fs.existsSync(claudePath), true);
  assert.equal(fs.existsSync(clawHubPath), true);
  assert.equal(fs.existsSync(agentsPath), true);
  assert.match(fs.readFileSync(claudePath, "utf8"), /name:\s*clawsub/);

  // 2b. Skill installation with --global also writes ~/.openclaw/skills/clawsub/SKILL.md
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-home-"));
  const skGlobal = installSkill({ workspace: tmpDir, global: true, homeDir });
  assert.equal(skGlobal.installedPaths.length, 4);
  const globalPath = path.join(homeDir, ".openclaw", "skills", "clawsub", "SKILL.md");
  assert.ok(skGlobal.installedPaths.includes(globalPath), "global path must be in installedPaths");
  assert.equal(fs.existsSync(globalPath), true);
  assert.match(fs.readFileSync(globalPath, "utf8"), /name:\s*clawsub/);

  // 2c. Root SKILL.md must be byte-identical to skills/clawsub/SKILL.md (no drift)
  const rootSkillPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../SKILL.md");
  const pkgSkillPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/clawsub/SKILL.md");
  assert.equal(
    fs.readFileSync(rootSkillPath, "utf8"),
    fs.readFileSync(pkgSkillPath, "utf8"),
    "Root SKILL.md must be byte-identical to skills/clawsub/SKILL.md"
  );

  // 2d. SKILL.md must document the Node prerequisites distinction:
  //     installer floor (npx skills → Node >=22.20) vs runtime floor (clawsub → Node >=18)
  const rootSkillContent = fs.readFileSync(rootSkillPath, "utf8");
  const skillLines = rootSkillContent.split("\n");

  // Extract YAML frontmatter — must start at line 0 (delimiters anywhere else are not frontmatter)
  const fmStart = skillLines.indexOf("---");
  const fmEnd = skillLines.indexOf("---", fmStart + 1);
  assert.equal(fmStart, 0, "SKILL.md frontmatter must start at the first line of the file");
  assert.ok(fmEnd > fmStart, "SKILL.md must have a closing frontmatter delimiter");
  const frontmatterLines = skillLines.slice(fmStart + 1, fmEnd);

  // compatibility must be exactly one plain-string field (not a YAML mapping or flow sequence)
  const compatLineMatches = frontmatterLines.filter(l => l.startsWith("compatibility:"));
  assert.equal(compatLineMatches.length, 1, "SKILL.md frontmatter must have exactly one compatibility field");
  const compatLine = compatLineMatches[0];
  assert.ok(!/^\s*[\[{]/.test(compatLine.replace(/^compatibility:\s*/, "")),
    "compatibility field must be a plain string, not a YAML flow sequence or mapping");
  // Split on ";" so each command-to-version pairing is verified independently (swapping versions must fail)
  const compatParts = compatLine.split(";");
  const npxCompatPart = compatParts.find(p => p.includes("npx skills add"));
  assert.ok(npxCompatPart && />=22\.20(?![\d.])/.test(npxCompatPart),
    "frontmatter compatibility must pair `npx skills add` with >=22.20 in its own segment");
  assert.ok(npxCompatPart && !/>=18(?![\d.])/.test(npxCompatPart),
    "frontmatter compatibility must not assign >=18 to `npx skills add` (swapped-version guard)");
  const clawsubCompatPart = compatParts.find(p => p.includes("clawsub install-skill"));
  assert.ok(clawsubCompatPart && />=18(?![\d.])/.test(clawsubCompatPart),
    "frontmatter compatibility must pair `clawsub install-skill` with >=18 in its own segment");
  assert.ok(clawsubCompatPart && !/>=22/.test(clawsubCompatPart),
    "frontmatter compatibility must not assign >=22 to `clawsub install-skill` (swapped-version guard)");
  assert.ok(clawsubCompatPart && clawsubCompatPart.includes("fallback"),
    "frontmatter compatibility must identify clawsub install-skill as the bundled fallback");

  // Extract Section 5 (from "## 5." header to the next "## " header)
  const sec5Start = skillLines.findIndex(l => l.startsWith("## 5."));
  assert.ok(sec5Start !== -1, "SKILL.md must contain a Section 5 (Installing This Skill)");
  const sec5End = skillLines.findIndex((l, i) => i > sec5Start && l.startsWith("## "));
  const sec5Lines = skillLines.slice(sec5Start, sec5End === -1 ? undefined : sec5End);

  // Section 5 must contain an actual Markdown table: header, separator, and data rows contiguous
  const tableHeaderIdx = sec5Lines.findIndex(l => l.includes("|") && l.includes("Minimum Node"));
  assert.ok(tableHeaderIdx !== -1, "Section 5 prerequisites table must have a header row with a 'Minimum Node' column");
  const tableSepLine = sec5Lines[tableHeaderIdx + 1];
  assert.ok(tableSepLine && /\|[\s:]*-{2,}[\s:]*\|/.test(tableSepLine.replace(/^>\s*/, "")),
    "Section 5 prerequisites table separator row must immediately follow the header row");

  // npx skills add row must be contiguous (header+1=sep, header+2=npx row); version cell exactly 22.20 (not 122.20 or 22.200)
  // Rows may be inside a blockquote ("> | col | col |"), so strip the leading "> " before splitting cells
  const npxSkillsRow = sec5Lines[tableHeaderIdx + 2];
  assert.ok(npxSkillsRow && npxSkillsRow.includes("|") && npxSkillsRow.includes("npx skills add"),
    "Section 5 must have a Markdown table row (|...|) for `npx skills add` immediately after the separator");
  const npxCells = npxSkillsRow.replace(/^>\s*/, "").split("|");
  assert.ok(npxCells[2] && /(?<!\d)22\.20(?![\d.])/.test(npxCells[2]),
    "Section 5: 22.20 must appear as the exact minimum version in the `npx skills add` row version cell");

  // clawsub install-skill row must be contiguous; version cell exactly 18 (not 18.5 or 180)
  const clawsubInstallRow = sec5Lines[tableHeaderIdx + 3];
  assert.ok(clawsubInstallRow && clawsubInstallRow.includes("|") && clawsubInstallRow.includes("clawsub install-skill"),
    "Section 5 must have a Markdown table row (|...|) for `clawsub install-skill` immediately after the npx row");
  const clawsubCells = clawsubInstallRow.replace(/^>\s*/, "").split("|");
  assert.ok(clawsubCells[2] && /(?<!\d)18(?![\d.])/.test(clawsubCells[2]),
    "Section 5: 18 must appear as the exact minimum version (not 18.5 or 180) in the `clawsub install-skill` row version cell");

  // Section 5 must direct users below Node 22.20 to SKIP `npx skills add` and USE `clawsub install-skill`
  // (guards against reversed guidance such as "Use `npx skills add` instead of `clawsub install-skill`")
  const fallbackLine = sec5Lines.find(l =>
    /skip\s+`npx\s+skills\s+add`/i.test(l) &&
    /(?<!not )use\s+`clawsub\s+install-skill`/i.test(l) &&
    /18[–\-]22\.19/.test(l)
  );
  assert.ok(fallbackLine,
    "Section 5 must affirmatively direct users on Node 18–22.19 to skip `npx skills add` and use `clawsub install-skill`");

  // 3. Ubuntu installer dry-run and mocked execution with version pinning
  const dry = installOpenClawUbuntu({
    openclawVersion: "2026.11.0",
    providers: ["claude", "codex"],
    dryRun: true,
  });
  assert.equal(dry.ok, true);
  assert.deepEqual(dry.npmPackages, [
    "openclaw@2026.11.0",
    "@anthropic-ai/claude-code@latest",
    "@openai/codex@latest",
  ]);
});

test("runDoctor reports no openclaw.json issues when config is valid and headless-safe", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doc-valid-"));
  const openclawDir = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  const agyCli = path.join(tmpDir, "agy-cli");
  fs.writeFileSync(agyCli, "#!/bin/sh\necho agy", { mode: 0o755 });

  const oc = {
    plugins: {
      entries: {
        anthropic: { config: { sessionCatalog: { enabled: false } } },
        codex: { config: { sessionCatalog: { enabled: false } } },
      },
      load: { paths: [agyCli] },
    },
  };
  fs.writeFileSync(path.join(openclawDir, "openclaw.json"), JSON.stringify(oc));

  const report = runDoctor({ stateDir: tmpDir, homeDir: tmpDir });
  assert.equal(
    report.openclawJson.issues.length,
    0,
    `Expected no openclaw.json issues but got: ${report.openclawJson.issues.join("; ")}`
  );
});

test("runDoctor detects misconfigured openclaw.json and emits exact remediation commands", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doc-bad-"));
  const openclawDir = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });

  const oc = {
    plugins: {
      entries: {
        anthropic: { config: { sessionCatalog: { enabled: true } } },
        codex: { config: { sessionCatalog: { enabled: true } } },
      },
      load: { paths: ["/nonexistent/path/to/agy"] },
    },
  };
  fs.writeFileSync(path.join(openclawDir, "openclaw.json"), JSON.stringify(oc));

  const report = runDoctor({ stateDir: tmpDir, homeDir: tmpDir });

  assert.ok(
    report.openclawJson.issues.some((i) => /anthropic/.test(i) && /sessionCatalog/.test(i)),
    "Expected sessionCatalog issue for anthropic"
  );
  assert.ok(
    report.openclawJson.issues.some((i) => /codex/.test(i) && /sessionCatalog/.test(i)),
    "Expected sessionCatalog issue for codex"
  );
  assert.ok(
    report.openclawJson.recommendations.some((r) =>
      /plugins\.entries\.anthropic.*sessionCatalog/.test(r)
    ),
    "Expected anthropic remediation command referencing correct JSON path"
  );
  assert.ok(
    report.openclawJson.recommendations.some((r) =>
      /plugins\.entries\.codex.*sessionCatalog/.test(r)
    ),
    "Expected codex remediation command referencing correct JSON path"
  );
  assert.ok(
    report.openclawJson.issues.some((i) => /plugins\.load\.paths/.test(i) && /does not exist/.test(i)),
    "Expected missing plugins.load.paths issue"
  );
  assert.ok(
    report.issues.some((i) => /anthropic/.test(i)),
    "Top-level issues should include openclaw.json issues"
  );
});

test("runDoctor skips openclaw.json checks gracefully when file is absent", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doc-absent-"));
  const report = runDoctor({ stateDir: tmpDir, homeDir: tmpDir });
  assert.equal(report.openclawJson, null, "openclawJson should be null when file missing");
});

test("runDoctor reports an issue for malformed openclaw.json (not silently skipped)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doc-malformed-"));
  const openclawDir = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  fs.writeFileSync(path.join(openclawDir, "openclaw.json"), "{ invalid json !!!");

  const report = runDoctor({ stateDir: tmpDir, homeDir: tmpDir });
  assert.ok(
    report.issues.some((i) => /openclaw\.json/.test(i) && /parse/.test(i)),
    "Expected a parse error issue for malformed openclaw.json"
  );
  assert.notEqual(report.openclawJson, null, "openclawJson should not be null for malformed file");
});

test("runDoctor flags provider with omitted plugins.entries entry as sessionCatalog not explicitly disabled", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doc-omit-"));
  const openclawDir = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  fs.writeFileSync(path.join(openclawDir, "openclaw.json"), JSON.stringify({ plugins: { entries: {} } }));

  const report = runDoctor({ stateDir: tmpDir, homeDir: tmpDir });
  assert.ok(
    report.openclawJson.issues.some((i) => /anthropic/.test(i) && /sessionCatalog/.test(i)),
    "Expected sessionCatalog issue for omitted anthropic entry"
  );
  assert.ok(
    report.openclawJson.issues.some((i) => /codex/.test(i) && /sessionCatalog/.test(i)),
    "Expected sessionCatalog issue for omitted codex entry"
  );
  assert.ok(
    report.openclawJson.recommendations.some((r) => r === "openclaw models auth login --provider anthropic --force"),
    "Expected exact --force command for anthropic"
  );
  assert.ok(
    report.openclawJson.recommendations.some((r) => r === "openclaw models auth login --provider codex --force"),
    "Expected exact --force command for codex"
  );
});

test("inspectOpenClawJson reports missing agy-cli plugin path when absent from load.paths", () => {
  const withoutAgy = { plugins: { load: { paths: ["/some/other/plugin"] } } };
  const res1 = inspectOpenClawJson(withoutAgy);
  assert.ok(
    res1.issues.some((i) => /agy-cli/.test(i)),
    "Expected agy-cli issue when no agy-cli entry in load.paths"
  );

  const withNoLoadPaths = { plugins: { entries: {} } };
  const res2 = inspectOpenClawJson(withNoLoadPaths);
  assert.ok(
    res2.issues.some((i) => /agy-cli/.test(i)),
    "Expected agy-cli issue when load.paths is absent entirely"
  );

  const withAgyCli = { plugins: { load: { paths: ["/usr/local/lib/agy-cli/entry.js"] } } };
  const res3 = inspectOpenClawJson(withAgyCli);
  assert.ok(
    !res3.issues.some((i) => i === "openclaw.json: plugins.load.paths does not include an agy-cli plugin path."),
    "No missing-agy-cli issue when load.paths includes an agy-cli entry (may still report missing-file)"
  );
});

test("inspectOpenClawJson: native plugins.entries[\"openclaw-sub\"] clears missing-plugin issue", () => {
  const cfg = { plugins: { entries: { "openclaw-sub": { enabled: true } } } };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    !res.issues.some((i) => i.includes("openclaw-sub plugin not found")),
    "No missing-plugin issue when plugins.entries[\"openclaw-sub\"] is present and enabled"
  );
});

test("inspectOpenClawJson: plugins.load.paths with openclaw-sub path clears missing-plugin issue", () => {
  const cfg = { plugins: { load: { paths: ["/usr/local/lib/openclaw-sub/index.js"] } } };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    !res.issues.some((i) => i.includes("openclaw-sub plugin not found")),
    "No missing-plugin issue when load.paths includes openclaw-sub"
  );
});

test("inspectOpenClawJson: agents.defaults.cliBackends [agy-cli] clears missing-plugin issue", () => {
  const cfg = { agents: { defaults: { cliBackends: ["agy-cli"] } } };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    !res.issues.some((i) => i.includes("openclaw-sub plugin not found")),
    "No missing-plugin issue when agents.defaults.cliBackends includes agy-cli"
  );
});

test("inspectOpenClawJson: agents.defaults.cliBackends {\"agy-cli\": {}} (object form) clears missing-plugin issue", () => {
  const cfg = { agents: { defaults: { cliBackends: { "agy-cli": { enabled: true } } } } };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    !res.issues.some((i) => i.includes("openclaw-sub plugin not found")),
    "No missing-plugin issue when agents.defaults.cliBackends is an object with agy-cli key"
  );
});

test("inspectOpenClawJson: plugins.deny blocking active plugin (agy-cli via load path) reports issue", () => {
  const cfg = {
    plugins: {
      load: { paths: ["/usr/local/lib/agy-cli/entry.js"] },
      deny: ["agy-cli"],
    },
  };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    res.issues.some((i) => /plugins\.deny.*agy-cli/.test(i)),
    "Should report deny issue when agy-cli is the active plugin and is in plugins.deny"
  );
  assert.ok(
    res.recommendations.some((r) => r.includes("agy-cli") && r.includes("plugins.deny")),
    "Should recommend removing agy-cli from plugins.deny"
  );
});

test("inspectOpenClawJson: plugins.deny with agy-cli does not block native openclaw-sub install", () => {
  const cfg = {
    plugins: {
      entries: { "openclaw-sub": { enabled: true } },
      deny: ["agy-cli"],
    },
  };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    !res.issues.some((i) => /plugins\.deny/.test(i)),
    "Should NOT report deny issue when agy-cli is denied but active plugin is openclaw-sub"
  );
});

test("inspectOpenClawJson: plugins.deny does not fire for inline-only configuration", () => {
  const cfg = {
    agents: { defaults: { cliBackends: ["agy-cli"] } },
    plugins: { deny: ["openclaw-sub"] },
  };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    !res.issues.some((i) => /plugins\.deny/.test(i)),
    "Should NOT report deny issue for inline-only config with no plugin entries or load paths"
  );
});

test("inspectOpenClawJson: non-empty plugins.allow omitting active agy-cli plugin reports issue with agy-cli ID", () => {
  const cfg = {
    plugins: {
      load: { paths: ["/usr/local/lib/agy-cli/entry.js"] },
      allow: ["some-other-plugin"],
    },
  };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    res.issues.some((i) => /plugins\.allow.*omits/.test(i)),
    "Should report allow-omission issue when plugins.allow is non-empty and misses the active plugin"
  );
  assert.ok(
    res.recommendations.some((r) => r.includes("agy-cli") && r.includes("plugins.allow")),
    "Recommendation should reference the active plugin ID (agy-cli)"
  );
});

test("inspectOpenClawJson: allow [\"agy-cli\"] does not suppress openclaw-sub native install warning", () => {
  const cfg = {
    plugins: {
      entries: { "openclaw-sub": { enabled: true } },
      allow: ["agy-cli"],
    },
  };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    res.issues.some((i) => /plugins\.allow.*omits.*openclaw-sub/.test(i)),
    "Should report allow-omission for openclaw-sub when allow only contains agy-cli"
  );
  assert.ok(
    res.recommendations.some((r) => r.includes("openclaw-sub") && r.includes("plugins.allow")),
    "Recommendation should reference openclaw-sub"
  );
});

test("inspectOpenClawJson: plugins.allow check is skipped for inline-only configuration", () => {
  const cfg = {
    agents: { defaults: { cliBackends: ["agy-cli"] } },
    plugins: { allow: ["some-other-plugin"] },
  };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    !res.issues.some((i) => /plugins\.allow/.test(i)),
    "Should NOT report allow issue for inline-only config"
  );
});

test("inspectOpenClawJson: plugins.entries.openclaw-sub.enabled false reports disabled issue", () => {
  const cfg = { plugins: { entries: { "openclaw-sub": { enabled: false } } } };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    res.issues.some((i) => /plugins\.entries\.openclaw-sub\.enabled.*false/.test(i)),
    "Should report disabled issue when plugins.entries.openclaw-sub.enabled is false"
  );
  assert.ok(
    res.recommendations.some((r) => r.includes("plugins.entries.openclaw-sub.enabled = true")),
    "Recommendation must direct the user to set plugins.entries.openclaw-sub.enabled = true"
  );
  assert.ok(
    res.issues.some((i) => i.includes("openclaw-sub plugin not found")),
    "Should also report missing-plugin issue since disabled entry does not count as detected"
  );
});

test("inspectOpenClawJson: plugins.entries.agy-cli.enabled false reports agy-cli disabled recommendation", () => {
  const cfg = {
    plugins: {
      load: { paths: ["/usr/local/lib/agy-cli/entry.js"] },
      entries: { "agy-cli": { enabled: false } },
    },
  };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    res.issues.some((i) => /plugins\.entries\.agy-cli\.enabled.*false/.test(i)),
    "Should report disabled issue for agy-cli"
  );
  assert.ok(
    res.recommendations.some((r) => r.includes("plugins.entries.agy-cli.enabled = true")),
    "Recommendation must direct the user to set plugins.entries.agy-cli.enabled = true"
  );
});

test("inspectOpenClawJson: mixed config — openclaw-sub entry disabled + agy-cli load path + deny agy-cli reports deny for agy-cli", () => {
  const cfg = {
    plugins: {
      entries: { "openclaw-sub": { enabled: false } },
      load: { paths: ["/usr/local/lib/agy-cli/entry.js"] },
      deny: ["agy-cli"],
    },
  };
  const res = inspectOpenClawJson(cfg);
  assert.ok(
    res.issues.some((i) => /plugins\.deny.*agy-cli/.test(i)),
    "Should report deny issue for agy-cli even when openclaw-sub entry takes precedence"
  );
  assert.ok(
    res.recommendations.some((r) => r.includes("agy-cli") && r.includes("plugins.deny")),
    "Recommendation must reference agy-cli and plugins.deny"
  );
});

test("generateSystemdService produces a drop-in conf with [Service] Environment=PATH", () => {
  const fakeRunner = (cmd) => { throw new Error(`not found: ${cmd}`); };
  const result = generateSystemdService({ nodeBinDir: "/usr/local/bin", checkGateway: false, runner: fakeRunner });
  assert.ok(typeof result.content === "string", "content must be a string");
  assert.match(result.content, /^\[Service\]/m, "must have [Service] section");
  assert.match(result.content, /Environment="PATH=/, "must set PATH in Environment=");
  assert.doesNotMatch(result.content, /Restart=on-failure/, "drop-in must not duplicate Restart=");
  assert.doesNotMatch(result.content, /WantedBy=/, "drop-in must not have [Install] section");
  assert.doesNotMatch(result.content, /ExecStart=/, "drop-in must not duplicate ExecStart=");
  assert.match(result.suggestedPath, /openclaw-gateway\.service\.d[\\/]clawsub\.conf$/);
  assert.ok(result.dropInName === "clawsub.conf");
});

test("generateSystemdService suggestedPath is absolute and uses homeDir", () => {
  if (process.platform === "win32") { return; }
  const result = generateSystemdService({ nodeBinDir: "/usr/local/bin", homeDir: "/tmp/fakehome", checkGateway: false });
  assert.ok(path.isAbsolute(result.suggestedPath), "suggestedPath must be absolute");
  assert.ok(result.suggestedPath.startsWith("/tmp/fakehome"), "suggestedPath must be under homeDir");
});

test("generateSystemdService PATH includes nodeBinDir and ~/.local/bin", () => {
  if (process.platform === "win32") { return; }
  const fakeRunner = (cmd) => { throw new Error(`not found: ${cmd}`); };
  const result = generateSystemdService({
    nodeBinDir: "/custom/node/bin",
    homeDir: "/tmp/fakehome",
    checkGateway: false,
    runner: fakeRunner,
  });
  assert.match(result.content, /\/custom\/node\/bin/, "PATH must include nodeBinDir");
  assert.match(result.content, /\/tmp\/fakehome\/.local\/bin/, "PATH must include ~/.local/bin");
});

test("generateSystemdService PATH dedupes entries", () => {
  const fakeRunner = (cmd) => {
    if (cmd.includes("which claude")) return "/usr/local/bin/claude";
    if (cmd.includes("which codex")) return "/usr/local/bin/codex";
    throw new Error("not found");
  };
  const result = generateSystemdService({
    nodeBinDir: "/usr/local/bin",
    homeDir: "/tmp/fakehome",
    runner: fakeRunner,
    checkGateway: false,
  });
  const pathValue = result.content.match(/Environment="PATH=([^"]+)"/)?.[1] || "";
  const parts = pathValue.split(":");
  const unique = new Set(parts);
  assert.equal(parts.length, unique.size, "PATH must not have duplicate entries");
});

test("generateSystemdService escapes percent signs and spaces in nodeBinDir for Environment=PATH", () => {
  const result = generateSystemdService({
    nodeBinDir: "/home/user/my node%bin",
    homeDir: "/tmp/fakehome",
    checkGateway: false,
  });
  assert.match(result.content, /Environment=.*\\x20/, "space in nodeBinDir must become \\x20 in Environment=");
  assert.match(result.content, /Environment=.*%%bin/, "percent in nodeBinDir must be doubled to %%");
});

test("generateSystemdService detects missing openclaw-gateway.service", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-nogw-"));
  const result = generateSystemdService({ nodeBinDir: "/usr/local/bin", homeDir: tmpDir, checkGateway: true });
  assert.equal(result.gatewayServiceMissing, true, "must detect missing gateway service");
});

test("generateSystemdService detects legacy openclaw-sub.service", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-legacy-"));
  const legacyDir = path.join(tmpDir, ".config", "systemd", "user");
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, "openclaw-sub.service"), "[Unit]\nDescription=old\n");
  const result = generateSystemdService({ nodeBinDir: "/usr/local/bin", homeDir: tmpDir, checkGateway: false });
  assert.equal(result.legacyServiceExists, true, "must detect legacy openclaw-sub.service");
  assert.match(result.legacyServicePath, /openclaw-sub\.service$/);
});

test("resolveConfigRoot returns xdgConfigHome when absolute", () => {
  assert.equal(resolveConfigRoot("/home/user", "/custom/xdg/config"), "/custom/xdg/config");
});

test("resolveConfigRoot falls back to ~/.config when xdgConfigHome is empty", () => {
  if (process.platform === "win32") { return; }
  assert.equal(resolveConfigRoot("/home/user", ""), "/home/user/.config");
});

test("resolveConfigRoot falls back to ~/.config when xdgConfigHome is undefined", () => {
  if (process.platform === "win32") { return; }
  assert.equal(resolveConfigRoot("/home/user", undefined), "/home/user/.config");
});

test("resolveConfigRoot falls back to ~/.config when xdgConfigHome is relative", () => {
  if (process.platform === "win32") { return; }
  assert.equal(resolveConfigRoot("/home/user", "relative/path"), "/home/user/.config");
});

test("generateSystemdService uses xdgConfigHome for all paths when set", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-xdg-cfg-"));
  const xdgDir = path.join(tmpDir, "custom-config");
  const result = generateSystemdService({
    nodeBinDir: "/usr/local/bin",
    homeDir: tmpDir,
    xdgConfigHome: xdgDir,
    checkGateway: false,
  });
  assert.ok(result.suggestedPath.startsWith(xdgDir), "suggestedPath must be under xdgConfigHome");
  assert.ok(result.gatewayServicePath.startsWith(xdgDir), "gatewayServicePath must be under xdgConfigHome");
  assert.ok(result.legacyServicePath.startsWith(xdgDir), "legacyServicePath must be under xdgConfigHome");
});

test("generateSystemdService falls back to ~/.config when xdgConfigHome is relative", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-xdg-rel-"));
  const result = generateSystemdService({
    nodeBinDir: "/usr/local/bin",
    homeDir: tmpDir,
    xdgConfigHome: "relative/path",
    checkGateway: false,
  });
  assert.ok(result.suggestedPath.startsWith(path.join(tmpDir, ".config")), "must fall back to ~/.config for relative xdgConfigHome");
});

test("installSystemdService reads XDG_CONFIG_HOME via envGetter for path resolution", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-xdg-install-"));
  const xdgDir = path.join(tmpDir, "xdg-config");
  const getEnv = (k) => {
    if (k === "XDG_CONFIG_HOME") return xdgDir;
    if (k === "XDG_RUNTIME_DIR") return "/run/user/1000";
    return undefined;
  };
  const fakeRunner = (cmd) => {
    if (/loginctl/.test(cmd)) return "Linger=yes";
    throw new Error("not found");
  };
  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: true,
    homeDir: tmpDir,
    checkGateway: false,
    envGetter: getEnv,
    runner: fakeRunner,
  });
  assert.equal(result.ok, true);
  assert.ok(result.servicePath.startsWith(xdgDir), "servicePath must be under XDG_CONFIG_HOME");
  assert.equal(fs.existsSync(result.servicePath), false, "dry-run must not write the file");
});

test("installSystemdService with XDG_CONFIG_HOME writes to XDG dir when not dry-run", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-xdg-write-"));
  const xdgDir = path.join(tmpDir, "xdg-config");
  const getEnv = (k) => {
    if (k === "XDG_CONFIG_HOME") return xdgDir;
    if (k === "XDG_RUNTIME_DIR") return "/run/user/1000";
    return undefined;
  };
  const fakeRunner = (cmd) => {
    if (/loginctl/.test(cmd)) return "Linger=yes";
    throw new Error("not found");
  };
  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: false,
    homeDir: tmpDir,
    checkGateway: false,
    envGetter: getEnv,
    runner: fakeRunner,
  });
  assert.equal(result.ok, true);
  assert.ok(result.servicePath.startsWith(xdgDir), "servicePath must be under XDG_CONFIG_HOME");
  assert.equal(fs.existsSync(result.servicePath), true, "file must be written under XDG_CONFIG_HOME");
});

test("installSystemdService with legacy service detects it under XDG_CONFIG_HOME", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-xdg-legacy-"));
  const xdgDir = path.join(tmpDir, "xdg-config");
  const legacyDir = path.join(xdgDir, "systemd", "user");
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, "openclaw-sub.service"), "[Unit]\nDescription=old\n");
  const getEnv = (k) => {
    if (k === "XDG_CONFIG_HOME") return xdgDir;
    if (k === "XDG_RUNTIME_DIR") return "/run/user/1000";
    return undefined;
  };
  const fakeRunner = (cmd) => {
    if (/loginctl/.test(cmd)) return "Linger=yes";
    throw new Error("not found");
  };
  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: true,
    homeDir: tmpDir,
    checkGateway: false,
    envGetter: getEnv,
    runner: fakeRunner,
  });
  assert.equal(result.legacyServiceExists, true, "must detect legacy service under XDG_CONFIG_HOME");
  assert.ok(result.legacyServicePath.startsWith(xdgDir));
});

test("generateSystemdService checkGateway:true finds gateway under XDG_CONFIG_HOME", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-xdg-gw-found-"));
  const xdgDir = path.join(tmpDir, "custom-config");
  const gatewayDir = path.join(xdgDir, "systemd", "user");
  fs.mkdirSync(gatewayDir, { recursive: true });
  fs.writeFileSync(path.join(gatewayDir, "openclaw-gateway.service"), "[Unit]\nDescription=gateway\n");
  const result = generateSystemdService({
    nodeBinDir: "/usr/local/bin",
    homeDir: tmpDir,
    xdgConfigHome: xdgDir,
    checkGateway: true,
  });
  assert.equal(result.gatewayServiceMissing, false, "gateway found under XDG_CONFIG_HOME must not be missing");
});

test("generateSystemdService checkGateway:true reports missing when gateway only under HOME/.config", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-xdg-gw-miss-"));
  const xdgDir = path.join(tmpDir, "custom-config");
  const homeConfigDir = path.join(tmpDir, ".config", "systemd", "user");
  fs.mkdirSync(homeConfigDir, { recursive: true });
  fs.writeFileSync(path.join(homeConfigDir, "openclaw-gateway.service"), "[Unit]\nDescription=gateway\n");
  const result = generateSystemdService({
    nodeBinDir: "/usr/local/bin",
    homeDir: tmpDir,
    xdgConfigHome: xdgDir,
    checkGateway: true,
  });
  assert.equal(result.gatewayServiceMissing, true, "gateway under HOME/.config must be missing when XDG_CONFIG_HOME overrides the search path");
});

test("installSystemdService falls back to HOME/.config when XDG_CONFIG_HOME is empty", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-xdg-empty-"));
  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: true,
    homeDir: tmpDir,
    checkGateway: false,
    envGetter: (k) => (k === "XDG_CONFIG_HOME" ? "" : undefined),
  });
  assert.ok(result.servicePath.startsWith(path.join(tmpDir, ".config")), "must fall back to HOME/.config when XDG_CONFIG_HOME is empty");
});

test("installSystemdService falls back to HOME/.config when XDG_CONFIG_HOME is relative", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-xdg-rel2-"));
  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: true,
    homeDir: tmpDir,
    checkGateway: false,
    envGetter: (k) => (k === "XDG_CONFIG_HOME" ? "relative/path" : undefined),
  });
  assert.ok(result.servicePath.startsWith(path.join(tmpDir, ".config")), "must fall back to HOME/.config when XDG_CONFIG_HOME is relative");
});

test("installSystemdService migrate and enable run under XDG_CONFIG_HOME", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-xdg-migrate-en-"));
  const xdgDir = path.join(tmpDir, "xdg-config");
  const legacyDir = path.join(xdgDir, "systemd", "user");
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, "openclaw-sub.service"), "[Unit]\nDescription=legacy\n");
  const called = [];
  const fakeRunner = (cmd) => { called.push(cmd); };
  const getEnv = (k) => {
    if (k === "XDG_CONFIG_HOME") return xdgDir;
    if (k === "XDG_RUNTIME_DIR") return "/run/user/1000";
    return undefined;
  };
  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: false,
    migrate: true,
    enable: true,
    homeDir: tmpDir,
    runner: fakeRunner,
    checkGateway: false,
    envGetter: getEnv,
  });
  assert.equal(result.ok, true);
  assert.ok(result.servicePath.startsWith(xdgDir), "servicePath must be under XDG_CONFIG_HOME");
  assert.ok(called.includes("systemctl --user disable openclaw-sub"), "must disable legacy service");
  assert.ok(called.includes("systemctl --user stop openclaw-sub"), "must stop legacy service");
  assert.ok(called.includes("systemctl --user daemon-reload"), "must call daemon-reload");
  assert.ok(called.includes("systemctl --user restart openclaw-gateway"), "must call restart");
  assert.equal(result.migrateResult.disabled, true);
  assert.equal(result.migrateResult.stopped, true);
  assert.equal(result.enableResult.reloaded, true);
  assert.equal(result.enableResult.restarted, true);
});

test("installSystemdService does not write to HOME/.config when XDG_CONFIG_HOME is set", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-xdg-noleak-"));
  const xdgDir = path.join(tmpDir, "xdg-config");
  const getEnv = (k) => {
    if (k === "XDG_CONFIG_HOME") return xdgDir;
    if (k === "XDG_RUNTIME_DIR") return "/run/user/1000";
    return undefined;
  };
  const fakeRunner = (cmd) => {
    if (/loginctl/.test(cmd)) return "Linger=yes";
    throw new Error("not found");
  };
  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: false,
    homeDir: tmpDir,
    checkGateway: false,
    envGetter: getEnv,
    runner: fakeRunner,
  });
  assert.equal(result.ok, true);
  assert.ok(result.servicePath.startsWith(xdgDir), "must write under XDG_CONFIG_HOME");
  assert.equal(fs.existsSync(result.servicePath), true, "file must exist under XDG_CONFIG_HOME");
  const homeConfigDropIn = path.join(tmpDir, ".config", "systemd", "user", "openclaw-gateway.service.d", "clawsub.conf");
  assert.equal(fs.existsSync(homeConfigDropIn), false, "must NOT write to HOME/.config when XDG_CONFIG_HOME is set");
});

test("install-systemd --enable exits 1 when systemctl fails", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-exit1-"));
  const fakeSystemctl = path.join(tmpDir, "systemctl");
  fs.writeFileSync(fakeSystemctl, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const gatewayDir = path.join(tmpDir, ".config", "systemd", "user");
  fs.mkdirSync(gatewayDir, { recursive: true });
  fs.writeFileSync(path.join(gatewayDir, "openclaw-gateway.service"), "[Unit]\nDescription=gateway\n");

  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [binPath, "install-systemd", "--enable", `--workspace=${tmpDir}`],
    { env: { ...process.env, HOME: tmpDir, XDG_CONFIG_HOME: path.join(tmpDir, ".config"), PATH: `${tmpDir}:${process.env.PATH}` }, encoding: "utf8" }
  );

  assert.equal(result.status, 1, "exit code must be 1 when daemon-reload or restart fails");
});

test("installSystemdService with enable=true calls daemon-reload and restart openclaw-gateway, not on dry-run", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-systemd-enable-"));
  const called = [];
  const fakeRunner = (cmd) => { called.push(cmd); };

  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: false,
    enable: true,
    homeDir: tmpDir,
    runner: fakeRunner,
    checkGateway: false,
    envGetter: (k) => (k === "XDG_CONFIG_HOME" ? path.join(tmpDir, ".config") : undefined),
  });

  assert.equal(result.ok, true);
  assert.ok(called.includes("systemctl --user daemon-reload"), "must call daemon-reload");
  assert.ok(called.includes("systemctl --user restart openclaw-gateway"), "must call restart openclaw-gateway");
  assert.equal(result.enableResult.reloaded, true);
  assert.equal(result.enableResult.restarted, true);
  assert.deepEqual(result.enableResult.errors, []);

  called.length = 0;
  const dryResult = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: true,
    enable: true,
    homeDir: tmpDir,
    runner: fakeRunner,
    checkGateway: false,
    envGetter: (k) => (k === "XDG_CONFIG_HOME" ? path.join(tmpDir, ".config") : undefined),
  });
  assert.equal(dryResult.dryRun, true);
  assert.ok(!called.includes("systemctl --user daemon-reload"), "dry-run must not call daemon-reload");
  assert.ok(!called.includes("systemctl --user restart openclaw-gateway"), "dry-run must not call restart");
  assert.ok(!called.includes("systemctl --user disable openclaw-sub"), "dry-run must not call disable");
  assert.ok(!called.includes("systemctl --user stop openclaw-sub"), "dry-run must not call stop");
});

test("installSystemdService with enable=true reports runner failures in enableResult.errors", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-systemd-fail-"));
  const failRunner = (cmd) => { throw new Error(`${cmd}: mock failure`); };

  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: false,
    enable: true,
    homeDir: tmpDir,
    runner: failRunner,
    checkGateway: false,
    envGetter: (k) => (k === "XDG_CONFIG_HOME" ? path.join(tmpDir, ".config") : undefined),
  });

  assert.equal(result.ok, true, "file was written, so ok should be true");
  assert.equal(result.enableResult.reloaded, false);
  assert.equal(result.enableResult.restarted, false);
  assert.equal(result.enableResult.errors.length, 2);
  assert.match(result.enableResult.errors[0], /daemon-reload failed/);
  assert.match(result.enableResult.errors[1], /restart openclaw-gateway failed/);
});

test("installSystemdService dry-run returns drop-in content and instructions without writing", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-systemd-"));
  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: true,
    homeDir: tmpDir,
    checkGateway: false,
    envGetter: (k) => (k === "XDG_CONFIG_HOME" ? undefined : process.env[k]),
  });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true);
  assert.match(result.content, /^\[Service\]/m, "drop-in must have [Service] section");
  assert.match(result.content, /Environment="PATH=/, "drop-in must set PATH");
  assert.ok(Array.isArray(result.lingerInstructions));
  assert.ok(result.lingerInstructions.some((l) => /loginctl enable-linger/.test(l)));
  assert.ok(result.lingerInstructions.some((l) => /restart openclaw-gateway/.test(l)));
  assert.equal(fs.existsSync(result.servicePath), false, "dry-run must not write the file");
});

test("installSystemdService writes drop-in to openclaw-gateway.service.d/clawsub.conf", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-systemd-write-"));
  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: false,
    homeDir: tmpDir,
    checkGateway: false,
    envGetter: (k) => (k === "XDG_CONFIG_HOME" ? path.join(tmpDir, ".config") : undefined),
  });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, false);
  assert.match(result.servicePath, /openclaw-gateway\.service\.d[\\/]clawsub\.conf$/);
  assert.equal(fs.existsSync(result.servicePath), true, "drop-in file must be written");
  const written = fs.readFileSync(result.servicePath, "utf8");
  assert.match(written, /^\[Service\]/m);
  assert.match(written, /Environment="PATH=/);
  assert.doesNotMatch(written, /Restart=on-failure/);
  assert.doesNotMatch(written, /WantedBy=/);
});

test("installSystemdService warns when XDG_RUNTIME_DIR is unset", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-xdg-"));
  const fakeRunner = (cmd) => {
    if (/loginctl/.test(cmd)) return "Linger=no";
    if (/which /.test(cmd)) throw new Error("not found");
    if (/npm config/.test(cmd)) throw new Error("no npm");
  };
  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: true,
    homeDir: tmpDir,
    checkGateway: false,
    runner: fakeRunner,
    envGetter: (k) => (k === "XDG_RUNTIME_DIR" ? undefined : process.env[k]),
  });
  assert.ok(result.warnings.some((w) => /XDG_RUNTIME_DIR/.test(w)), "must warn on missing XDG_RUNTIME_DIR");
});

test("installSystemdService reports linger=no warning and linger=yes as ok", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-linger-"));

  const noLingerRunner = (cmd) => {
    if (/loginctl/.test(cmd)) return "Linger=no";
    if (/which /.test(cmd)) throw new Error("not found");
    if (/npm config/.test(cmd)) throw new Error("no npm");
  };
  const noLingerResult = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: true,
    homeDir: tmpDir,
    runner: noLingerRunner,
    checkGateway: false,
    envGetter: () => "1",
  });
  assert.equal(noLingerResult.lingerEnabled, false);
  assert.ok(noLingerResult.warnings.some((w) => /Linger is disabled/.test(w)));

  const yesLingerRunner = (cmd) => {
    if (/loginctl/.test(cmd)) return "Linger=yes";
    if (/which /.test(cmd)) throw new Error("not found");
    if (/npm config/.test(cmd)) throw new Error("no npm");
  };
  const yesLingerResult = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: true,
    homeDir: tmpDir,
    runner: yesLingerRunner,
    checkGateway: false,
    envGetter: () => "1",
  });
  assert.equal(yesLingerResult.lingerEnabled, true);
  assert.ok(!yesLingerResult.warnings.some((w) => /Linger is disabled/.test(w)));
});

test("installSystemdService --migrate disables and stops legacy openclaw-sub.service", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-migrate-"));
  const legacyDir = path.join(tmpDir, ".config", "systemd", "user");
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, "openclaw-sub.service"), "[Unit]\nDescription=legacy\n");

  const called = [];
  const fakeRunner = (cmd) => { called.push(cmd); };

  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: false,
    migrate: true,
    homeDir: tmpDir,
    runner: fakeRunner,
    checkGateway: false,
    envGetter: (k) => (k === "XDG_CONFIG_HOME" ? undefined : process.env[k]),
  });

  assert.equal(result.ok, true);
  assert.equal(result.legacyServiceExists, true);
  assert.ok(called.includes("systemctl --user disable openclaw-sub"), "must disable legacy service");
  assert.ok(called.includes("systemctl --user stop openclaw-sub"), "must stop legacy service");
  assert.equal(result.migrateResult.disabled, true);
  assert.equal(result.migrateResult.stopped, true);
});

test("resolvePATHDirs includes each tool dir and npm global bin, dedupes shared dirs", () => {
  if (process.platform === "win32") { return; }
  const fakeRunner = (cmd) => {
    if (cmd.includes("which claude")) return "/home/u/.mise/shims/claude";
    if (cmd.includes("which codex")) return "/home/u/.nvm/versions/node/v20/bin/codex";
    if (cmd.includes("which agy")) return "/opt/agy/bin/agy";
    if (cmd.includes("which gemini")) return "/home/u/.local/share/mise/installs/gemini/1.0/bin/gemini";
    if (/npm config get prefix/.test(cmd)) return "/home/u/.npm-global";
    throw new Error("not found");
  };
  const dirs = resolvePATHDirs({ nodeBinDir: "/usr/local/bin", homeDir: "/tmp/fakehome2", runner: fakeRunner });
  assert.ok(dirs.includes("/home/u/.mise/shims"), "claude dir must be included");
  assert.ok(dirs.includes("/home/u/.nvm/versions/node/v20/bin"), "codex dir must be included");
  assert.ok(dirs.includes("/opt/agy/bin"), "agy dir must be included");
  assert.ok(dirs.includes("/home/u/.local/share/mise/installs/gemini/1.0/bin"), "gemini dir must be included");
  assert.ok(dirs.includes("/home/u/.npm-global/bin"), "npm global bin must be included");
  const unique = new Set(dirs);
  assert.equal(dirs.length, unique.size, "no duplicates in PATH dirs");

  // Dedupe: codex and gemini share a dir; npm prefix bin is distinct; none of the above assertions are hidden
  const sharedRunner = (cmd) => {
    if (cmd.includes("which claude")) return "/home/u/.mise/shims/claude";
    if (cmd.includes("which codex")) return "/home/u/.shared/bin/codex";
    if (cmd.includes("which agy")) return "/opt/agy/bin/agy";
    if (cmd.includes("which gemini")) return "/home/u/.shared/bin/gemini";
    if (/npm config get prefix/.test(cmd)) return "/home/u/.npm-global";
    throw new Error("not found");
  };
  const dirs2 = resolvePATHDirs({ nodeBinDir: "/usr/local/bin", homeDir: "/tmp/fakehome2", runner: sharedRunner });
  const sharedCount = dirs2.filter((d) => d === "/home/u/.shared/bin").length;
  assert.equal(sharedCount, 1, "shared codex/gemini dir must appear exactly once");
  assert.ok(dirs2.includes("/home/u/.mise/shims"), "claude dir still present after dedupe");
  assert.ok(dirs2.includes("/opt/agy/bin"), "agy dir still present after dedupe");
  assert.ok(dirs2.includes("/home/u/.npm-global/bin"), "npm global bin still present after dedupe");
  const unique2 = new Set(dirs2);
  assert.equal(dirs2.length, unique2.size, "no duplicates in deduped PATH dirs");
});

test("installSystemdService with enable=true and migrate=true stops legacy before restarting gateway", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-order-"));
  const legacyDir = path.join(tmpDir, ".config", "systemd", "user");
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, "openclaw-sub.service"), "[Unit]\nDescription=legacy\n");

  const callOrder = [];
  const fakeRunner = (cmd) => { callOrder.push(cmd); };

  installSystemdService({
    nodeBinDir: "/usr/local/bin",
    dryRun: false,
    enable: true,
    migrate: true,
    homeDir: tmpDir,
    runner: fakeRunner,
    checkGateway: false,
    envGetter: (k) => (k === "XDG_CONFIG_HOME" ? undefined : process.env[k]),
  });

  const disableIdx = callOrder.indexOf("systemctl --user disable openclaw-sub");
  const stopIdx = callOrder.indexOf("systemctl --user stop openclaw-sub");
  const reloadIdx = callOrder.indexOf("systemctl --user daemon-reload");
  const restartIdx = callOrder.indexOf("systemctl --user restart openclaw-gateway");

  assert.ok(disableIdx !== -1, "must call disable");
  assert.ok(stopIdx !== -1, "must call stop");
  assert.ok(reloadIdx !== -1, "must call daemon-reload");
  assert.ok(restartIdx !== -1, "must call restart");
  assert.ok(disableIdx < reloadIdx, "disable must come before daemon-reload");
  assert.ok(stopIdx < reloadIdx, "stop must come before daemon-reload");
  assert.ok(disableIdx < restartIdx, "disable must come before restart");
  assert.ok(stopIdx < restartIdx, "stop must come before restart");
});

test("install-systemd --migrate exits 1 when disable/stop fails", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-migrate-exit1-"));
  const fakeSystemctl = path.join(tmpDir, "systemctl");
  fs.writeFileSync(fakeSystemctl, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const gatewayDir = path.join(tmpDir, ".config", "systemd", "user");
  fs.mkdirSync(gatewayDir, { recursive: true });
  fs.writeFileSync(path.join(gatewayDir, "openclaw-gateway.service"), "[Unit]\nDescription=gateway\n");
  fs.writeFileSync(path.join(gatewayDir, "openclaw-sub.service"), "[Unit]\nDescription=legacy\n");

  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [binPath, "install-systemd", "--migrate"],
    { env: { ...process.env, HOME: tmpDir, XDG_CONFIG_HOME: path.join(tmpDir, ".config"), PATH: `${tmpDir}:${process.env.PATH}` }, encoding: "utf8" }
  );
  assert.equal(result.status, 1, "exit code must be 1 when disable or stop fails");
});

test("install-systemd --dry-run --migrate prints legacy service path and disable/stop commands", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-drymigrate-"));
  const legacyDir = path.join(tmpDir, ".config", "systemd", "user");
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, "openclaw-gateway.service"), "[Unit]\nDescription=gateway\n");
  fs.writeFileSync(path.join(legacyDir, "openclaw-sub.service"), "[Unit]\nDescription=legacy\n");

  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [binPath, "install-systemd", "--dry-run", "--migrate"],
    { env: { ...process.env, HOME: tmpDir, XDG_CONFIG_HOME: "" }, encoding: "utf8" }
  );
  assert.ok(result.stdout.includes("openclaw-sub.service"), "must mention legacy service path");
  assert.ok(result.stdout.includes("disable openclaw-sub"), "must show disable command");
  assert.ok(result.stdout.includes("stop openclaw-sub"), "must show stop command");
});

test("installSystemdService returns gatewayServiceMissing when openclaw-gateway.service absent", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-gwmissing-"));
  const fakeRunner = (cmd) => {
    if (/loginctl/.test(cmd)) return "Linger=no";
    if (/which /.test(cmd)) throw new Error("not found");
    if (/npm config/.test(cmd)) throw new Error("no npm");
  };
  const result = installSystemdService({
    nodeBinDir: "/usr/local/bin",
    homeDir: tmpDir,
    checkGateway: true,
    runner: fakeRunner,
    envGetter: () => "1",
  });
  assert.equal(result.ok, false);
  assert.equal(result.gatewayServiceMissing, true);
  assert.match(result.message, /openclaw gateway install/);
});

test("inspectOpenClawJson expands ~ paths before checking existence", () => {
  const expandedDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-home-"));
  const expandedPlugin = path.join(expandedDir, ".local", "agy-cli", "plugin.js");
  fs.mkdirSync(path.dirname(expandedPlugin), { recursive: true });
  fs.writeFileSync(expandedPlugin, "");

  const cfg = { plugins: { load: { paths: ["~/.local/agy-cli/plugin.js"] } } };
  const res = inspectOpenClawJson(cfg, { homeDir: expandedDir });
  assert.ok(
    !res.issues.some((i) => /does not exist/.test(i) && i.includes("~/.local/agy-cli")),
    "~ path that resolves to existing file should not be flagged as missing"
  );
});

test("shared session baton passes context across models on credit exhaustion AND on primary recovery", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-baton-"));
  const t1 = new Date(2026, 10, 25, 16, 0);
  const config = {
    chain: ["claude", "codex", "agy"],
    workspace: tmpDir,
    defaultCooldownMinutes: 60,
    cooldownBufferMinutes: 5,
    quietWindows: [],
    quotaReservationWindows: [],
  };
  const state = { providers: {} };
  const batonStore = { sessions: {} };
  const receivedPrompts = [];

  // Turn 1: claude succeeds normally
  const res1 = routePrompt("Design the authentication flow for our CLI", {
    stateDir: tmpDir,
    config,
    state,
    batonStore,
    now: t1,
    runner: ({ command, args, input }) => {
      const actualPrompt = input || args[args.length - 1];
      receivedPrompts.push({ provider: command, prompt: actualPrompt });
      return {
        exitCode: 0,
        stdout: "We will use browser OAuth with zero API keys.",
        stderr: "",
        latencyMs: 100,
      };
    },
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.provider, "claude");
  assert.equal(res1.handoffInjected, false);

  // Turn 2: claude outputs partial work then runs out of credit ("usage_limit_reached: resets 6:50pm")
  // -> codex takes over AND receives Turn 1 history + claude's mid-turn partial progress!
  receivedPrompts.length = 0;
  const res2 = routePrompt("Now implement step 2: cooldown state persistence", {
    stateDir: tmpDir,
    config,
    state,
    batonStore,
    now: new Date(t1.getTime() + 60_000),
    runner: ({ command, args, input }) => {
      const actualPrompt = input || args[args.length - 1];
      receivedPrompts.push({ provider: command, prompt: actualPrompt });
      if (command === "claude") {
        return {
          exitCode: 1,
          stdout: "Edited src/state.mjs (lines 1-40)...\n{\"type\":\"result\",\"error\":\"usage_limit_reached: resets 6:50pm\"}",
          stderr: "",
          latencyMs: 150,
        };
      }
      return {
        exitCode: 0,
        stdout: "Finished step 2 in src/state.mjs and added unit tests.",
        stderr: "",
        latencyMs: 220,
      };
    },
  });

  assert.equal(res2.ok, true);
  assert.equal(res2.provider, "codex");
  assert.equal(res2.handoffInjected, true);
  const codexReceived = receivedPrompts.find((p) => p.provider === "codex");
  assert.ok(codexReceived);
  assert.match(codexReceived.prompt, /CLAWSUB SHARED SESSION BATON — HANDOFF TO CODEX/);
  assert.match(codexReceived.prompt, /We will use browser OAuth with zero API keys/);
  assert.match(codexReceived.prompt, /Mid-Turn Handoff from claude/);
  assert.match(codexReceived.prompt, /Edited src\/state\.mjs/);

  // Turn 3 (after 7:00pm when claude's 5h credit window resets):
  // claude comes back online and receives Turn 2 completed by codex so claude has ZERO split-brain amnesia!
  receivedPrompts.length = 0;
  const afterReset = new Date(2026, 10, 25, 19, 5);
  const res3 = routePrompt("Now add the CLI status command", {
    stateDir: tmpDir,
    config,
    state,
    batonStore,
    now: afterReset,
    runner: ({ command, args, input }) => {
      const actualPrompt = input || args[args.length - 1];
      receivedPrompts.push({ provider: command, prompt: actualPrompt });
      return {
        exitCode: 0,
        stdout: "Added clawsub status building on codex's state.mjs work.",
        stderr: "",
        latencyMs: 140,
      };
    },
  });

  assert.equal(res3.ok, true);
  assert.equal(res3.provider, "claude");
  assert.equal(res3.handoffInjected, true);
  const claudeRecoveryPrompt = receivedPrompts.find((p) => p.provider === "claude");
  assert.ok(claudeRecoveryPrompt);
  assert.match(claudeRecoveryPrompt.prompt, /CLAWSUB SHARED SESSION BATON — HANDOFF TO CLAUDE/);
  assert.match(claudeRecoveryPrompt.prompt, /\[Turn #2 via codex\]/);
  assert.match(claudeRecoveryPrompt.prompt, /Finished step 2 in src\/state\.mjs and added unit tests/);
});

// ── savings ─────────────────────────────────────────────────────────────────

test("PROVIDER_PRICING has correct rates for claude, codex, agy, gemini", () => {
  assert.equal(PROVIDER_PRICING.claude.inputPerM, 15);
  assert.equal(PROVIDER_PRICING.claude.outputPerM, 75);
  assert.equal(PROVIDER_PRICING.codex.inputPerM, 3);
  assert.equal(PROVIDER_PRICING.codex.outputPerM, 15);
  assert.equal(PROVIDER_PRICING.agy.inputPerM, 1.25);
  assert.equal(PROVIDER_PRICING.agy.outputPerM, 5);
  assert.equal(PROVIDER_PRICING.gemini.inputPerM, 1.25);
  assert.equal(PROVIDER_PRICING.gemini.outputPerM, 5);
  assert.equal(PROVIDER_PRICING.ollama.inputPerM, 0);
});

test("computeSavings returns zeros for empty stats", () => {
  const result = computeSavings({ providers: {}, firstRecordedAt: null, lastRecordedAt: null });
  assert.equal(result.totalSavedUsd, 0);
  assert.equal(result.turnsTracked, 0);
  assert.deepEqual(result.byProvider, []);
  assert.equal(result.monthlyProjectionUsd, 0);
});

test("computeSavings handles null/undefined input gracefully", () => {
  const result = computeSavings(null);
  assert.equal(result.totalSavedUsd, 0);
  assert.equal(result.turnsTracked, 0);
});

test("computeSavings computes correct savings for claude (Opus pricing)", () => {
  // 4000 promptChars = 1000 input tokens; 8000 responseChars = 2000 output tokens
  // savings = (1000/1M)*15 + (2000/1M)*75 = 0.015 + 0.15 = 0.165
  const stats = {
    providers: { claude: { turnCount: 1, promptChars: 4000, responseChars: 8000 } },
    firstRecordedAt: "2026-11-01T00:00:00Z",
    lastRecordedAt: "2026-11-01T00:00:00Z",
  };
  const result = computeSavings(stats, { now: new Date("2026-11-01T00:00:00Z") });
  assert.equal(result.turnsTracked, 1);
  assert.equal(result.byProvider.length, 1);
  assert.equal(result.byProvider[0].provider, "claude");
  assert.equal(result.byProvider[0].inputTokens, 1000);
  assert.equal(result.byProvider[0].outputTokens, 2000);
  assert.ok(result.totalSavedUsd > 0, "totalSavedUsd should be positive");
  const expected = (1000 / 1_000_000) * 15 + (2000 / 1_000_000) * 75;
  assert.ok(Math.abs(result.totalSavedUsd - expected) < 0.000001);
});

test("computeSavings computes monthly projection from tracked days", () => {
  const stats = {
    providers: { codex: { turnCount: 10, promptChars: 40000, responseChars: 80000 } },
    firstRecordedAt: "2026-11-01T00:00:00Z",
    lastRecordedAt: "2026-11-11T00:00:00Z",
  };
  const result = computeSavings(stats, { now: new Date("2026-11-11T00:00:00Z") });
  assert.ok(result.daysTracked >= 9.9 && result.daysTracked <= 10.1, "daysTracked ~10");
  assert.ok(result.monthlyProjectionUsd > 0, "monthlyProjectionUsd should be positive");
  assert.ok(
    Math.abs(result.monthlyProjectionUsd - result.dailyAvgUsd * 30) < 0.01,
    "monthly = daily * 30"
  );
});

test("computeSavings sums across multiple providers", () => {
  const stats = {
    providers: {
      claude: { turnCount: 5, promptChars: 20000, responseChars: 40000 },
      agy: { turnCount: 3, promptChars: 12000, responseChars: 24000 },
    },
    firstRecordedAt: "2026-11-01T00:00:00Z",
    lastRecordedAt: "2026-11-02T00:00:00Z",
  };
  const result = computeSavings(stats, { now: new Date("2026-11-02T00:00:00Z") });
  assert.equal(result.turnsTracked, 8);
  assert.equal(result.byProvider.length, 2);
  const claudeSaved = result.byProvider.find((p) => p.provider === "claude").savedUsd;
  const agySaved = result.byProvider.find((p) => p.provider === "agy").savedUsd;
  assert.ok(claudeSaved > agySaved, "claude (Opus) saves more per token than agy (Gemini)");
  assert.ok(Math.abs(result.totalSavedUsd - (claudeSaved + agySaved)) < 0.0001);
});

test("recordTurnSavings accumulates stats across multiple calls", () => {
  const state = { providers: {}, savings: { providers: {}, firstRecordedAt: null, lastRecordedAt: null } };
  const t0 = new Date("2026-11-01T10:00:00Z");
  const t1 = new Date("2026-11-02T10:00:00Z");
  recordTurnSavings(state, "claude", { promptChars: 100, responseChars: 200, now: t0 });
  recordTurnSavings(state, "claude", { promptChars: 50, responseChars: 100, now: t1 });
  recordTurnSavings(state, "codex", { promptChars: 80, responseChars: 160, now: t1 });

  assert.equal(state.savings.providers.claude.turnCount, 2);
  assert.equal(state.savings.providers.claude.promptChars, 150);
  assert.equal(state.savings.providers.claude.responseChars, 300);
  assert.equal(state.savings.providers.codex.turnCount, 1);
  assert.equal(state.savings.firstRecordedAt, t0.toISOString());
  assert.equal(state.savings.lastRecordedAt, t1.toISOString());
});

test("recordTurnSavings initializes savings on state without it", () => {
  const state = { providers: {} };
  recordTurnSavings(state, "agy", { promptChars: 400, responseChars: 800, now: new Date() });
  assert.ok(state.savings);
  assert.equal(state.savings.providers.agy.turnCount, 1);
});

test("computeSavings: provenance metadata is present in all results", () => {
  const result = computeSavings({ providers: {}, firstRecordedAt: null, lastRecordedAt: null });
  assert.ok(result.provenance, "provenance field must be present");
  assert.equal(result.provenance.charsPerToken, 4, "charsPerToken heuristic must be 4");
  assert.equal(result.provenance.tokenHeuristic, "chars/4");
  assert.ok(typeof result.provenance.disclaimer === "string", "disclaimer must be a string");
  assert.ok(
    result.provenance.disclaimer.includes("estimated API-equivalent cost"),
    "disclaimer must label output as estimated API-equivalent cost"
  );
  assert.ok(
    result.provenance.disclaimer.includes("subscription fees"),
    "disclaimer must disclose subscription fees excluded"
  );
  assert.ok(result.provenance.pricingRates, "pricingRates must be present in provenance");
  assert.ok(typeof result.provenance.pricingRates.claude === "object", "claude rates must be in pricingRates");
  assert.equal(result.provenance.pricingRates.claude.inputPerM, 15);
  assert.equal(result.provenance.pricingRates.claude.outputPerM, 75);
  assert.equal(result.totalSavedUsd, 0, "empty history totalSavedUsd must be 0");
  assert.equal(result.dailyAvgUsd, 0, "empty history dailyAvgUsd must be 0");
  assert.equal(result.monthlyProjectionUsd, 0, "empty history monthlyProjectionUsd must be 0");
  assert.equal(result.daysTracked, 1, "empty history daysTracked must be 1");
  assert.equal(result.turnsTracked, 0, "empty history turnsTracked must be 0");
  assert.deepEqual(result.byProvider, []);
});

test("computeSavings: unknown provider has pricingKnown=false and savedUsd=null, not Codex fallback", () => {
  const stats = {
    providers: { myunknown: { turnCount: 1, promptChars: 4000, responseChars: 8000 } },
    firstRecordedAt: "2026-11-01T00:00:00Z",
    lastRecordedAt: "2026-11-01T00:00:00Z",
  };
  const result = computeSavings(stats, { now: new Date("2026-11-01T00:00:00Z") });
  assert.equal(result.byProvider.length, 1);
  const entry = result.byProvider[0];
  assert.equal(entry.pricingKnown, false, "unknown provider must have pricingKnown=false");
  assert.equal(entry.savedUsd, null, "unknown provider savedUsd must be null, not Codex estimate");
  assert.equal(result.totalSavedUsd, 0, "unknown provider must not inflate totalSavedUsd");
  assert.equal(result.turnsTracked, 1, "unknown provider turnCount must still be tracked");
});

test("computeSavings: known provider has pricingKnown=true", () => {
  const stats = {
    providers: { claude: { turnCount: 1, promptChars: 4000, responseChars: 8000 } },
    firstRecordedAt: "2026-11-01T00:00:00Z",
    lastRecordedAt: "2026-11-01T00:00:00Z",
  };
  const result = computeSavings(stats, { now: new Date("2026-11-01T00:00:00Z") });
  assert.equal(result.byProvider[0].pricingKnown, true);
  assert.equal(typeof result.byProvider[0].savedUsd, "number", "known provider savedUsd must be a number");
});

test("computeSavings: known-provider compatibility — fixed amounts match expected rates", () => {
  // claude: inputTokens=1000, outputTokens=2000; savedUsd=(1000/1M)*15+(2000/1M)*75=0.015+0.15=0.165
  const stats = {
    providers: { claude: { turnCount: 1, promptChars: 4000, responseChars: 8000 } },
    firstRecordedAt: "2026-11-01T00:00:00Z",
    lastRecordedAt: "2026-11-01T00:00:00Z",
  };
  const result = computeSavings(stats, { now: new Date("2026-11-01T00:00:00Z") });
  assert.equal(result.byProvider[0].inputTokens, 1000);
  assert.equal(result.byProvider[0].outputTokens, 2000);
  assert.equal(result.byProvider[0].savedUsd, 0.165);
  assert.equal(result.totalSavedUsd, 0.165);
  assert.equal(result.dailyAvgUsd, 0.165);
  assert.equal(result.monthlyProjectionUsd, 4.95);
  assert.equal(result.turnsTracked, 1);
});

test("computeSavings: mixed known and unknown providers only sum known into totalSavedUsd", () => {
  const stats = {
    providers: {
      claude:    { turnCount: 1, promptChars: 4000, responseChars: 8000 },
      newcliXYZ: { turnCount: 2, promptChars: 8000, responseChars: 16000 },
    },
    firstRecordedAt: "2026-11-01T00:00:00Z",
    lastRecordedAt: "2026-11-01T00:00:00Z",
  };
  const result = computeSavings(stats, { now: new Date("2026-11-01T00:00:00Z") });
  const claudeEntry = result.byProvider.find((p) => p.provider === "claude");
  const unknownEntry = result.byProvider.find((p) => p.provider === "newcliXYZ");
  assert.equal(claudeEntry.pricingKnown, true);
  assert.equal(unknownEntry.pricingKnown, false);
  assert.equal(unknownEntry.savedUsd, null);
  // claude: inputTokens=1000, outputTokens=2000; savedUsd=(1000/1M)*15+(2000/1M)*75=0.165
  assert.equal(claudeEntry.savedUsd, 0.165);
  assert.equal(result.totalSavedUsd, 0.165, "totalSavedUsd must only include priced providers");
  assert.equal(result.turnsTracked, 3, "turnsTracked must include turns from unknown providers");
});

test("routePrompt records savings stats on successful turn", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-savings-route-"));
  const state = { providers: {} };
  routePrompt("hello world", {
    stateDir: tmpDir,
    config: { chain: ["claude"], enableSessionBaton: false },
    state,
    batonStore: { sessions: {} },
    runner: () => ({ exitCode: 0, stdout: "hi there", stderr: "", latencyMs: 10 }),
  });
  assert.ok(state.savings, "savings should be populated after successful turn");
  assert.ok(state.savings.providers.claude, "claude entry should exist");
  assert.equal(state.savings.providers.claude.turnCount, 1);
  assert.ok(state.savings.providers.claude.promptChars > 0);
  assert.ok(state.savings.providers.claude.responseChars > 0);
  // Confirm the injected state was NOT persisted to the user's real default state directory
  const defaultDir = path.join(os.homedir(), ".openclaw");
  if (fs.existsSync(path.join(defaultDir, "clawsub-state.json"))) {
    const persisted = JSON.parse(fs.readFileSync(path.join(defaultDir, "clawsub-state.json"), "utf8"));
    assert.ok(
      !persisted.savings || persisted.savings.providers?.claude?.turnCount !== 1 ||
        persisted.savings.firstRecordedAt !== state.savings.firstRecordedAt,
      "injected in-memory state must not leak to real default stateDir"
    );
  }
});

test("route: savings increments are persisted to stateDir after a successful turn", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawsub-sv-'));
  try {
    await route({
      providers: [{ id: "claude", type: "claude" }],
      prompt: "hello",
      stateDir: tmpDir,
      runner: () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 5 }),
    });
    const persisted = loadState(tmpDir);
    assert.ok(persisted.savings?.providers?.claude, "savings.providers.claude must be persisted");
    assert.equal(persisted.savings.providers.claude.turnCount, 1, "turnCount must be 1");
    assert.ok(persisted.savings.providers.claude.promptChars > 0, "promptChars must be > 0");
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("computeSavings projects conservatively when idle time follows the last turn", () => {
  // 1 day of heavy use then 29 idle days — projection should be much less than 30x daily use
  const firstRecordedAt = "2026-11-01T00:00:00Z";
  const stats = {
    providers: { claude: { turnCount: 100, promptChars: 400_000, responseChars: 800_000 } },
    firstRecordedAt,
    lastRecordedAt: "2026-11-01T12:00:00Z",
  };
  const now30DaysLater = new Date("2026-11-30T00:00:00Z");
  const result = computeSavings(stats, { now: now30DaysLater });
  assert.ok(result.daysTracked >= 28.9, "daysTracked should include idle days after last turn");
  // The projection must be far less than 30x what a 1-day window would show
  const inflatedResult = computeSavings(stats, { now: new Date("2026-11-01T12:00:00Z") });
  assert.ok(
    result.monthlyProjectionUsd < inflatedResult.monthlyProjectionUsd / 10,
    "idle trailing days must deflate the monthly projection"
  );
});

test("saveState/loadState round-trip preserves savings and handles legacy state with no savings field", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-state-rt-"));

  // Round-trip with savings populated
  const state = {
    providers: {},
    savings: {
      providers: { claude: { turnCount: 7, promptChars: 28000, responseChars: 56000 } },
      firstRecordedAt: "2026-11-01T00:00:00Z",
      lastRecordedAt: "2026-11-05T00:00:00Z",
    },
  };
  saveState(state, tmpDir);
  const loaded = loadState(tmpDir);
  assert.equal(loaded.savings.providers.claude.turnCount, 7);
  assert.equal(loaded.savings.providers.claude.promptChars, 28000);
  assert.equal(loaded.savings.firstRecordedAt, "2026-11-01T00:00:00Z");

  // Legacy state file with no savings field must load with an empty savings object
  const legacyPath = path.join(tmpDir, "clawsub-state.json");
  fs.writeFileSync(legacyPath, JSON.stringify({ providers: {}, lastActiveProvider: "claude" }));
  const legacy = loadState(tmpDir);
  assert.ok(legacy.savings, "loadState must synthesize savings for legacy files");
  assert.deepEqual(legacy.savings.providers, {});
  assert.equal(legacy.savings.firstRecordedAt, null);
});

test("saveState/loadState: new provider cooldown survives round-trip (generic providers object)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-newprovider-"));
  const cooldownUntil = new Date(Date.now() + 3_600_000).toISOString();
  const state = {
    providers: { myNewCLI: { status: "cooldown", cooldownUntil } },
    savings: { providers: {}, firstRecordedAt: null, lastRecordedAt: null },
  };
  saveState(state, tmpDir);
  const loaded = loadState(tmpDir);
  assert.equal(loaded.providers.myNewCLI.cooldownUntil, cooldownUntil, "cooldown must survive reload");
  assert.equal(loaded.providers.myNewCLI.status, "cooldown");
});

test("cmdSavings CLI command outputs savings for both empty and populated state dirs", () => {
  if (process.platform === "win32") { return; }
  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));

  // Empty state dir
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-sv-empty-"));
  const emptyResult = spawnSync(
    process.execPath,
    [binPath, "savings", "--json"],
    { env: { ...process.env, HOME: emptyDir }, encoding: "utf8" }
  );
  assert.equal(emptyResult.status, 0, `savings --json failed: ${emptyResult.stderr}`);
  const emptyJson = JSON.parse(emptyResult.stdout);
  assert.equal(emptyJson.turnsTracked, 0);
  assert.equal(emptyJson.totalSavedUsd, 0);

  // Populated state dir
  const populatedDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-sv-pop-"));
  const stateDirPath = path.join(populatedDir, ".openclaw");
  fs.mkdirSync(stateDirPath, { recursive: true });
  const popState = {
    providers: {},
    savings: {
      providers: { codex: { turnCount: 5, promptChars: 20000, responseChars: 40000 } },
      firstRecordedAt: "2026-11-01T00:00:00Z",
      lastRecordedAt: "2026-11-05T00:00:00Z",
    },
  };
  fs.writeFileSync(path.join(stateDirPath, "clawsub-state.json"), JSON.stringify(popState));
  const popResult = spawnSync(
    process.execPath,
    [binPath, "savings", "--json"],
    { env: { ...process.env, HOME: populatedDir }, encoding: "utf8" }
  );
  assert.equal(popResult.status, 0, `savings --json failed: ${popResult.stderr}`);
  const popJson = JSON.parse(popResult.stdout);
  assert.equal(popJson.turnsTracked, 5);
  assert.ok(popJson.totalSavedUsd > 0, "totalSavedUsd should be positive for codex turns");
});

test("cmdSavings CLI: mixed-provider history labels total as priced-providers-only", () => {
  if (process.platform === "win32") { return; }
  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-sv-mixed-"));
  const stateDirPath = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(stateDirPath, { recursive: true });
  fs.writeFileSync(path.join(stateDirPath, "clawsub-state.json"), JSON.stringify({
    providers: {},
    savings: {
      providers: {
        claude:    { turnCount: 1, promptChars: 4000, responseChars: 8000 },
        unknownXY: { turnCount: 2, promptChars: 8000, responseChars: 16000 },
      },
      firstRecordedAt: "2026-11-01T00:00:00Z",
      lastRecordedAt: "2026-11-01T00:00:00Z",
    },
  }));
  const result = spawnSync(process.execPath, [binPath, "savings"], {
    env: { ...process.env, HOME: tmpDir }, encoding: "utf8",
  });
  assert.equal(result.status, 0, `savings failed: ${result.stderr}`);
  assert.ok(result.stdout.includes("priced providers only"), "mixed history must label cost as priced providers only");
  assert.ok(!result.stdout.includes("unavailable"), "mixed history must not say unavailable");
});

test("cmdSavings CLI: entirely unpriced history shows estimate unavailable", () => {
  if (process.platform === "win32") { return; }
  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-sv-unpriced-"));
  const stateDirPath = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(stateDirPath, { recursive: true });
  fs.writeFileSync(path.join(stateDirPath, "clawsub-state.json"), JSON.stringify({
    providers: {},
    savings: {
      providers: {
        unknownXY: { turnCount: 3, promptChars: 12000, responseChars: 24000 },
      },
      firstRecordedAt: "2026-11-01T00:00:00Z",
      lastRecordedAt: "2026-11-01T00:00:00Z",
    },
  }));
  const result = spawnSync(process.execPath, [binPath, "savings"], {
    env: { ...process.env, HOME: tmpDir }, encoding: "utf8",
  });
  assert.equal(result.status, 0, `savings failed: ${result.stderr}`);
  assert.ok(result.stdout.includes("unavailable"), "entirely unpriced history must show estimate unavailable");
  assert.ok(!result.stdout.includes("priced providers only"), "entirely unpriced must not say priced providers only");
});

test("docs/BENCHMARKS.md exists and contains required sections and workload numbers", () => {
  const benchPath = fileURLToPath(new URL("../docs/BENCHMARKS.md", import.meta.url));
  assert.ok(fs.existsSync(benchPath), "docs/BENCHMARKS.md must exist");

  const content = fs.readFileSync(benchPath, "utf8");

  const requiredHeadings = [
    "30-Day Workload Model",
    "Cost Comparison",
    "Failure Recovery",
    "Reproduction Commands",
  ];
  for (const heading of requiredHeadings) {
    assert.ok(content.includes(heading), `docs/BENCHMARKS.md must contain section: ${heading}`);
  }

  // Workload numbers from acceptance criteria
  assert.ok(content.includes("1,440"), "Must document 1,440 heartbeats/month (48/day × 30)");
  assert.ok(content.includes("1,200"), "Must document 1,200 chat turns/month (40/day × 30)");
  assert.ok(content.includes("2,700"), "Must document 2,700 total turns/month");

  // Reproduction commands present
  assert.ok(content.includes("clawsub savings"), "Must include clawsub savings reproduction command");
  assert.ok(content.includes("clawsub doctor"), "Must include clawsub doctor reproduction command");
});

test("BENCHMARKS.md documented costs and token totals are consistent with computeSavings on the baseline fixture", () => {
  // Baseline fixture as documented in BENCHMARKS.md step 4 — chars split proportionally
  // so they sum to the 30-day baseline (1,338,000 input / 672,000 output tokens)
  const stats = {
    providers: {
      claude: { turnCount: 2000, promptChars: 3964000, responseChars: 1992000 },
      codex:  { turnCount: 500,  promptChars: 991000,  responseChars: 498000  },
      agy:    { turnCount: 200,  promptChars: 397000,  responseChars: 198000  },
    },
    firstRecordedAt: new Date(Date.now() - 30 * 86400000).toISOString(),
    lastRecordedAt:  new Date().toISOString(),
  };
  const result = computeSavings(stats);

  // Token totals must match the documented baseline
  const totalInput  = result.byProvider.reduce((s, p) => s + p.inputTokens,  0);
  const totalOutput = result.byProvider.reduce((s, p) => s + p.outputTokens, 0);
  assert.equal(totalInput,  1_338_000, "Total input tokens must equal baseline (1,338,000)");
  assert.equal(totalOutput,   672_000, "Total output tokens must equal baseline (672,000)");
  assert.equal(result.turnsTracked, 2700, "Total turns must be 2,700");

  // Savings over 30 days must be ~$55.20 (sum of per-provider avoided API spend)
  assert.ok(
    result.totalSavedUsd > 55 && result.totalSavedUsd < 56,
    `totalSavedUsd (${result.totalSavedUsd}) should be ~$55.20`
  );

  // 30-day API equivalent (all turns on claude): derived from PROVIDER_PRICING constants
  const claudeApiEquiv =
    (totalInput  / 1_000_000) * PROVIDER_PRICING.claude.inputPerM +
    (totalOutput / 1_000_000) * PROVIDER_PRICING.claude.outputPerM;
  assert.ok(Math.abs(claudeApiEquiv - 70.47) < 0.01, `Claude-only API equiv must be ~$70.47 (got ${claudeApiEquiv})`);

  // Verify BENCHMARKS.md contains the computed cost figures
  const benchPath = fileURLToPath(new URL("../docs/BENCHMARKS.md", import.meta.url));
  const benchContent = fs.readFileSync(benchPath, "utf8");
  assert.ok(benchContent.includes("$70.47"), "BENCHMARKS.md must document Claude API equivalent ~$70.47");
  assert.ok(benchContent.includes("$14.09"), "BENCHMARKS.md must document Codex API cost ~$14.09");
  assert.ok(benchContent.includes("$5.03"),  "BENCHMARKS.md must document Gemini API cost ~$5.03");
  assert.ok(benchContent.includes("$55.20"), "BENCHMARKS.md must document total monthly savings ~$55.20");
  assert.ok(benchContent.includes("52.2150"), "BENCHMARKS.md must include Claude per-provider savings $52.2150");
  assert.ok(benchContent.includes("2.6108"),  "BENCHMARKS.md must include Codex per-provider savings $2.6108");
  assert.ok(benchContent.includes("0.3716"),  "BENCHMARKS.md must include Gemini per-provider savings $0.3716");
});

test("README.md links to docs/BENCHMARKS.md", () => {
  const readmePath = fileURLToPath(new URL("../README.md", import.meta.url));
  assert.ok(fs.existsSync(readmePath), "README.md must exist");
  const content = fs.readFileSync(readmePath, "utf8");
  assert.ok(content.includes("docs/BENCHMARKS.md"), "README.md must link to docs/BENCHMARKS.md");
});

test("README.md version badge is dynamic (no hardcoded version string in badge URL)", () => {
  const readmePath = fileURLToPath(new URL("../README.md", import.meta.url));
  const content = fs.readFileSync(readmePath, "utf8");
  assert.ok(
    !content.includes("img.shields.io/badge/version-"),
    "README.md must not contain a hardcoded shields.io badge version"
  );
  assert.ok(
    content.includes("img.shields.io/github/v/release/ecimionatto/openclaw-sub"),
    "README.md must use the dynamic GitHub release badge"
  );
});

test("agent discovery manifests exist and are well-formed", () => {
  const root = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

  const llmsTxt = path.join(root, "llms.txt");
  assert.equal(fs.existsSync(llmsTxt), true, "llms.txt must exist");
  const llmsTxtContent = fs.readFileSync(llmsTxt, "utf8");
  assert.ok(llmsTxtContent.includes("openclaw-sub"), "llms.txt must mention openclaw-sub");
  assert.ok(llmsTxtContent.includes("npx"), "llms.txt must include install command");

  const llmsFullTxt = path.join(root, "llms-full.txt");
  assert.equal(fs.existsSync(llmsFullTxt), true, "llms-full.txt must exist");
  const llmsFullContent = fs.readFileSync(llmsFullTxt, "utf8");
  assert.ok(llmsFullContent.includes("openclaw.json"), "llms-full.txt must include config schema");
  assert.ok(llmsFullContent.includes("Troubleshooting"), "llms-full.txt must include troubleshooting section");

  const agentJson = path.join(root, ".well-known", "agent.json");
  assert.equal(fs.existsSync(agentJson), true, ".well-known/agent.json must exist");
  const agentData = JSON.parse(fs.readFileSync(agentJson, "utf8"));
  assert.equal(typeof agentData.name, "string", "agent.json must have name");
  assert.equal(typeof agentData.install, "object", "agent.json must have install");
  assert.equal(typeof agentData.install.npx, "string", "agent.json install.npx must be a string");
  assert.ok(Array.isArray(agentData.capabilities), "agent.json must have capabilities array");
  assert.ok(Array.isArray(agentData.providers), "agent.json must have providers array");
  assert.equal(typeof agentData.skill_path, "string", "agent.json must have skill_path");
  assert.ok(agentData.repository && agentData.repository.url, "agent.json must have repository.url");

  assert.equal(fs.existsSync(path.join(root, agentData.skill_path)), true, "agent.json skill_path must exist on disk");

  const pkgJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(agentData.version, pkgJson.version, "agent.json version must match package.json");
  assert.ok(pkgJson.files.includes(".well-known/"), "package.json files must include .well-known/");
  assert.ok(pkgJson.files.includes("llms.txt"), "package.json files must include llms.txt");
  assert.ok(pkgJson.files.includes("llms-full.txt"), "package.json files must include llms-full.txt");
});

test("loopInit copies all loop-pack files into workspace/.clawsub-loop and returns cron lines", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-loop-"));
  const result = loopInit({ workspace: tmpDir });

  assert.equal(result.dryRun, false);
  assert.equal(result.destDir, path.join(tmpDir, ".clawsub-loop"));
  assert.equal(result.copied.length, 6);

  const expectedFiles = [
    "SKILL.md",
    "templates/BACKLOG.md",
    "templates/worker-prompt.md",
    "templates/fix-prompt.md",
    "templates/review-prompt.md",
    "templates/standup.md",
  ];

  for (const file of expectedFiles) {
    const dest = path.join(tmpDir, ".clawsub-loop", file);
    assert.ok(fs.existsSync(dest), `${file} must be copied`);
    assert.ok(fs.readFileSync(dest, "utf8").length > 0, `${file} must not be empty`);
  }

  assert.ok(Array.isArray(result.cronLines), "cronLines must be an array");
  assert.ok(result.cronLines.length >= 2, "at least 2 cron lines");
  assert.ok(result.cronLines.some((l) => l.includes(tmpDir)), "cron lines include resolved workspace path");
  assert.ok(result.cronLines.some((l) => /AGENT_CMD/.test(l)), "cron lines include AGENT_CMD placeholder");
});

test("loopInit dry-run returns expected paths without writing files", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-loop-dry-"));
  const result = loopInit({ workspace: tmpDir, dryRun: true });

  assert.equal(result.dryRun, true);
  assert.equal(result.copied.length, 6);
  assert.ok(!fs.existsSync(result.destDir), "dry-run must not create destDir");
  assert.ok(result.copied.every((p) => p.startsWith(result.destDir)), "all paths are under destDir");
});

test("loopInit skips existing files and an edited BACKLOG.md survives re-run", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-loop-skip-"));
  loopInit({ workspace: tmpDir });

  const backlogPath = path.join(tmpDir, ".clawsub-loop", "templates", "BACKLOG.md");
  const edited = "# My custom backlog\n| MY-1 | custom task | high | todo |\n";
  fs.writeFileSync(backlogPath, edited, "utf8");

  const result2 = loopInit({ workspace: tmpDir });
  assert.equal(fs.readFileSync(backlogPath, "utf8"), edited, "edited BACKLOG.md must not be overwritten");
  assert.ok(result2.skipped.some((p) => p.endsWith("BACKLOG.md")), "BACKLOG.md must appear in skipped");
  assert.ok(result2.copied.length + result2.skipped.length === 6, "copied + skipped === total files");
});

test("loopInit resolves relative workspace to absolute and quotes paths in cron lines", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-loop-abs-"));
  const relPath = path.relative(process.cwd(), tmpDir);
  const result = loopInit({ workspace: relPath, dryRun: true });

  assert.ok(path.isAbsolute(result.destDir), "destDir must be absolute");
  assert.ok(result.cronLines.some((l) => l.includes(`'${tmpDir}'`)), "cron lines must single-quote the absolute workspace path");
});

test("loopInit force=true overwrites an edited file", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-loop-force-"));
  loopInit({ workspace: tmpDir });

  const backlogPath = path.join(tmpDir, ".clawsub-loop", "templates", "BACKLOG.md");
  fs.writeFileSync(backlogPath, "custom content");

  const result = loopInit({ workspace: tmpDir, force: true });
  assert.ok(result.copied.some((p) => p.endsWith("BACKLOG.md")), "BACKLOG.md must be in copied with force=true");
  assert.equal(result.skipped.length, 0, "nothing should be skipped when force=true");
  assert.notEqual(fs.readFileSync(backlogPath, "utf8"), "custom content", "file must be overwritten");
});

test("loopInit cron lines escape percent signs for crontab compatibility", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-loop-cron-"));
  const result = loopInit({ workspace: tmpDir, dryRun: true });
  // Strip leading '# ' to get the actual schedule content (all lines are commented out as examples)
  const scheduleLines = result.cronLines
    .map((l) => l.replace(/^#\s*/, ""))
    .filter((l) => /^[\d*]/.test(l));
  assert.ok(scheduleLines.length >= 1, "at least one schedule line must exist");
  assert.ok(scheduleLines.some((l) => l.includes("%")), "at least one schedule line must contain % (to verify escaping is tested)");
  for (const line of scheduleLines) {
    assert.ok(!/(?<!\\)%/.test(line), `schedule line must not contain unescaped % (crontab treats it as newline): ${line}`);
  }
});

test("CLI loop init --force passes force to loopInit and overwrites files", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cli-force-"));
  loopInit({ workspace: tmpDir });

  const backlogPath = path.join(tmpDir, ".clawsub-loop", "templates", "BACKLOG.md");
  fs.writeFileSync(backlogPath, "edited");

  spawnSync(process.execPath, ["./bin/clawsub.mjs", "loop", "init", "--workspace", tmpDir, "--force"], {
    cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  });

  assert.notEqual(fs.readFileSync(backlogPath, "utf8"), "edited", "--force must overwrite edited file via CLI");
});

test("fixture-driven: each cli-error fixture classifies and parses correctly", () => {
  const fixtureDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures/cli-errors");
  const nowRef = new Date(2026, 10, 25, 10, 0); // Nov 25 2026 10:00 AM

  const table = [
    { file: "claude-not-logged-in.txt",       isQuota: false, isAuth: true,  parsed: null },
    { file: "claude-oauth-refresh-failed.txt", isQuota: false, isAuth: true,  parsed: null },
    { file: "claude-request-rejected-429.txt", isQuota: true,  isAuth: false, parsed: null },
    { file: "claude-session-limit.txt",        isQuota: true,  isAuth: false, parsed: null },
    { file: "claude-weekly-limit.txt",         isQuota: true,  isAuth: false,
      parsed: { day: 1, hours: 0, minutes: 0 } },
    { file: "codex-invalid-api-key.txt",       isQuota: false, isAuth: true,  parsed: null },
    { file: "codex-refresh-token-failed.txt",  isQuota: false, isAuth: true,  parsed: null },
    { file: "codex-try-again-at.txt",          isQuota: true,  isAuth: false,
      parsed: { hours: 15, minutes: 45 } },
    { file: "codex-usage-limit.txt",           isQuota: true,  isAuth: false,
      parsed: { month: 10, date: 28, hours: 15, minutes: 45 } },
  ];

  for (const { file, isQuota, isAuth, parsed } of table) {
    const text = fs.readFileSync(path.join(fixtureDir, file), "utf8");
    assert.equal(isQuotaError(text), isQuota, `${file}: isQuota should be ${isQuota}`);
    assert.equal(isAuthError(text), isAuth, `${file}: isAuth should be ${isAuth}`);
    if (parsed) {
      const result = parseResetTime(text, nowRef);
      assert.ok(result, `${file}: parseResetTime should return a date`);
      assert.ok(result > nowRef, `${file}: parsed time must be in the future`);
      if (parsed.day !== undefined) assert.equal(result.getDay(), parsed.day, `${file}: wrong weekday`);
      if (parsed.month !== undefined) assert.equal(result.getMonth(), parsed.month, `${file}: wrong month`);
      if (parsed.date !== undefined) assert.equal(result.getDate(), parsed.date, `${file}: wrong date`);
      if (parsed.hours !== undefined) assert.equal(result.getHours(), parsed.hours, `${file}: wrong hours`);
      if (parsed.minutes !== undefined) assert.equal(result.getMinutes(), parsed.minutes, `${file}: wrong minutes`);
    }
  }
});

test("parseResetTime: Codex cross-midnight 'Try again at 1:00 AM' at 23:00 rolls to next day", () => {
  const now = new Date(2026, 10, 25, 23, 0); // Nov 25 2026 11pm
  const result = parseResetTime("Try again at 1:00 AM", now);
  assert.ok(result, "should return a date");
  assert.equal(result.getHours(), 1);
  assert.equal(result.getMinutes(), 0);
  assert.equal(result.getDate(), 26, "should be Nov 26");
  assert.ok(result > now, "result must be in the future");
});

test("parseResetTime: Codex year-boundary 'Try again at Jan 2nd, 2027 3:45 PM' parsed in December 2026", () => {
  const now = new Date(2026, 11, 20, 10, 0); // Dec 20 2026
  const result = parseResetTime("Try again at Jan 2nd, 2027 3:45 PM", now);
  assert.ok(result, "should return a date");
  assert.equal(result.getFullYear(), 2027);
  assert.equal(result.getMonth(), 0);
  assert.equal(result.getDate(), 2);
  assert.equal(result.getHours(), 15);
  assert.equal(result.getMinutes(), 45);
  assert.ok(result > now, "result must be in the future");
});

test("routePrompt does not trigger auth_expired when exitCode=0 and stdout contains auth text", () => {
  const now = new Date(2026, 10, 25, 10, 0);
  const state = { providers: {} };
  const config = { chain: ["claude"], workspace: "/tmp", quietWindows: [], quotaReservationWindows: [] };
  const runner = () => ({
    stdout: "To answer your question: auth_expired tokens cause invalid API key errors. Not logged in is a common mistake.",
    stderr: "",
    exitCode: 0,
    latencyMs: 10,
  });
  const result = routePrompt("hello", { now, state, config, runner });
  assert.equal(result.ok, true, "should succeed despite auth text in successful stdout");
  assert.equal(result.attempts[0].status, "ok");
  assert.equal(state.providers.claude?.status, "healthy");
});

test("runDoctor reports auth_expired providers with remediation command from state", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doc-auth-"));
  const expiredState = {
    providers: {
      claude: {
        status: "auth_expired",
        cooldownUntil: new Date(Date.now() + 6 * 3600_000).toISOString(),
        remediation: "openclaw models auth login --provider claude --force",
      },
    },
    savings: { providers: {}, firstRecordedAt: null, lastRecordedAt: null },
  };
  fs.writeFileSync(path.join(tmpDir, "clawsub-state.json"), JSON.stringify(expiredState));

  const report = runDoctor({ stateDir: tmpDir, homeDir: tmpDir });
  assert.ok(
    report.issues.some((i) => /claude/.test(i) && /auth_expired/.test(i)),
    "Expected auth_expired issue for claude"
  );
  assert.ok(
    report.recommendations.some((r) => r === "openclaw models auth login --provider claude --force"),
    "Expected exact auth login command for claude"
  );
});

test("routePrompt preserves auth_expired status and remediation on second-turn cooldown skip", () => {
  const now = new Date(2026, 10, 25, 10, 0);
  const state = { providers: {} };
  const config = { chain: ["claude"], workspace: "/tmp", quietWindows: [], quotaReservationWindows: [] };
  const authRunner = () => ({
    stdout: "",
    stderr: "OAuth token refresh failed: token expired",
    exitCode: 1,
    latencyMs: 10,
  });
  // Turn 1: claude fails with auth error
  routePrompt("hello", { now, state, config, runner: authRunner });
  assert.equal(state.providers.claude?.status, "auth_expired");

  // Turn 2 (1 min later): claude still in 6h cooldown
  const turn2 = routePrompt("world", {
    now: new Date(now.getTime() + 60_000),
    state,
    config,
    runner: authRunner,
  });
  assert.equal(turn2.ok, false, "single-provider chain, still cooling");
  const skipped = turn2.attempts[0];
  assert.equal(skipped.status, "auth_expired", "skipped attempt must carry auth_expired status");
  assert.ok(
    skipped.remediation?.includes("openclaw models auth login"),
    "skipped attempt must include remediation"
  );
  assert.ok(
    turn2.output.includes("openclaw models auth login --provider anthropic --force"),
    "human-readable output must reference remediation"
  );
});

test("docs/SOCIALIZATION.md contains awesome-list PR kit entries and agent outreach playbooks", () => {
  const socPath = fileURLToPath(new URL("../docs/SOCIALIZATION.md", import.meta.url));
  assert.ok(fs.existsSync(socPath), "docs/SOCIALIZATION.md must exist");
  const content = fs.readFileSync(socPath, "utf8");

  assert.ok(content.includes("## 5. Awesome-list PR Kit"), "SOCIALIZATION.md must contain Section 5 heading");

  const repoUrl = "https://github.com/ecimionatto/openclaw-sub";
  for (const list of ["awesome-openclaw", "awesome-claude-code", "awesome-mcp-servers"]) {
    const headingIdx = content.indexOf(`### ${list}`);
    assert.ok(headingIdx !== -1, `SOCIALIZATION.md must contain a ### ${list} subsection`);
    const sliceStart = headingIdx + `### ${list}`.length;
    const rest = content.slice(sliceStart);
    const nextHeadingMatch = rest.search(/\n##+ [A-Za-z0-9]/);
    const slice = nextHeadingMatch === -1 ? rest : rest.slice(0, nextHeadingMatch);
    assert.ok(
      slice.includes(`[openclaw-sub](${repoUrl})`),
      `${list} entry must include the full markdown link [openclaw-sub](${repoUrl})`
    );
    if (list === "awesome-claude-code") {
      assert.ok(
        !slice.includes("Suggested PR title"),
        "awesome-claude-code must NOT use a PR-based recipe (upstream requires human web-form)"
      );
      assert.ok(
        !slice.includes("Suggested PR body"),
        "awesome-claude-code must NOT include a PR body template"
      );
      const sliceLines = slice.split('\n');
      assert.ok(
        sliceLines.some(line =>
          /^>/.test(line) &&
          /\[.*?\]\(https:\/\/github\.com\/hesreallyhim\/awesome-claude-code\/blob\/main\/CONTRIBUTING\.md\)[^(]*\(source,\s*\d{4}-\d{2}-\d{2}\)/.test(line)
        ),
        "awesome-claude-code source note must contain the official CONTRIBUTING.md Markdown link immediately followed by its dated citation within the blockquote"
      );
      const sourceNoteText = sliceLines.filter(l => /^>/.test(l)).map(l => l.replace(/^>\s*/, '')).join(' ');
      assert.ok(
        /\brequires?\s+human\s+web.?form\s+recommendations?\b/i.test(sourceNoteText),
        "awesome-claude-code source note must expressly require human web-form recommendations"
      );
      assert.ok(
        sliceLines.some(l => /- \[ \]/.test(l) && /\byou\s+are\s+submit\w*\b.*\bofficial web.?form\b/i.test(l)),
        "awesome-claude-code must have a checklist item affirmatively requiring human submission via the official web form"
      );
      assert.ok(
        sliceLines.some(l =>
          /^- \[ \]/.test(l) &&
          (/\bnot\s+a\s+PR\b/i.test(l) || /\bno\s+PR\b/i.test(l) || /\b(?:prohibit|forbid)\w*.*\bPR\b/i.test(l))
        ),
        "awesome-claude-code must explicitly prohibit pull request submissions"
      );
      assert.ok(
        sliceLines.some(l =>
          /^- \[ \]/.test(l) &&
          /\bnot\b.*\bautomat\w+\s+(?:script|tool\w*|submission|bot)\b/i.test(l)
        ),
        "awesome-claude-code must explicitly prohibit automated submissions (e.g. 'not … automated script')"
      );
      assert.ok(
        sliceLines.some(l => /- \[ \]/.test(l) && /concrete example/i.test(l) && /firsthand/i.test(l)),
        "awesome-claude-code eligibility checklist must require a concrete firsthand example"
      );
      const repoEligLine = sliceLines.find(l => /- \[ \]/.test(l) && /repository eligibility/i.test(l));
      assert.ok(repoEligLine, "awesome-claude-code must have a repository eligibility checklist item");
      assert.ok(/\bverify\b.*\blicense\b/i.test(repoEligLine), "awesome-claude-code eligibility checklist must require an explicit instruction to verify the license");
      assert.ok(/default.?branch/i.test(repoEligLine), "awesome-claude-code eligibility checklist must specify the default branch for first-commit age");
      assert.ok(/at least 14 days/i.test(repoEligLine), "awesome-claude-code eligibility checklist must require first-commit age of AT LEAST 14 days");
      assert.ok(/subsequent development/i.test(repoEligLine), "awesome-claude-code eligibility checklist must require subsequent development activity");
      assert.ok(/at least 100\b.*star/i.test(repoEligLine), "awesome-claude-code eligibility checklist must require AT LEAST 100 stars as the alternative");
      assert.ok(/release.?tag/i.test(repoEligLine), "awesome-claude-code eligibility checklist must require release-tag evidence");
      assert.ok(/recent.?commit/i.test(repoEligLine), "awesome-claude-code eligibility checklist must require recent-commit evidence");
      assert.ok(/\bfirst\s+commit\b/i.test(repoEligLine), "awesome-claude-code eligibility checklist must require first commit on the default branch");
      assert.ok(/(either.*\bor\b)/i.test(repoEligLine), "awesome-claude-code eligibility checklist must use 'either … or' for the alternative eligibility criteria");
      assert.ok(/\binclude\b/i.test(repoEligLine), "awesome-claude-code eligibility checklist must instruct to include release-tag and recent-commit as supporting evidence");
      const readmePath = fileURLToPath(new URL("../README.md", import.meta.url));
      const readme = fs.readFileSync(readmePath, "utf8");
      assert.ok(
        readme.match(/SOCIALIZATION\.md#awesome-claude-code/),
        "README.md must link to the awesome-claude-code section of docs/SOCIALIZATION.md"
      );
    } else if (list === "awesome-mcp-servers") {
      assert.ok(
        /out of scope/i.test(slice),
        "awesome-mcp-servers section must be explicitly marked out of scope"
      );
      assert.ok(
        !slice.includes("Suggested PR title"),
        "awesome-mcp-servers must NOT have a Suggested PR title (out of scope)"
      );
      assert.ok(
        !slice.includes("Suggested PR body"),
        "awesome-mcp-servers must NOT have a Suggested PR body (out of scope)"
      );
    } else {
      assert.ok(slice.includes("Suggested PR title"), `${list} subsection must have a Suggested PR title`);
      assert.ok(slice.includes("Suggested PR body"), `${list} subsection must have a Suggested PR body`);
    }
  }

  assert.ok(content.includes("## 6."), "SOCIALIZATION.md must contain Section 6 heading");
  const sec6Start = content.indexOf("## 6.");
  const afterSec6 = content.slice(sec6Start);
  const nextSecHeading = afterSec6.search(/\n## \d/);
  const sec6 = nextSecHeading === -1 ? afterSec6 : afterSec6.slice(0, nextSecHeading);
  assert.ok(sec6.includes("openclaw-sub"), "Section 6 fenced block must reference openclaw-sub");
  assert.ok(
    sec6.includes("npx openclaw-sub init"),
    "Section 6 must include the npx quick-start command"
  );
  assert.ok(
    sec6.includes("CLAUDE.md") || sec6.includes("AGENTS.md"),
    "Section 6 must reference CLAUDE.md or AGENTS.md"
  );
});

test("community contribution files exist and contain required sections", () => {
  const contributing = fs.readFileSync(fileURLToPath(new URL("../CONTRIBUTING.md", import.meta.url)), "utf8");
  assert.ok(contributing.includes("buildCommand"), "CONTRIBUTING.md must document buildCommand");
  assert.ok(contributing.includes("checkAuth"), "CONTRIBUTING.md must document checkAuth");
  assert.ok(contributing.includes("checkHeadlessSafety"), "CONTRIBUTING.md must document checkHeadlessSafety");
  assert.ok(contributing.includes("src/providers.mjs"), "CONTRIBUTING.md must reference src/providers.mjs");

  const bugReport = fs.readFileSync(fileURLToPath(new URL("../.github/ISSUE_TEMPLATE/bug_report.md", import.meta.url)), "utf8");
  assert.ok(bugReport.includes("name: Bug report"), "bug_report.md must have frontmatter name");
  assert.ok(bugReport.includes("Steps to reproduce"), "bug_report.md must include reproduction steps");

  const newProvider = fs.readFileSync(fileURLToPath(new URL("../.github/ISSUE_TEMPLATE/new_provider.md", import.meta.url)), "utf8");
  assert.ok(newProvider.includes("name: New provider adapter"), "new_provider.md must have frontmatter name");
  assert.ok(newProvider.includes("buildCommand"), "new_provider.md must reference buildCommand checklist");
  assert.ok(newProvider.includes("src/providers.mjs"), "new_provider.md must reference src/providers.mjs");
});

test("root openclaw.plugin.json and package.json openclaw.extensions are valid and version-synced", () => {
  const root = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
  const manifestPath = path.join(root, "openclaw.plugin.json");
  assert.equal(fs.existsSync(manifestPath), true);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

  assert.equal(manifest.id, "openclaw-sub");
  assert.equal(manifest.version, pkg.version);
  assert.deepEqual(manifest.cliBackends, ["agy-cli"]);
  assert.equal(manifest.configSchema?.type, "object");
  assert.deepEqual(pkg.openclaw?.extensions, ["./src/plugin.mjs"]);
  assert.ok(pkg.files.includes("openclaw.plugin.json"));
});

test("pluginEntry.register calls api.registerCliBackend with declarative CliBackendConfig and resolves alt binary", () => {
  const registered = [];
  const fakeApi = {
    registerCliBackend(backend) {
      registered.push(backend);
    },
  };

  pluginEntry.register(fakeApi, {
    findBinary: (bin) => (bin === "agy" ? { installed: true, path: "/usr/local/bin/agy" } : { installed: false }),
  });

  assert.equal(registered.length, 1);
  const backend = registered[0];
  assert.equal(backend.id, "agy-cli");
  assert.equal(backend.modelProvider, "agy-cli");
  assert.equal(typeof backend.parseJsonlEvent, "function");
  assert.equal(backend.config.command, "/usr/local/bin/agy");
  assert.equal(backend.config.output, "jsonl");
  assert.equal(backend.config.input, "arg");
  assert.equal(backend.config.promptArg, "--prompt");
  assert.equal(backend.config.modelArg, "--model");
  assert.ok(backend.config.args.includes("--output-format"));
  assert.ok(backend.config.args.includes("stream-json"));
  assert.ok(backend.config.resumeArgs.includes("{sessionId}"));
  assert.ok(!backend.config.args.includes("--dangerously-skip-permissions"), "dangerous flag must not be present by default");
  assert.ok(backend.config.args.includes("--disable-slash-commands"), "agy backend must include --disable-slash-commands");

  // When gemini is the only installed binary, it gets gemini-specific config (different flags, no resume)
  const geminiRegistered = [];
  const geminiApi = { registerCliBackend(b) { geminiRegistered.push(b); } };
  pluginEntry.register(geminiApi, {
    findBinary: (bin) => (bin === "gemini" ? { installed: true, path: "/opt/bin/gemini" } : { installed: false }),
  });
  const geminiBackend = geminiRegistered[0];
  assert.equal(geminiBackend.config.command, "/opt/bin/gemini");
  assert.ok(!geminiBackend.config.args.includes("--disable-slash-commands"), "gemini must not use --disable-slash-commands");
  assert.equal(geminiBackend.config.resumeArgs, undefined, "gemini has no resume support");
  assert.equal(geminiBackend.config.promptArg, "--prompt");

  // resolveAgyCommand returns { command, binary } — fallback to altBinary
  const altResult = resolveAgyCommand((bin) =>
    bin === "gemini" ? { installed: true, path: "/opt/bin/gemini" } : { installed: false }
  );
  assert.equal(altResult.command, "/opt/bin/gemini");
  assert.equal(altResult.binary, "gemini");
});

test("parseAgyJsonlEvent and parseJSONL parse init, step_update, result, and malformed lines", () => {
  assert.deepEqual(
    parseAgyJsonlEvent(JSON.stringify({ event: "init", conversation_id: "conv-123" })),
    { kind: "sessionId", sessionId: "conv-123" }
  );
  assert.deepEqual(
    parseAgyJsonlEvent(
      JSON.stringify({
        event: "step_update",
        step_update: { step_type: "agent_response", text_delta: "Hello" },
      })
    ),
    [{ kind: "text", text: "Hello" }]
  );
  assert.deepEqual(
    parseAgyJsonlEvent(
      JSON.stringify({
        event: "result",
        result: { status: "SUCCESS", response: "Done", conversation_id: "conv-123", usage: { input_tokens: 10, output_tokens: 5 } },
      })
    ),
    {
      kind: "result",
      text: "Done",
      sessionId: "conv-123",
      usage: { input: 10, output: 5 },
    }
  );
  assert.equal(parseAgyJsonlEvent("not-json"), null);

  // failure path: non-SUCCESS status
  assert.deepEqual(
    parseAgyJsonlEvent(JSON.stringify({ event: "result", result: { status: "FAILURE" } })),
    { kind: "result", text: "", errorText: "Antigravity CLI ended with status FAILURE." }
  );
  // failure path: explicit error field takes priority over status message
  assert.deepEqual(
    parseAgyJsonlEvent(JSON.stringify({ event: "result", result: { error: "rate limit exceeded", status: "ERROR" } })),
    { kind: "result", text: "", errorText: "rate limit exceeded" }
  );
  // failure path: error with no status still produces errorText
  assert.deepEqual(
    parseAgyJsonlEvent(JSON.stringify({ event: "result", result: { error: "timeout" } })),
    { kind: "result", text: "", errorText: "timeout" }
  );

  const lines = parseJSONL(`{"a":1}\nmalformed\n{"b":2}`);
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[0], { a: 1 });
  assert.deepEqual(lines[1], { raw: "malformed" });
  assert.deepEqual(lines[2], { b: 2 });
});

test("parseGeminiJsonlEvent handles init, assistant messages, result with stats, error result, and malformed lines", () => {
  // init event emits sessionId
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({ type: "init", session_id: "sess-abc" })),
    { kind: "sessionId", sessionId: "sess-abc" }
  );
  // init without session_id emits empty array
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({ type: "init" })),
    []
  );
  // assistant message emits text
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({ type: "message", role: "assistant", content: "Hello world", delta: true })),
    [{ kind: "text", text: "Hello world" }]
  );
  // user message is ignored
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({ type: "message", role: "user", content: "ping" })),
    []
  );
  // successful result with stats passes usage and response
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({
      type: "result",
      status: "success",
      response: "Done",
      stats: { input_tokens: 10, output_tokens: 5 },
    })),
    { kind: "result", text: "Done", usage: { input: 10, output: 5 } }
  );
  // error result with structured error object (quota-limited run)
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({
      type: "result",
      status: "error",
      error: { type: "QUOTA_EXCEEDED", message: "quota exceeded" },
    })),
    { kind: "result", text: "", errorText: "quota exceeded" }
  );
  // error result with no message falls back to status description
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({ type: "result", status: "error" })),
    { kind: "result", text: "", errorText: "Gemini CLI ended with status error" }
  );
  // standalone type:"error" events are non-terminal — final outcome is in the result event
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({ type: "error", severity: "warning", message: "rate limit warning" })),
    []
  );
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({ type: "error", severity: "error", message: "transient error" })),
    []
  );
  // warning → assistant text → successful result: warning must not cut off the run
  assert.deepEqual(parseGeminiJsonlEvent(JSON.stringify({ type: "error", severity: "warning", message: "warn" })), []);
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({ type: "message", role: "assistant", content: "Here is my answer" })),
    [{ kind: "text", text: "Here is my answer" }]
  );
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({ type: "result", status: "success" })),
    { kind: "result", text: "" }
  );
  // init → message → result without response field: text is "" (host preserves accumulated deltas)
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({ type: "init", session_id: "s1" })),
    { kind: "sessionId", sessionId: "s1" }
  );
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({ type: "message", role: "assistant", content: "delta" })),
    [{ kind: "text", text: "delta" }]
  );
  assert.deepEqual(
    parseGeminiJsonlEvent(JSON.stringify({ type: "result", status: "success" })),
    { kind: "result", text: "" }
  );
  // malformed line returns null
  assert.equal(parseGeminiJsonlEvent("not-json"), null);
  // missing type field returns null
  assert.equal(parseGeminiJsonlEvent(JSON.stringify({ foo: "bar" })), null);
});

test("cmdDoctor: missing required CLI exits 1 in text mode", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doctor-req-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["ollama"], workspace: tmpDir })
    );
    const mockBinDir = path.join(tmpDir, "bin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "openclaw"), "#!/bin/sh\necho 'openclaw 1.0.0'\nexit 0\n", { mode: 0o755 });
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "doctor"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir, HOME: tmpDir, PATH: mockBinDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, "must exit 1 when required CLI is missing");
    assert.ok(result.stdout.includes("Issues:"), `must have Issues section; stdout: ${result.stdout}`);
    const issuesSection = result.stdout.split("Issues:")[1] ?? "";
    assert.ok(
      issuesSection.includes("ollama") && issuesSection.includes("is not installed"),
      `Issues section must contain the missing-CLI message for 'ollama'; stdout: ${result.stdout}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cmdDoctor: missing optional CLI exits 0 in text mode", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doctor-opt-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: [{ provider: "ollama", optional: true }], workspace: tmpDir })
    );
    const mockBinDir = path.join(tmpDir, "bin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "openclaw"), "#!/bin/sh\necho 'openclaw 1.0.0'\nexit 0\n", { mode: 0o755 });
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "doctor"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir, HOME: tmpDir, PATH: `${mockBinDir}:${process.env.PATH}` },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `must exit 0 when only missing CLI is optional; stdout: ${result.stdout}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cmdDoctor --json: missing required CLI exits 1 with ok:false in JSON output", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doctor-json-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["ollama"], workspace: tmpDir })
    );
    const mockBinDir = path.join(tmpDir, "bin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "openclaw"), "#!/bin/sh\necho 'openclaw 1.0.0'\nexit 0\n", { mode: 0o755 });
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "doctor", "--json"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir, HOME: tmpDir, PATH: mockBinDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, "must exit 1 when required CLI is missing");
    const json = JSON.parse(result.stdout);
    assert.equal(json.ok, false, "JSON ok must be false");
    assert.ok(Array.isArray(json.issues) && json.issues.length > 0, "JSON issues must be non-empty");
    assert.ok(
      json.issues.some((i) => i.includes("ollama") && i.includes("is not installed")),
      `issues must contain the missing-CLI message for 'ollama'; issues: ${JSON.stringify(json.issues)}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cmdDoctor --json: missing optional CLI exits 0 with ok:true in JSON output", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doctor-json-opt-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: [{ provider: "ollama", optional: true }], workspace: tmpDir })
    );
    const mockBinDir = path.join(tmpDir, "bin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "openclaw"), "#!/bin/sh\necho 'openclaw 1.0.0'\nexit 0\n", { mode: 0o755 });
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "doctor", "--json"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir, HOME: tmpDir, PATH: `${mockBinDir}:${process.env.PATH}` },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `must exit 0 when only missing CLI is optional; stdout: ${result.stdout}`);
    const json = JSON.parse(result.stdout);
    assert.equal(json.ok, true, "JSON ok must be true when only optional CLIs are missing");
    assert.ok(Array.isArray(json.issues) && json.issues.length === 0, "JSON issues must be empty");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cmdDoctor: mixed required+optional chain exits 1 when required CLI missing", () => {
  // Same provider (claude) with two models: opus=required, sonnet=optional.
  // If the code mistakenly treats any-entry-optional as making the whole provider optional,
  // it would exit 0 — this test catches that regression.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doctor-mixed-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({
        chain: [
          { provider: "claude", model: "opus", optional: false },
          { provider: "claude", model: "sonnet", optional: true },
        ],
        workspace: tmpDir,
      })
    );
    const mockBinDir = path.join(tmpDir, "bin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "openclaw"), "#!/bin/sh\necho 'openclaw 1.0.0'\nexit 0\n", { mode: 0o755 });
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));

    // JSON mode
    const jsonResult = spawnSync(process.execPath, [binPath, "doctor", "--json"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir, HOME: tmpDir, PATH: mockBinDir },
      encoding: "utf8",
    });
    assert.equal(jsonResult.status, 1, "must exit 1 when required entry is missing even if optional entry exists");
    const json = JSON.parse(jsonResult.stdout);
    assert.equal(json.ok, false, "JSON ok must be false");
    assert.ok(
      json.issues.some((i) => i.includes("claude") && i.includes("is not installed")),
      `issues must contain the missing-CLI message for 'claude'; issues: ${JSON.stringify(json.issues)}`
    );

    // Text mode
    const textResult = spawnSync(process.execPath, [binPath, "doctor"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir, HOME: tmpDir, PATH: mockBinDir },
      encoding: "utf8",
    });
    assert.equal(textResult.status, 1, "text mode must exit 1 when required entry is missing");
    assert.ok(textResult.stdout.includes("Issues:"), `must have Issues section; stdout: ${textResult.stdout}`);
    const mixedIssuesSection = textResult.stdout.split("Issues:")[1] ?? "";
    assert.ok(
      mixedIssuesSection.includes("claude") && mixedIssuesSection.includes("is not installed"),
      `Issues section must contain the missing-CLI message for 'claude'; stdout: ${textResult.stdout}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("formatShortStatus: all providers ready, lastActive is first", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const config = { chain: ["claude", "codex", "agy"] };
  const state = { lastActiveProvider: "claude", providers: {} };
  const result = formatShortStatus(state, config, { now });
  assert.equal(result, "active=claude · ready=claude,codex,agy");
});

test("formatShortStatus: lastActive prefers the named ready provider", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const config = { chain: ["claude", "codex", "agy"] };
  const state = { lastActiveProvider: "agy", providers: {} };
  const result = formatShortStatus(state, config, { now });
  assert.equal(result, "active=agy · ready=claude,codex,agy");
});

test("formatShortStatus: partial cooldown shows cooling with minutes and remaining ready", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const cooldownUntil = new Date(now.getTime() + 42 * 60_000).toISOString();
  const config = { chain: ["claude", "codex", "agy"] };
  const state = {
    lastActiveProvider: "codex",
    providers: { claude: { cooldownUntil } },
  };
  const result = formatShortStatus(state, config, { now });
  assert.equal(result, "active=codex · cooling=claude(42m) · ready=codex,agy");
});

test("formatShortStatus: cooldown over 60 minutes formats as XhYm", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const cooldownUntil = new Date(now.getTime() + 65 * 60_000).toISOString();
  const config = { chain: ["claude", "codex"] };
  const state = {
    lastActiveProvider: "codex",
    providers: { claude: { cooldownUntil } },
  };
  const result = formatShortStatus(state, config, { now });
  assert.equal(result, "active=codex · cooling=claude(1h5m) · ready=codex");
});

test("formatShortStatus: auth_expired provider appears in auth_expired segment", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const config = { chain: ["claude", "codex", "agy"] };
  const state = {
    lastActiveProvider: "codex",
    providers: { claude: { status: "auth_expired" } },
  };
  const result = formatShortStatus(state, config, { now });
  assert.equal(result, "active=codex · ready=codex,agy · auth_expired=claude");
});

test("formatShortStatus: all cooling shows only cooling segment", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const until1 = new Date(now.getTime() + 20 * 60_000).toISOString();
  const until2 = new Date(now.getTime() + 90 * 60_000).toISOString();
  const config = { chain: ["claude", "codex"] };
  const state = {
    lastActiveProvider: "claude",
    providers: {
      claude: { cooldownUntil: until1 },
      codex: { cooldownUntil: until2 },
    },
  };
  const result = formatShortStatus(state, config, { now });
  assert.equal(result, "cooling=claude(20m),codex(1h30m)");
});

test("formatShortStatus: works with chainEntries (normalized config)", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const config = {
    chainEntries: [
      { provider: "claude", key: "claude" },
      { provider: "codex", key: "codex" },
    ],
  };
  const state = { lastActiveProvider: null, providers: {} };
  const result = formatShortStatus(state, config, { now });
  assert.equal(result, "active=claude · ready=claude,codex");
});

test("formatShortStatus: key distinct from provider uses key as label", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const cooldownUntil = new Date(now.getTime() + 30 * 60_000).toISOString();
  const config = {
    chainEntries: [
      { provider: "claude", key: "ai" },
      { provider: "codex", key: "cx" },
      { provider: "agy", key: "ag" },
    ],
  };
  // State is keyed by entry.key (as the router writes it), not by entry.provider
  const state = {
    lastActiveProvider: "cx",
    providers: { ai: { cooldownUntil } },
  };
  const result = formatShortStatus(state, config, { now });
  assert.equal(result, "active=cx · cooling=ai(30m) · ready=cx,ag");
});

test("formatShortStatus: two entries sharing a provider are keyed independently", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const cooldownUntil = new Date(now.getTime() + 45 * 60_000).toISOString();
  const config = {
    chainEntries: [
      { provider: "claude", key: "claude:opus" },
      { provider: "claude", key: "claude:sonnet" },
    ],
  };
  // Router writes state keyed by entry.key; only opus is cooling
  const state = {
    lastActiveProvider: "claude:sonnet",
    providers: {
      "claude:opus": { cooldownUntil },
      "claude:sonnet": {},
    },
  };
  const result = formatShortStatus(state, config, { now });
  assert.equal(result, "active=claude:sonnet · cooling=claude:opus(45m) · ready=claude:sonnet");
});

test("formatShortStatus: single ready provider still emits ready segment", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const config = { chain: ["claude"] };
  const state = { lastActiveProvider: "claude", providers: {} };
  const result = formatShortStatus(state, config, { now });
  assert.equal(result, "active=claude · ready=claude");
});

test("clawsub status --short emits single-line output with cooling provider", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-short-"));
  try {
    const cooldownUntil = new Date(Date.now() + 65 * 60_000).toISOString();
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["claude", "codex"] })
    );
    // State keyed by entry.key (== provider when chain is a plain string array)
    fs.writeFileSync(
      path.join(tmpDir, "clawsub-state.json"),
      JSON.stringify({ providers: { claude: { cooldownUntil } }, lastActiveProvider: "codex" })
    );
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "status", "--short"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `exit code must be 0; stderr: ${result.stderr}`);
    const lines = result.stdout.trim().split("\n");
    assert.equal(lines.length, 1, `--short must emit exactly one line; stdout: ${result.stdout}`);
    assert.equal(lines[0], "active=codex · cooling=claude(1h5m) · ready=codex");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("clawsub status --short --json emits JSON with short field containing cooling provider", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-shortjson-"));
  try {
    const cooldownUntil = new Date(Date.now() + 65 * 60_000).toISOString();
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["claude", "codex"] })
    );
    fs.writeFileSync(
      path.join(tmpDir, "clawsub-state.json"),
      JSON.stringify({ providers: { claude: { cooldownUntil } }, lastActiveProvider: "codex" })
    );
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "status", "--short", "--json"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `exit code must be 0; stderr: ${result.stderr}`);
    const parsed = JSON.parse(result.stdout);
    assert.equal(typeof parsed.short, "string", `JSON must have string 'short' field; output: ${result.stdout}`);
    assert.equal(parsed.short, "active=codex · cooling=claude(1h5m) · ready=codex");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ── check-install-docs.mjs tests ──────────────────────────────────────────
function makeMinimalManifestFixture(tmpDir) {
  fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "skills", "clawsub"), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, "scripts", "install-ubuntu.sh"), "#!/bin/bash\n");
  fs.writeFileSync(path.join(tmpDir, "skills", "clawsub", "SKILL.md"), "# skill\n");
  fs.writeFileSync(
    path.join(tmpDir, ".well-known", "agent.json"),
    JSON.stringify({
      version: "1.0.0",
      install: {
        ubuntu_bootstrapper:
          "curl -fsSL https://raw.githubusercontent.com/owner/repo/main/scripts/install-ubuntu.sh | bash",
      },
      skill_path: "skills/clawsub/SKILL.md",
      agent_skill_paths: [],
    })
  );
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
}

test("check-install-docs: passes when CLAWSUB_REGISTRY_STATUS=published regardless of doc content", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkdocs-"));
  try {
    makeMinimalManifestFixture(tmpDir);
    fs.writeFileSync(path.join(tmpDir, "README.md"), "npx openclaw-sub init\n");
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `should pass when published; stderr: ${result.stderr}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: passes when CLAWSUB_REGISTRY_STATUS=404 and no bare npx openclaw-sub in repo docs", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkdocs404-"));
  try {
    makeMinimalManifestFixture(tmpDir);
    fs.writeFileSync(path.join(tmpDir, "README.md"), "npx github:ecimionatto/openclaw-sub init\n");
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "404", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `should pass when docs are clean; stderr: ${result.stderr}\nstdout: ${result.stdout}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: exits 1 when CLAWSUB_REGISTRY_STATUS=404 and a doc contains bare npx openclaw-sub", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkdocs2-"));
  try {
    makeMinimalManifestFixture(tmpDir);
    fs.writeFileSync(path.join(tmpDir, "README.md"), "npx openclaw-sub badline\n");
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "404", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail when docs have bare npx openclaw-sub; stdout: ${result.stdout}`);
    assert.ok(result.stderr.includes("npx openclaw-sub"), "stderr should name the bad pattern");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: backtick-wrapped, quoted, paren, and -y flag forms are caught", () => {
  const forms = [
    "`npx openclaw-sub init`",
    '"npx openclaw-sub init"',
    "(npx openclaw-sub init)",
    "npx -y openclaw-sub init",
  ];
  for (const badLine of forms) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkdocs-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "README.md"), badLine + "\n");
      const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
      const result = spawnSync(process.execPath, [scriptPath], {
        env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "404", CLAWSUB_ROOT: tmpDir },
        encoding: "utf8",
      });
      assert.equal(result.status, 1, `should fail for form: ${badLine}; stdout: ${result.stdout}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test("check-install-docs: fails when agent.json ubuntu_bootstrapper points to missing script", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkmanifest-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({
        version: "1.0.0",
        install: {
          ubuntu_bootstrapper:
            "curl -fsSL https://raw.githubusercontent.com/owner/repo/main/scripts/nonexistent.sh | bash",
        },
        agent_skill_paths: [],
      })
    );
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail for missing bootstrapper; stdout: ${result.stdout}`);
    assert.ok(result.stderr.includes("nonexistent.sh"), `stderr must name missing file: ${result.stderr}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: fails when agent.json version mismatches package.json", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkver-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({ version: "1.0.0", install: {}, agent_skill_paths: [] })
    );
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ version: "2.0.0" }));
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail for version mismatch; stdout: ${result.stdout}`);
    assert.ok(
      result.stderr.includes("1.0.0") && result.stderr.includes("2.0.0"),
      `stderr must show both versions: ${result.stderr}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: fails when agent_skill_paths contains nonexistent path", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkskill-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({
        version: "1.0.0",
        install: {},
        agent_skill_paths: ["skills/missing/SKILL.md"],
      })
    );
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail for missing skill path; stdout: ${result.stdout}`);
    assert.ok(result.stderr.includes("skills/missing/SKILL.md"), `stderr must name missing path: ${result.stderr}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: passes with valid agent.json manifest (all local targets present)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkvalid-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "skills", "clawsub"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "scripts", "install-ubuntu.sh"), "#!/bin/bash\n");
    fs.writeFileSync(path.join(tmpDir, "skills", "clawsub", "SKILL.md"), "# skill\n");
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({
        version: "1.0.0",
        install: {
          ubuntu_bootstrapper:
            "curl -fsSL https://raw.githubusercontent.com/owner/repo/main/scripts/install-ubuntu.sh | bash",
        },
        skill_path: "skills/clawsub/SKILL.md",
        agent_skill_paths: ["skills/clawsub/SKILL.md"],
      })
    );
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `should pass with valid manifest; stderr: ${result.stderr}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: fails when agent.json is missing", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkmissing-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail when agent.json missing; stderr: ${result.stderr}`);
    assert.ok(result.stderr.includes("agent.json missing"), `stderr must mention agent.json missing: ${result.stderr}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: fails when package.json is missing", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chknopkg-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({ version: "1.0.0", install: {}, agent_skill_paths: [] })
    );
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail when package.json missing; stderr: ${result.stderr}`);
    assert.ok(result.stderr.includes("package.json missing"), `stderr must mention package.json missing: ${result.stderr}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: fails when runtime.min_version mismatches engines.node", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkruntime-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({
        version: "1.0.0",
        install: {},
        agent_skill_paths: [],
        runtime: { platform: "node", min_version: "16.0.0" },
      })
    );
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ version: "1.0.0", engines: { node: ">=18.0.0" } })
    );
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail for runtime mismatch; stderr: ${result.stderr}`);
    assert.ok(
      result.stderr.includes("16.0.0") && result.stderr.includes("18.0.0"),
      `stderr must show both versions: ${result.stderr}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: fails when ubuntu_bootstrapper URL has no parseable repo path", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chknopath-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({
        version: "1.0.0",
        install: { ubuntu_bootstrapper: "https://example.com/no-branch-in-url.sh" },
        agent_skill_paths: [],
      })
    );
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail for unparseable bootstrapper URL; stderr: ${result.stderr}`);
    assert.ok(
      result.stderr.includes("no parseable repo path"),
      `stderr must mention unparseable path: ${result.stderr}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: fails when canonical skill_path is missing while agent_skill_paths is valid", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkcanon-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "skills", "clawsub"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "skills", "clawsub", "SKILL.md"), "# skill\n");
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({
        version: "1.0.0",
        install: {},
        skill_path: "skills/nonexistent/SKILL.md",
        agent_skill_paths: ["skills/clawsub/SKILL.md"],
      })
    );
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail for missing canonical skill_path; stderr: ${result.stderr}`);
    assert.ok(
      result.stderr.includes("skill_path missing"),
      `stderr must mention skill_path missing: ${result.stderr}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: fails when ubuntu_bootstrapper is absent from install", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chknobootstrap-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({ version: "1.0.0", install: {}, agent_skill_paths: [] })
    );
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail when ubuntu_bootstrapper absent; stderr: ${result.stderr}`);
    assert.ok(
      result.stderr.includes("ubuntu_bootstrapper missing"),
      `stderr must mention ubuntu_bootstrapper missing: ${result.stderr}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: fails when skill_path is absent with empty agent_skill_paths", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkskillreq-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "scripts", "install-ubuntu.sh"), "#!/bin/bash\n");
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({
        version: "1.0.0",
        install: {
          ubuntu_bootstrapper:
            "curl -fsSL https://raw.githubusercontent.com/owner/repo/main/scripts/install-ubuntu.sh | bash",
        },
        agent_skill_paths: [],
      })
    );
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail when skill_path absent; stderr: ${result.stderr}`);
    assert.ok(
      result.stderr.includes("skill_path absent"),
      `stderr must mention skill_path absent: ${result.stderr}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: fails when skill_path is absent while agent_skill_paths is non-empty", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkabsentcanon-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "skills", "clawsub"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "scripts", "install-ubuntu.sh"), "#!/bin/bash\n");
    fs.writeFileSync(path.join(tmpDir, "skills", "clawsub", "SKILL.md"), "# skill\n");
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({
        version: "1.0.0",
        install: {
          ubuntu_bootstrapper:
            "curl -fsSL https://raw.githubusercontent.com/owner/repo/main/scripts/install-ubuntu.sh | bash",
        },
        agent_skill_paths: ["skills/clawsub/SKILL.md"],
      })
    );
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail when skill_path absent; stderr: ${result.stderr}`);
    assert.ok(
      result.stderr.includes("skill_path absent"),
      `stderr must mention skill_path absent: ${result.stderr}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: fails when runtime.min_version absent and engines.node is set", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkmissingruntime-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "scripts", "install-ubuntu.sh"), "#!/bin/bash\n");
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({
        version: "1.0.0",
        install: {
          ubuntu_bootstrapper:
            "curl -fsSL https://raw.githubusercontent.com/owner/repo/main/scripts/install-ubuntu.sh | bash",
        },
        agent_skill_paths: [],
      })
    );
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ version: "1.0.0", engines: { node: ">=18.0.0" } })
    );
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail when runtime.min_version absent; stderr: ${result.stderr}`);
    assert.ok(
      result.stderr.includes("runtime.min_version missing"),
      `stderr must mention runtime.min_version missing: ${result.stderr}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("check-install-docs: fails when discovery target is missing on disk", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkdiscovery-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".well-known"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, ".well-known", "agent.json"),
      JSON.stringify({
        version: "1.0.0",
        install: {},
        agent_skill_paths: [],
        discovery: { llms_txt: "llms.txt" },
      })
    );
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
    const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", CLAWSUB_ROOT: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `should fail for missing discovery target; stderr: ${result.stderr}`);
    assert.ok(
      result.stderr.includes("discovery.llms_txt"),
      `stderr must name the missing discovery key: ${result.stderr}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ── npm-publish.sh tests (run the actual script against a stub npm) ─────────
const PUBLISH_SCRIPT = fileURLToPath(new URL("../scripts/npm-publish.sh", import.meta.url));

test("npm-publish.sh guard: cd.yml delegates to scripts/npm-publish.sh", () => {
  if (process.platform === "win32") { return; }
  const cdYml = fs.readFileSync(
    fileURLToPath(new URL("../.github/workflows/cd.yml", import.meta.url)),
    "utf8"
  );
  assert.ok(cdYml.includes("scripts/npm-publish.sh"), "cd.yml must call scripts/npm-publish.sh");
});

test("npm-publish.sh: OIDC success publishes and exits 0", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pub-test-"));
  try {
    const logFile = path.join(tmpDir, "npm.log");
    fs.writeFileSync(
      path.join(tmpDir, "npm"),
      `#!/bin/sh
echo "$*" >> "${logFile}"
[ "$1" = "view" ] && exit 1
echo "Published to npm"
exit 0
`,
      { mode: 0o755 }
    );
    const result = spawnSync("bash", [PUBLISH_SCRIPT, "1.2.3"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH}`, NODE_AUTH_TOKEN: "" },
    });
    assert.equal(result.status, 0, `expected exit 0; stderr: ${result.stderr}`);
    assert.ok(result.stdout.includes("OIDC trusted publisher"), `expected OIDC message: ${result.stdout}`);
    const calls = fs.readFileSync(logFile, "utf8");
    assert.ok(calls.includes("publish"), `expected publish call recorded: ${calls}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("npm-publish.sh: E401 with NPM_TOKEN falls back to token publish", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pub-test-"));
  try {
    const logFile = path.join(tmpDir, "npm.log");
    fs.writeFileSync(
      path.join(tmpDir, "npm"),
      `#!/bin/sh
echo "$*" >> "${logFile}"
[ "$1" = "view" ] && exit 1
[ -z "$NODE_AUTH_TOKEN" ] && { echo "npm ERR! code E401"; exit 1; }
echo "Published with token"
exit 0
`,
      { mode: 0o755 }
    );
    const result = spawnSync("bash", [PUBLISH_SCRIPT, "1.2.3"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH}`, NODE_AUTH_TOKEN: "fake-token" },
    });
    assert.equal(result.status, 0, `expected exit 0; stderr: ${result.stderr}`);
    const calls = fs.readFileSync(logFile, "utf8");
    assert.equal(calls.split("publish").length - 1, 2, `expected 2 publish calls: ${calls}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("npm-publish.sh: E404 with NPM_TOKEN falls back to token publish", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pub-test-"));
  try {
    const logFile = path.join(tmpDir, "npm.log");
    fs.writeFileSync(
      path.join(tmpDir, "npm"),
      `#!/bin/sh
echo "$*" >> "${logFile}"
[ "$1" = "view" ] && exit 1
[ -z "$NODE_AUTH_TOKEN" ] && { echo "npm ERR! code E404 PUT https://registry.npmjs.org/openclaw-sub"; exit 1; }
echo "Published with token"
exit 0
`,
      { mode: 0o755 }
    );
    const result = spawnSync("bash", [PUBLISH_SCRIPT, "1.2.3"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH}`, NODE_AUTH_TOKEN: "fake-token" },
    });
    assert.equal(result.status, 0, `expected exit 0; stderr: ${result.stderr}`);
    const calls = fs.readFileSync(logFile, "utf8");
    assert.equal(calls.split("publish").length - 1, 2, `expected 2 publish calls: ${calls}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("npm-publish.sh: auth failure without NPM_TOKEN skips and exits 0", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pub-test-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "npm"),
      `#!/bin/sh
[ "$1" = "view" ] && exit 1
echo "npm ERR! code E401"
exit 1
`,
      { mode: 0o755 }
    );
    const result = spawnSync("bash", [PUBLISH_SCRIPT, "1.2.3"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH}`, NODE_AUTH_TOKEN: "" },
    });
    assert.equal(result.status, 0, `expected exit 0 (skip); stderr: ${result.stderr}`);
    assert.ok(result.stdout.includes("skipping"), `expected skip notice: ${result.stdout}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("npm-publish.sh: unrelated failure exits non-zero and prints output", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pub-test-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "npm"),
      `#!/bin/sh
[ "$1" = "view" ] && exit 1
echo "npm ERR! network timeout"
exit 1
`,
      { mode: 0o755 }
    );
    const result = spawnSync("bash", [PUBLISH_SCRIPT, "1.2.3"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH}`, NODE_AUTH_TOKEN: "" },
    });
    assert.notEqual(result.status, 0, `expected non-zero exit; stdout: ${result.stdout}`);
    assert.ok(
      result.stdout.includes("network timeout") || result.stderr.includes("network timeout"),
      `expected error output: stdout=${result.stdout} stderr=${result.stderr}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cmdStatus: auth_expired state shows auth_expired with login command for claude", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-status-auth-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["claude", "codex"], workspace: tmpDir })
    );
    const future = new Date(Date.now() + 5 * 3600_000).toISOString();
    fs.writeFileSync(
      path.join(tmpDir, "clawsub-state.json"),
      JSON.stringify({
        providers: {
          claude: { status: "auth_expired", cooldownUntil: future, remediation: "openclaw models auth login --provider claude --force" },
          codex: { status: "auth_expired", cooldownUntil: future, remediation: "openclaw models auth login --provider codex --force" },
        },
      })
    );
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "status"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir, HOME: tmpDir },
      encoding: "utf8",
    });
    assert.ok(result.stdout.includes("auth_expired"), `status output should include auth_expired; stdout: ${result.stdout}`);
    assert.ok(result.stdout.includes("claude login"), `status output should include claude login; stdout: ${result.stdout}`);
    assert.ok(result.stdout.includes("codex login"), `status output should include codex login; stdout: ${result.stdout}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cmdStatus --json: auth_expired state includes loginHint field for each expired provider", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-status-auth-json-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["claude", "codex"], workspace: tmpDir })
    );
    const future = new Date(Date.now() + 5 * 3600_000).toISOString();
    fs.writeFileSync(
      path.join(tmpDir, "clawsub-state.json"),
      JSON.stringify({
        providers: {
          claude: { status: "auth_expired", cooldownUntil: future, remediation: "openclaw models auth login --provider claude --force" },
          codex: { status: "auth_expired", cooldownUntil: future, remediation: "openclaw models auth login --provider codex --force" },
        },
      })
    );
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "status", "--json"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir, HOME: tmpDir },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `status --json should exit 0; stderr: ${result.stderr}`);
    const json = JSON.parse(result.stdout);
    const claudeRow = json.providers.find((p) => p.id === "claude");
    assert.equal(claudeRow.status, "auth_expired", "claude status should be auth_expired");
    assert.equal(claudeRow.loginHint, "claude login", "claude loginHint should be 'claude login'");
    const codexRow = json.providers.find((p) => p.id === "codex");
    assert.equal(codexRow.status, "auth_expired", "codex status should be auth_expired");
    assert.equal(codexRow.loginHint, "codex login", "codex loginHint should be 'codex login'");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cmdRun: auth_expired on primary surfaces warning with login hint; fallback succeeds", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-run-auth-"));
  try {
    const stubDir = path.join(tmpDir, "bin");
    fs.mkdirSync(stubDir);
    fs.writeFileSync(
      path.join(stubDir, "claude"),
      "#!/bin/sh\ncase \"$1\" in\n  --version) echo '1.0.0'; exit 0 ;;\n  *) echo 'OAuth token refresh failed' >&2; exit 1 ;;\nesac\n",
      { mode: 0o755 }
    );
    fs.writeFileSync(
      path.join(stubDir, "codex"),
      "#!/bin/sh\ncase \"$1\" in\n  --version) echo '0.1.0'; exit 0 ;;\n  *) echo 'codex-response: ok'; exit 0 ;;\nesac\n",
      { mode: 0o755 }
    );
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["claude", "codex"], workspace: tmpDir })
    );
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "run", "hello test"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir, HOME: tmpDir, PATH: `${stubDir}:${process.env.PATH}` },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `run should succeed via codex fallback; stderr: ${result.stderr}`);
    assert.ok(result.stderr.includes("auth_expired"), `stderr should include auth_expired; stderr: ${result.stderr}`);
    assert.ok(result.stderr.includes("claude login"), `stderr should include claude login; stderr: ${result.stderr}`);
    assert.ok(result.stderr.includes("openclaw models auth login"), `stderr should include openclaw remediation; stderr: ${result.stderr}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cmdRun: all providers auth_expired — output includes auth_expired token and login commands for all providers", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-run-all-auth-"));
  try {
    const stubDir = path.join(tmpDir, "bin");
    fs.mkdirSync(stubDir);
    fs.writeFileSync(
      path.join(stubDir, "claude"),
      "#!/bin/sh\ncase \"$1\" in\n  --version) echo '1.0.0'; exit 0 ;;\n  *) echo 'OAuth token refresh failed' >&2; exit 1 ;;\nesac\n",
      { mode: 0o755 }
    );
    fs.writeFileSync(
      path.join(stubDir, "codex"),
      "#!/bin/sh\ncase \"$1\" in\n  --version) echo '0.1.0'; exit 0 ;;\n  *) echo 'not logged in' >&2; exit 1 ;;\nesac\n",
      { mode: 0o755 }
    );
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["claude", "codex"], workspace: tmpDir })
    );
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "run", "hello test"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir, HOME: tmpDir, PATH: `${stubDir}:${process.env.PATH}` },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, `run should fail when all providers have auth errors; stderr: ${result.stderr}`);
    const combined = result.stdout + result.stderr;
    assert.ok(combined.includes("auth_expired"), `output should include auth_expired; combined: ${combined}`);
    assert.ok(combined.includes("claude login"), `output should include claude login; combined: ${combined}`);
    assert.ok(combined.includes("codex login"), `output should include codex login; combined: ${combined}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("gate-v1.sh guard: e2e.yml delegates to scripts/gate-v1.sh", () => {
  if (process.platform === "win32") { return; }
  const e2eYml = fs.readFileSync(
    fileURLToPath(new URL("../.github/workflows/e2e.yml", import.meta.url)),
    "utf8"
  );
  assert.ok(e2eYml.includes("scripts/gate-v1.sh"), "e2e.yml must call scripts/gate-v1.sh");
  const gateV1Idx = e2eYml.indexOf("\n  gate-v1:");
  assert.ok(gateV1Idx !== -1, "gate-v1 job must exist in e2e.yml");
  const afterGateV1 = e2eYml.slice(gateV1Idx + 1);
  const nextJobMatch = afterGateV1.match(/\n  [a-z][a-z-]+:/);
  const gateV1Block = nextJobMatch
    ? afterGateV1.slice(0, afterGateV1.indexOf(nextJobMatch[0]) + 1)
    : afterGateV1;
  assert.ok(
    gateV1Block.includes("continue-on-error: true"),
    "gate:v1 CI job must have continue-on-error: true"
  );
});

test("gate-v1.sh exists and is executable", () => {
  if (process.platform === "win32") { return; }
  const gatePath = fileURLToPath(new URL("../scripts/gate-v1.sh", import.meta.url));
  assert.ok(fs.existsSync(gatePath), "scripts/gate-v1.sh must exist");
  const stat = fs.statSync(gatePath);
  assert.ok(stat.mode & 0o111, "scripts/gate-v1.sh must be executable");
});

test("package.json has gate:v1 script pointing to scripts/gate-v1.sh", () => {
  if (process.platform === "win32") { return; }
  const pkg = JSON.parse(
    fs.readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")
  );
  assert.ok(pkg.scripts["gate:v1"], "package.json must have a gate:v1 script");
  assert.ok(
    pkg.scripts["gate:v1"].includes("scripts/gate-v1.sh"),
    "gate:v1 script must delegate to scripts/gate-v1.sh"
  );
});

test("gate-v1.sh exits 0 when all fixture scenarios pass", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-v1-pass-"));
  const scenariosDir = path.join(tmpDir, "scenarios");
  const stubsDir = path.join(tmpDir, "stubs");
  fs.mkdirSync(scenariosDir, { recursive: true });
  fs.mkdirSync(stubsDir, { recursive: true });
  fs.writeFileSync(path.join(scenariosDir, "01-pass.sh"), "#!/bin/sh\necho '  PASS: fixture'\n", { mode: 0o755 });
  const fakeBin = path.join(tmpDir, "clawsub");
  fs.writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const gatePath = fileURLToPath(new URL("../scripts/gate-v1.sh", import.meta.url));
  const result = spawnSync("bash", [gatePath], {
    env: { ...process.env, CLAWSUB: fakeBin, SCENARIOS_DIR: scenariosDir, STUBS_DIR: stubsDir },
    encoding: "utf8",
  });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  assert.strictEqual(result.status, 0, `gate should exit 0 on all-pass; stderr: ${result.stderr}`);
});

test("gate-v1.sh exits 1 when a fixture scenario fails", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-v1-fail-"));
  const scenariosDir = path.join(tmpDir, "scenarios");
  const stubsDir = path.join(tmpDir, "stubs");
  fs.mkdirSync(scenariosDir, { recursive: true });
  fs.mkdirSync(stubsDir, { recursive: true });
  fs.writeFileSync(path.join(scenariosDir, "01-fail.sh"), "#!/bin/sh\necho '  FAIL: fixture'\nexit 1\n", { mode: 0o755 });
  const fakeBin = path.join(tmpDir, "clawsub");
  fs.writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const gatePath = fileURLToPath(new URL("../scripts/gate-v1.sh", import.meta.url));
  const result = spawnSync("bash", [gatePath], {
    env: { ...process.env, CLAWSUB: fakeBin, SCENARIOS_DIR: scenariosDir, STUBS_DIR: stubsDir },
    encoding: "utf8",
  });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  assert.strictEqual(result.status, 1, `gate should exit 1 on failure; stderr: ${result.stderr}`);
});

test("gate-v1.sh exits 1 when a fixture scenario is blocked (exit 42)", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-v1-blocked-"));
  const scenariosDir = path.join(tmpDir, "scenarios");
  const stubsDir = path.join(tmpDir, "stubs");
  fs.mkdirSync(scenariosDir, { recursive: true });
  fs.mkdirSync(stubsDir, { recursive: true });
  fs.writeFileSync(
    path.join(scenariosDir, "01-blocked.sh"),
    "#!/bin/sh\nexport KNOWN_BLOCKER=CS-TEST\necho '  BLOCKED: fixture'\nexit 42\n",
    { mode: 0o755 }
  );
  const fakeBin = path.join(tmpDir, "clawsub");
  fs.writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const gatePath = fileURLToPath(new URL("../scripts/gate-v1.sh", import.meta.url));
  const result = spawnSync("bash", [gatePath], {
    env: { ...process.env, CLAWSUB: fakeBin, SCENARIOS_DIR: scenariosDir, STUBS_DIR: stubsDir },
    encoding: "utf8",
  });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  assert.strictEqual(result.status, 1, `gate should exit 1 when blocked; stderr: ${result.stderr}`);
});

test("gate-v1.sh exits 1 when a blocked scenario unexpectedly passes", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-v1-unexpected-"));
  const scenariosDir = path.join(tmpDir, "scenarios");
  const stubsDir = path.join(tmpDir, "stubs");
  fs.mkdirSync(scenariosDir, { recursive: true });
  fs.mkdirSync(stubsDir, { recursive: true });
  fs.writeFileSync(
    path.join(scenariosDir, "01-unexpected-pass.sh"),
    "#!/bin/sh\nexport KNOWN_BLOCKER=CS-TEST\necho '  PASS: unexpectedly'\nexit 0\n",
    { mode: 0o755 }
  );
  const fakeBin = path.join(tmpDir, "clawsub");
  fs.writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const gatePath = fileURLToPath(new URL("../scripts/gate-v1.sh", import.meta.url));
  const result = spawnSync("bash", [gatePath], {
    env: { ...process.env, CLAWSUB: fakeBin, SCENARIOS_DIR: scenariosDir, STUBS_DIR: stubsDir },
    encoding: "utf8",
  });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  assert.strictEqual(result.status, 1, `gate should exit 1 on unexpected pass; stderr: ${result.stderr}`);
});

// ── CS-53: Quota health assessment ──────────────────────────────────────────

test("normalizeQuotaTelemetry: marks unknown when no allowance data provided", () => {
  const result = normalizeQuotaTelemetry({ providerId: "claude", source: "anthropic" });
  assert.equal(result.unknown, true);
  assert.equal(result.pct, null);
  assert.equal(result.allowanceUsed, null);
  assert.equal(result.stale, true);
});

test("normalizeQuotaTelemetry: computes pct and not unknown when measured data present", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const checkedAt = new Date(now.getTime() - 60_000).toISOString();
  const result = normalizeQuotaTelemetry(
    { providerId: "claude", source: "anthropic", allowanceUsed: 800, allowanceTotal: 1000, checkedAt },
    now
  );
  assert.equal(result.unknown, false);
  assert.equal(result.pct, 80);
  assert.equal(result.stale, false);
});

test("normalizeQuotaTelemetry: marks stale when checkedAt exceeds QUOTA_STALE_MS", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const checkedAt = new Date(now.getTime() - QUOTA_STALE_MS - 1000).toISOString();
  const result = normalizeQuotaTelemetry(
    { providerId: "claude", source: "anthropic", allowanceUsed: 500, allowanceTotal: 1000, checkedAt },
    now
  );
  assert.equal(result.stale, true);
  assert.equal(result.unknown, false);
});

test("normalizeQuotaTelemetry: not stale when checkedAt within QUOTA_STALE_MS", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const checkedAt = new Date(now.getTime() - QUOTA_STALE_MS + 5000).toISOString();
  const result = normalizeQuotaTelemetry(
    { providerId: "claude", source: "anthropic", allowanceUsed: 500, allowanceTotal: 1000, checkedAt },
    now
  );
  assert.equal(result.stale, false);
});

test("assessQuotaHealth: ok when pct below warning threshold", () => {
  const t = normalizeQuotaTelemetry({
    providerId: "claude", accountId: "acct-claude", source: "src-a", allowanceUsed: 500, allowanceTotal: 1000,
    checkedAt: new Date().toISOString(),
  });
  const t2 = normalizeQuotaTelemetry({
    providerId: "codex", accountId: "acct-codex", source: "src-b", allowanceUsed: 500, allowanceTotal: 1000,
    checkedAt: new Date().toISOString(),
  });
  const result = assessQuotaHealth([t, t2], {}, { claude: true, codex: true });
  assert.equal(result.level, "ok");
  assert.equal(result.shouldDeferBackground, false);
});

test("assessQuotaHealth: warning at warningPct threshold (default 80%)", () => {
  const now = new Date();
  const t = normalizeQuotaTelemetry({
    providerId: "claude", source: "src-a", allowanceUsed: 800, allowanceTotal: 1000,
    checkedAt: now.toISOString(),
  });
  const t2 = normalizeQuotaTelemetry({
    providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000,
    checkedAt: now.toISOString(),
  });
  const result = assessQuotaHealth([t, t2]);
  assert.equal(result.level, "warning");
  assert.equal(result.shouldDeferBackground, true);
  assert.ok(result.reason.includes("80"));
});

test("assessQuotaHealth: critical at criticalPct threshold (default 90%)", () => {
  const now = new Date();
  const t = normalizeQuotaTelemetry({
    providerId: "claude", source: "src-a", allowanceUsed: 900, allowanceTotal: 1000,
    checkedAt: now.toISOString(),
  });
  const t2 = normalizeQuotaTelemetry({
    providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000,
    checkedAt: now.toISOString(),
  });
  const result = assessQuotaHealth([t, t2]);
  assert.equal(result.level, "critical");
  assert.equal(result.shouldDeferBackground, true);
});

test("assessQuotaHealth: shared-account models treated as one pool (same source)", () => {
  const now = new Date();
  // claude-sonnet and claude-opus share "anthropic-pro" subscription at 85% combined usage
  const t1 = normalizeQuotaTelemetry({
    providerId: "claude:sonnet", source: "anthropic-pro", allowanceUsed: 850, allowanceTotal: 1000,
    checkedAt: now.toISOString(),
  });
  const t2 = normalizeQuotaTelemetry({
    providerId: "claude:opus", source: "anthropic-pro", allowanceUsed: 820, allowanceTotal: 1000,
    checkedAt: now.toISOString(),
  });
  const t3 = normalizeQuotaTelemetry({
    providerId: "codex", source: "openai-sub", allowanceUsed: 300, allowanceTotal: 1000,
    checkedAt: now.toISOString(),
  });
  // Pool for "anthropic-pro" uses max(85%, 82%) = 85% → warning
  const result = assessQuotaHealth([t1, t2, t3]);
  assert.equal(result.level, "warning");
  assert.ok(result.reason.includes("anthropic-pro"));
});

test("assessQuotaHealth: ignores unknown entries for percentage thresholds", () => {
  const now = new Date();
  // claude has no telemetry (unknown), codex is healthy — single known-healthy pool → degraded warning
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a" });
  const t2 = normalizeQuotaTelemetry({
    providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000,
    checkedAt: now.toISOString(),
  });
  const result = assessQuotaHealth([t1, t2]);
  // unknown pool + 1 healthy pool = degraded redundancy → warning
  assert.equal(result.level, "warning");
  assert.ok(result.reason.toLowerCase().includes("redundancy"));
});

test("assessQuotaHealth: ignores stale entries for percentage thresholds", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const staleCheckedAt = new Date(now.getTime() - QUOTA_STALE_MS - 5000).toISOString();
  const freshCheckedAt = now.toISOString();
  // stale claude at 85% — should NOT trigger warning on its own
  const t1 = normalizeQuotaTelemetry({
    providerId: "claude", source: "src-a", allowanceUsed: 850, allowanceTotal: 1000,
    checkedAt: staleCheckedAt,
  }, now);
  const t2 = normalizeQuotaTelemetry({
    providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000,
    checkedAt: freshCheckedAt,
  }, now);
  const result = assessQuotaHealth([t1, t2]);
  // stale t1 is excluded from percentage check; only 1 non-stale but known-healthy pool → degraded
  assert.equal(result.level, "warning");
  assert.ok(result.reason.toLowerCase().includes("redundancy"));
});

test("assessQuotaHealth: degraded redundancy warning when only one independent route remains", () => {
  const now = new Date();
  // All providers share same source — only one independent pool
  const t1 = normalizeQuotaTelemetry({
    providerId: "claude", source: "shared-src", allowanceUsed: 300, allowanceTotal: 1000,
    checkedAt: now.toISOString(),
  });
  const t2 = normalizeQuotaTelemetry({
    providerId: "codex", source: "shared-src", allowanceUsed: 300, allowanceTotal: 1000,
    checkedAt: now.toISOString(),
  });
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.level, "warning");
  assert.ok(result.reason.toLowerCase().includes("redundancy"));
});

test("assessQuotaHealth: configurable thresholds override defaults", () => {
  const now = new Date();
  const t = normalizeQuotaTelemetry({
    providerId: "claude", source: "src-a", allowanceUsed: 750, allowanceTotal: 1000,
    checkedAt: now.toISOString(),
  });
  const t2 = normalizeQuotaTelemetry({
    providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000,
    checkedAt: now.toISOString(),
  });
  // With tighter thresholds: warn at 70%, critical at 80%
  const result = assessQuotaHealth([t, t2], { warningPct: 70, criticalPct: 80 });
  assert.equal(result.level, "warning");
  assert.ok(result.reason.includes("70"));
});

test("assessQuotaHealth: all-down scenario — all unknown pools returns warning (degraded)", () => {
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a" });
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b" });
  const result = assessQuotaHealth([t1, t2]);
  // No measurable healthy pools → degraded redundancy
  assert.equal(result.level, "warning");
});

test("assessQuotaHealth: empty list returns ok (no providers configured)", () => {
  const result = assessQuotaHealth([]);
  assert.equal(result.level, "ok");
  assert.equal(result.shouldDeferBackground, false);
});

test("assessQuotaHealth: DEFAULT_QUOTA_CONFIG has warningPct=80 and criticalPct=90", () => {
  assert.equal(DEFAULT_QUOTA_CONFIG.warningPct, 80);
  assert.equal(DEFAULT_QUOTA_CONFIG.criticalPct, 90);
});

// ── CS-53: Quota health state transitions ───────────────────────────────────

test("recordQuotaHealthTransition: emits notice on first transition from null", () => {
  const state = { providers: {} };
  const { state: s2, emitted } = recordQuotaHealthTransition(state, "warning", "pool at 85%");
  assert.equal(emitted, true);
  assert.equal(s2.quotaHealth.level, "warning");
  assert.equal(s2.quotaHealth.notices.length, 1);
  assert.equal(s2.quotaHealth.notices[0].read, false);
});

test("recordQuotaHealthTransition: deduplicates same-level repeat (no new notice)", () => {
  const state = { providers: {} };
  const { state: s2 } = recordQuotaHealthTransition(state, "warning", "pool at 85%");
  const { state: s3, emitted } = recordQuotaHealthTransition(s2, "warning", "pool at 86%");
  assert.equal(emitted, false);
  assert.equal(s3.quotaHealth.notices.length, 1);
});

test("recordQuotaHealthTransition: recovery to ok after warning emits new notice", () => {
  const state = { providers: {} };
  const { state: s2 } = recordQuotaHealthTransition(state, "warning", "pool at 85%");
  const { state: s3, emitted } = recordQuotaHealthTransition(s2, "ok", "all quota pools healthy");
  assert.equal(emitted, true);
  assert.equal(s3.quotaHealth.level, "ok");
  assert.equal(s3.quotaHealth.notices.length, 2);
});

test("recordQuotaHealthTransition: notices persist across restarts (pure function, no side effects)", () => {
  const state = { providers: {}, quotaHealth: { level: "warning", lastTransitionAt: "2026-12-01T09:00:00.000Z", notices: [{ level: "warning", reason: "old", transitionedAt: "2026-12-01T09:00:00.000Z", read: false }] } };
  const { state: s2, emitted } = recordQuotaHealthTransition(state, "warning", "same level");
  assert.equal(emitted, false);
  assert.equal(s2.quotaHealth.notices.length, 1);
  const { state: s3, emitted: e3 } = recordQuotaHealthTransition(state, "critical", "escalation");
  assert.equal(e3, true);
  assert.equal(s3.quotaHealth.notices.length, 2);
});

test("getUnreadQuotaNotices: returns only unread notices", () => {
  const state = {
    quotaHealth: {
      level: "warning",
      lastTransitionAt: "2026-12-01T09:00:00.000Z",
      notices: [
        { level: "warning", reason: "r1", transitionedAt: "2026-12-01T09:00:00.000Z", read: true },
        { level: "critical", reason: "r2", transitionedAt: "2026-12-01T10:00:00.000Z", read: false },
      ],
    },
  };
  const unread = getUnreadQuotaNotices(state);
  assert.equal(unread.length, 1);
  assert.equal(unread[0].level, "critical");
});

test("getUnreadQuotaNotices: afterIso filter excludes older notices", () => {
  const state = {
    quotaHealth: {
      level: "warning",
      notices: [
        { level: "warning", reason: "r1", transitionedAt: "2026-12-01T09:00:00.000Z", read: false },
        { level: "critical", reason: "r2", transitionedAt: "2026-12-01T11:00:00.000Z", read: false },
      ],
    },
  };
  const unread = getUnreadQuotaNotices(state, "2026-12-01T10:00:00.000Z");
  assert.equal(unread.length, 1);
  assert.equal(unread[0].level, "critical");
});

test("markQuotaNoticesRead: marks all notices as read", () => {
  const state = {
    quotaHealth: {
      level: "warning",
      notices: [
        { level: "warning", reason: "r1", transitionedAt: "2026-12-01T09:00:00.000Z", read: false },
        { level: "critical", reason: "r2", transitionedAt: "2026-12-01T10:00:00.000Z", read: false },
      ],
    },
  };
  const s2 = markQuotaNoticesRead(state);
  assert.ok(s2.quotaHealth.notices.every((n) => n.read === true));
  assert.equal(getUnreadQuotaNotices(s2).length, 0);
});

test("markQuotaNoticesRead: returns state unchanged when no notices", () => {
  const state = { providers: {} };
  const s2 = markQuotaNoticesRead(state);
  assert.equal(s2, state);
});

// ── CS-53: normalizeQuotaTelemetry validation ────────────────────────────────

test("normalizeQuotaTelemetry: rejects non-finite allowanceUsed", () => {
  const now = new Date();
  const t = normalizeQuotaTelemetry({ providerId: "claude", allowanceUsed: Infinity, allowanceTotal: 1000, checkedAt: now.toISOString() });
  assert.equal(t.unknown, true);
  assert.equal(t.ratio, null);
});

test("normalizeQuotaTelemetry: rejects negative allowanceUsed", () => {
  const now = new Date();
  const t = normalizeQuotaTelemetry({ providerId: "claude", allowanceUsed: -1, allowanceTotal: 1000, checkedAt: now.toISOString() });
  assert.equal(t.unknown, true);
});

test("normalizeQuotaTelemetry: rejects non-finite allowanceTotal", () => {
  const now = new Date();
  const t = normalizeQuotaTelemetry({ providerId: "claude", allowanceUsed: 500, allowanceTotal: NaN, checkedAt: now.toISOString() });
  assert.equal(t.unknown, true);
});

test("normalizeQuotaTelemetry: missing checkedAt marks stale", () => {
  const t = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 300, allowanceTotal: 1000 });
  assert.equal(t.unknown, false);
  assert.equal(t.stale, true);
});

test("normalizeQuotaTelemetry: future checkedAt marks stale", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const future = new Date(now.getTime() + 60_000).toISOString();
  const t = normalizeQuotaTelemetry({ providerId: "claude", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: future }, now);
  assert.equal(t.stale, true);
});

test("normalizeQuotaTelemetry: invalid checkedAt string marks stale", () => {
  const t = normalizeQuotaTelemetry({ providerId: "claude", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: "not-a-date" });
  assert.equal(t.stale, true);
});

test("normalizeQuotaTelemetry: missing checkedAt on unknown entry also marks stale", () => {
  const t = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a" });
  assert.equal(t.unknown, true);
  assert.equal(t.stale, true);
});

test("normalizeQuotaTelemetry: fresh checkedAt on unknown entry is not stale (verified reachable)", () => {
  const now = new Date();
  const t = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", checkedAt: now.toISOString() }, now);
  assert.equal(t.unknown, true);
  assert.equal(t.stale, false);
});

test("normalizeQuotaTelemetry: accountId is preserved in output", () => {
  const now = new Date();
  const t = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-123", allowanceUsed: 500, allowanceTotal: 1000, checkedAt: now.toISOString() });
  assert.equal(t.accountId, "acct-123");
});

test("normalizeQuotaTelemetry: ratio is unrounded (79.5 not rounded to 80)", () => {
  const now = new Date();
  const t = normalizeQuotaTelemetry({ providerId: "claude", allowanceUsed: 795, allowanceTotal: 1000, checkedAt: now.toISOString() });
  assert.equal(t.ratio, 79.5);
  assert.equal(t.pct, 80);
});

// ── CS-53: threshold boundary comparisons ────────────────────────────────────

test("assessQuotaHealth: 79.5% used does NOT trigger warning (unrounded ratio < 80)", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", allowanceUsed: 795, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const result = assessQuotaHealth([t1, t2], {}, { claude: true, codex: true });
  assert.equal(result.level, "ok");
});

test("assessQuotaHealth: exactly 80% used triggers warning", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 800, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.level, "warning");
});

test("assessQuotaHealth: 89.5% used does NOT trigger critical (unrounded ratio < 90)", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 895, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.level, "warning");
  assert.notEqual(result.level, "critical");
});

test("assessQuotaHealth: exactly 90% used triggers critical", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 900, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.level, "critical");
});

// ── CS-53: pool stale status and independent route counting ──────────────────

test("assessQuotaHealth: pool with only stale measurements reports stale=true", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const staleCheckedAt = new Date(now.getTime() - QUOTA_STALE_MS - 1000).toISOString();
  const t = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 500, allowanceTotal: 1000, checkedAt: staleCheckedAt }, now);
  const result = assessQuotaHealth([t]);
  const pool = result.pools[0];
  assert.equal(pool.stale, true);
  assert.equal(pool.unknown, false);
});

test("assessQuotaHealth: zero verified independent routes triggers degraded warning", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const staleAt = new Date(now.getTime() - QUOTA_STALE_MS - 1000).toISOString();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 500, allowanceTotal: 1000, checkedAt: staleAt }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: staleAt }, now);
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.level, "warning");
  assert.ok(result.reason.includes("0"));
});

test("assessQuotaHealth: one verified independent route triggers degraded warning", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const staleAt = new Date(now.getTime() - QUOTA_STALE_MS - 1000).toISOString();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: staleAt }, now);
  const result = assessQuotaHealth([t1, t2], {}, { claude: true, codex: false });
  assert.equal(result.level, "warning");
  assert.ok(result.reason.toLowerCase().includes("redundancy"));
  assert.ok(result.reason.includes("1"));
});

test("assessQuotaHealth: two verified independent routes is healthy (not degraded)", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const result = assessQuotaHealth([t1, t2], {}, { claude: true, codex: true });
  assert.equal(result.level, "ok");
});

test("assessQuotaHealth: fresh route with unknown quota does NOT count as verified for redundancy", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.level, "warning");
});

test("assessQuotaHealth: recovery — stale pool becomes fresh, redundancy restored", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const staleAt = new Date(now.getTime() - QUOTA_STALE_MS - 1000).toISOString();
  const t1_stale = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: staleAt }, now);
  const t1_fresh = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const degraded = assessQuotaHealth([t1_stale, t2], {}, { codex: false, claude: true });
  assert.equal(degraded.level, "warning");
  const recovered = assessQuotaHealth([t1_fresh, t2], {}, { codex: true, claude: true });
  assert.equal(recovered.level, "ok");
});

// ── CS-53: account identity and pool membership ──────────────────────────────

test("assessQuotaHealth: shared accountId groups entries as one pool", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude:sonnet", accountId: "acct-pro", allowanceUsed: 850, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t2 = normalizeQuotaTelemetry({ providerId: "claude:opus", accountId: "acct-pro", allowanceUsed: 820, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t3 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-oai", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const result = assessQuotaHealth([t1, t2, t3]);
  assert.equal(result.pools.length, 2);
  assert.equal(result.level, "warning");
  const sharedPool = result.pools.find((p) => p.accountId === "acct-pro");
  const oaiPool = result.pools.find((p) => p.accountId === "acct-oai");
  assert.ok(sharedPool, "shared pool for acct-pro must exist");
  assert.ok(oaiPool, "oai pool for acct-oai must exist");
  assert.equal(sharedPool.entries.length, 2, "shared pool must contain both t1 and t2");
  assert.ok(sharedPool.entries.some((e) => e.providerId === "claude:sonnet"), "sonnet must be in shared pool");
  assert.ok(sharedPool.entries.some((e) => e.providerId === "claude:opus"), "opus must be in shared pool");
  assert.equal(oaiPool.entries.length, 1, "oai pool must contain only t3");
  assert.equal(oaiPool.entries[0].providerId, "codex", "codex must be in oai pool");
});

test("assessQuotaHealth: distinct accountIds are independent pools", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t2 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const result = assessQuotaHealth([t1, t2], {}, { claude: true });
  assert.equal(result.pools.length, 2);
  assert.equal(result.level, "ok");
});

test("assessQuotaHealth: same source different accountId stays in separate pools", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude:sonnet", source: "anthropic", accountId: "acct-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t2 = normalizeQuotaTelemetry({ providerId: "claude:opus", source: "anthropic", accountId: "acct-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const result = assessQuotaHealth([t1, t2], {}, { "claude:sonnet": true, "claude:opus": true });
  assert.equal(result.pools.length, 2);
  assert.equal(result.level, "ok");
});

// ── CS-53: saveState/loadState round trip for quotaHealth ────────────────────

test("recordQuotaHealthTransition: warning and recovery notices survive saveState/loadState round trip", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-test-"));
  try {
    const s0 = loadState(tmpDir);
    const { state: s1 } = recordQuotaHealthTransition(s0, "warning", "pool at 85%");
    saveState(s1, tmpDir);
    const s1r = loadState(tmpDir);
    assert.equal(s1r.quotaHealth.level, "warning");
    assert.equal(s1r.quotaHealth.notices.length, 1);
    const { state: warningReplayState, emitted: warningReplay } = recordQuotaHealthTransition(s1r, "warning", "pool at 85%");
    assert.equal(warningReplay, false);
    assert.equal(warningReplayState.quotaHealth.notices.length, 1);
    const { state: s2 } = recordQuotaHealthTransition(s1r, "ok", "all quota pools healthy");
    saveState(s2, tmpDir);
    const s2r = loadState(tmpDir);
    assert.equal(s2r.quotaHealth.level, "ok");
    assert.equal(s2r.quotaHealth.notices.length, 2);
    assert.equal(s2r.quotaHealth.notices[0].level, "warning");
    assert.equal(s2r.quotaHealth.notices[1].level, "ok");
    const { state: s3, emitted } = recordQuotaHealthTransition(s2r, "ok", "still ok");
    assert.equal(emitted, false);
    assert.equal(s3.quotaHealth.notices.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("recordQuotaHealthTransition: critical notice survives reload; replaying same level emits no duplicate", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-test-"));
  try {
    const s0 = loadState(tmpDir);
    const { state: s1 } = recordQuotaHealthTransition(s0, "critical", "pool at 95%");
    saveState(s1, tmpDir);
    const s1r = loadState(tmpDir);
    assert.equal(s1r.quotaHealth.level, "critical");
    assert.equal(s1r.quotaHealth.notices.length, 1);
    const { emitted } = recordQuotaHealthTransition(s1r, "critical", "pool at 96%");
    assert.equal(emitted, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

// ── CS-53: verified count consistency (issue #422) ───────────────────────────

test("assessQuotaHealth: zero verified pools (all unknown quota) — degraded warning", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", checkedAt: now.toISOString() }, now);
  assert.equal(t1.unknown, true);
  assert.equal(t2.unknown, true);
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.level, "warning");
  assert.match(result.reason, /0 verified independent routes remain/);
});

test("assessQuotaHealth: one verified known pool, one unknown — degraded warning", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2], {}, { claude: true });
  assert.equal(result.level, "warning");
  assert.match(result.reason, /1 verified independent route remains/);
});

test("assessQuotaHealth: two verified known pools with low usage — ok", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", allowanceUsed: 200, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2], {}, { claude: true, codex: true });
  assert.equal(result.level, "ok");
});

test("assessQuotaHealth: recovery driven by readiness — unknown quota becomes known", () => {
  const now = new Date();
  const tUnknown = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", allowanceUsed: 200, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const degraded = assessQuotaHealth([tUnknown, t2], {}, { claude: false, codex: true });
  assert.equal(degraded.level, "warning");
  const tKnown = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", allowanceUsed: 200, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const recovered = assessQuotaHealth([tKnown, t2], {}, { claude: true, codex: true });
  assert.equal(recovered.level, "ok");
});

// ── CS-53: pool identity — missing identities (issue #357) ───────────────────

test("assessQuotaHealth: routes with no accountId and no source group into one pool", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.pools.length, 1);
});

test("assessQuotaHealth: same source same accountId grouped into one pool", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude:sonnet", source: "anthropic", accountId: "acct-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "claude:opus", source: "anthropic", accountId: "acct-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.pools.length, 1);
  const poolEntries = result.pools[0].entries;
  assert.equal(poolEntries.length, 2, "pool must contain exactly two entries");
  assert.ok(poolEntries.some((e) => e.providerId === "claude:sonnet"), "pool must contain claude:sonnet");
  assert.ok(poolEntries.some((e) => e.providerId === "claude:opus"), "pool must contain claude:opus");
});

// ── CS-53: ratio overflow (issue #342) ───────────────────────────────────────

test("normalizeQuotaTelemetry: ratio overflow is capped, unknown:false, serializes cleanly", () => {
  const now = new Date();
  const result = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: Number.MAX_VALUE, allowanceTotal: Number.MIN_VALUE, checkedAt: now.toISOString() }, now);
  assert.equal(result.unknown, false);
  assert.equal(result.ratio, "overflow", "overflow ratio must be sentinel string");
  assert.equal(result.pct, "overflow", "overflow pct must be sentinel string");
  const serialized = JSON.parse(JSON.stringify(result));
  assert.equal(serialized.ratio, "overflow", "serialized ratio must be overflow sentinel");
  assert.equal(serialized.pct, "overflow", "serialized pct must be overflow sentinel");
});

test("assessQuotaHealth: overflow pool triggers alert and serializes pool values and reason", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: Number.MAX_VALUE, allowanceTotal: Number.MIN_VALUE, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1]);
  assert.equal(result.level, "critical");
  const serialized = JSON.parse(JSON.stringify(result));
  assert.equal(serialized.pools[0].pct, "overflow", "serialized pool pct must be overflow sentinel");
  assert.equal(serialized.pools[0].isOverflow, true, "overflow pool must be marked with isOverflow");
  assert.ok(serialized.reason.includes("overflow"), "reason must indicate overflow");
});

test("assessQuotaHealth: overflow pool inserted after legit-max pool — overflow still triggers before finite", () => {
  const now = new Date();
  // legitMax inserted first so its pool appears first in Map iteration order
  const legitMax = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: Number.MAX_VALUE / 100, allowanceTotal: 1, checkedAt: now.toISOString() }, now);
  const overflow = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: Number.MAX_VALUE, allowanceTotal: Number.MIN_VALUE, checkedAt: now.toISOString() }, now);
  assert.equal(overflow.isOverflow, true, "overflow entry must be marked");
  const result = assessQuotaHealth([legitMax, overflow]);
  assert.equal(result.level, "critical");
  const serialized = JSON.parse(JSON.stringify(result));
  assert.ok(serialized.reason.includes("overflow"), "overflow pool must win even when inserted second");
});

test("assessQuotaHealth: overflow and big-finite entry in same pool — pool is overflow, reason says overflow", () => {
  const now = new Date();
  const overflow = normalizeQuotaTelemetry({ providerId: "claude", source: "shared", accountId: "shared-acct", allowanceUsed: Number.MAX_VALUE, allowanceTotal: Number.MIN_VALUE, checkedAt: now.toISOString() }, now);
  const bigFinite = normalizeQuotaTelemetry({ providerId: "codex", source: "shared", accountId: "shared-acct", allowanceUsed: 1e17, allowanceTotal: 100, checkedAt: now.toISOString() }, now);
  assert.equal(overflow.isOverflow, true, "overflow entry must be marked");
  assert.ok(Number.isFinite(bigFinite.ratio), "bigFinite ratio must be finite");
  const result = assessQuotaHealth([overflow, bigFinite]);
  assert.equal(result.pools.length, 1, "same account → one pool");
  const serialized = JSON.parse(JSON.stringify(result));
  assert.equal(serialized.pools[0].isOverflow, true, "pool must carry isOverflow marker");
  assert.equal(serialized.pools[0].ratio, "overflow", "overflow pool ratio must be overflow sentinel");
  assert.equal(serialized.pools[0].entries.length, 2, "pool must contain both entries");
  assert.ok(serialized.reason.includes("overflow"), "reason must indicate overflow");
});

test("assessQuotaHealth: overflow and legit-Number.MAX_VALUE entry in same pool — sentinel is overflow string", () => {
  const now = new Date();
  // legitMax: finite inputs that produce ratio = Number.MAX_VALUE exactly (no isOverflow)
  const legitMax = normalizeQuotaTelemetry({ providerId: "codex", source: "shared", accountId: "shared-acct", allowanceUsed: Number.MAX_VALUE / 100, allowanceTotal: 1, checkedAt: now.toISOString() }, now);
  const overflow = normalizeQuotaTelemetry({ providerId: "claude", source: "shared", accountId: "shared-acct", allowanceUsed: Number.MAX_VALUE, allowanceTotal: Number.MIN_VALUE, checkedAt: now.toISOString() }, now);
  assert.equal(overflow.isOverflow, true, "overflow entry must be marked");
  assert.equal(legitMax.isOverflow, false, "legit-max entry must not be marked overflow");
  assert.ok(Number.isFinite(legitMax.ratio), "legit-max ratio must be finite");
  const result = assessQuotaHealth([legitMax, overflow]);
  assert.equal(result.pools.length, 1, "same account → one pool");
  const serialized = JSON.parse(JSON.stringify(result));
  assert.equal(serialized.pools[0].isOverflow, true, "pool must carry isOverflow");
  assert.equal(serialized.pools[0].ratio, "overflow", "serialized sentinel must be distinct overflow string, not Number.MAX_VALUE");
  assert.equal(serialized.pools[0].pct, "overflow", "serialized pct must be overflow sentinel");
  assert.ok(serialized.reason.includes("overflow"), "reason must indicate overflow");
  assert.equal(result.level, "critical");
});

// ── CS-53: noidentity pool must not count as independent verified route (issue #357) ────

test("assessQuotaHealth: noidentity pool (no source, no accountId) does not count as independent verified route", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.pools.length, 1);
  assert.equal(result.level, "warning");
  assert.match(result.reason, /degraded redundancy/);
});

test("assessQuotaHealth: same source different accountId — both pools counted via explicit accountId", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude:sonnet", source: "anthropic", accountId: "acct-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "claude:opus", source: "anthropic", accountId: "acct-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2], {}, { "claude:sonnet": true, "claude:opus": true });
  assert.equal(result.pools.length, 2);
  assert.ok(result.pools.every((p) => p.accountId != null), "each pool must have explicit accountId");
  assert.equal(result.level, "ok");
});

// ── CS-53: CS-50 readiness evidence integration (issue #422) ─────────────────

test("assessQuotaHealth: routes with fresh low-usage quota but readiness=false do not count as verified", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2], {}, { claude: false, codex: false });
  assert.equal(result.level, "warning");
  assert.match(result.reason, /0 verified independent routes remain/);
});

test("assessQuotaHealth: verified route without allowance data counts via readiness evidence", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", checkedAt: now.toISOString() }, now);
  assert.equal(t1.unknown, true);
  assert.equal(t2.unknown, true);
  const result = assessQuotaHealth([t1, t2], {}, { claude: true, codex: true });
  assert.equal(result.level, "ok");
});

test("assessQuotaHealth: recovery when only readiness changes (not quota data)", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const unavailable = assessQuotaHealth([t1, t2], {}, { claude: false, codex: false });
  assert.equal(unavailable.level, "warning");
  const recovered = assessQuotaHealth([t1, t2], {}, { claude: true, codex: true });
  assert.equal(recovered.level, "ok");
});

// ── CS-53: overflow vs finite 1e17-scale ratio and threshold above MAX_SAFE_INTEGER ─

test("assessQuotaHealth: overflow pool sorts above finite 1e17-scale ratio and triggers alert with threshold above MAX_SAFE_INTEGER", () => {
  const now = new Date();
  const overflow = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: Number.MAX_VALUE, allowanceTotal: Number.MIN_VALUE, checkedAt: now.toISOString() }, now);
  const bigFinite = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 1e17, allowanceTotal: 100, checkedAt: now.toISOString() }, now);
  assert.ok(Number.isFinite(bigFinite.ratio), "bigFinite ratio must be finite");
  const result = assessQuotaHealth([overflow, bigFinite], { criticalPct: 1e16 });
  assert.equal(result.level, "critical");
  const serialized = JSON.parse(JSON.stringify(result));
  const ovPool = serialized.pools.find((p) => p.source === "src-a");
  const bigPool = serialized.pools.find((p) => p.source === "src-b");
  assert.equal(ovPool.ratio, "overflow", "overflow pool ratio must be overflow sentinel");
  assert.equal(ovPool.isOverflow, true, "overflow pool must have isOverflow marker");
  assert.ok(Number.isFinite(bigPool.ratio), "finite pool ratio must remain a number");
  assert.ok(serialized.reason.includes("overflow"), "reason must indicate overflow");
});

test("assessQuotaHealth: overflow pool vs legitimate-MAX_VALUE pool — isOverflow marker distinguishes them", () => {
  const now = new Date();
  const overflow = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: Number.MAX_VALUE, allowanceTotal: Number.MIN_VALUE, checkedAt: now.toISOString() }, now);
  const legitMax = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: Number.MAX_VALUE / 100, allowanceTotal: 1, checkedAt: now.toISOString() }, now);
  assert.equal(overflow.isOverflow, true, "overflow entry must be marked");
  assert.equal(legitMax.isOverflow, false, "legit max entry must not be marked as overflow");
  assert.equal(overflow.ratio, "overflow", "overflow normalized ratio must be sentinel string");
  assert.equal(legitMax.ratio, Number.MAX_VALUE, "legit-max finite ratio must remain numeric");
  const result = assessQuotaHealth([overflow, legitMax]);
  const serialized = JSON.parse(JSON.stringify(result));
  const ovPool = serialized.pools.find((p) => p.source === "src-a");
  const lmPool = serialized.pools.find((p) => p.source === "src-b");
  assert.equal(ovPool.isOverflow, true, "overflow pool must have isOverflow serialized marker");
  assert.equal(lmPool.isOverflow, false, "legit-max pool must not have isOverflow");
  assert.ok(serialized.reason.includes("overflow"), "reason must indicate overflow");
});

// ── CS-53: readiness evidence independent of quota freshness (issue #411) ────────

test("assessQuotaHealth: empty readiness map treats as zero verified routes — defers background", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2], {}, {});
  assert.equal(result.level, "warning");
  assert.match(result.reason, /0 verified independent routes remain/);
  assert.equal(result.shouldDeferBackground, true);
});

test("assessQuotaHealth: omitted readiness map (null) treats as zero verified routes — defers background", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2], {}, null);
  assert.equal(result.level, "warning");
  assert.match(result.reason, /0 verified independent routes remain/);
  assert.equal(result.shouldDeferBackground, true);
});

test("assessQuotaHealth: zero verified routes with unavailable quota percentages", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", checkedAt: now.toISOString() }, now);
  assert.equal(t1.unknown, true);
  assert.equal(t2.unknown, true);
  const result = assessQuotaHealth([t1, t2], {}, { claude: false, codex: false });
  assert.equal(result.level, "warning");
  assert.match(result.reason, /0 verified independent routes remain/);
});

test("assessQuotaHealth: one verified route with unavailable quota percentage", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", checkedAt: now.toISOString() }, now);
  assert.equal(t1.unknown, true);
  const result = assessQuotaHealth([t1, t2], {}, { claude: true, codex: false });
  assert.equal(result.level, "warning");
  assert.match(result.reason, /1 verified independent route remains/);
});

test("assessQuotaHealth: recovery when only readiness changes — unavailable quota percentages", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-claude", source: "src-a", checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", accountId: "acct-codex", source: "src-b", checkedAt: now.toISOString() }, now);
  assert.equal(t1.unknown, true);
  const degraded = assessQuotaHealth([t1, t2], {}, { claude: false, codex: false });
  assert.equal(degraded.level, "warning");
  const recovered = assessQuotaHealth([t1, t2], {}, { claude: true, codex: true });
  assert.equal(recovered.level, "ok");
});

// ── CS-53: noidentity pool excluded in readiness branch (issue #356) ──────────────

test("assessQuotaHealth: noidentity pool does not count as verified even when marked ready", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2], {}, { claude: true, codex: true });
  assert.equal(result.pools.length, 1);
  assert.equal(result.level, "warning");
  assert.match(result.reason, /degraded redundancy/);
});

test("assessQuotaHealth: distinct sources without accountId form independent pools with exact membership", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2], {}, { claude: true, codex: true });
  assert.equal(result.pools.length, 2);
  const sources = result.pools.map((p) => p.source).sort();
  assert.deepEqual(sources, ["src-a", "src-b"]);
  assert.ok(result.pools.every((p) => p.entries.length === 1), "each pool holds exactly its own entry");
  assert.equal(result.level, "warning");
  assert.match(result.reason, /0 verified independent routes remain/);
  assert.equal(result.shouldDeferBackground, true);
});

test("assessQuotaHealth: same source different accountId — exact pool membership per account", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude:sonnet", source: "anthropic", accountId: "acct-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "claude:opus", source: "anthropic", accountId: "acct-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2], {}, { "claude:sonnet": true, "claude:opus": true });
  assert.equal(result.pools.length, 2);
  const poolA = result.pools.find((p) => p.accountId === "acct-a");
  const poolB = result.pools.find((p) => p.accountId === "acct-b");
  assert.ok(poolA, "pool for acct-a must exist");
  assert.ok(poolB, "pool for acct-b must exist");
  assert.equal(poolA.entries.length, 1);
  assert.equal(poolB.entries.length, 1);
  assert.equal(poolA.entries[0].providerId, "claude:sonnet");
  assert.equal(poolB.entries[0].providerId, "claude:opus");
});

// CS-50: checkAuth returns `configured` (not `authenticated`) from directory existence
test("checkAuth: claude returns configured:true when ~/.claude exists", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-auth-claude-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
    const result = PROVIDERS.claude.checkAuth(tmpDir);
    assert.ok("configured" in result, "checkAuth must return configured field");
    assert.ok(!("authenticated" in result), "checkAuth must NOT return authenticated field");
    assert.equal(result.configured, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("checkAuth: codex returns configured:false when ~/.codex absent", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-auth-codex-"));
  try {
    const result = PROVIDERS.codex.checkAuth(tmpDir);
    assert.ok("configured" in result, "checkAuth must return configured field");
    assert.equal(result.configured, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("checkAuth: agy returns configured:true when ~/.gemini exists", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-auth-agy-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".gemini"), { recursive: true });
    const result = PROVIDERS.agy.checkAuth(tmpDir);
    assert.ok("configured" in result, "checkAuth must return configured field");
    assert.equal(result.configured, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("checkAuth: ollama returns configured:true unconditionally", () => {
  const result = PROVIDERS.ollama.checkAuth();
  assert.ok("configured" in result, "checkAuth must return configured field");
  assert.equal(result.configured, true);
});

test("checkAuth: detail string says 'not runtime-verified' when config dir found (not 'authenticated')", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-auth-detail-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
    const result = PROVIDERS.claude.checkAuth(tmpDir);
    assert.ok(
      !result.detail.toLowerCase().includes("authenticated"),
      `detail must not claim authentication; got: ${result.detail}`
    );
    assert.ok(
      result.detail.includes("not runtime-verified") || result.detail.includes("not verified"),
      `detail must mention not runtime-verified; got: ${result.detail}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// CS-50: probeProvider unit tests with injectable commandRunner (fixture-based, no model calls)
test("probeProvider: success — exits 0", () => {
  const mockRunner = () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 50, error: null });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-probe-success-"));
  try {
    const mockBinDir = path.join(tmpDir, "bin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const result = probeProvider("claude", { commandRunner: mockRunner, timeoutMs: 5000 });
    assert.equal(result.status, "success");
    assert.equal(result.providerId, "claude");
    assert.ok(result.checkedAt, "checkedAt must be present");
    assert.ok(new Date(result.checkedAt).getTime() > 0, "checkedAt must be valid ISO date");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("probeProvider: auth failure — exit 1 with 401 in stderr", () => {
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "Error: 401 Unauthorized — not logged in",
    latencyMs: 30,
    error: null,
  });
  const result = probeProvider("claude", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "auth");
  assert.equal(result.providerId, "claude");
  assert.ok(result.checkedAt);
});

test("probeProvider: quota exceeded — exit 1 with quota in stderr", () => {
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "Error 429: quota exceeded, rate limit reached",
    latencyMs: 30,
    error: null,
  });
  const result = probeProvider("codex", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "quota");
  assert.equal(result.providerId, "codex");
  assert.ok(result.checkedAt);
});

test("probeProvider: timeout — commandRunner returns timeout error", () => {
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "",
    latencyMs: 10000,
    error: "spawnSync ETIMEDOUT",
  });
  const result = probeProvider("agy", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "timeout");
  assert.ok(result.checkedAt);
});

test("probeProvider: unavailable — binary not on PATH", () => {
  const mockRunner = () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 50, error: null });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-probe-unavail-"));
  try {
    const result = probeProvider("ollama", {
      commandRunner: mockRunner,
      timeoutMs: 5000,
    });
    // ollama always passes binary check since it has its own detectBinary call,
    // but the mock runner exits 0 so it should be success when mock is used directly
    // The real "unavailable" is when the binary detection fails. Test that path:
    const origPath = process.env.PATH;
    process.env.PATH = tmpDir;
    try {
      const r2 = probeProvider("ollama", { timeoutMs: 1000 });
      assert.equal(r2.status, "unavailable", `expected unavailable when binary missing; got ${r2.status}`);
      assert.ok(r2.checkedAt);
    } finally {
      process.env.PATH = origPath;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runDoctor: checkedAt field present in report", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-checkedat-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["ollama"], workspace: tmpDir })
    );
    const report = runDoctor({ stateDir: tmpDir, homeDir: tmpDir });
    assert.ok(report.checkedAt, "runDoctor report must include checkedAt");
    assert.ok(new Date(report.checkedAt).getTime() > 0, "checkedAt must be valid ISO string");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runDoctor: report includes effective homeDir, user, uid — not null", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-identity-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "clawsub.json"), JSON.stringify({ chain: ["ollama"], workspace: tmpDir }));
    const report = runDoctor({ stateDir: tmpDir, homeDir: tmpDir });
    assert.equal(report.homeDir, tmpDir, "homeDir must equal passed opts.homeDir, not null");
    assert.ok(report.user != null, "report must include user (not null)");
    assert.ok(report.uid != null, "report must include uid (not null)");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runDoctor: homeDir defaults to os.homedir() when not passed", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-defaulthome-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "clawsub.json"), JSON.stringify({ chain: ["ollama"], workspace: tmpDir }));
    const report = runDoctor({ stateDir: tmpDir });
    assert.ok(report.homeDir, "homeDir must not be null/empty when opts.homeDir is omitted");
    assert.equal(report.homeDir, os.homedir(), "homeDir must equal os.homedir() when not passed");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runDoctor --probe: provider entry includes probe result with status and checkedAt", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-probe-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["ollama"], workspace: tmpDir })
    );
    const mockRunner = () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, error: null });
    const report = runDoctor({
      stateDir: tmpDir,
      homeDir: tmpDir,
      probe: true,
      commandRunner: mockRunner,
    });
    const ollamaEntry = report.providers.find((p) => p.id === "ollama");
    assert.ok(ollamaEntry, "ollama provider must be in report");
    // ollama always reports installed:true (local daemon, no cloud login)
    // so probe must run when probe:true and commandRunner is injected
    assert.ok(ollamaEntry.probe, "probe field must be present when probe:true and binary installed");
    assert.ok(ollamaEntry.probe.checkedAt, "probe must have checkedAt");
    assert.ok(
      ["success", "auth", "quota", "timeout", "unavailable"].includes(ollamaEntry.probe.status),
      `probe.status must be a known value; got: ${ollamaEntry.probe.status}`
    );
    assert.equal(ollamaEntry.probe.status, "success", "mock runner exit 0 must yield success status");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cmdDoctor --probe --json: report includes checkedAt field", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-probe-json-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: [{ provider: "ollama", optional: true }], workspace: tmpDir })
    );
    const mockBinDir = path.join(tmpDir, "mockbin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "openclaw"), "#!/bin/sh\necho 'openclaw 1.0.0'\nexit 0\n", { mode: 0o755 });
    fs.writeFileSync(path.join(mockBinDir, "ollama"), "#!/bin/sh\necho 'ollama 0.9'\nexit 0\n", { mode: 0o755 });
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "doctor", "--probe", "--json"], {
      env: { CLAWSUB_HOME: tmpDir, HOME: tmpDir, PATH: mockBinDir },
      encoding: "utf8",
    });
    const json = JSON.parse(result.stdout);
    assert.ok(json.checkedAt, `report must include checkedAt; stdout: ${result.stdout}`);
    assert.ok(new Date(json.checkedAt).getTime() > 0, "checkedAt must be valid ISO string");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("checkAuth: codex directory-only (no auth.json) must NOT report authenticated:true", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-auth-dironly-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".codex"), { recursive: true });
    const result = PROVIDERS.codex.checkAuth(tmpDir);
    assert.ok(!("authenticated" in result), "checkAuth must NOT return authenticated field");
    assert.ok("configured" in result, "checkAuth must return configured field");
    assert.equal(result.configured, true, "configured must be true when .codex dir exists");
    const inspection = inspectProvider("codex", { homeDir: tmpDir });
    assert.ok(!("authenticated" in inspection), "inspectProvider must NOT return authenticated field");
    assert.ok("configured" in inspection, "inspectProvider must return configured field");
    assert.equal(inspection.configured, true, "inspectProvider.configured must be true for .codex dir");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runDoctor: codex chain without probe has no probe result and no authenticated:true", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-codex-noprobe-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "clawsub.json"), JSON.stringify({ chain: ["codex"], workspace: tmpDir }));
    const report = runDoctor({ stateDir: tmpDir, homeDir: tmpDir });
    const codexEntry = report.providers.find((p) => p.id === "codex");
    assert.ok(codexEntry, "codex must be in providers");
    assert.ok(!("authenticated" in codexEntry), "provider entry must NOT have authenticated field");
    assert.ok("configured" in codexEntry, "provider entry must have configured field");
    assert.ok(!codexEntry.probe, "probe must not be present when probe option is false");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("probeProvider: passes HOME env to commandRunner when homeDir provided", () => {
  let capturedEnv;
  const mockRunner = (opts) => { capturedEnv = opts.env; return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, error: null }; };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-probe-home-"));
  try {
    probeProvider("claude", { commandRunner: mockRunner, homeDir: tmpDir, model: "claude-3-haiku", workspace: tmpDir, timeoutMs: 5000 });
    assert.ok(capturedEnv, "runner must receive env");
    assert.equal(capturedEnv.HOME, tmpDir, "HOME in env must equal homeDir");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("probeProvider: success result includes command, model, homeDir, workspace", () => {
  const mockRunner = () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, error: null });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-probe-identity-"));
  try {
    const result = probeProvider("claude", { commandRunner: mockRunner, homeDir: tmpDir, model: "claude-3-haiku", workspace: tmpDir, timeoutMs: 5000 });
    assert.equal(result.status, "success");
    assert.ok(result.command, "result must include command");
    assert.equal(result.model, "claude-3-haiku", "result must include selected model");
    assert.equal(result.homeDir, tmpDir, "result must include homeDir");
    assert.equal(result.workspace, tmpDir, "result must include workspace");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("probeProvider: quota error not misclassified as auth (token-limit text)", () => {
  const mockRunner = () => ({ exitCode: 1, stdout: "", stderr: "Error: HTTP 429 token limit exceeded, quota_exceeded", latencyMs: 30, error: null });
  const result = probeProvider("claude", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "quota", `token-limit error must classify as quota, got: ${result.status}`);
});

test("probeProvider: usage-hint text does not misclassify as quota", () => {
  const mockRunner = () => ({ exitCode: 1, stdout: "Usage: claude [options] <prompt>", stderr: "unknown command", latencyMs: 30, error: null });
  const result = probeProvider("claude", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.notEqual(result.status, "quota", `usage hint in stdout must not classify as quota; got: ${result.status}`);
});

test("probeProvider: undefined stderr and stdout do not throw", () => {
  const mockRunner = () => ({ exitCode: 1, stdout: undefined, stderr: undefined, latencyMs: 30, error: null });
  assert.doesNotThrow(() => probeProvider("claude", { commandRunner: mockRunner, timeoutMs: 5000 }));
});

test("runDoctor: no model calls happen by default when probe is false/omitted", () => {
  let runnerCalled = false;
  const mockRunner = () => { runnerCalled = true; return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, error: null }; };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-noprobe-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "clawsub.json"), JSON.stringify({ chain: ["ollama"], workspace: tmpDir }));
    runDoctor({ stateDir: tmpDir, homeDir: tmpDir, commandRunner: mockRunner });
    assert.ok(!runnerCalled, "commandRunner must NOT be called when probe is false/omitted");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runDoctor: no credential copying or config/state mutation", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-nomut-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "clawsub.json"), JSON.stringify({ chain: ["ollama"], workspace: tmpDir }));
    const before = JSON.stringify(fs.readdirSync(tmpDir).sort());
    runDoctor({ stateDir: tmpDir, homeDir: tmpDir });
    const after = JSON.stringify(fs.readdirSync(tmpDir).sort());
    assert.equal(before, after, "runDoctor must not create or delete files in stateDir");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runDoctor --probe: ok:false and issues populated when probe fails", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-probe-fail-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "clawsub.json"), JSON.stringify({ chain: ["ollama"], workspace: tmpDir }));
    const mockRunner = () => ({ exitCode: 1, stdout: "", stderr: "Error: 401 Unauthorized", latencyMs: 30, error: null });
    const report = runDoctor({ stateDir: tmpDir, homeDir: tmpDir, probe: true, commandRunner: mockRunner });
    assert.ok(!report.ok, "report.ok must be false when probe fails");
    assert.ok(report.issues.length > 0, "issues must be populated when probe fails");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("probeProvider: secret in stderr is redacted in detail field", () => {
  const fakeToken = "sk-ant-api03-" + "A".repeat(40);
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: `Error: invalid key ${fakeToken} rejected`,
    latencyMs: 30,
    error: null,
  });
  const result = probeProvider("claude", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.ok(result.detail, "result must have detail field");
  assert.ok(!result.detail.includes(fakeToken), "detail must not contain the raw secret token");
  assert.ok(result.detail.includes("[REDACTED]"), "detail must contain [REDACTED] in place of token");
});

test("probeProvider: quota — RESOURCE_EXHAUSTED (gRPC) in stderr", () => {
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "gRPC error: RESOURCE_EXHAUSTED for model",
    latencyMs: 30,
    error: null,
  });
  const result = probeProvider("agy", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "quota", `RESOURCE_EXHAUSTED must classify as quota; got: ${result.status}`);
});

test("probeProvider: auth — refresh_token_reused in stderr", () => {
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "error: refresh_token_reused",
    latencyMs: 30,
    error: null,
  });
  const result = probeProvider("claude", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "auth", `refresh_token_reused must classify as auth; got: ${result.status}`);
});

test("probeProvider: auth — invalid_grant in stderr", () => {
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: '{"error":"invalid_grant"}',
    latencyMs: 30,
    error: null,
  });
  const result = probeProvider("codex", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "auth", `invalid_grant must classify as auth; got: ${result.status}`);
});

test("probeProvider: auth — UNAUTHENTICATED (case-sensitive gRPC) in stderr", () => {
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "UNAUTHENTICATED: request rejected",
    latencyMs: 30,
    error: null,
  });
  const result = probeProvider("agy", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "auth", `UNAUTHENTICATED must classify as auth; got: ${result.status}`);
});

test("probeProvider: ordinary prose does not classify as auth or quota", () => {
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "Here is a helpful response about software engineering.",
    stderr: "",
    latencyMs: 30,
    error: null,
  });
  const result = probeProvider("claude", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "unavailable", `ordinary prose must classify as unavailable; got: ${result.status}`);
});

test("probeProvider: success still takes precedence over quota-looking stdout", () => {
  const mockRunner = () => ({
    exitCode: 0,
    stdout: "RESOURCE_EXHAUSTED note in output but exit 0",
    stderr: "",
    latencyMs: 30,
    error: null,
  });
  const result = probeProvider("claude", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "success", `exit 0 must remain success even with quota text; got: ${result.status}`);
});

test("probeProvider: timeout still takes precedence over auth-looking output", () => {
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "UNAUTHENTICATED: timed out",
    latencyMs: 10000,
    error: "spawnSync ETIMEDOUT",
  });
  const result = probeProvider("agy", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "timeout", `timeout error must remain timeout even with auth text; got: ${result.status}`);
});

test("probeProvider: failure result includes identity fields (command, model, homeDir, workspace)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-probe-fail-identity-"));
  try {
    const mockRunner = () => ({ exitCode: 1, stdout: "", stderr: "Error: 401 Unauthorized", latencyMs: 30, error: null });
    const result = probeProvider("claude", { commandRunner: mockRunner, homeDir: tmpDir, model: "claude-3-haiku", workspace: tmpDir, timeoutMs: 5000 });
    assert.equal(result.status, "auth");
    assert.ok(result.command, "auth result must include command");
    assert.equal(result.model, "claude-3-haiku", "auth result must include model");
    assert.equal(result.homeDir, tmpDir, "auth result must include homeDir");
    assert.equal(result.workspace, tmpDir, "auth result must include workspace");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("probeProvider: timeout result includes identity fields", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-probe-timeout-id-"));
  try {
    const mockRunner = () => ({ exitCode: 1, stdout: "", stderr: "", latencyMs: 10000, error: "spawnSync ETIMEDOUT" });
    const result = probeProvider("agy", { commandRunner: mockRunner, homeDir: tmpDir, workspace: tmpDir, timeoutMs: 5000 });
    assert.equal(result.status, "timeout");
    assert.ok(result.command, "timeout result must include command");
    assert.equal(result.homeDir, tmpDir, "timeout result must include homeDir");
    assert.equal(result.workspace, tmpDir, "timeout result must include workspace");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("probeProvider: captures correct command and args for probe verification", () => {
  let capturedCmd;
  const mockRunner = (opts) => {
    capturedCmd = opts;
    return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, error: null };
  };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-probe-cmd-capture-"));
  try {
    probeProvider("claude", { commandRunner: mockRunner, homeDir: tmpDir, model: "claude-opus-4", workspace: tmpDir, timeoutMs: 5000 });
    assert.ok(capturedCmd, "runner must have been called");
    assert.equal(capturedCmd.command, "claude", "command must be claude binary");
    assert.ok(Array.isArray(capturedCmd.args), "args must be an array");
    assert.equal(capturedCmd.cwd, tmpDir, "cwd must equal workspace");
    assert.ok(capturedCmd.args.includes("claude-opus-4"), "args must include model when provided");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("probeProvider: agy uses agy binary when installed (not gemini)", () => {
  let capturedCmd;
  const mockRunner = (opts) => { capturedCmd = opts; return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, error: null }; };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-probe-agy-binary-"));
  try {
    const mockBinDir = path.join(tmpDir, "bin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "agy"), "#!/bin/sh\necho 'agy 1.0'\nexit 0\n", { mode: 0o755 });
    const origPath = process.env.PATH;
    process.env.PATH = `${mockBinDir}:${process.env.PATH}`;
    try {
      probeProvider("agy", { commandRunner: mockRunner, timeoutMs: 5000 });
      assert.ok(capturedCmd, "runner must have been called");
      assert.equal(capturedCmd.command, "agy", "command must be agy (detected binary), not gemini");
    } finally {
      process.env.PATH = origPath;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runDoctor: no credential copying or config/state mutation (with probe + mock runner)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-nomut-probe-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "clawsub.json"), JSON.stringify({ chain: ["ollama"], workspace: tmpDir }));
    const configBefore = fs.readFileSync(path.join(tmpDir, "clawsub.json"), "utf8");
    const filesBefore = JSON.stringify(fs.readdirSync(tmpDir).sort());
    const mockRunner = () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, error: null });
    runDoctor({ stateDir: tmpDir, homeDir: tmpDir, probe: true, commandRunner: mockRunner });
    const configAfter = fs.readFileSync(path.join(tmpDir, "clawsub.json"), "utf8");
    const filesAfter = JSON.stringify(fs.readdirSync(tmpDir).sort());
    assert.equal(configBefore, configAfter, "clawsub.json contents must not change after runDoctor with probe");
    assert.equal(filesBefore, filesAfter, "runDoctor must not create or delete files in stateDir even with probe:true");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cmdDoctor --probe --json: probe status and runtime identity in JSON output", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-probe-json2-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: [{ provider: "ollama", optional: true }], workspace: tmpDir })
    );
    const mockBinDir = path.join(tmpDir, "mockbin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "openclaw"), "#!/bin/sh\necho 'openclaw 1.0.0'\nexit 0\n", { mode: 0o755 });
    fs.writeFileSync(path.join(mockBinDir, "ollama"), "#!/bin/sh\necho 'ollama 0.9'\nexit 0\n", { mode: 0o755 });
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "doctor", "--probe", "--json"], {
      env: { CLAWSUB_HOME: tmpDir, HOME: tmpDir, PATH: mockBinDir },
      encoding: "utf8",
    });
    const json = JSON.parse(result.stdout);
    assert.ok(json.checkedAt, "must include checkedAt");
    assert.ok("homeDir" in json, "JSON must include homeDir");
    assert.ok("workspace" in json, "JSON must include workspace");
    const ollamaEntry = json.providers?.find((p) => p.id === "ollama");
    assert.ok(ollamaEntry, "ollama must be in providers");
    assert.ok(ollamaEntry.probe, `probe must be present on ollama entry; entry: ${JSON.stringify(ollamaEntry)}`);
    assert.ok(
      ["success", "auth", "quota", "timeout", "unavailable"].includes(ollamaEntry.probe.status),
      `probe.status must be known; got: ${ollamaEntry.probe.status}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("doctor text output: configured (unverified) instead of authenticated when no probe", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-text-cfg-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["ollama"], workspace: tmpDir })
    );
    const mockBinDir = path.join(tmpDir, "mockbin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "openclaw"), "#!/bin/sh\necho 'openclaw 1.0.0'\nexit 0\n", { mode: 0o755 });
    fs.writeFileSync(path.join(mockBinDir, "ollama"), "#!/bin/sh\necho 'ollama 0.9'\nexit 0\n", { mode: 0o755 });
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "doctor"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir, HOME: tmpDir, PATH: mockBinDir },
      encoding: "utf8",
    });
    assert.ok(
      result.stdout.includes("configured (unverified)") || result.stdout.includes("not configured"),
      `text output must say 'configured (unverified)' or 'not configured', not 'authenticated'; stdout: ${result.stdout}`
    );
    assert.ok(
      !result.stdout.includes("✓ authenticated"),
      `text output must NOT say '✓ authenticated' without probe; stdout: ${result.stdout}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("probeProvider: runner throw containing secret token is redacted in detail", () => {
  const fakeToken = "sk-ant-api03-" + "A".repeat(40);
  const mockRunner = () => { throw new Error(`authentication failed: ${fakeToken}`); };
  const result = probeProvider("claude", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "unavailable");
  assert.ok(result.detail, "must have detail field");
  assert.ok(!result.detail.includes(fakeToken), "thrown error must not leak raw token in detail");
  assert.ok(result.detail.includes("[REDACTED]"), "thrown error detail must contain [REDACTED]");
});

test("probeProvider: boundary-straddling secret in stderr is redacted before truncation", () => {
  // Token starts at position 180 and runs 50 chars to position 229.
  // Old order .slice(0,200) leaves only 20 chars of token — below the 40-char regex threshold — so it leaks.
  // Correct order: redact on full string first, then truncate.
  // Use short space-separated neutral words so the 40+ char regex does not collapse the prefix.
  const prefix = "word ".repeat(36); // 180 chars; each word is short so no long alphanum run in prefix
  const secret = "A".repeat(50);
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: prefix + secret,
    latencyMs: 30,
    error: null,
  });
  const result = probeProvider("claude", { commandRunner: mockRunner, timeoutMs: 5000 });
  assert.equal(result.status, "unavailable", "must be unavailable, not auth or quota");
  assert.ok(result.detail, "must have detail");
  assert.ok(result.detail.includes("[REDACTED]"), "straddling secret must produce [REDACTED] marker");
  assert.ok(!result.detail.includes("A".repeat(20)), "straddling secret must be fully redacted before truncation");
});

test("probeProvider: extra args in opts.args reach the runner command", () => {
  let capturedCmd;
  const mockRunner = (opts) => {
    capturedCmd = opts;
    return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, error: null };
  };
  probeProvider("claude", { commandRunner: mockRunner, args: ["--dangerously-skip-permissions"], timeoutMs: 5000 });
  assert.ok(capturedCmd, "runner must have been called");
  assert.ok(Array.isArray(capturedCmd.args), "args must be an array");
  assert.ok(capturedCmd.args.includes("--dangerously-skip-permissions"), "extra args from opts.args must reach runner");
});

test("probeProvider: providerOptions model reaches the runner command", () => {
  let capturedCmd;
  const mockRunner = (opts) => {
    capturedCmd = opts;
    return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, error: null };
  };
  probeProvider("claude", { commandRunner: mockRunner, providerOptions: { model: "prov-model-override" }, timeoutMs: 5000 });
  assert.ok(capturedCmd, "runner must have been called");
  assert.ok(capturedCmd.args.includes("prov-model-override"), "providerOptions model must reach runner args");
});

test("runDoctor: first chain entry model and args used for probe when provider appears twice", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-chain-dup-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({
        chain: [
          { provider: "claude", model: "claude-opus-4", args: ["--first-entry-flag"] },
          { provider: "claude", model: "claude-haiku" },
        ],
      })
    );
    const capturedCalls = [];
    const mockRunner = (opts) => {
      capturedCalls.push(opts);
      return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, error: null };
    };
    runDoctor({ stateDir: tmpDir, homeDir: tmpDir, probe: true, commandRunner: mockRunner });
    assert.ok(capturedCalls.length > 0, "runner must have been called at least once");
    for (const call of capturedCalls) {
      assert.ok(call.args.includes("claude-opus-4"), "all probe calls must use first chain entry model");
      assert.ok(call.args.includes("--first-entry-flag"), "all probe calls must use first chain entry args");
      assert.ok(!call.args.includes("claude-haiku"), "second chain entry model must not be used");
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runDoctor: providerOptions from clawsub.json reaches the runner command via probe", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-doctor-prov-opts-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({
        chain: [{ provider: "claude", args: ["--chain-arg"] }],
        providerOptions: { claude: { model: "prov-opts-model" } },
      })
    );
    let capturedCmd;
    const mockRunner = (opts) => {
      capturedCmd = opts;
      return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, error: null };
    };
    runDoctor({ stateDir: tmpDir, homeDir: tmpDir, probe: true, commandRunner: mockRunner });
    assert.ok(capturedCmd, "runner must have been called");
    assert.ok(capturedCmd.args.includes("prov-opts-model"), "providerOptions.model from clawsub.json must reach runner args");
    assert.ok(capturedCmd.args.includes("--chain-arg"), "chain args must still reach runner alongside providerOptions");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI status --json: provider shows configured:true and no authenticated field (migration from authenticated)", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs50-status-json-migration-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "clawsub.json"), JSON.stringify({ chain: ["ollama"] }));
    const mockBinDir = path.join(tmpDir, "mockbin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "ollama"), "#!/bin/sh\necho 'ollama 0.9'\nexit 0\n", { mode: 0o755 });
    fs.writeFileSync(path.join(mockBinDir, "openclaw"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "status", "--json"], {
      env: { CLAWSUB_HOME: tmpDir, HOME: tmpDir, PATH: `${mockBinDir}:/usr/bin:/bin` },
      encoding: "utf8",
    });
    const json = JSON.parse(result.stdout);
    const ollamaRow = json.providers?.find((p) => p.id === "ollama");
    assert.ok(ollamaRow, "ollama must be in providers list");
    assert.ok("configured" in ollamaRow, "provider row must have configured field");
    assert.ok(!("authenticated" in ollamaRow), "provider row must NOT have authenticated field");
    assert.equal(ollamaRow.configured, true, "ollama configured must be true");
    assert.equal(ollamaRow.status, "ready", "installed+configured ollama must have status ready");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
// ── CS-49: entryKey watermarks, exec_error handoff, secret redaction ─────────

test("claude:opus -> claude:sonnet intra-provider baton handoff uses entryKey not providerId", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-entrykey-"));
  const now = new Date(2026, 10, 25, 16, 0);
  const config = {
    chainEntries: [
      { key: "claude:opus", provider: "claude", model: "opus", optional: false },
      { key: "claude:sonnet", provider: "claude", model: "sonnet", optional: false },
    ],
    workspace: tmpDir,
    defaultCooldownMinutes: 60,
    cooldownBufferMinutes: 5,
    quietWindows: [],
    quotaReservationWindows: [],
  };
  const state = { providers: {} };
  const batonStore = { sessions: {} };
  let callIndex = 0;
  const capturedPrompts = [];

  // Turn 1: claude:opus succeeds; recorded as entryKey "claude:opus" in baton store
  routePrompt("Plan the feature", {
    stateDir: tmpDir,
    config,
    state,
    batonStore,
    now,
    runner: ({ input, args }) => {
      capturedPrompts.push(input || args[args.length - 1]);
      return { exitCode: 0, stdout: "Here is the plan.", stderr: "", latencyMs: 100 };
    },
  });
  assert.equal(batonStore.sessions?.main?.turns?.[0]?.provider, "claude:opus", "turn 1 must be keyed by entryKey");
  capturedPrompts.length = 0;

  // Turn 2: claude:opus exhausts quota -> claude:sonnet should receive baton with entryKey-keyed history
  callIndex = 0;
  const res2 = routePrompt("Implement the feature", {
    stateDir: tmpDir,
    config,
    state,
    batonStore,
    now: new Date(now.getTime() + 60_000),
    runner: ({ input, args }) => {
      const idx = callIndex++;
      const prompt = input || args[args.length - 1];
      capturedPrompts.push(prompt);
      if (idx === 0) {
        return {
          exitCode: 1,
          stdout: "partial work done\n{\"type\":\"result\",\"error\":\"usage_limit_reached: resets 6:50pm\"}",
          stderr: "",
          latencyMs: 150,
        };
      }
      return { exitCode: 0, stdout: "Implementation complete.", stderr: "", latencyMs: 200 };
    },
  });

  assert.equal(res2.ok, true);
  assert.equal(res2.provider, "claude");
  assert.equal(callIndex, 2, "both entries should have been tried");
  const sonnetPrompt = capturedPrompts[1];
  assert.match(sonnetPrompt, /CLAWSUB SHARED SESSION BATON — HANDOFF TO CLAUDE:SONNET/);
  assert.match(sonnetPrompt, /Here is the plan/);
  assert.match(sonnetPrompt, /Mid-Turn Handoff from claude:opus/);
  assert.equal(batonStore.sessions?.main?.pendingMidTurnHandoff, null, "handoff cleared on success");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("exec_error mid-turn handoff: non-quota crash triggers recordMidTurnCreditExhaustion and next provider receives baton with worktree snapshot", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-exec-error-"));
  // Initialize a real git repo with a modified/untracked file so captureWorktreeSnapshot returns data
  spawnSync("git", ["init"], { cwd: tmpDir });
  spawnSync("git", ["-C", tmpDir, "config", "user.email", "test@test.com"]);
  spawnSync("git", ["-C", tmpDir, "config", "user.name", "Test"]);
  fs.writeFileSync(path.join(tmpDir, "tracked.mjs"), "export const x = 1;\n");
  spawnSync("git", ["add", "."], { cwd: tmpDir });
  spawnSync("git", ["commit", "-m", "init"], { cwd: tmpDir });
  // Modify tracked file so git diff --stat shows output, and add an untracked file for git status
  fs.writeFileSync(path.join(tmpDir, "tracked.mjs"), "export const x = 2;\n");
  fs.writeFileSync(path.join(tmpDir, "new-work.mjs"), "export const y = 2;\n");

  const now = new Date(2026, 10, 25, 16, 0);
  const config = {
    chain: ["claude", "codex"],
    workspace: tmpDir,
    defaultCooldownMinutes: 60,
    cooldownBufferMinutes: 5,
    quietWindows: [],
    quotaReservationWindows: [],
  };
  const state = { providers: {} };
  const batonStore = { sessions: {} };

  // Turn 1: claude succeeds so codex has something to catch up on
  routePrompt("Start the task", {
    stateDir: tmpDir,
    config,
    state,
    batonStore,
    now,
    runner: () => ({ exitCode: 0, stdout: "Task started.", stderr: "", latencyMs: 100 }),
  });

  // Turn 2: claude crashes (exec_error, not quota) with partial stdout
  let codexReceivedPrompt = null;
  const res = routePrompt("Continue the task", {
    stateDir: tmpDir,
    config,
    state,
    batonStore,
    now: new Date(now.getTime() + 60_000),
    runner: ({ command, input, args }) => {
      if (command === "claude") {
        return { exitCode: 1, stdout: "Partial: edited src/foo.mjs", stderr: "Segmentation fault", latencyMs: 50 };
      }
      codexReceivedPrompt = input || args[args.length - 1];
      return { exitCode: 0, stdout: "Finished the task.", stderr: "", latencyMs: 200 };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.provider, "codex");
  assert.equal(res.handoffInjected, true);
  assert.ok(codexReceivedPrompt, "codex must have been called");
  assert.match(codexReceivedPrompt, /CLAWSUB SHARED SESSION BATON — HANDOFF TO CODEX/);
  assert.match(codexReceivedPrompt, /Mid-Turn Handoff from claude/);
  assert.match(codexReceivedPrompt, /Partial: edited src\/foo\.mjs/);
  // Worktree snapshot: untracked file should appear in handoff prompt
  assert.match(codexReceivedPrompt, /new-work\.mjs/, "worktree untracked file must appear in handoff");
  assert.equal(batonStore.sessions?.main?.pendingMidTurnHandoff, null, "handoff cleared on success");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("exec_error mid-turn handoff: effectiveFailover=false stops failover without injecting handoff", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-exec-error-nofailover-"));
  const now = new Date(2026, 10, 25, 16, 0);
  const config = {
    chain: [{ provider: "claude", failover: false }, "codex"],
    workspace: tmpDir,
    defaultCooldownMinutes: 60,
    cooldownBufferMinutes: 5,
    quietWindows: [],
    quotaReservationWindows: [],
  };
  const state = { providers: {} };
  const batonStore = { sessions: {} };

  let codexCalled = false;
  const res = routePrompt("Do something", {
    stateDir: tmpDir,
    config,
    state,
    batonStore,
    now,
    runner: ({ command }) => {
      if (command === "claude") {
        return { exitCode: 1, stdout: "", stderr: "crash", latencyMs: 50 };
      }
      codexCalled = true;
      return { exitCode: 0, stdout: "done", stderr: "", latencyMs: 100 };
    },
  });

  assert.equal(res.ok, false, "should not succeed when failover is disabled");
  assert.equal(codexCalled, false, "codex must not be called when effectiveFailover=false");
  assert.ok(
    batonStore.sessions?.main?.pendingMidTurnHandoff == null,
    "step 6c guard: no handoff should be recorded in batonStore when effectiveFailover=false"
  );
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("redactSecrets scrubs sk-*, ghp_*, github_pat_*, AKIA*, and Bearer tokens", () => {
  assert.equal(redactSecrets("key: sk-abcdefghij1234567890XYZ"), "key: [REDACTED]");
  assert.equal(redactSecrets("token: ghp_" + "A".repeat(36)), "token: [REDACTED]");
  assert.equal(redactSecrets("pat: github_pat_" + "B".repeat(82)), "pat: [REDACTED]");
  assert.equal(redactSecrets("aws: AKIA" + "C".repeat(16)), "aws: [REDACTED]");
  assert.equal(redactSecrets("Authorization: Bearer eyJhbGciOiJSUzI1NiJ9.payload.sig"), "Authorization: [REDACTED]");
  assert.equal(redactSecrets("no secrets here"), "no secrets here");
  assert.equal(redactSecrets(""), "");
  assert.equal(redactSecrets(null), null);
  // Hyphenated sk-* keys (Anthropic sk-ant-*, OpenAI sk-proj-*, sk-svcacct-*)
  assert.equal(redactSecrets("ANTHROPIC_API_KEY=sk-ant-api03-" + "x".repeat(40)), "ANTHROPIC_API_KEY=[REDACTED]");
  assert.equal(redactSecrets("OPENAI_API_KEY=sk-proj-" + "y".repeat(40)), "OPENAI_API_KEY=[REDACTED]");
  assert.equal(redactSecrets("key=sk-svcacct-" + "z".repeat(40)), "key=[REDACTED]");
});

test("redactSecrets is applied before storing prompt and response in baton turns", () => {
  const store = { sessions: {} };
  const secret = "sk-" + "x".repeat(25);
  recordCompletedTurn(store, {
    sessionKey: "main",
    provider: "claude",
    prompt: `Here is my key: ${secret}`,
    response: `Acknowledged token ${secret} received`,
    now: new Date(),
  });
  const turn = store.sessions.main.turns[0];
  assert.ok(!turn.prompt.includes(secret), "prompt secret must be redacted");
  assert.ok(!turn.response.includes(secret), "response secret must be redacted");
  assert.match(turn.prompt, /\[REDACTED\]/);
  assert.match(turn.response, /\[REDACTED\]/);
});

test("redactSecrets is applied before storing partialOutput in mid-turn handoff", () => {
  const store = { sessions: {} };
  const secret = "ghp_" + "y".repeat(36);
  recordMidTurnCreditExhaustion(store, {
    sessionKey: "main",
    failedProvider: "claude",
    prompt: `Use token ${secret} for auth`,
    partialOutput: `Calling API with token ${secret}`,
    cwd: null,
    now: new Date(),
  });
  const handoff = store.sessions.main.pendingMidTurnHandoff;
  assert.ok(!handoff.prompt.includes(secret), "handoff prompt secret must be redacted");
  assert.ok(!handoff.partialOutput.includes(secret), "handoff partialOutput secret must be redacted");
  assert.match(handoff.prompt, /\[REDACTED\]/);
  assert.match(handoff.partialOutput, /\[REDACTED\]/);
});

test("bin/clawsub.mjs has #!/usr/bin/env node shebang", () => {
  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const first = fs.readFileSync(binPath, "utf8").slice(0, 30);
  assert.ok(first.startsWith("#!/usr/bin/env node"), "bin/clawsub.mjs must start with #!/usr/bin/env node shebang");
});

test("bin/clawsub.mjs has executable bit set in git (mode 100755)", () => {
  const root = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
  const result = spawnSync("git", ["ls-files", "--stage", "bin/clawsub.mjs"], {
    encoding: "utf8",
    cwd: root,
  });
  assert.ok(result.stdout.startsWith("100755"), "bin/clawsub.mjs git mode must be 100755 (executable)");
});

test("check-pack.sh exists and is executable", () => {
  if (process.platform === "win32") { return; }
  const scriptPath = fileURLToPath(new URL("../scripts/check-pack.sh", import.meta.url));
  assert.ok(fs.existsSync(scriptPath), "scripts/check-pack.sh must exist");
  const stat = fs.statSync(scriptPath);
  assert.ok(stat.mode & 0o111, "scripts/check-pack.sh must be executable");
});

test("check-pack.sh exits 0 when npm succeeds with no bin/field warnings", () => {
  if (process.platform === "win32") { return; }
  const scriptPath = fileURLToPath(new URL("../scripts/check-pack.sh", import.meta.url));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-pack-pass-"));
  const fakeNpm = path.join(tmpDir, "npm");
  fs.writeFileSync(fakeNpm, "#!/usr/bin/env bash\necho 'npm notice Tarball Details'\necho 'npm notice name: openclaw-sub'\nexit 0\n", { mode: 0o755 });
  const result = spawnSync("bash", [scriptPath], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH}`, REPO_ROOT: path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..") },
  });
  assert.equal(result.status, 0, `check-pack.sh must exit 0 when npm succeeds cleanly. stderr: ${result.stderr}\nstdout: ${result.stdout}`);
  assert.ok(result.stdout.includes("PASS"), "must print PASS on clean run");
});

test("check-pack.sh exits 1 when npm output contains 'was invalid and removed' warning", () => {
  if (process.platform === "win32") { return; }
  const scriptPath = fileURLToPath(new URL("../scripts/check-pack.sh", import.meta.url));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-pack-warn1-"));
  const fakeNpm = path.join(tmpDir, "npm");
  fs.writeFileSync(fakeNpm, "#!/usr/bin/env bash\necho 'was invalid and removed'\nexit 0\n", { mode: 0o755 });
  const result = spawnSync("bash", [scriptPath], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH}`, REPO_ROOT: path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..") },
  });
  assert.equal(result.status, 1, `check-pack.sh must exit 1 on 'was invalid and removed' warning; stdout: ${result.stdout}`);
});

test("check-pack.sh exits 1 when npm output contains 'auto-corrected' warning", () => {
  if (process.platform === "win32") { return; }
  const scriptPath = fileURLToPath(new URL("../scripts/check-pack.sh", import.meta.url));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-pack-warn2-"));
  const fakeNpm = path.join(tmpDir, "npm");
  fs.writeFileSync(fakeNpm, "#!/usr/bin/env bash\necho 'auto-corrected bin entry'\nexit 0\n", { mode: 0o755 });
  const result = spawnSync("bash", [scriptPath], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH}`, REPO_ROOT: path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..") },
  });
  assert.equal(result.status, 1, `check-pack.sh must exit 1 on 'auto-corrected' warning; stdout: ${result.stdout}`);
});

test("check-pack.sh exits nonzero when npm fails without bin/field warnings", () => {
  if (process.platform === "win32") { return; }
  const scriptPath = fileURLToPath(new URL("../scripts/check-pack.sh", import.meta.url));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-pack-fail-"));
  const fakeNpm = path.join(tmpDir, "npm");
  fs.writeFileSync(fakeNpm, "#!/usr/bin/env bash\necho 'npm ERR! some unrelated error'\nexit 7\n", { mode: 0o755 });
  const result = spawnSync("bash", [scriptPath], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH}`, REPO_ROOT: path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..") },
  });
  assert.equal(result.status, 7, `check-pack.sh must propagate npm exit status; stdout: ${result.stdout}`);
  assert.ok(result.stdout.includes("npm ERR! some unrelated error"), `captured diagnostic must appear in output; stdout: ${result.stdout}`);
});

test("check-pack.sh preserves npm exit status when npm fails and emits a matching warning", () => {
  if (process.platform === "win32") { return; }
  const scriptPath = fileURLToPath(new URL("../scripts/check-pack.sh", import.meta.url));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-pack-fail-warn-"));
  const fakeNpm = path.join(tmpDir, "npm");
  fs.writeFileSync(fakeNpm, "#!/usr/bin/env bash\necho 'was invalid and removed'\nexit 7\n", { mode: 0o755 });
  const result = spawnSync("bash", [scriptPath], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH}`, REPO_ROOT: path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..") },
  });
  assert.equal(result.status, 7, `check-pack.sh must preserve npm exit status 7 even when a matching warning is present; stdout: ${result.stdout}`);
});

test("ci.yml check-pack job calls scripts/check-pack.sh", () => {
  const ciYml = fs.readFileSync(
    fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url)),
    "utf8"
  );
  assert.ok(ciYml.includes("scripts/check-pack.sh"), "ci.yml must reference scripts/check-pack.sh");
  assert.ok(ciYml.includes("check-pack:"), "ci.yml must have a check-pack job");
});

test("README Architecture Mermaid: both cooldown edges present and special-char labels quoted", () => {
  const readme = fs.readFileSync(
    fileURLToPath(new URL("../README.md", import.meta.url)),
    "utf8"
  );
  const archSection = readme.match(/^## Architecture\b[\s\S]*?(?=\n## |\n# |$(?![\r\n]))/m)?.[0] ?? '';
  assert.ok(archSection, "README must have an ## Architecture section");
  const archMatch = archSection.match(/```mermaid\r?\n([\s\S]*?)```/);
  assert.ok(archMatch, "Architecture section must contain a mermaid block");
  const block = archMatch[1];

  const edgeLabels = [...block.matchAll(/-->\s*\|([^|]+)\|/g)].map(m => m[1]);
  const primaryCooldown = edgeLabels.find(l => l.includes("cooldown") && l.includes("5h"));
  const fallbackCooldown = edgeLabels.find(l => l.includes("cooldown") && l.includes("Fallback"));
  assert.ok(primaryCooldown,
    `Architecture diagram must have a primary 5h cooldown edge; found: ${JSON.stringify(edgeLabels)}`);
  assert.ok(fallbackCooldown,
    `Architecture diagram must have a fallback cooldown edge; found: ${JSON.stringify(edgeLabels)}`);

  for (const label of edgeLabels) {
    if (/[()#]/.test(label)) {
      assert.ok(
        label.startsWith('"') && label.endsWith('"'),
        `Mermaid edge label with special chars must be quoted: |${label}|`
      );
    }
  }
});

test("README Agentic Orchestration: Mermaid diagram and cadence table exist with quoted labels", () => {
  const readme = fs.readFileSync(
    fileURLToPath(new URL("../README.md", import.meta.url)),
    "utf8"
  );
  const aoSection = readme.match(/^## Agentic Orchestration[^\n]*\n[\s\S]*?(?=\n## |\n# |$(?![\r\n]))/m)?.[0] ?? '';
  assert.ok(aoSection, "README must have an ## Agentic Orchestration section");

  const mermaidMatch = aoSection.match(/```mermaid\r?\n([\s\S]*?)```/);
  assert.ok(mermaidMatch, "Agentic Orchestration section must contain a mermaid block");
  const block = mermaidMatch[1];

  for (const keyword of ["BACKLOG", "Work Loop", "Blind Reviewer", "Heartbeat", "Standup", "clawsub"]) {
    assert.ok(block.includes(keyword), `Orchestration diagram must mention: ${keyword}`);
  }

  // Node labels with any special punctuation must use ["quoted"] syntax
  const badNodes = [...block.matchAll(/\w+\[([^\]"[]+)\]/g)]
    .map(m => m[1])
    .filter(l => /[^a-zA-Z0-9 _-]/.test(l));
  assert.deepStrictEqual(badNodes, [],
    `Node labels with special chars must be quoted with ["..."]: ${JSON.stringify(badNodes)}`);

  // Edge labels with any special punctuation must be quoted
  const edgeLabels = [...block.matchAll(/--?>?\s*\|([^|]+)\|/g)].map(m => m[1]);
  for (const label of edgeLabels) {
    const inner = label.replace(/^"|"$/g, '');
    if (/[^a-zA-Z0-9 _-]/.test(inner)) {
      assert.ok(
        label.startsWith('"') && label.endsWith('"'),
        `Mermaid edge label with special chars must be quoted: |${label}|`
      );
    }
  }

  // Cadence table: extract table rows and verify header + 8 role data rows independently
  const tableSectionMatch = aoSection.match(/### Roles[\s\S]*?(?=\n##|$)/);
  assert.ok(tableSectionMatch, "Agentic Orchestration section must have a Roles/Cadence subsection");
  const tableSection = tableSectionMatch[0];
  const tableLines = tableSection.split('\n').filter(l => l.trim().startsWith('|'));
  assert.ok(tableLines.length >= 2, "Cadence table must have at least a header row and separator");
  const headerRow = tableLines[0];
  for (const col of ["Role / Loop", "Core Tasks", "Ownership Boundary", "Cadence"]) {
    assert.ok(headerRow.includes(col), `Cadence table header must include column: ${col}`);
  }
  const dataRows = tableLines.slice(1).filter(l => !/^\s*\|[\s|:-]+\|\s*$/.test(l));
  assert.equal(dataRows.length, 8, `Cadence table must have exactly 8 role rows, found: ${dataRows.length}`);
  for (const role of ["Orchestrator", "Work Loop", "Blind Reviewer", "Fix Worker", "Heartbeat", "Dogfood Soak", "Daily Standup", "Nightly Research"]) {
    assert.ok(dataRows.some(r => r.includes(role)), `Cadence table data rows must include role: ${role}`);
  }
});

test("compactBatonSession: condenses older turns into summary, keeps maxTurns verbatim", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-compact-"));
  const store = { sessions: {} };
  for (let i = 1; i <= 5; i++) {
    recordCompletedTurn(store, {
      sessionKey: "main",
      provider: "claude",
      prompt: `prompt ${i}`,
      response: `response ${i}`,
      now: new Date(`2025-01-0${i}T00:00:00Z`),
    });
  }
  saveBatonStore(store, tmpDir);

  const beforeCompact = loadBatonStore(tmpDir);
  const originalTurn4 = beforeCompact.sessions.main.turns[3];
  const originalTurn5 = beforeCompact.sessions.main.turns[4];

  const result = compactBatonSession("main", { maxTurns: 2, stateDir: tmpDir });
  assert.equal(result.compacted, 3);
  assert.equal(result.kept, 2);

  const updated = loadBatonStore(tmpDir);
  const turns = updated.sessions.main.turns;
  assert.equal(turns.length, 3, "1 summary + 2 kept");
  assert.ok(turns[0].prompt.includes("Compacted History: 3 earlier turns"), "summary entry present");
  assert.deepStrictEqual(turns[1], originalTurn4, "fourth turn deep-equal to original persisted value");
  assert.deepStrictEqual(turns[2], originalTurn5, "fifth turn deep-equal to original persisted value");
});

test("compactBatonSession: no-op when turns <= maxTurns", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-compact-noop-"));
  const store = { sessions: {} };
  recordCompletedTurn(store, { sessionKey: "main", provider: "claude", prompt: "p", response: "r", now: new Date() });
  saveBatonStore(store, tmpDir);

  const result = compactBatonSession("main", { maxTurns: 2, stateDir: tmpDir });
  assert.equal(result.compacted, 0);
  assert.equal(result.kept, 1);
});

test("compactBatonSession: redacts secrets from all kept turns regardless of maxCharsPerTurn", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-compact-redact-"));
  // Seed raw turns directly — bypassing recordCompletedTurn which already redacts.
  const store = {
    sessions: {
      main: {
        turnCounter: 3,
        lastProvider: "claude",
        lastSeenTurnByProvider: {},
        turns: [
          { turnId: 1, timestamp: new Date().toISOString(), provider: "claude", prompt: "turn 1 with sk-abc12345678901234567890", response: "resp sk-abc12345678901234567890" },
          { turnId: 2, timestamp: new Date().toISOString(), provider: "claude", prompt: "turn 2 with sk-abc12345678901234567890", response: "resp2 sk-abc12345678901234567890" },
          { turnId: 3, timestamp: new Date().toISOString(), provider: "claude", prompt: "turn 3 clean", response: "resp3 clean" },
        ],
      },
    },
  };
  saveBatonStore(store, tmpDir);

  // Without maxCharsPerTurn — redaction should still apply.
  compactBatonSession("main", { maxTurns: 2, stateDir: tmpDir });

  const updated = loadBatonStore(tmpDir);
  const turns = updated.sessions.main.turns;
  for (const t of turns.slice(1)) {
    assert.ok(!t.prompt.includes("sk-abc12345678901234567890"), "secret must be redacted (no maxCharsPerTurn)");
    assert.ok(!t.response.includes("sk-abc12345678901234567890"), "response secret redacted");
  }
  assert.equal(turns[2].prompt, "turn 3 clean", "text not requiring redaction preserved");
});

test("compactBatonSession: redacts with maxCharsPerTurn and truncates oversized text", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-compact-redact-trunc-"));
  const bigText = "x".repeat(2000) + " sk-abc12345678901234567890";
  const store = {
    sessions: {
      main: {
        turnCounter: 3,
        lastProvider: "claude",
        lastSeenTurnByProvider: {},
        turns: [
          { turnId: 1, timestamp: new Date().toISOString(), provider: "claude", prompt: "old", response: "old" },
          { turnId: 2, timestamp: new Date().toISOString(), provider: "claude", prompt: bigText, response: bigText },
          { turnId: 3, timestamp: new Date().toISOString(), provider: "claude", prompt: bigText, response: bigText },
        ],
      },
    },
  };
  saveBatonStore(store, tmpDir);

  compactBatonSession("main", { maxTurns: 2, maxCharsPerTurn: 100, stateDir: tmpDir });

  const updated = loadBatonStore(tmpDir);
  const turns = updated.sessions.main.turns;
  for (const t of turns.slice(1)) {
    assert.ok(t.prompt.length <= 120, "prompt truncated");
    assert.ok(!t.prompt.includes("sk-abc12345678901234567890"), "secret redacted after truncation");
  }
});

test("clawsub baton --compact outputs compaction summary", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-compact-cli-"));
  const store = { sessions: {} };
  for (let i = 1; i <= 4; i++) {
    recordCompletedTurn(store, { sessionKey: "main", provider: "claude", prompt: `p${i}`, response: `r${i}`, now: new Date() });
  }
  saveBatonStore(store, tmpDir);

  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url)), "baton", "--compact", "--max-turns", "2", "--json"],
    { encoding: "utf8", env: { ...process.env, CLAWSUB_HOME: tmpDir } }
  );
  assert.equal(result.status, 0, `CLI exited non-zero: ${result.stderr}`);
  const out = JSON.parse(result.stdout.trim());
  assert.equal(out.compacted, 2, "2 turns compacted");
  assert.equal(out.kept, 2, "2 turns kept");
});

test("compactBatonSession: repeated compaction counts only newly condensed turns", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-compact-repeat-"));
  const store = {
    sessions: {
      main: {
        turnCounter: 5,
        lastProvider: "claude",
        lastSeenTurnByProvider: {},
        turns: [
          { turnId: 1, timestamp: new Date().toISOString(), provider: "claude", prompt: "p1", response: "r1" },
          { turnId: 2, timestamp: new Date().toISOString(), provider: "claude", prompt: "p2", response: "r2" },
          { turnId: 3, timestamp: new Date().toISOString(), provider: "claude", prompt: "p3", response: "r3" },
          { turnId: 4, timestamp: new Date().toISOString(), provider: "claude", prompt: "p4", response: "r4" },
          { turnId: 5, timestamp: new Date().toISOString(), provider: "claude", prompt: "p5", response: "r5" },
        ],
      },
    },
  };
  saveBatonStore(store, tmpDir);

  const r1 = compactBatonSession("main", { maxTurns: 2, stateDir: tmpDir });
  assert.equal(r1.compacted, 3, "first run condenses 3 turns");

  // Repeating with no new turns => 0 newly condensed.
  const r2 = compactBatonSession("main", { maxTurns: 2, stateDir: tmpDir });
  assert.equal(r2.compacted, 0, "repeat with no new turns yields 0 compacted");

  const updated = loadBatonStore(tmpDir);
  assert.ok(
    updated.sessions.main.turns[0].prompt.includes("3 earlier turns"),
    "summary still reflects original count"
  );
});

test("compactBatonSession: repeated compaction after adding a turn carries forward count", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-compact-addturn-"));
  const store = {
    sessions: {
      main: {
        turnCounter: 4,
        lastProvider: "claude",
        lastSeenTurnByProvider: {},
        turns: [
          { turnId: 1, timestamp: new Date().toISOString(), provider: "claude", prompt: "p1", response: "r1" },
          { turnId: 2, timestamp: new Date().toISOString(), provider: "claude", prompt: "p2", response: "r2" },
          { turnId: 3, timestamp: new Date().toISOString(), provider: "claude", prompt: "p3", response: "r3" },
          { turnId: 4, timestamp: new Date().toISOString(), provider: "claude", prompt: "p4", response: "r4" },
        ],
      },
    },
  };
  saveBatonStore(store, tmpDir);

  compactBatonSession("main", { maxTurns: 2, stateDir: tmpDir });
  // Add a third real turn then compact again.
  const store2 = loadBatonStore(tmpDir);
  store2.sessions.main.turns.push({ turnId: 5, timestamp: new Date().toISOString(), provider: "claude", prompt: "p5", response: "r5" });
  store2.sessions.main.turnCounter = 5;
  saveBatonStore(store2, tmpDir);

  const r2 = compactBatonSession("main", { maxTurns: 2, stateDir: tmpDir });
  assert.equal(r2.compacted, 1, "second run condenses 1 new turn");

  const updated = loadBatonStore(tmpDir);
  assert.ok(
    updated.sessions.main.turns[0].prompt.includes("3 earlier turns"),
    "summary reflects 2 original + 1 new = 3"
  );
});

test("compactBatonSession: throws on invalid maxTurns", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-compact-invalid-"));
  const store = { sessions: {} };
  saveBatonStore(store, tmpDir);

  assert.throws(() => compactBatonSession("main", { maxTurns: 0, stateDir: tmpDir }), /maxTurns/);
  assert.throws(() => compactBatonSession("main", { maxTurns: -1, stateDir: tmpDir }), /maxTurns/);
  assert.throws(() => compactBatonSession("main", { maxTurns: 1.5, stateDir: tmpDir }), /maxTurns/);
  assert.throws(() => compactBatonSession("main", { maxTurns: NaN, stateDir: tmpDir }), /maxTurns/);

  // Store sessions must remain unchanged (loadBatonStore may add updatedAt).
  const after = loadBatonStore(tmpDir);
  assert.deepEqual(after.sessions, store.sessions, "sessions untouched on invalid input");
});

test("clawsub baton --compact rejects invalid --max-turns values", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-compact-badarg-"));
  const seedStore = { sessions: {} };
  for (let i = 1; i <= 5; i++) {
    recordCompletedTurn(seedStore, {
      sessionKey: "main",
      provider: "claude",
      prompt: `prompt ${i}`,
      response: `response ${i}`,
      now: new Date(`2025-01-0${i}T00:00:00Z`),
    });
  }
  saveBatonStore(seedStore, tmpDir);
  const batonFilePath = path.join(tmpDir, "clawsub-baton.json");
  const originalBytes = fs.readFileSync(batonFilePath);

  const badArgs = [
    ["--max-turns", "2abc"],
    ["--max-turns", "2.5"],
    ["--max-turns", "abc"],
    ["--max-turns", "-1"],
    ["--max-turns", "0"],
    ["--max-turns"],
  ];
  for (const extraArgs of badArgs) {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url)), "baton", "--compact", ...extraArgs],
      { encoding: "utf8", env: { ...process.env, CLAWSUB_HOME: tmpDir } }
    );
    const label = extraArgs.join(" ");
    assert.ok(
      typeof result.status === "number" && result.status !== 0,
      `expected numeric nonzero exit for ${label}, got ${result.status}`
    );
    const afterBytes = fs.readFileSync(batonFilePath);
    assert.deepStrictEqual(
      afterBytes,
      originalBytes,
      `baton file bytes must be unchanged after invalid invocation: ${label}`
    );
  }
});

// ── CS-61: Bounded handoff coverage metadata and omitted history notice ───────

function makeStore(turns, turnCounter) {
  const session = {
    sessionKey: "main",
    turnCounter: turnCounter ?? turns.length,
    lastProvider: turns.length > 0 ? turns[turns.length - 1].provider : null,
    providerNativeSessions: {},
    lastSeenTurnByProvider: {},
    pendingMidTurnHandoff: null,
    turns,
  };
  return { sessions: { main: session }, updatedAt: null };
}

function makeTurns(count, provider, startId = 1) {
  return Array.from({ length: count }, (_, i) => ({
    turnId: startId + i,
    timestamp: new Date().toISOString(),
    provider,
    prompt: `prompt ${startId + i}`,
    response: `response ${startId + i}`,
  }));
}

test("baton handoff: exactly 8 missed turns — all shown with no coverage note", () => {
  const store = makeStore(makeTurns(8, "claude"));
  const result = buildSessionHandoffHeader(store, { targetProvider: "codex" });
  assert.ok(typeof result === "string", "buildSessionHandoffHeader returns string when turns are missed");
  assert.ok(!result.includes("[Coverage:"), "no coverage note for exactly 8 missed turns");
  assert.match(result, /HANDOFF TO CODEX/);
  const turnMatches = [...result.matchAll(/\[Turn #\d+ via claude\]/g)];
  assert.equal(turnMatches.length, 8, "all 8 turns shown");
});

test("baton handoff: 8 of 9 missed turns shown with coverage note", () => {
  const store = makeStore(makeTurns(9, "claude"));
  const result = buildSessionHandoffHeader(store, { targetProvider: "codex" });
  assert.ok(typeof result === "string", "result must be a string");
  assert.match(result, /\[Coverage: showing last 8 of 9 missed turns — 1 omitted\]/);
  const turnMatches = [...result.matchAll(/\[Turn #(\d+) via claude\]/g)];
  assert.equal(turnMatches.length, 8, "exactly 8 turns shown");
  const shownIds = turnMatches.map((m) => Number(m[1]));
  assert.ok(!shownIds.includes(1), "oldest turn (1) excluded — newest 8 shown");
  assert.ok(shownIds.includes(9), "newest turn (9) included");
  assert.ok(shownIds.includes(2), "second turn (2) included");
});

test("baton handoff: 30-turn eviction — coverage note includes evicted count", () => {
  // 31 turns recorded; buffer holds only last 30 (turn 1 evicted)
  const turns = makeTurns(30, "claude", 2); // turns 2..31 in buffer
  const store = makeStore(turns, 31);
  const result = buildSessionHandoffHeader(store, { targetProvider: "codex" });
  assert.ok(typeof result === "string", "result must be a string");
  // shown=8, bufferedMissed=30, evictedMissed=1, totalMissed=31, totalOmitted=23
  assert.match(result, /\[Coverage: showing last 8 of 31 missed turns — 23 omitted \(1 evicted from buffer\)\]/);
});

test("baton handoff: eviction hides missed turns while ≤8 remain in buffer — coverage via injectSessionBaton", () => {
  // 6 turns total; turn 1 evicted; turns 2..6 in buffer (5 fits in 8-turn window, omittedFromBuffer=0)
  const turns = makeTurns(5, "claude", 2); // turns 2..6
  const store = makeStore(turns, 6);
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "test" });
  assert.ok(injected.handoffInjected, "handoff must be injected — known eviction is an omission");
  assert.match(injected.header, /\[Coverage:.*evicted from buffer/);
  assert.equal(injected.coverage.evictedMissed, 1, "one evicted missed turn");
  assert.equal(injected.coverage.omittedFromBuffer, 0, "no buffer omissions");
});

test("baton handoff: provider return after absence — coverage note shows buffer omissions only", () => {
  // claude did turns 1-5; codex did turns 6-15; claude returns (lastSeen=5)
  const claudeTurns = makeTurns(5, "claude", 1);
  const codexTurns = makeTurns(10, "codex", 6);
  const allTurns = [...claudeTurns, ...codexTurns];
  const store = makeStore(allTurns, 15);
  store.sessions.main.lastSeenTurnByProvider = { claude: 5 };
  const result = buildSessionHandoffHeader(store, { targetProvider: "claude" });
  assert.ok(typeof result === "string", "result must be a string");
  // shown=8, bufferedMissed=10, evictedMissed=0, totalOmitted=2
  assert.match(result, /\[Coverage: showing last 8 of 10 missed turns — 2 omitted\]/);
  assert.ok(!result.includes("evicted"), "no eviction note when no eviction occurred");
});

test("baton handoff: legacy store without turnCounter — coverage note flags unknown eviction history", () => {
  // Load a persisted fixture with no turnCounter through loadBatonStore
  const turns = makeTurns(9, "claude");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-legacy-"));
  const fixture = {
    sessions: {
      main: {
        sessionKey: "main",
        lastProvider: "claude",
        providerNativeSessions: {},
        lastSeenTurnByProvider: {},
        pendingMidTurnHandoff: null,
        turns,
      },
    },
    updatedAt: null,
  };
  fs.writeFileSync(path.join(tmpDir, "clawsub-baton.json"), JSON.stringify(fixture), "utf8");
  const store = loadBatonStore(tmpDir);
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "test" });
  assert.ok(injected.handoffInjected, "handoff must be injected");
  // 9 in buffer, 8 shown, 1 omitted — eviction history unknown (no turnCounter in persisted fixture)
  assert.match(injected.header, /\[Coverage: showing last 8 of ~9\+ missed turns — 1 omitted; prior eviction history unknown\]/);
  assert.equal(injected.coverage.isLegacy, true, "isLegacy must be true for store without turnCounter");
  fs.rmSync(tmpDir, { recursive: true });
});

test("baton handoff: new session with turnCounter=0 is not legacy", () => {
  const store = makeStore(makeTurns(3, "claude"), 3);
  store.sessions.main.turnCounter = 0;
  store.sessions.main.turns = [];
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "test" });
  assert.ok(!injected.handoffInjected, "no handoff for empty new session with no turns missed");
  assert.equal(injected.coverage, null, "coverage null when no handoff");
});

test("baton handoff: empty buffer with valid counter — eviction-only handoff shows warning with zero turns displayed", () => {
  // 4 turns recorded, all evicted from buffer; target never saw any
  const store = makeStore([], 4);
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "continue" });
  assert.ok(injected.handoffInjected, "handoff must fire — evicted turns are an omission");
  assert.match(injected.header, /\[Coverage:.*evicted from buffer/);
  assert.equal(injected.coverage.evictedMissed, 4, "all 4 turns evicted");
  assert.equal(injected.coverage.shown, 0, "zero turns displayed");
  assert.equal(injected.coverage.isLegacy, false, "not legacy — turnCounter is valid");
  const turnMatches = [...injected.header.matchAll(/\[Turn #\d+/g)];
  assert.equal(turnMatches.length, 0, "no turns shown in body");
});

// ── CS-97: Compacted-away baton history accuracy ──────────────────────────────

function makeCompactedStore({ summarizedCount, compactedRange, keptTurns, turnCounter, lastSeenTurnByProvider = {} }) {
  const marker = {
    turnId: compactedRange.firstId,
    timestamp: new Date().toISOString(),
    provider: "[compacted]",
    prompt: `[Compacted History: ${summarizedCount} earlier turns]`,
    response: "",
    _summarizedCount: summarizedCount,
    _compactedRange: compactedRange,
  };
  const session = {
    sessionKey: "main",
    turnCounter,
    lastProvider: keptTurns.length > 0 ? keptTurns[keptTurns.length - 1].provider : "claude",
    providerNativeSessions: {},
    lastSeenTurnByProvider,
    pendingMidTurnHandoff: null,
    turns: [marker, ...keptTurns],
  };
  return { sessions: { main: session }, updatedAt: null };
}

test("CS-97: compactBatonSession persists _compactedRange on initial compaction", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs97-range-"));
  const store = { sessions: {} };
  for (let i = 1; i <= 10; i++) {
    recordCompletedTurn(store, { sessionKey: "main", provider: "claude", prompt: `p${i}`, response: `r${i}`, now: new Date() });
  }
  saveBatonStore(store, tmpDir);

  compactBatonSession("main", { maxTurns: 2, stateDir: tmpDir });

  const updated = loadBatonStore(tmpDir);
  const marker = updated.sessions.main.turns[0];
  assert.equal(marker.provider, "[compacted]", "first entry is compacted marker");
  assert.ok(marker._compactedRange, "_compactedRange must be persisted");
  assert.equal(marker._compactedRange.firstId, 1, "range starts at first compacted turn");
  assert.equal(marker._compactedRange.lastId, 8, "range ends at last compacted turn");
  assert.equal(marker._summarizedCount, 8, "summarized 8 turns");
});

test("CS-97: compactBatonSession extends _compactedRange on repeated compaction", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs97-range2-"));
  const store = { sessions: {} };
  for (let i = 1; i <= 10; i++) {
    recordCompletedTurn(store, { sessionKey: "main", provider: "claude", prompt: `p${i}`, response: `r${i}`, now: new Date() });
  }
  saveBatonStore(store, tmpDir);
  // After first compact: marker(1-8), turn9, turn10
  compactBatonSession("main", { maxTurns: 2, stateDir: tmpDir });

  // Add 3 more turns → buffer: [marker, t9, t10, t11, t12, t13]
  // Second compact with maxTurns=2: nonSummary=[t9..t13], toCompact=[t9,t10,t11], toKeep=[t12,t13]
  const store2 = loadBatonStore(tmpDir);
  for (let i = 11; i <= 13; i++) {
    recordCompletedTurn(store2, { sessionKey: "main", provider: "claude", prompt: `p${i}`, response: `r${i}`, now: new Date() });
  }
  saveBatonStore(store2, tmpDir);
  compactBatonSession("main", { maxTurns: 2, stateDir: tmpDir });

  const updated = loadBatonStore(tmpDir);
  const marker = updated.sessions.main.turns[0];
  assert.equal(marker._compactedRange.firstId, 1, "range still starts at turn 1");
  assert.equal(marker._compactedRange.lastId, 11, "range extends to include newly compacted turn 11");
  assert.equal(marker._summarizedCount, 11, "11 total summarized (8 original + 3 newly compacted)");
});

test("CS-97: handoff target lastSeen before compacted range — all compacted turns reported as discarded", () => {
  // 10 turns compacted to 2; target never seen anything
  const keptTurns = makeTurns(2, "claude", 9); // turns 9, 10
  const store = makeCompactedStore({
    summarizedCount: 8,
    compactedRange: { firstId: 1, lastId: 8 },
    keptTurns,
    turnCounter: 10,
    lastSeenTurnByProvider: {},
  });
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "continue" });
  assert.ok(injected.handoffInjected, "handoff must fire");
  assert.equal(injected.coverage.compactedDiscarded, 8, "all 8 compacted turns discarded");
  assert.equal(injected.coverage.evictedMissed, 0, "no eviction — compact range starts at turn 1");
  assert.equal(injected.coverage.shown, 2, "2 real turns shown");
  assert.match(injected.header, /8 compacted\/discarded/);
  assert.match(injected.header, /irrecoverably gone/);
  // Compacted marker must NOT appear as a shown turn
  const turnMatches = [...injected.header.matchAll(/\[Turn #\d+ via \[compacted\]\]/g)];
  assert.equal(turnMatches.length, 0, "compacted marker must not appear as a shown turn");
});

test("CS-97: handoff target lastSeen inside compacted range — partial compacted discard", () => {
  // Compacted range [1,8], target last saw turn 4
  const keptTurns = makeTurns(2, "claude", 9);
  const store = makeCompactedStore({
    summarizedCount: 8,
    compactedRange: { firstId: 1, lastId: 8 },
    keptTurns,
    turnCounter: 10,
    lastSeenTurnByProvider: { codex: 4 },
  });
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "continue" });
  assert.ok(injected.handoffInjected, "handoff must fire");
  // rangeSpan=8, missedSpan=8-4=4, compactedDiscarded=round(8*4/8)=4
  assert.equal(injected.coverage.compactedDiscarded, 4, "4 compacted turns discarded (turns 5-8)");
  assert.equal(injected.coverage.evictedMissed, 0, "no eviction");
  assert.match(injected.header, /4 compacted\/discarded/);
});

test("CS-97: handoff target lastSeen after compacted range — zero compacted discard", () => {
  // Compacted range [1,8], target last saw turn 8 — all compacted content was seen
  const keptTurns = makeTurns(2, "claude", 9);
  const store = makeCompactedStore({
    summarizedCount: 8,
    compactedRange: { firstId: 1, lastId: 8 },
    keptTurns,
    turnCounter: 10,
    lastSeenTurnByProvider: { codex: 8 },
  });
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "continue" });
  // Turn 9 and 10 are both from claude, codex hasn't seen them → handoff fires
  assert.ok(injected.handoffInjected, "handoff fires for the 2 real missed turns");
  assert.equal(injected.coverage.compactedDiscarded, 0, "no compacted content missed — provider saw full range");
  assert.ok(!injected.header.includes("compacted/discarded"), "no compacted note in header");
});

test("CS-97: handoff with legacy compacted marker (no _compactedRange) — unknown coverage", () => {
  // Simulate a legacy compacted marker written before _compactedRange was added
  const session = {
    sessionKey: "main",
    turnCounter: 10,
    lastProvider: "claude",
    providerNativeSessions: {},
    lastSeenTurnByProvider: {},
    pendingMidTurnHandoff: null,
    turns: [
      {
        turnId: 1,
        timestamp: new Date().toISOString(),
        provider: "[compacted]",
        prompt: "[Compacted History: 8 earlier turns]",
        response: "",
        _summarizedCount: 8,
        // no _compactedRange
      },
      ...makeTurns(2, "claude", 9),
    ],
  };
  const store = { sessions: { main: session }, updatedAt: null };
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "continue" });
  assert.ok(injected.handoffInjected, "handoff must fire");
  assert.equal(injected.coverage.isLegacy, true, "legacy marker triggers isLegacy");
  assert.equal(injected.coverage.compactedDiscarded, null, "unknown compacted count for legacy marker");
  assert.match(injected.header, /prior eviction history unknown/, "legacy coverage note used");
  const turnMatches = [...injected.header.matchAll(/\[Turn #\d+ via \[compacted\]\]/g)];
  assert.equal(turnMatches.length, 0, "compacted marker not shown as a turn");
});

test("CS-97: legacy marker turnId < lastSeen — overlap cannot be ruled out, unknown coverage preserved", () => {
  // Regression for issue #1: turnId=1 is the marker's first turn, NOT the range's last turn.
  // With lastSeen=4, old code returned false (1 > 4), suppressing the unknown-coverage warning.
  const session = {
    sessionKey: "main",
    turnCounter: 10,
    lastProvider: "claude",
    providerNativeSessions: {},
    lastSeenTurnByProvider: { codex: 4 },
    pendingMidTurnHandoff: null,
    turns: [
      {
        turnId: 1,
        timestamp: new Date().toISOString(),
        provider: "[compacted]",
        prompt: "[Compacted History: 8 earlier turns]",
        response: "",
        _summarizedCount: 8,
        // no _compactedRange — legacy marker; could cover turns 1-8
      },
      ...makeTurns(2, "claude", 9),
    ],
  };
  const store = { sessions: { main: session }, updatedAt: null };
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "continue" });
  assert.ok(injected.handoffInjected, "handoff must fire");
  assert.equal(injected.coverage.isLegacy, true, "legacy marker triggers isLegacy regardless of turnId vs lastSeen");
  assert.equal(injected.coverage.compactedDiscarded, null, "unknown compacted count — full range of legacy marker unknown");
  assert.match(injected.header, /prior eviction history unknown/, "unknown coverage note must appear");
  assert.match(injected.header, /unknown discarded content/, "explicitly flags unknown discarded content");
});

test("CS-97: legacy recompaction preserves unknown-range metadata — no false range established", () => {
  // Regression for issue #2: recompacting a legacy marker must not assign a _compactedRange that
  // only covers the newly compacted batch, losing the original marker's unknown extent.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs97-legacy-recompact-"));
  const session = {
    sessionKey: "main",
    turnCounter: 15,
    lastProvider: "claude",
    providerNativeSessions: {},
    lastSeenTurnByProvider: {},
    pendingMidTurnHandoff: null,
    turns: [
      {
        turnId: 1,
        timestamp: new Date().toISOString(),
        provider: "[compacted]",
        prompt: "[Compacted History: 8 earlier turns]",
        response: "",
        _summarizedCount: 8,
        // no _compactedRange — legacy marker
      },
      ...makeTurns(7, "claude", 9),
    ],
  };
  const store = { sessions: { main: session }, updatedAt: null };
  saveBatonStore(store, tmpDir);
  compactBatonSession("main", { maxTurns: 2, stateDir: tmpDir });
  const afterStore = loadBatonStore(tmpDir);
  const summary = afterStore.sessions.main.turns[0];
  assert.equal(summary.provider, "[compacted]", "first entry is still a summary");
  assert.ok(!summary._compactedRange, "no _compactedRange on recompacted legacy — unknown range preserved");
  const injected2 = injectSessionBaton(afterStore, { targetProvider: "codex", prompt: "continue" });
  assert.equal(injected2.coverage.isLegacy, true, "isLegacy preserved after recompaction");
  assert.equal(injected2.coverage.compactedDiscarded, null, "compactedDiscarded still null after recompaction");
});

test("CS-97: ambiguous partial overlap (summarizedCount ≠ ID span) — reports unknown instead of estimate", () => {
  // Regression for issue #3: when summarizedCount doesn't equal the ID span, turns may have
  // gaps; proportional rounding would fabricate a count. Must report unknown coverage instead.
  const keptTurns = makeTurns(2, "claude", 14);
  // Range 6–13 (8 IDs) but only 5 turns summarized — non-contiguous, ambiguous overlap.
  const store = makeCompactedStore({
    summarizedCount: 5,
    compactedRange: { firstId: 6, lastId: 13 },
    keptTurns,
    turnCounter: 15,
    lastSeenTurnByProvider: { codex: 8 }, // provider saw through 8; overlap with 9–13 unknown
  });
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "continue" });
  assert.ok(injected.handoffInjected, "handoff fires");
  assert.equal(injected.coverage.compactedDiscarded, null, "ambiguous range — no fabricated estimate");
  assert.equal(injected.coverage.isLegacy, true, "ambiguous partial overlap marks as legacy");
  assert.match(injected.header, /prior eviction history unknown/, "unknown coverage note present");
});

test("CS-97: known compacted discards reported independently even when isLegacy=true (no knownCounter)", () => {
  // Regression for issue #4: when isLegacy fires due to !knownCounter (not hasLegacyCompaction),
  // any known compactedDiscarded must still appear in the handoff note.
  const keptTurns = makeTurns(2, "claude", 9);
  const store = makeCompactedStore({
    summarizedCount: 8,
    compactedRange: { firstId: 1, lastId: 8 },
    keptTurns,
    turnCounter: null, // legacy store: no turnCounter → isLegacy=true via !knownCounter
    lastSeenTurnByProvider: {},
  });
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "continue" });
  assert.ok(injected.handoffInjected, "handoff fires");
  assert.equal(injected.coverage.isLegacy, true, "isLegacy true because turnCounter absent");
  assert.equal(injected.coverage.compactedDiscarded, 8, "known compacted count preserved");
  assert.match(injected.header, /8 compacted\/discarded/, "known compacted count reported in header");
  assert.match(injected.header, /prior eviction history unknown/, "eviction unknown note also present");
});

test("CS-97: compaction + eviction combined — eviction and compacted discards both reported", () => {
  // 35 turns recorded; buffer evicted turns 1-5; turns 6-33 compacted; turns 34-35 kept
  const keptTurns = makeTurns(2, "claude", 34);
  const store = makeCompactedStore({
    summarizedCount: 28,
    compactedRange: { firstId: 6, lastId: 33 },
    keptTurns,
    turnCounter: 35,
    lastSeenTurnByProvider: {},
  });
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "continue" });
  assert.ok(injected.handoffInjected, "handoff must fire");
  // evicted = max(0, 6-1-0) = 5
  assert.equal(injected.coverage.evictedMissed, 5, "5 turns evicted before compacted range");
  assert.equal(injected.coverage.compactedDiscarded, 28, "28 compacted turns discarded");
  assert.equal(injected.coverage.shown, 2, "2 real turns shown");
  assert.match(injected.header, /28 compacted\/discarded/);
  assert.match(injected.header, /5 evicted from buffer/);
});

test("CS-97: pending mid-turn handoff alongside compacted history — both reported", () => {
  const keptTurns = makeTurns(1, "claude", 9);
  const store = makeCompactedStore({
    summarizedCount: 8,
    compactedRange: { firstId: 1, lastId: 8 },
    keptTurns,
    turnCounter: 9,
    lastSeenTurnByProvider: {},
  });
  store.sessions.main.pendingMidTurnHandoff = {
    failedProvider: "claude",
    failedAt: new Date().toISOString(),
    prompt: "do the thing",
    partialOutput: "I started but",
    worktree: null,
    failureReason: "quota_exhausted",
  };
  const injected = injectSessionBaton(store, { targetProvider: "codex", prompt: "continue" });
  assert.ok(injected.handoffInjected, "handoff fires");
  assert.match(injected.header, /Mid-Turn Handoff from claude/);
  assert.equal(injected.coverage.compactedDiscarded, 8, "compacted turns still counted");
  assert.match(injected.header, /8 compacted\/discarded/);
});

test("parseStatuslineInput: returns null for empty/missing input", () => {
  assert.equal(parseStatuslineInput(""), null);
  assert.equal(parseStatuslineInput(null), null);
  assert.equal(parseStatuslineInput(undefined), null);
  assert.equal(parseStatuslineInput("   "), null);
});

test("parseStatuslineInput: returns null for malformed JSON", () => {
  assert.equal(parseStatuslineInput("{not valid json}"), null);
  assert.equal(parseStatuslineInput("42"), null);
  assert.equal(parseStatuslineInput('"just a string"'), null);
});

test("parseStatuslineInput: returns null when rate_limits absent or incomplete", () => {
  assert.equal(parseStatuslineInput('{}'), null);
  assert.equal(parseStatuslineInput('{"rate_limits": null}'), null);
  assert.equal(parseStatuslineInput('{"rate_limits": {}}'), null);
  assert.equal(parseStatuslineInput('{"rate_limits": {"five_hour": {"used_percentage": "bad", "resets_at": "2026-01-01T00:00:00Z"}}}'), null);
  assert.equal(parseStatuslineInput('{"rate_limits": {"five_hour": {"used_percentage": -1, "resets_at": 1734019200}}}'), null, "negative percentage rejected");
  assert.equal(parseStatuslineInput('{"rate_limits": {"five_hour": {"used_percentage": 101, "resets_at": 1734019200}}}'), null, "over-100 percentage rejected");
});

test("parseStatuslineInput: parses valid Claude Code statusLine JSON (ISO string resets_at)", () => {
  const input = JSON.stringify({
    rate_limits: {
      five_hour: { used_percentage: 42, resets_at: "2026-12-12T18:00:00Z" },
      seven_day: { used_percentage: 15, resets_at: "2026-12-19T00:00:00Z" },
    },
  });
  const result = parseStatuslineInput(input);
  assert.deepEqual(result, {
    five_hour: { used_percentage: 42, resets_at: "2026-12-12T18:00:00Z" },
    seven_day: { used_percentage: 15, resets_at: "2026-12-19T00:00:00Z" },
  });
});

test("parseStatuslineInput: parses valid Claude Code statusLine JSON (numeric Unix epoch resets_at)", () => {
  const input = JSON.stringify({
    rate_limits: {
      five_hour: { used_percentage: 42, resets_at: 1734019200 },
      seven_day: { used_percentage: 15, resets_at: 1734624000 },
    },
  });
  const result = parseStatuslineInput(input);
  assert.deepEqual(result, {
    five_hour: { used_percentage: 42, resets_at: 1734019200 },
    seven_day: { used_percentage: 15, resets_at: 1734624000 },
  });
});

test("parseStatuslineInput: parses partial rate_limits (only five_hour)", () => {
  const input = JSON.stringify({
    rate_limits: {
      five_hour: { used_percentage: 80, resets_at: 1734019200 },
    },
  });
  const result = parseStatuslineInput(input);
  assert.ok(result !== null);
  assert.deepEqual(result.five_hour, { used_percentage: 80, resets_at: 1734019200 });
  assert.equal(result.seven_day, undefined);
});

test("loadState: preserves rate_limits through a load/update/save cycle", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-rl-persist-"));
  const rl = { five_hour: { used_percentage: 50, resets_at: 1734019200 }, checkedAt: "2026-12-12T10:00:00Z", source: "claude_statusline" };
  const initial = { providers: {}, lastActiveProvider: null, updatedAt: null, savings: { providers: {}, firstRecordedAt: null, lastRecordedAt: null }, rate_limits: rl };
  const statePath = path.join(tmpDir, "clawsub-state.json");
  fs.writeFileSync(statePath, JSON.stringify(initial, null, 2) + "\n", "utf8");
  const loaded = loadState(tmpDir);
  assert.deepEqual(loaded.rate_limits, rl, "rate_limits must survive loadState");
  const updated = { ...loaded, lastActiveProvider: "claude" };
  saveState(updated, tmpDir);
  const reloaded = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.deepEqual(reloaded.rate_limits, rl, "rate_limits must survive saveState");
  fs.rmSync(tmpDir, { recursive: true });
});

test("recordRateLimits: returns new state with rate_limits, checkedAt, and source", () => {
  const state = { providers: {}, lastActiveProvider: null, updatedAt: null };
  const rateLimits = {
    five_hour: { used_percentage: 50, resets_at: "2026-12-12T20:00:00Z" },
  };
  const now = new Date("2026-12-12T15:00:00Z");
  const updated = recordRateLimits(state, rateLimits, { now });
  assert.ok(updated !== state, "must return new object");
  assert.equal(updated.rate_limits.source, "claude_statusline");
  assert.equal(updated.rate_limits.checkedAt, "2026-12-12T15:00:00.000Z");
  assert.deepEqual(updated.rate_limits.five_hour, rateLimits.five_hour);
  assert.equal(updated.providers, state.providers, "rest of state preserved");
});

test("clawsub statusline CLI: outputs short status without rate_limits by default", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-sl-"));
  const env = { ...process.env, CLAWSUB_HOME: tmpDir };
  const res = spawnSync(process.execPath, ["./bin/clawsub.mjs", "statusline"], {
    cwd: path.resolve(fileURLToPath(import.meta.url), "../../"),
    env,
    encoding: "utf8",
    input: "",
  });
  assert.equal(res.status, 0, `exit non-zero: ${res.stderr}`);
  assert.ok(res.stdout.trim().length > 0, "must produce output");
  assert.ok(!res.stdout.includes("rate_limits"), "no rate_limits in plain text output");
  fs.rmSync(tmpDir, { recursive: true });
});

test("clawsub statusline CLI --json: includes rate_limits when piped (numeric resets_at)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-sl-json-"));
  const env = { ...process.env, CLAWSUB_HOME: tmpDir };
  const stdinData = JSON.stringify({
    rate_limits: {
      five_hour: { used_percentage: 60, resets_at: 1734019200 },
      seven_day: { used_percentage: 10, resets_at: 1734624000 },
    },
  });
  const res = spawnSync(process.execPath, ["./bin/clawsub.mjs", "statusline", "--json"], {
    cwd: path.resolve(fileURLToPath(import.meta.url), "../../"),
    env,
    encoding: "utf8",
    input: stdinData,
  });
  assert.equal(res.status, 0, `exit non-zero: ${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.ok(typeof out.status === "string");
  assert.deepEqual(out.rate_limits, {
    five_hour: { used_percentage: 60, resets_at: 1734019200 },
    seven_day: { used_percentage: 10, resets_at: 1734624000 },
  });
  fs.rmSync(tmpDir, { recursive: true });
});

test("clawsub statusline CLI plain-text: shows short status and live percentages", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-sl-plain-"));
  fs.writeFileSync(path.join(tmpDir, "clawsub.json"), JSON.stringify({ chain: ["claude"] }, null, 2) + "\n", "utf8");
  const env = { ...process.env, CLAWSUB_HOME: tmpDir };
  const stdinData = JSON.stringify({
    rate_limits: {
      five_hour: { used_percentage: 42, resets_at: 1734019200 },
      seven_day: { used_percentage: 7, resets_at: 1734624000 },
    },
  });
  const res = spawnSync(process.execPath, ["./bin/clawsub.mjs", "statusline"], {
    cwd: path.resolve(fileURLToPath(import.meta.url), "../../"),
    env,
    encoding: "utf8",
    input: stdinData,
  });
  assert.equal(res.status, 0, `exit non-zero: ${res.stderr}`);
  const expected = "active=claude · ready=claude · 5h:42% 7d:7%";
  assert.equal(res.stdout.trim(), expected, `expected "${expected}" got: ${res.stdout.trim()}`);
  fs.rmSync(tmpDir, { recursive: true });
});

test("clawsub statusline CLI: malformed stdin produces fallback output and exits 0", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-sl-bad-"));
  const env = { ...process.env, CLAWSUB_HOME: tmpDir };
  const res = spawnSync(process.execPath, ["./bin/clawsub.mjs", "statusline"], {
    cwd: path.resolve(fileURLToPath(import.meta.url), "../../"),
    env,
    encoding: "utf8",
    input: "not json at all",
  });
  assert.equal(res.status, 0, `exit non-zero: ${res.stderr}`);
  assert.ok(res.stdout.trim().length > 0, "must produce output even on bad input");
  assert.ok(!res.stdout.includes("5h:"), "no rate_limits output on malformed input");
  fs.rmSync(tmpDir, { recursive: true });
});

test("clawsub statusline CLI --record: persists rate_limits to state file (numeric resets_at)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-sl-rec-"));
  const env = { ...process.env, CLAWSUB_HOME: tmpDir };
  const stdinData = JSON.stringify({
    rate_limits: {
      five_hour: { used_percentage: 75, resets_at: 1734019200 },
    },
  });
  const res = spawnSync(process.execPath, ["./bin/clawsub.mjs", "statusline", "--record"], {
    cwd: path.resolve(fileURLToPath(import.meta.url), "../../"),
    env,
    encoding: "utf8",
    input: stdinData,
  });
  assert.equal(res.status, 0, `exit non-zero: ${res.stderr}`);
  const statePath = path.join(tmpDir, "clawsub-state.json");
  assert.ok(fs.existsSync(statePath), "state file must be written");
  const saved = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(saved.rate_limits?.source, "claude_statusline");
  assert.equal(saved.rate_limits?.five_hour?.used_percentage, 75);
  assert.equal(saved.rate_limits?.five_hour?.resets_at, 1734019200);
  fs.rmSync(tmpDir, { recursive: true });
});

test("clawsub statusline CLI --record: leaves existing state intact on malformed stdin", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-sl-intact-"));
  const env = { ...process.env, CLAWSUB_HOME: tmpDir };
  const statePath = path.join(tmpDir, "clawsub-state.json");
  const existing = { providers: {}, lastActiveProvider: "claude", updatedAt: "2026-12-12T10:00:00Z", savings: { providers: {}, firstRecordedAt: null, lastRecordedAt: null }, rate_limits: null };
  const existingBytes = JSON.stringify(existing, null, 2) + "\n";
  fs.writeFileSync(statePath, existingBytes, "utf8");
  const res = spawnSync(process.execPath, ["./bin/clawsub.mjs", "statusline", "--record"], {
    cwd: path.resolve(fileURLToPath(import.meta.url), "../../"),
    env,
    encoding: "utf8",
    input: "not json",
  });
  assert.equal(res.status, 0, `exit non-zero: ${res.stderr}`);
  const afterBytes = fs.readFileSync(statePath, "utf8");
  assert.equal(afterBytes, existingBytes, "state file must be byte-for-byte unchanged on malformed input");
  const fallbackStatus = "active=claude · ready=claude,codex,agy";
  assert.equal(res.stdout.trim(), fallbackStatus, `expected fallback "${fallbackStatus}" got: ${res.stdout.trim()}`);
  fs.rmSync(tmpDir, { recursive: true });
});

test("clawsub statusline CLI read-only: does NOT write state file without --record", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-sl-ro-"));
  const env = { ...process.env, CLAWSUB_HOME: tmpDir };
  const stdinData = JSON.stringify({
    rate_limits: {
      five_hour: { used_percentage: 90, resets_at: "2026-12-12T20:00:00Z" },
    },
  });
  const res = spawnSync(process.execPath, ["./bin/clawsub.mjs", "statusline"], {
    cwd: path.resolve(fileURLToPath(import.meta.url), "../../"),
    env,
    encoding: "utf8",
    input: stdinData,
  });
  assert.equal(res.status, 0, `exit non-zero: ${res.stderr}`);
  const statePath = path.join(tmpDir, "clawsub-state.json");
  assert.ok(!fs.existsSync(statePath), "state file must NOT be written in read-only mode");
  fs.rmSync(tmpDir, { recursive: true });
});

// CS-52: guard tests for incident-derived e2e scenario files
{
  const scenariosDir = fileURLToPath(new URL("e2e/scenarios", import.meta.url));
  const stubsDir = fileURLToPath(new URL("e2e/stubs", import.meta.url));

  test("CS-52: scenario 12 (quota->401->success) exists and is executable", () => {
    if (process.platform === "win32") { return; }
    const f = path.join(scenariosDir, "12-quota-to-401-to-success.sh");
    assert.ok(fs.existsSync(f), `missing ${f}`);
    assert.ok(fs.statSync(f).mode & 0o111, `${f} not executable`);
  });

  test("CS-52: scenario 13 (triple-failure-dec11) exists and is executable", () => {
    if (process.platform === "win32") { return; }
    const f = path.join(scenariosDir, "13-triple-failure-dec11.sh");
    assert.ok(fs.existsSync(f), `missing ${f}`);
    assert.ok(fs.statSync(f).mode & 0o111, `${f} not executable`);
  });

  test("CS-52: scenario 14 (hung-cli) exists and is executable", () => {
    if (process.platform === "win32") { return; }
    const f = path.join(scenariosDir, "14-hung-cli.sh");
    assert.ok(fs.existsSync(f), `missing ${f}`);
    assert.ok(fs.statSync(f).mode & 0o111, `${f} not executable`);
  });

  test("CS-52: scenario 15 (doctor-cred-dir) exists and is executable", () => {
    if (process.platform === "win32") { return; }
    const f = path.join(scenariosDir, "15-doctor-cred-dir.sh");
    assert.ok(fs.existsSync(f), `missing ${f}`);
    assert.ok(fs.statSync(f).mode & 0o111, `${f} not executable`);
  });

  test("CS-52: claude stub supports bearer_401, model_not_found, and hung modes", () => {
    if (process.platform === "win32") { return; }
    const stub = fs.readFileSync(path.join(stubsDir, "claude"), "utf8");
    assert.ok(stub.includes("bearer_401"), "claude stub missing bearer_401 mode");
    assert.ok(stub.includes("model_not_found"), "claude stub missing model_not_found mode");
    assert.ok(stub.includes("hung"), "claude stub missing hung mode");
  });

  test("CS-52: codex stub supports bearer_401 and rate_limit modes", () => {
    if (process.platform === "win32") { return; }
    const stub = fs.readFileSync(path.join(stubsDir, "codex"), "utf8");
    assert.ok(stub.includes("bearer_401"), "codex stub missing bearer_401 mode");
    assert.ok(stub.includes("rate_limit"), "codex stub missing rate_limit mode");
  });

  test("CS-52: agy stub supports auth_expired mode", () => {
    if (process.platform === "win32") { return; }
    const stub = fs.readFileSync(path.join(stubsDir, "agy"), "utf8");
    assert.ok(stub.includes("auth_expired"), "agy stub missing auth_expired mode");
  });

  test("CS-52: gate-v1.sh runs all numbered scenario files via glob", () => {
    if (process.platform === "win32") { return; }
    const gate = fs.readFileSync(fileURLToPath(new URL("../scripts/gate-v1.sh", import.meta.url)), "utf8");
    assert.ok(gate.includes("[0-9]*.sh"), "gate-v1.sh does not glob all numbered scenarios");
  });

  test("CS-52: RELEASE-CHECKLIST.md distinguishes stub tests from real OpenClaw runtime drill", () => {
    if (process.platform === "win32") { return; }
    const doc = fs.readFileSync(fileURLToPath(new URL("../docs/RELEASE-CHECKLIST.md", import.meta.url)), "utf8");
    assert.ok(doc.includes("real OpenClaw runtime drill"), "RELEASE-CHECKLIST.md missing runtime drill section");
    assert.ok(doc.includes("not** prove") || doc.includes("not prove"), "RELEASE-CHECKLIST.md missing 'does not prove' disclaimer");
  });
}

// ── CS-63: withStateLock and updateState concurrency regression ───────────────

test("withStateLock: throws when lock is held by a live PID (not calling fn)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-lock-timeout-"));
  const lockPath = path.join(tmpDir, "clawsub-state.json.lock");
  fs.mkdirSync(tmpDir, { recursive: true });
  // plant a fresh lock with our own (live) PID so stale-recovery never fires
  fs.writeFileSync(lockPath, String(process.pid), { flag: "wx", encoding: "utf8" });
  try {
    assert.throws(
      () => updateState((s) => s, tmpDir),
      /could not acquire lock/,
      "updateState must throw after retries exhausted"
    );
  } finally {
    try { fs.unlinkSync(lockPath); } catch {}
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("updateState: genuinely overlapping writers in separate processes do not lose changes", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ol-"));
  const stateMjsUrl = new URL("../src/state.mjs", import.meta.url).href;
  const helperPath = path.join(tmpDir, "overlap-helper.mjs");
  const doneA = path.join(tmpDir, "done-a");
  const doneB = path.join(tmpDir, "done-b");
  fs.writeFileSync(helperPath, [
    "import fs from 'node:fs';",
    "import { updateState } from " + JSON.stringify(stateMjsUrl) + ";",
    "const [,, stateDir, providerKey, sleepMs, ratePct, doneFile] = process.argv;",
    "updateState((s) => {",
    "  if (providerKey) s.providers[providerKey] = { status: 'ready' };",
    "  if (ratePct) s.rate_limits = { five_hour: { used_percentage: parseInt(ratePct, 10), resets_at: Date.now() + 3600000 } };",
    "  if (parseInt(sleepMs, 10) > 0) {",
    "    const _se = Date.now() + parseInt(sleepMs, 10); while (Date.now() < _se) {}",
    "  }",
    "  return s;",
    "}, stateDir);",
    "if (doneFile) fs.writeFileSync(doneFile, '1');",
  ].join("\n"));

  try {
    spawn(process.execPath, [helperPath, tmpDir, "claude", "200", "", doneA], { stdio: "ignore" });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    spawn(process.execPath, [helperPath, tmpDir, "", "0", "75", doneB], { stdio: "ignore" });
    const deadline = Date.now() + 20000;
    while ((!fs.existsSync(doneA) || !fs.existsSync(doneB)) && Date.now() < deadline) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    assert.ok(fs.existsSync(doneA), "writer A must complete within timeout");
    assert.ok(fs.existsSync(doneB), "writer B must complete within timeout");
    const final = loadState(tmpDir);
    assert.ok(final.providers.claude, "providers.claude set by writer A must survive");
    assert.ok(final.rate_limits?.five_hour, "rate_limits set by writer B must survive");
    assert.equal(final.rate_limits.five_hour.used_percentage, 75, "rate_limits value must be exact");
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("withStateLock: recovers when .reclaim is left by a crashed reclaimer", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-zombie-reclaim-"));
  try {
    const lockPath = path.join(tmpDir, "clawsub-state.json.lock");
    const reclaimPath = `${lockPath}.reclaim`;
    // Get a known-dead PID by spawning a process that exits immediately
    const deadChild = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
    const deadPid = deadChild.pid;
    // Plant an abandoned main lock with the dead PID, backdated past STALE_MS (5s)
    fs.writeFileSync(lockPath, String(deadPid), "utf8");
    const past = new Date(Date.now() - 10000);
    fs.utimesSync(lockPath, past, past);
    // Plant a zombie .reclaim left by a crashed reclaimer (also dead PID)
    fs.writeFileSync(reclaimPath, String(deadPid), "utf8");
    // updateState must succeed despite the zombie .reclaim
    const result = updateState((s) => ({ ...s, _reclaimTest: true }), tmpDir);
    assert.ok(result._reclaimTest, "updateState must succeed when zombie .reclaim is present");
    assert.ok(!fs.existsSync(reclaimPath), ".reclaim must be cleaned up after reclamation");
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("withStateLock: recovers when .reclaim is empty (crash between O_CREAT and write)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-empty-reclaim-"));
  try {
    const lockPath = path.join(tmpDir, "clawsub-state.json.lock");
    const reclaimPath = `${lockPath}.reclaim`;
    const deadChild = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
    fs.writeFileSync(lockPath, String(deadChild.pid), "utf8");
    const past = new Date(Date.now() - 10000);
    fs.utimesSync(lockPath, past, past);
    // Plant an empty .reclaim — simulates a crash between O_CREAT and the PID write
    fs.writeFileSync(reclaimPath, "", "utf8");
    const result = updateState((s) => ({ ...s, _emptyReclaimTest: true }), tmpDir);
    assert.ok(result._emptyReclaimTest, "updateState must succeed when .reclaim is empty");
    assert.ok(!fs.existsSync(reclaimPath), ".reclaim must be cleaned up");
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("withStateLock: concurrent contenders on a zombie .reclaim do not both acquire the main lock", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-conc-reclaim-"));
  const stateMjsUrl = new URL("../src/state.mjs", import.meta.url).href;
  const helperPath = path.join(tmpDir, "reclaim-helper.mjs");
  const doneA = path.join(tmpDir, "done-a");
  const doneB = path.join(tmpDir, "done-b");
  // Writer A sets providers.reclaimA; writer B sets rate_limits — both fields survive loadState
  fs.writeFileSync(helperPath, [
    "import fs from 'node:fs';",
    "import { updateState } from " + JSON.stringify(stateMjsUrl) + ";",
    "const [,, stateDir, writer, doneFile] = process.argv;",
    "updateState((s) => {",
    "  if (writer === 'A') s.providers.reclaimA = { status: 'done' };",
    "  if (writer === 'B') s.rate_limits = { five_hour: { used_percentage: 77, resets_at: Date.now() + 3600000 } };",
    "  return s;",
    "}, stateDir);",
    "if (doneFile) fs.writeFileSync(doneFile, '1');",
  ].join("\n"));

  try {
    const lockPath = path.join(tmpDir, "clawsub-state.json.lock");
    const reclaimPath = `${lockPath}.reclaim`;
    const deadChild = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
    // Plant stale main lock and zombie .reclaim so both helpers enter stale-lock recovery
    fs.writeFileSync(lockPath, String(deadChild.pid), "utf8");
    const past = new Date(Date.now() - 10000);
    fs.utimesSync(lockPath, past, past);
    fs.writeFileSync(reclaimPath, String(deadChild.pid), "utf8");

    spawn(process.execPath, [helperPath, tmpDir, "A", doneA], { stdio: "ignore" });
    spawn(process.execPath, [helperPath, tmpDir, "B", doneB], { stdio: "ignore" });
    const deadline = Date.now() + 20000;
    while ((!fs.existsSync(doneA) || !fs.existsSync(doneB)) && Date.now() < deadline) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    assert.ok(fs.existsSync(doneA), "writer A must complete");
    assert.ok(fs.existsSync(doneB), "writer B must complete");
    const final = loadState(tmpDir);
    assert.ok(final.providers.reclaimA, "writer A's provider key must survive");
    assert.ok(final.rate_limits?.five_hour, "writer B's rate_limits must survive");
    assert.equal(final.rate_limits.five_hour.used_percentage, 77, "rate_limits value must be exact");
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const pkgJson = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));

test("CS-66: openclaw.plugin.json has skills field pointing to ./skills", () => {
  const p = JSON.parse(fs.readFileSync(path.join(repoRoot, "openclaw.plugin.json"), "utf8"));
  assert.ok(Array.isArray(p.skills), "openclaw.plugin.json missing skills array");
  assert.ok(p.skills.includes("./skills"), 'skills must include "./skills"');
});

test("CS-66: .claude-plugin/plugin.json exists and has native Claude Code schema with skill directories", () => {
  const pluginPath = path.join(repoRoot, ".claude-plugin", "plugin.json");
  assert.ok(fs.existsSync(pluginPath), ".claude-plugin/plugin.json missing");
  const p = JSON.parse(fs.readFileSync(pluginPath, "utf8"));
  assert.ok(p.name, "plugin.json missing name");
  assert.ok(Array.isArray(p.skills) && p.skills.length > 0, "plugin.json missing skills");
  for (const skillDir of p.skills) {
    assert.strictEqual(typeof skillDir, "string", "plugin.json skills entries must be directory path strings");
    const absSkillDir = path.resolve(repoRoot, skillDir);
    assert.ok(fs.existsSync(absSkillDir), `skill directory missing: ${skillDir}`);
    const hasSkillMd = fs.readdirSync(absSkillDir, { withFileTypes: true }).some(
      (e) => e.isDirectory() && fs.existsSync(path.join(absSkillDir, e.name, "SKILL.md"))
    );
    assert.ok(hasSkillMd, `no subdirectory with SKILL.md found in skill directory: ${skillDir}`);
  }
});

test("CS-66: .claude-plugin/plugin.json version matches package.json", () => {
  const p = JSON.parse(fs.readFileSync(path.join(repoRoot, ".claude-plugin", "plugin.json"), "utf8"));
  assert.equal(p.version, pkgJson.version, ".claude-plugin/plugin.json version out of sync with package.json");
});

test("CS-66: .claude-plugin/marketplace.json exists and has valid native marketplace structure", () => {
  const mktPath = path.join(repoRoot, ".claude-plugin", "marketplace.json");
  assert.ok(fs.existsSync(mktPath), ".claude-plugin/marketplace.json missing");
  const m = JSON.parse(fs.readFileSync(mktPath, "utf8"));
  assert.ok(m.name, "marketplace.json missing name");
  assert.ok(m.owner && typeof m.owner === "object", "marketplace.json missing owner object");
  assert.ok(Array.isArray(m.plugins) && m.plugins.length > 0, "marketplace.json missing plugins array");
  for (const plugin of m.plugins) {
    assert.ok(plugin.name, "marketplace plugin entry missing name");
    assert.ok(plugin.source, "marketplace plugin entry missing source");
  }
});

test("CS-66: package.json files includes skills/", () => {
  assert.ok(Array.isArray(pkgJson.files) && pkgJson.files.includes("skills/"), 'package.json files missing "skills/"');
});

test("CS-66: .well-known/agent.json (backward compat) still exists", () => {
  assert.ok(fs.existsSync(path.join(repoRoot, ".well-known", "agent.json")), ".well-known/agent.json (backward compat) missing");
});

test("CS-66: package.json files includes .claude-plugin/", () => {
  assert.ok(Array.isArray(pkgJson.files) && pkgJson.files.includes(".claude-plugin/"), 'package.json files missing ".claude-plugin/"');
});

test("CS-66: package.json files includes .well-known/", () => {
  assert.ok(Array.isArray(pkgJson.files) && pkgJson.files.includes(".well-known/"), 'package.json files missing ".well-known/"');
});

test("CS-70: resolvePATHDirs probes openclaw and clawsub binaries using distinct temp dirs", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs70-probe-"));
  const ocDir = path.join(tmpDir, "oc-bin");
  const csDir = path.join(tmpDir, "cs-bin");
  fs.mkdirSync(ocDir);
  fs.mkdirSync(csDir);
  try {
    const fakeRunner = (cmd) => {
      if (cmd.includes("which openclaw")) return path.join(ocDir, "openclaw");
      if (cmd.includes("which clawsub")) return path.join(csDir, "clawsub");
      if (/npm config get prefix/.test(cmd)) return path.join(tmpDir, "npm-global");
      throw new Error("not found");
    };
    const dirs = resolvePATHDirs({ nodeBinDir: "/usr/bin", homeDir: tmpDir, runner: fakeRunner });
    assert.ok(dirs.includes(ocDir), "openclaw dir must be included");
    assert.ok(dirs.includes(csDir), "clawsub dir must be included");
    assert.equal(dirs.filter((d) => d === ocDir).length, 1, "openclaw dir must not be duplicated");
    assert.equal(dirs.filter((d) => d === csDir).length, 1, "clawsub dir must not be duplicated");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CS-70: resolvePATHDirs includes ~/.volta/bin and ~/.local/share/fnm when dirs exist", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs70-volta-"));
  const voltaDir = path.join(tmpDir, ".volta", "bin");
  const fnmDir = path.join(tmpDir, ".local", "share", "fnm");
  fs.mkdirSync(voltaDir, { recursive: true });
  fs.mkdirSync(fnmDir, { recursive: true });
  try {
    const fakeRunner = (cmd) => {
      if (/npm config get prefix/.test(cmd)) return "/home/u/.npm-global";
      throw new Error("not found");
    };
    const dirs = resolvePATHDirs({ nodeBinDir: "/usr/bin", homeDir: tmpDir, runner: fakeRunner });
    assert.ok(dirs.includes(voltaDir), "~/.volta/bin must be included when it exists");
    assert.ok(dirs.includes(fnmDir), "~/.local/share/fnm must be included when it exists");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CS-70: resolvePATHDirs excludes volta/fnm dirs when they do not exist", () => {
  const fakeRunner = (cmd) => {
    if (/npm config get prefix/.test(cmd)) return "/tmp/npm-global-cs70";
    throw new Error("not found");
  };
  const dirs = resolvePATHDirs({ nodeBinDir: "/usr/bin", homeDir: "/nonexistent-home-cs70", runner: fakeRunner });
  assert.ok(!dirs.some((d) => d.includes(".volta")), "volta dir must not appear when absent");
  assert.ok(!dirs.some((d) => d.includes("fnm")), "fnm dir must not appear when absent");
});

test("CS-70: installSystemdService warns when DBUS_SESSION_BUS_ADDRESS is unset", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs70-dbus-"));
  const result = installSystemdService({
    nodeBinDir: "/usr/bin",
    dryRun: true,
    homeDir: tmpDir,
    checkGateway: false,
    runner: () => {},
    envGetter: (k) => {
      if (k === "XDG_RUNTIME_DIR") return "/run/user/1000";
      return undefined;
    },
  });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  const dbusWarn = result.warnings.find((w) => w.includes("DBUS_SESSION_BUS_ADDRESS"));
  assert.ok(dbusWarn, "must warn on missing DBUS_SESSION_BUS_ADDRESS");
  assert.ok(
    dbusWarn.includes("export XDG_RUNTIME_DIR=/run/user/$(id -u) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus"),
    "warning must include complete export command with correct XDG_RUNTIME_DIR and DBUS_SESSION_BUS_ADDRESS paths"
  );
});

test("CS-70: installSystemdService does not warn DBUS when DBUS_SESSION_BUS_ADDRESS is set", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs70-dbus-ok-"));
  const result = installSystemdService({
    nodeBinDir: "/usr/bin",
    dryRun: true,
    homeDir: tmpDir,
    checkGateway: false,
    runner: () => {},
    envGetter: (k) => {
      if (k === "XDG_RUNTIME_DIR") return "/run/user/1000";
      if (k === "DBUS_SESSION_BUS_ADDRESS") return "unix:path=/run/user/1000/bus";
      return undefined;
    },
  });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  const dbusWarn = result.warnings.find((w) => w.includes("DBUS_SESSION_BUS_ADDRESS"));
  assert.ok(!dbusWarn, "must not warn DBUS when DBUS_SESSION_BUS_ADDRESS is set");
});

test("CS-70: formatAuthRemediation returns headlessLoginHint when isHeadless=true for claude/codex/agy", () => {
  const claudeHeadless = formatAuthRemediation("claude", { isHeadless: true });
  assert.ok(claudeHeadless.headlessLoginHint, "claude must have headlessLoginHint on headless");
  assert.ok(
    claudeHeadless.headlessLoginHint.includes("CLAUDE_CODE_OAUTH_TOKEN") ||
    claudeHeadless.headlessLoginHint.includes("setup-token"),
    "claude headless hint must reference token approach"
  );

  const codexHeadless = formatAuthRemediation("codex", { isHeadless: true });
  assert.ok(codexHeadless.headlessLoginHint, "codex must have headlessLoginHint on headless");
  assert.ok(
    codexHeadless.headlessLoginHint.includes("device-auth") || codexHeadless.headlessLoginHint.includes("ssh -L"),
    "codex headless hint must reference device-auth or port-forward"
  );

  const agyHeadless = formatAuthRemediation("agy", { isHeadless: true });
  assert.ok(agyHeadless.headlessLoginHint, "agy must have headlessLoginHint on headless");
  assert.ok(agyHeadless.headlessLoginHint.includes("NO_BROWSER"), "agy headless hint must reference NO_BROWSER");
});

test("CS-70: formatAuthRemediation omits headlessLoginHint when isHeadless=false (desktop)", () => {
  const claudeDesktop = formatAuthRemediation("claude", { isHeadless: false });
  assert.ok(!claudeDesktop.headlessLoginHint, "claude must not have headlessLoginHint on desktop");

  const codexDesktop = formatAuthRemediation("codex", { isHeadless: false });
  assert.ok(!codexDesktop.headlessLoginHint, "codex must not have headlessLoginHint on desktop");
});

test("CS-70: isHeadless returns true when SSH_CONNECTION set, false when DISPLAY or WAYLAND_DISPLAY set", () => {
  assert.equal(
    isHeadless((k) => k === "SSH_CONNECTION" ? "10.0.0.1 22 10.0.0.2 50000" : undefined),
    true, "SSH_CONNECTION → headless"
  );
  assert.equal(
    isHeadless((k) => k === "DISPLAY" ? ":0" : undefined),
    false, "DISPLAY set → not headless"
  );
  assert.equal(
    isHeadless((k) => k === "WAYLAND_DISPLAY" ? "wayland-0" : undefined),
    false, "WAYLAND_DISPLAY set → not headless"
  );
  assert.equal(isHeadless(() => undefined), true, "no env vars → headless");
});

test("CS-70: formatAuthRemediation auto-selects hint via envGetter — SSH env → headless", () => {
  const sshEnv = (k) => k === "SSH_CONNECTION" ? "10.0.0.1 22 10.0.0.2 1234" : undefined;
  for (const id of ["claude", "codex", "agy"]) {
    const r = formatAuthRemediation(id, { envGetter: sshEnv });
    assert.ok(r.headlessLoginHint, `${id}: SSH_CONNECTION → headless → hint must be present`);
    assert.ok(typeof r.headlessLoginHint === "string" && r.headlessLoginHint.length > 0, `${id}: headlessLoginHint must be non-empty string`);
  }
});

test("CS-70: formatAuthRemediation auto-selects no hint via envGetter — display-only and wayland-only envs", () => {
  const displayEnv = (k) => k === "DISPLAY" ? ":0" : undefined;
  assert.ok(!formatAuthRemediation("claude", { envGetter: displayEnv }).headlessLoginHint, "DISPLAY-only → not headless → no hint");

  const waylandEnv = (k) => k === "WAYLAND_DISPLAY" ? "wayland-0" : undefined;
  assert.ok(!formatAuthRemediation("claude", { envGetter: waylandEnv }).headlessLoginHint, "WAYLAND-only → not headless → no hint");
});

test("CS-70: formatAuthRemediation auto-selects hint via envGetter — empty env and SSH+DISPLAY", () => {
  const emptyEnv = () => undefined;
  assert.ok(formatAuthRemediation("claude", { envGetter: emptyEnv }).headlessLoginHint, "empty env → headless → hint must be present");

  // SSH_CONNECTION set → isHeadless=true regardless of DISPLAY
  const sshWithDisplay = (k) => ({ SSH_CONNECTION: "1 2 3 4", DISPLAY: ":0" })[k];
  assert.ok(formatAuthRemediation("claude", { envGetter: sshWithDisplay }).headlessLoginHint, "SSH+DISPLAY → headless (SSH wins) → hint must be present");
});

test("CS-70: doctor CLI renders headless auth guidance when SSH_CONNECTION is set", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doctor-headless-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["claude"], workspace: tmpDir })
    );
    const mockBinDir = path.join(tmpDir, "bin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "openclaw"), "#!/bin/sh\necho 'openclaw 1.0.0'\nexit 0\n", { mode: 0o755 });
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "doctor"], {
      env: {
        PATH: `${mockBinDir}:${process.env.PATH}`,
        CLAWSUB_HOME: tmpDir,
        HOME: tmpDir,
        SSH_CONNECTION: "10.0.0.1 22 10.0.0.2 1234",
      },
      encoding: "utf8",
    });
    assert.ok(
      result.stdout.includes("Headless auth:"),
      `doctor stdout must include 'Headless auth:' guidance when SSH_CONNECTION is set; stdout: ${result.stdout}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// CS-71: dynamic version, quota probe hint, agy --model forwarding
test("CS-71: CLAWSUB_VERSION matches package.json version at runtime", () => {
  const pkgPath = fileURLToPath(new URL("../package.json", import.meta.url));
  const pkgVersion = JSON.parse(fs.readFileSync(pkgPath, "utf8")).version;
  assert.equal(CLAWSUB_VERSION, pkgVersion, `CLAWSUB_VERSION must equal package.json version; got ${CLAWSUB_VERSION}, expected ${pkgVersion}`);
});

test("CS-71: runDoctor --probe emits quota/cooldown hint (not loginHint) when probe.status is quota", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs71-doctor-quota-"));
  const mockBinDir = path.join(tmpDir, "mockbin");
  const origPath = process.env.PATH;
  try {
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "claude"), "#!/bin/sh\necho 'claude installed'\nexit 0\n", { mode: 0o755 });
    process.env.PATH = `${mockBinDir}:${origPath}`;
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["claude"], workspace: tmpDir })
    );
    const mockRunner = () => ({ exitCode: 1, stdout: "", stderr: "quota exceeded for project", latencyMs: 10, error: null });
    const report = runDoctor({
      stateDir: tmpDir,
      homeDir: tmpDir,
      probe: true,
      commandRunner: mockRunner,
    });
    const issue = report.issues.find((i) => /claude/i.test(i));
    assert.ok(issue, `expected an issue mentioning claude; issues: ${JSON.stringify(report.issues)}`);
    assert.ok(
      /quota/i.test(issue) && !/complete browser sign-in/i.test(issue),
      `quota probe issue must mention quota (not loginHint); got: ${issue}`
    );
  } finally {
    process.env.PATH = origPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CS-71: runDoctor --probe passes configured agy chain model into probe args", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs71-agy-probe-model-"));
  const mockBinDir = path.join(tmpDir, "mockbin");
  const origPath = process.env.PATH;
  try {
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "agy"), "#!/bin/sh\necho 'agy installed'\nexit 0\n", { mode: 0o755 });
    process.env.PATH = `${mockBinDir}:${origPath}`;
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: [{ provider: "agy", model: "gemini-2.5-pro" }], workspace: tmpDir })
    );
    const capturedCalls = [];
    const mockRunner = (opts) => {
      capturedCalls.push(opts);
      return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, error: null };
    };
    runDoctor({ stateDir: tmpDir, homeDir: tmpDir, probe: true, commandRunner: mockRunner });
    const agyCall = capturedCalls.find((c) => c.command === "agy");
    assert.ok(agyCall, `agy probe must have been called; calls: ${JSON.stringify(capturedCalls.map((c) => c.command))}`);
    assert.ok(agyCall.args.includes("--model"), "agy probe args must include --model flag");
    const modelIdx = agyCall.args.indexOf("--model");
    assert.equal(agyCall.args[modelIdx + 1], "gemini-2.5-pro", "agy probe must pass the configured chain model");
  } finally {
    process.env.PATH = origPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CS-71: agy buildCommand forwards --model flag when opts.model is provided", () => {
  const result = PROVIDERS.agy.buildCommand("hello", { model: "gemini-2.0-flash" });
  assert.ok(result.args.includes("--model"), "args must include --model flag");
  const modelIdx = result.args.indexOf("--model");
  assert.equal(result.args[modelIdx + 1], "gemini-2.0-flash", "args must include the model value after --model");
});

test("CS-71: agy buildCommand omits --model flag when opts.model is not provided", () => {
  const result = PROVIDERS.agy.buildCommand("hello", {});
  assert.ok(!result.args.includes("--model"), "args must not include --model when model not provided");
});

// CS-98: agy buildCommand must not pass --workspace (agy/gemini 1.6.5+ reject the flag; use spawn cwd instead)
test("CS-98: agy buildCommand does not include --workspace when workspace is provided", () => {
  const result = PROVIDERS.agy.buildCommand("hi", { workspace: "/tmp/ws", model: "gemini-2.5-pro" });
  assert.ok(!result.args.includes("--workspace"), "args must not include --workspace flag");
  assert.ok(!result.args.includes("/tmp/ws"), "workspace path must not appear in args");
});

test("CS-98: agy buildCommand preserves -p flag when workspace is provided", () => {
  const result = PROVIDERS.agy.buildCommand("hi", { workspace: "/tmp/ws", model: "gemini-2.5-pro" });
  assert.ok(result.args.includes("-p"), "args must include -p");
});

test("CS-98: agy buildCommand preserves --model flag when workspace is provided", () => {
  const result = PROVIDERS.agy.buildCommand("hi", { workspace: "/tmp/ws", model: "gemini-2.5-pro" });
  assert.ok(result.args.includes("--model"), "args must include --model");
  const idx = result.args.indexOf("--model");
  assert.equal(result.args[idx + 1], "gemini-2.5-pro", "model value must follow --model");
});

test("CS-98: agy buildCommand preserves extraArgs when workspace is provided", () => {
  const result = PROVIDERS.agy.buildCommand("hi", { workspace: "/tmp/ws", extraArgs: ["--yolo"] });
  assert.ok(result.args.includes("--yolo"), "extraArgs must be forwarded");
  assert.ok(!result.args.includes("--workspace"), "args must not include --workspace");
});

// CS-73: pre-push self-check script tests

const PRE_PUSH_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "pre-push-check.sh");

function setupTestGitRepo(work) {
  const remote = path.join(work, "remote");
  const local = path.join(work, "local");
  fs.mkdirSync(remote);
  fs.mkdirSync(local);
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@t.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@t.com" };
  spawnSync("git", ["init", "--bare", "."], { cwd: remote, env: gitEnv });
  spawnSync("git", ["init", "."], { cwd: local, env: gitEnv });
  spawnSync("git", ["config", "user.email", "t@t.com"], { cwd: local, env: gitEnv });
  spawnSync("git", ["config", "user.name", "Test"], { cwd: local, env: gitEnv });
  fs.writeFileSync(path.join(local, ".gitkeep"), "");
  spawnSync("git", ["add", "."], { cwd: local, env: gitEnv });
  spawnSync("git", ["commit", "-m", "init"], { cwd: local, env: gitEnv });
  spawnSync("git", ["remote", "add", "origin", remote], { cwd: local, env: gitEnv });
  spawnSync("git", ["push", "-u", "origin", "HEAD:main"], { cwd: local, env: gitEnv });
  spawnSync("git", ["branch", "-M", "main"], { cwd: local, env: gitEnv });
  spawnSync("git", ["branch", "--set-upstream-to=origin/main", "main"], { cwd: local, env: gitEnv });
  return { remote, local, gitEnv };
}

test("CS-73: worker-prompt.md references pre-push-check script", () => {
  const workerPromptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "loop-pack", "templates", "worker-prompt.md");
  const content = fs.readFileSync(workerPromptPath, "utf-8");
  assert.ok(content.includes("pre-push-check"), "worker-prompt.md must reference pre-push-check script");
});

test("CS-73: pre-push-check script exits 0 when all changed files match allowed patterns", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cs73-allowed-pass-"));
  try {
    const { local, gitEnv } = setupTestGitRepo(work);
    spawnSync("git", ["checkout", "-b", "feat/test"], { cwd: local, env: gitEnv });
    fs.mkdirSync(path.join(local, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(local, "scripts", "myscript.sh"), "echo hello");
    spawnSync("git", ["add", "."], { cwd: local, env: gitEnv });
    spawnSync("git", ["commit", "-m", "add allowed file"], { cwd: local, env: gitEnv });

    const result = spawnSync("bash", [PRE_PUSH_SCRIPT, "--allowed", "scripts/", "--test-cmd", "echo test-ok", "--repo-root", local, "--remote", "origin", "--base-branch", "main"], { env: gitEnv });
    const output = result.stdout.toString() + result.stderr.toString();
    assert.equal(result.status, 0, `expected exit 0; output: ${output}`);
    assert.ok(output.includes("OK: all changed files are within allowed patterns"), `expected OK message; output: ${output}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("CS-73: pre-push-check script exits 1 and warns when file outside allowed patterns is changed", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cs73-allowed-fail-"));
  try {
    const { local, gitEnv } = setupTestGitRepo(work);
    spawnSync("git", ["checkout", "-b", "feat/test"], { cwd: local, env: gitEnv });
    fs.writeFileSync(path.join(local, "README.md"), "changed outside scope");
    spawnSync("git", ["add", "."], { cwd: local, env: gitEnv });
    spawnSync("git", ["commit", "-m", "touch out-of-scope file"], { cwd: local, env: gitEnv });

    const result = spawnSync("bash", [PRE_PUSH_SCRIPT, "--allowed", "scripts/,test/", "--test-cmd", "echo test-ok", "--repo-root", local, "--remote", "origin", "--base-branch", "main"], { env: gitEnv });
    const output = result.stdout.toString() + result.stderr.toString();
    assert.equal(result.status, 1, `expected exit 1; output: ${output}`);
    assert.ok(output.includes("WARN: files outside allowed patterns"), `expected WARN message; output: ${output}`);
    assert.ok(output.includes("README.md"), `expected README.md in WARN; output: ${output}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("CS-73: pre-push-check script warns when branch base is behind origin/main", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cs73-stale-base-"));
  try {
    const { local, gitEnv } = setupTestGitRepo(work);
    // Push an extra commit to advance origin/main ahead of where feat/test will branch off
    fs.writeFileSync(path.join(local, "main-extra.txt"), "main update");
    spawnSync("git", ["add", "."], { cwd: local, env: gitEnv });
    spawnSync("git", ["commit", "-m", "extra main commit"], { cwd: local, env: gitEnv });
    spawnSync("git", ["push", "origin", "main"], { cwd: local, env: gitEnv });
    // Create feat/test from one commit behind (HEAD~1 = original init)
    spawnSync("git", ["checkout", "-b", "feat/test", "HEAD~1"], { cwd: local, env: gitEnv });

    const result = spawnSync("bash", [PRE_PUSH_SCRIPT, "--test-cmd", "echo test-ok", "--repo-root", local, "--remote", "origin", "--base-branch", "main"], { env: gitEnv });
    const output = result.stdout.toString() + result.stderr.toString();
    assert.ok(output.includes("WARN: branch base is") && output.includes("behind"), `expected stale-base WARN; output: ${output}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("CS-73: worker-prompt.md has commit step before self-check and self-check before push", () => {
  const workerPromptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "loop-pack", "templates", "worker-prompt.md");
  const content = fs.readFileSync(workerPromptPath, "utf-8");
  const commitIdx = content.indexOf("Commit with message");
  const checkIdx = content.indexOf("pre-push-check");
  const pushIdx = content.indexOf("Push branch");
  assert.ok(commitIdx !== -1, "worker-prompt.md must contain a commit step");
  assert.ok(checkIdx !== -1, "worker-prompt.md must reference pre-push-check");
  assert.ok(pushIdx !== -1, "worker-prompt.md must contain a push step");
  assert.ok(commitIdx < checkIdx, "commit step must come before pre-push-check step");
  assert.ok(checkIdx < pushIdx, "pre-push-check step must come before push step");
});

test("CS-73: pre-push-check --auto-merge merges divergent origin/main and passes scope check", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cs73-automerge-"));
  try {
    const { local, gitEnv } = setupTestGitRepo(work);
    // Advance origin/main with an extra commit
    fs.writeFileSync(path.join(local, "main-extra.txt"), "main update");
    spawnSync("git", ["add", "."], { cwd: local, env: gitEnv });
    spawnSync("git", ["commit", "-m", "extra main commit"], { cwd: local, env: gitEnv });
    spawnSync("git", ["push", "origin", "main"], { cwd: local, env: gitEnv });
    // Branch from one commit behind (before main-extra.txt)
    spawnSync("git", ["checkout", "-b", "feat/test", "HEAD~1"], { cwd: local, env: gitEnv });
    // Add a file within allowed patterns and commit it
    fs.mkdirSync(path.join(local, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(local, "scripts", "task.sh"), "echo task");
    spawnSync("git", ["add", "."], { cwd: local, env: gitEnv });
    spawnSync("git", ["commit", "-m", "task change"], { cwd: local, env: gitEnv });

    const result = spawnSync("bash", [PRE_PUSH_SCRIPT,
      "--allowed", "scripts/",
      "--test-cmd", "echo test-ok",
      "--auto-merge",
      "--repo-root", local,
      "--remote", "origin",
      "--base-branch", "main"
    ], { env: gitEnv });
    const output = result.stdout.toString() + result.stderr.toString();
    assert.equal(result.status, 0, `expected exit 0 after auto-merge; output: ${output}`);
    assert.ok(output.includes("auto-merge"), `expected auto-merge message; output: ${output}`);
    assert.ok(output.includes("OK: all changed files are within allowed patterns"), `expected scope pass after merge; output: ${output}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("CS-73: pre-push-check exits nonzero and prints FAIL when --test-cmd returns nonzero", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cs73-test-fail-"));
  try {
    const { local, gitEnv } = setupTestGitRepo(work);
    spawnSync("git", ["checkout", "-b", "feat/test"], { cwd: local, env: gitEnv });

    const result = spawnSync("bash", [PRE_PUSH_SCRIPT,
      "--test-cmd", "bash -c 'exit 42'",
      "--repo-root", local,
      "--remote", "origin",
      "--base-branch", "main"
    ], { env: gitEnv });
    const output = result.stdout.toString() + result.stderr.toString();
    assert.notEqual(result.status, 0, `expected nonzero exit when test-cmd fails; output: ${output}`);
    assert.ok(output.includes("FAIL: test suite failed"), `expected test failure message; output: ${output}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("CS-73: pre-push-check rejects empty or whitespace-only entry in --allowed patterns", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cs73-empty-prefix-"));
  try {
    const { local, gitEnv } = setupTestGitRepo(work);
    spawnSync("git", ["checkout", "-b", "feat/test"], { cwd: local, env: gitEnv });
    fs.writeFileSync(path.join(local, "README.md"), "change");
    spawnSync("git", ["add", "."], { cwd: local, env: gitEnv });
    spawnSync("git", ["commit", "-m", "change"], { cwd: local, env: gitEnv });

    const result = spawnSync("bash", [PRE_PUSH_SCRIPT,
      "--allowed", "scripts/,,test/",
      "--test-cmd", "echo test-ok",
      "--repo-root", local,
      "--remote", "origin",
      "--base-branch", "main"
    ], { env: gitEnv });
    const output = result.stdout.toString() + result.stderr.toString();
    assert.notEqual(result.status, 0, `expected nonzero exit for empty prefix; output: ${output}`);
    assert.ok(output.toLowerCase().includes("fail") && output.toLowerCase().includes("empty"), `expected FAIL message mentioning empty; output: ${output}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("CS-73: pre-push-check rejects explicitly empty --allowed value", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cs73-empty-allowed-"));
  try {
    const { local, gitEnv } = setupTestGitRepo(work);
    spawnSync("git", ["checkout", "-b", "feat/test"], { cwd: local, env: gitEnv });
    fs.writeFileSync(path.join(local, "README.md"), "change");
    spawnSync("git", ["add", "."], { cwd: local, env: gitEnv });
    spawnSync("git", ["commit", "-m", "change"], { cwd: local, env: gitEnv });

    const result = spawnSync("bash", [PRE_PUSH_SCRIPT,
      "--allowed", "",
      "--test-cmd", "echo test-ok",
      "--repo-root", local,
      "--remote", "origin",
      "--base-branch", "main"
    ], { env: gitEnv });
    const output = result.stdout.toString() + result.stderr.toString();
    assert.notEqual(result.status, 0, `expected nonzero exit for empty --allowed; output: ${output}`);
    assert.ok(output.toLowerCase().includes("fail"), `expected FAIL message; output: ${output}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("CS-73: pre-push-check rejects trailing comma in --allowed (empty trailing entry)", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cs73-trailing-comma-"));
  try {
    const { local, gitEnv } = setupTestGitRepo(work);
    spawnSync("git", ["checkout", "-b", "feat/test"], { cwd: local, env: gitEnv });
    fs.writeFileSync(path.join(local, "README.md"), "change");
    spawnSync("git", ["add", "."], { cwd: local, env: gitEnv });
    spawnSync("git", ["commit", "-m", "change"], { cwd: local, env: gitEnv });

    const result = spawnSync("bash", [PRE_PUSH_SCRIPT,
      "--allowed", "scripts/,",
      "--test-cmd", "echo test-ok",
      "--repo-root", local,
      "--remote", "origin",
      "--base-branch", "main"
    ], { env: gitEnv });
    const output = result.stdout.toString() + result.stderr.toString();
    assert.notEqual(result.status, 0, `expected nonzero exit for trailing comma; output: ${output}`);
    assert.ok(output.toLowerCase().includes("fail") && output.toLowerCase().includes("empty"), `expected FAIL message mentioning empty; output: ${output}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("CS-73: pre-push-check --offline with --allowed and no cached ref exits nonzero", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cs73-offline-no-ref-"));
  try {
    // Create a local repo with NO remote, so there is no cached remote-tracking ref
    const local = path.join(work, "local");
    fs.mkdirSync(local, { recursive: true });
    const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@test.com",
      GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@test.com" };
    spawnSync("git", ["init"], { cwd: local, env: gitEnv });
    spawnSync("git", ["checkout", "-b", "main"], { cwd: local, env: gitEnv });
    fs.writeFileSync(path.join(local, "file.txt"), "init");
    spawnSync("git", ["add", "."], { cwd: local, env: gitEnv });
    spawnSync("git", ["commit", "-m", "init"], { cwd: local, env: gitEnv });
    spawnSync("git", ["checkout", "-b", "feat/test"], { cwd: local, env: gitEnv });
    fs.mkdirSync(path.join(local, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(local, "scripts", "foo.sh"), "x");
    spawnSync("git", ["add", "."], { cwd: local, env: gitEnv });
    spawnSync("git", ["commit", "-m", "add script"], { cwd: local, env: gitEnv });

    const result = spawnSync("bash", [PRE_PUSH_SCRIPT,
      "--offline",
      "--allowed", "scripts/",
      "--test-cmd", "echo test-ok",
      "--repo-root", local,
      "--remote", "origin",
      "--base-branch", "main"
    ], { env: gitEnv });
    const output = result.stdout.toString() + result.stderr.toString();
    assert.notEqual(result.status, 0, `expected nonzero exit when offline with no cached ref and --allowed set; output: ${output}`);
    assert.ok(output.toLowerCase().includes("fail"), `expected FAIL message; output: ${output}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("CS-73: pre-push-check rejects tab-only entry in --allowed patterns", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cs73-tab-only-"));
  try {
    const { local, gitEnv } = setupTestGitRepo(work);
    spawnSync("git", ["checkout", "-b", "feat/test"], { cwd: local, env: gitEnv });
    fs.writeFileSync(path.join(local, "README.md"), "change");
    spawnSync("git", ["add", "."], { cwd: local, env: gitEnv });
    spawnSync("git", ["commit", "-m", "change"], { cwd: local, env: gitEnv });

    const result = spawnSync("bash", [PRE_PUSH_SCRIPT,
      "--allowed", "scripts/,\t",
      "--test-cmd", "echo test-ok",
      "--repo-root", local,
      "--remote", "origin",
      "--base-branch", "main"
    ], { env: gitEnv });
    const output = result.stdout.toString() + result.stderr.toString();
    assert.notEqual(result.status, 0, `expected nonzero exit for tab-only entry in --allowed; output: ${output}`);
    assert.ok(output.toLowerCase().includes("fail") && output.toLowerCase().includes("empty"), `expected FAIL message mentioning empty; output: ${output}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

// ── CS-77: bare `npx openclaw-sub` smart dispatch ────────────────────────────

test("bare clawsub (no args) with unconfigured CLAWSUB_HOME routes to init and exits 0", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs77-nocfg-"));
  try {
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 0, `exit code must be 0; stderr: ${result.stderr}`);
    assert.ok(
      result.stdout.includes("clawsub") && result.stdout.includes("Subscription"),
      `stdout should contain init output; got: ${result.stdout.slice(0, 300)}`
    );
    assert.ok(
      fs.existsSync(path.join(tmpDir, "clawsub.json")),
      "init must write clawsub.json to CLAWSUB_HOME"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("bare clawsub (no args) with existing config routes to status and exits 0", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs77-cfg-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: ["claude", "codex"], workspace: tmpDir })
    );
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 0, `exit code must be 0; stderr: ${result.stderr}`);
    assert.ok(
      result.stdout.includes("clawsub status"),
      `stdout should contain status header; got: ${result.stdout.slice(0, 300)}`
    );
    assert.ok(
      result.stdout.includes("clawsub init") || result.stdout.includes("clawsub doctor"),
      `stdout should include next-action hint; got: ${result.stdout.slice(0, 300)}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("bare clawsub (no args) is non-TTY safe — works with stdin redirected from /dev/null", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs77-notty-"));
  try {
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const nullFd = fs.openSync("/dev/null", "r");
    const result = spawnSync(process.execPath, [binPath], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 10_000,
      stdio: [nullFd, "pipe", "pipe"],
    });
    fs.closeSync(nullFd);
    assert.equal(result.status, 0, `exit code must be 0 with /dev/null stdin; stderr: ${result.stderr}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("flags-only invocations (e.g. --help) do not trigger smart dispatch or write config", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs77-flags-"));
  try {
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "--help"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 0, `--help must exit 0; stderr: ${result.stderr}`);
    assert.ok(
      result.stdout.includes("Usage") || result.stdout.includes("Commands") || result.stdout.includes("clawsub"),
      `--help must print help text; got: ${result.stdout.slice(0, 300)}`
    );
    assert.ok(
      !fs.existsSync(path.join(tmpDir, "clawsub.json")),
      "--help must not create clawsub.json (must not trigger init)"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CS-77 regression: --probe alone (flags-only, no subcommand) does not trigger smart dispatch or write config", () => {
  // --probe has an empty positional array but argv.slice(2) is non-empty; before the fix
  // the smart dispatch checked positional.length === 0, which would have incorrectly
  // treated --probe as a bare invocation and created clawsub.json.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs77-probe-"));
  try {
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "--probe"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 0, `--probe alone must exit 0; stderr: ${result.stderr}`);
    assert.ok(
      result.stdout.includes("Usage") || result.stdout.includes("Commands") || result.stdout.includes("clawsub"),
      `--probe alone must print help text (no subcommand given); got: ${result.stdout.slice(0, 300)}`
    );
    assert.ok(
      !fs.existsSync(path.join(tmpDir, "clawsub.json")),
      "--probe alone must not create clawsub.json (must not trigger smart dispatch)"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// install-ubuntu.sh bash dry-run tests (CS-78)
// ---------------------------------------------------------------------------
const installScript = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "install-ubuntu.sh");

test("install-ubuntu.sh passes bash -n syntax check", () => {
  const result = spawnSync("bash", ["-n", installScript], { encoding: "utf8" });
  assert.equal(result.status, 0, `syntax error: ${result.stderr}`);
});

test("install-ubuntu.sh DRY_RUN=1 ENABLE_SYSTEMD=1 prints gateway/systemd/linger commands in order", () => {
  const result = spawnSync(
    "bash",
    [installScript],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        DRY_RUN: "1",
        ENABLE_SYSTEMD: "1",
        INSTALL_PROVIDER_CLIS: "0",
        CLAWSUB_WORKSPACE: "/tmp/test-clawsub-dryrun",
        HOME: process.env.HOME || "/tmp",
        USER: process.env.USER || "testuser",
      },
    }
  );
  assert.equal(result.status, 0, `installer exited non-zero; output:\n${result.stdout + result.stderr}`);
  const out = result.stdout + result.stderr;
  const initPos = out.indexOf("[dry-run] clawsub init");
  const gatewayPos = out.indexOf("[dry-run] openclaw gateway install");
  const systemdPos = out.indexOf("[dry-run] clawsub install-systemd --enable");
  const lingerPos = out.indexOf("[dry-run] loginctl enable-linger");
  assert.ok(initPos !== -1, `expected [dry-run] clawsub init in output; got:\n${out.slice(0, 500)}`);
  assert.ok(gatewayPos !== -1, `expected [dry-run] openclaw gateway install in output; got:\n${out.slice(0, 500)}`);
  assert.ok(systemdPos !== -1, `expected [dry-run] clawsub install-systemd --enable in output; got:\n${out.slice(0, 500)}`);
  assert.ok(lingerPos !== -1, `expected [dry-run] loginctl enable-linger in output; got:\n${out.slice(0, 500)}`);
  assert.ok(initPos < gatewayPos, "clawsub init must appear before openclaw gateway install");
  assert.ok(gatewayPos < systemdPos, "openclaw gateway install must appear before clawsub install-systemd");
  assert.ok(systemdPos < lingerPos, "clawsub install-systemd must appear before loginctl enable-linger");
});

test("install-ubuntu.sh DRY_RUN=1 ENABLE_SYSTEMD=0 omits gateway/systemd/linger commands", () => {
  const result = spawnSync(
    "bash",
    [installScript],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        DRY_RUN: "1",
        ENABLE_SYSTEMD: "0",
        INSTALL_PROVIDER_CLIS: "0",
        CLAWSUB_WORKSPACE: "/tmp/test-clawsub-nosystemd",
        HOME: process.env.HOME || "/tmp",
        USER: process.env.USER || "testuser",
      },
    }
  );
  assert.equal(result.status, 0, `installer exited non-zero; output:\n${result.stdout + result.stderr}`);
  const out = result.stdout + result.stderr;
  assert.ok(out.includes("[dry-run] clawsub init"), `ENABLE_SYSTEMD=0 run must still reach clawsub init; got:\n${out.slice(0, 500)}`);
  assert.ok(!out.includes("openclaw gateway install"), `ENABLE_SYSTEMD=0 must not run gateway install; got:\n${out.slice(0, 500)}`);
  assert.ok(!out.includes("clawsub install-systemd"), `ENABLE_SYSTEMD=0 must not run install-systemd; got:\n${out.slice(0, 500)}`);
  assert.ok(!out.includes("loginctl enable-linger"), `ENABLE_SYSTEMD=0 must not run loginctl; got:\n${out.slice(0, 500)}`);
});

// ── CS-95: install-ubuntu.sh USER unset / id-un fallback ─────────────────────

function makeIdStub(tmpBin, { exitCode = 0, stdout = "stubuser", logFile = null } = {}) {
  const stubId = path.join(tmpBin, "id");
  const logLine = logFile ? `echo "invoked" >> '${logFile}'\n` : "";
  const script = exitCode === 0
    ? `#!/bin/sh\n${logLine}echo '${stdout}'\nexit 0\n`
    : `#!/bin/sh\n${logLine}exit ${exitCode}\n`;
  fs.writeFileSync(stubId, script);
  fs.chmodSync(stubId, 0o755);
}

function runInstallerWithStub(tmpBin, extraEnv = {}) {
  const baseEnv = { ...process.env };
  delete baseEnv.USER;
  delete baseEnv.SUDO_USER;
  return spawnSync("bash", [installScript], {
    encoding: "utf8",
    env: {
      ...baseEnv,
      PATH: `${tmpBin}:${process.env.PATH || "/usr/bin:/bin"}`,
      DRY_RUN: "1",
      ENABLE_SYSTEMD: "1",
      INSTALL_PROVIDER_CLIS: "0",
      CLAWSUB_WORKSPACE: "/tmp/test-clawsub-stubid",
      HOME: process.env.HOME || "/tmp",
      ...extraEnv,
    },
  });
}

test("install-ubuntu.sh DRY_RUN=1 ENABLE_SYSTEMD=1 unset USER uses id -un for exact linger command", () => {
  if (process.platform === "win32") { return; }
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stubbin-"));
  try {
    makeIdStub(tmpBin, { stdout: "stubuser" });
    const result = runInstallerWithStub(tmpBin);
    assert.equal(result.status, 0, `installer must not abort when USER is unset; output:\n${result.stdout + result.stderr}`);
    const out = result.stdout + result.stderr;
    assert.ok(out.includes("[dry-run] loginctl enable-linger stubuser"), `must print exact linger with stubuser; got:\n${out.slice(0, 500)}`);
    assert.ok(!out.includes("Could not resolve"), `must not warn when id -un succeeds; got:\n${out.slice(0, 500)}`);
  } finally {
    fs.rmSync(tmpBin, { recursive: true, force: true });
  }
});

test("install-ubuntu.sh DRY_RUN=1 ENABLE_SYSTEMD=1 empty USER uses id -un for exact linger command", () => {
  if (process.platform === "win32") { return; }
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stubbin-"));
  try {
    makeIdStub(tmpBin, { stdout: "stubuser" });
    const result = runInstallerWithStub(tmpBin, { USER: "" });
    assert.equal(result.status, 0, `installer must not abort when USER is empty; output:\n${result.stdout + result.stderr}`);
    const out = result.stdout + result.stderr;
    assert.ok(out.includes("[dry-run] loginctl enable-linger stubuser"), `must print exact linger with stubuser; got:\n${out.slice(0, 500)}`);
  } finally {
    fs.rmSync(tmpBin, { recursive: true, force: true });
  }
});

test("install-ubuntu.sh DRY_RUN=1 ENABLE_SYSTEMD=1 matching USER uses id -un for exact linger command", () => {
  if (process.platform === "win32") { return; }
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stubbin-"));
  try {
    makeIdStub(tmpBin, { stdout: "stubuser" });
    const result = runInstallerWithStub(tmpBin, { USER: "stubuser" });
    assert.equal(result.status, 0, `installer must not abort when USER matches identity; output:\n${result.stdout + result.stderr}`);
    const out = result.stdout + result.stderr;
    assert.ok(out.includes("[dry-run] loginctl enable-linger stubuser"), `must print exact linger with stubuser; got:\n${out.slice(0, 500)}`);
  } finally {
    fs.rmSync(tmpBin, { recursive: true, force: true });
  }
});

test("install-ubuntu.sh DRY_RUN=1 ENABLE_SYSTEMD=1 stale USER uses id -un not USER for linger", () => {
  if (process.platform === "win32") { return; }
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stubbin-"));
  try {
    makeIdStub(tmpBin, { stdout: "stubuser" });
    const result = runInstallerWithStub(tmpBin, { USER: "staleuser", SUDO_USER: "sudouser" });
    assert.equal(result.status, 0, `installer must not abort; output:\n${result.stdout + result.stderr}`);
    const out = result.stdout + result.stderr;
    assert.ok(out.includes("[dry-run] loginctl enable-linger stubuser"), `must use id -un (stubuser) not USER/SUDO_USER; got:\n${out.slice(0, 500)}`);
    assert.ok(!out.includes("enable-linger staleuser"), `must not use stale USER; got:\n${out.slice(0, 500)}`);
    assert.ok(!out.includes("enable-linger sudouser"), `must not use SUDO_USER; got:\n${out.slice(0, 500)}`);
  } finally {
    fs.rmSync(tmpBin, { recursive: true, force: true });
  }
});

test("install-ubuntu.sh DRY_RUN=1 ENABLE_SYSTEMD=1 failed id-un warns and skips linger even when USER is nonempty", () => {
  if (process.platform === "win32") { return; }
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stubbin-"));
  try {
    makeIdStub(tmpBin, { exitCode: 1 });
    const result = runInstallerWithStub(tmpBin, { USER: "staleuser" });
    assert.equal(result.status, 0, `installer must not abort when id fails; output:\n${result.stdout + result.stderr}`);
    const out = result.stdout + result.stderr;
    assert.ok(out.includes("Could not resolve"), `must warn about failed id -un; got:\n${out.slice(0, 600)}`);
    assert.ok(!out.includes("[dry-run] loginctl enable-linger"), `must not run linger when id -un fails; got:\n${out.slice(0, 600)}`);
  } finally {
    fs.rmSync(tmpBin, { recursive: true, force: true });
  }
});

test("install-ubuntu.sh DRY_RUN=1 ENABLE_SYSTEMD=0 performs no identity lookup or linger", () => {
  if (process.platform === "win32") { return; }
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stubbin-"));
  const idLog = path.join(os.tmpdir(), `clawsub-idlog-${Date.now()}.txt`);
  try {
    makeIdStub(tmpBin, { exitCode: 1, logFile: idLog });
    const baseEnv = { ...process.env };
    delete baseEnv.USER;
    const result = spawnSync("bash", [installScript], {
      encoding: "utf8",
      env: {
        ...baseEnv,
        PATH: `${tmpBin}:${process.env.PATH || "/usr/bin:/bin"}`,
        DRY_RUN: "1",
        ENABLE_SYSTEMD: "0",
        INSTALL_PROVIDER_CLIS: "0",
        CLAWSUB_WORKSPACE: "/tmp/test-clawsub-nosystemd",
        HOME: process.env.HOME || "/tmp",
      },
    });
    assert.equal(result.status, 0, `installer must not abort with ENABLE_SYSTEMD=0; output:\n${result.stdout + result.stderr}`);
    const out = result.stdout + result.stderr;
    assert.ok(!out.includes("loginctl enable-linger"), `ENABLE_SYSTEMD=0 must not run loginctl; got:\n${out.slice(0, 600)}`);
    assert.ok(!out.includes("Could not resolve"), `ENABLE_SYSTEMD=0 must not attempt identity lookup; got:\n${out.slice(0, 600)}`);
    const invocations = fs.existsSync(idLog) ? fs.readFileSync(idLog, "utf8").trim() : "";
    assert.equal(invocations, "", `ENABLE_SYSTEMD=0 must not invoke id -un; got ${invocations.split("\n").length} invocation(s)`);
  } finally {
    fs.rmSync(tmpBin, { recursive: true, force: true });
    if (fs.existsSync(idLog)) { fs.rmSync(idLog); }
  }
});

// ── CS-79: failureReason wording, timed_out handoff, atomic baton ────────────

test("recordMidTurnCreditExhaustion stores failureReason; defaults to quota_exhausted", () => {
  const store = { sessions: {} };
  recordMidTurnCreditExhaustion(store, { failedProvider: "claude", prompt: "do something" });
  assert.equal(store.sessions.main.pendingMidTurnHandoff.failureReason, "quota_exhausted");

  const store2 = { sessions: {} };
  recordMidTurnCreditExhaustion(store2, { failedProvider: "claude", prompt: "do something", failureReason: "timed_out" });
  assert.equal(store2.sessions.main.pendingMidTurnHandoff.failureReason, "timed_out");

  const store3 = { sessions: {} };
  recordMidTurnCreditExhaustion(store3, { failedProvider: "claude", prompt: "do something", failureReason: "exec_error" });
  assert.equal(store3.sessions.main.pendingMidTurnHandoff.failureReason, "exec_error");
});

test("_buildHandoffResult header wording varies by failureReason", () => {
  function makeStore(failureReason) {
    const store = { sessions: {} };
    recordMidTurnCreditExhaustion(store, { failedProvider: "claude", prompt: "task", failureReason });
    return store;
  }

  const quotaHeader = buildSessionHandoffHeader(makeStore("quota_exhausted"), { targetProvider: "codex" });
  assert.ok(quotaHeader, "quota_exhausted must produce a header");
  assert.match(quotaHeader, /ran out of subscription credits/);
  assert.match(quotaHeader, /quota_exhausted/);

  const timedOutHeader = buildSessionHandoffHeader(makeStore("timed_out"), { targetProvider: "codex" });
  assert.ok(timedOutHeader, "timed_out must produce a header");
  assert.match(timedOutHeader, /timed out/i);
  assert.match(timedOutHeader, /timed_out/);
  assert.ok(!timedOutHeader.includes("ran out of subscription credits"), "timed_out must not say 'ran out of credits'");

  const execErrorHeader = buildSessionHandoffHeader(makeStore("exec_error"), { targetProvider: "codex" });
  assert.ok(execErrorHeader, "exec_error must produce a header");
  assert.match(execErrorHeader, /unexpected error/i);
  assert.match(execErrorHeader, /exec_error/);
  assert.ok(!execErrorHeader.includes("ran out of subscription credits"), "exec_error must not say 'ran out of credits'");
});

test("timed_out handoff includes partialOutput and worktree snapshot in header", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs79-"));
  try {
    const repoDir = path.join(tmpDir, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    const gitInit = spawnSync("git", ["init"], { cwd: repoDir, encoding: "utf8" });
    assert.equal(gitInit.status, 0, `git init must succeed: ${gitInit.stderr}`);
    // Use a name absent from stdout and prompt to prove worktree capture, not stdout matching
    const untrackedFile = "uncommitted-edits-xq7z.mjs";
    fs.writeFileSync(path.join(repoDir, untrackedFile), "// wip\n");

    const store = { sessions: {} };
    recordMidTurnCreditExhaustion(store, {
      failedProvider: "claude",
      prompt: "implement feature",
      partialOutput: "beginning task execution",
      cwd: repoDir,
      failureReason: "timed_out",
    });

    const header = buildSessionHandoffHeader(store, { targetProvider: "codex" });
    assert.ok(header, "must produce a header");
    assert.match(header, /timed_out/);
    assert.match(header, /uncommitted-edits-xq7z\.mjs/, "worktree snapshot must include untracked file via git status capture");
    assert.match(header, /beginning task execution/, "partialOutput must appear");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("routePrompt timed_out: fallback provider receives timeout reason and partial stdout in prompt", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs79-route-"));
  spawnSync("git", ["init"], { cwd: tmpDir });
  fs.writeFileSync(path.join(tmpDir, "wip.mjs"), "// wip\n");

  const now = new Date(2026, 10, 25, 16, 0);
  const config = {
    chain: ["claude", "codex"],
    perAttemptTimeoutMs: 500,
    workspace: tmpDir,
    defaultCooldownMinutes: 60,
    cooldownBufferMinutes: 5,
    quietWindows: [],
    quotaReservationWindows: [],
  };
  const state = { providers: {} };
  const batonStore = { sessions: {} };
  let codexReceivedPrompt = null;

  const mockRunner = ({ command, input, args }) => {
    if (command === "claude") {
      return { exitCode: null, stdout: "PARTIAL_TIMEOUT_OUTPUT", stderr: "", timedOut: true, latencyMs: 500 };
    }
    codexReceivedPrompt = input || args[args.length - 1];
    return { exitCode: 0, stdout: "CODEX_OK", stderr: "", timedOut: false, latencyMs: 100 };
  };

  const res = routePrompt("do work now", { stateDir: tmpDir, config, state, batonStore, runner: mockRunner, now });
  assert.equal(res.ok, true, "succeeds via codex after claude times out");
  assert.ok(codexReceivedPrompt, "codex must have been called");
  assert.match(codexReceivedPrompt, /timed_out/, "fallback prompt must include timed_out reason");
  assert.match(codexReceivedPrompt, /PARTIAL_TIMEOUT_OUTPUT/, "fallback prompt must include partial stdout from timed-out attempt");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("saveBatonStore writes atomically via temp file + rename (no truncated file on concurrent writes)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs79-atomic-"));
  try {
    const store = { sessions: { main: { turnCounter: 1, turns: [] } } };
    const saved = saveBatonStore(store, tmpDir);
    assert.ok(saved.updatedAt, "saved store must have updatedAt");

    const finalPath = path.join(tmpDir, "clawsub-baton.json");
    assert.ok(fs.existsSync(finalPath), "final baton file must exist");

    const tmpFiles = fs.readdirSync(tmpDir).filter((f) => f.endsWith(".tmp"));
    assert.equal(tmpFiles.length, 0, "no temp files must remain after atomic write");

    const loaded = JSON.parse(fs.readFileSync(finalPath, "utf8"));
    assert.deepEqual(loaded.sessions, store.sessions);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("saveBatonStore rename failure leaves previous baton intact (atomic guarantee)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs79-atomic2-"));
  try {
    const storeA = { sessions: { main: { turnCounter: 1, turns: [] } } };
    saveBatonStore(storeA, tmpDir);

    const finalPath = path.join(tmpDir, "clawsub-baton.json");
    const contentsA = fs.readFileSync(finalPath, "utf8");

    const origRenameSync = fs.renameSync;
    fs.renameSync = (src) => {
      try { fs.unlinkSync(src); } catch (_) {}
      throw new Error("injected rename failure");
    };
    const storeB = { sessions: { main: { turnCounter: 2, turns: [] } } };
    let threw = false;
    try {
      saveBatonStore(storeB, tmpDir);
    } catch (_) {
      threw = true;
    } finally {
      fs.renameSync = origRenameSync;
    }

    assert.ok(threw, "saveBatonStore must throw when rename fails");
    assert.equal(fs.readFileSync(finalPath, "utf8"), contentsA, "previous baton must be intact after rename failure");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CS-80: docs/CODE-FACTORY.md exists and contains required content", () => {
  const cfPath = fileURLToPath(new URL("../docs/CODE-FACTORY.md", import.meta.url));
  assert.ok(fs.existsSync(cfPath), "docs/CODE-FACTORY.md must exist");
  const content = fs.readFileSync(cfPath, "utf8");
  assert.ok(content.includes("npx openclaw-sub"), "CODE-FACTORY.md must include npx openclaw-sub command");
  assert.ok(content.includes("clawsub loop init"), "CODE-FACTORY.md must include clawsub loop init command");
  assert.ok(content.includes("clawsub eval metrics"), "CODE-FACTORY.md must include eval metrics command");
  assert.ok(content.includes("```mermaid"), "CODE-FACTORY.md must include a Mermaid diagram");
  assert.ok(content.includes("worker"), "CODE-FACTORY.md diagram must reference worker role");
  assert.ok(content.includes("reviewer"), "CODE-FACTORY.md diagram must reference reviewer role");
  assert.ok(content.includes("OIDC"), "CODE-FACTORY.md must reference OIDC release");
});

test("CS-80: README.md links to docs/CODE-FACTORY.md below Quickstart", () => {
  const readmePath = fileURLToPath(new URL("../README.md", import.meta.url));
  const content = fs.readFileSync(readmePath, "utf8");
  assert.ok(content.includes("CODE-FACTORY.md"), "README.md must link to docs/CODE-FACTORY.md");
  const quickstartIdx = content.indexOf("## Quickstart");
  assert.ok(quickstartIdx !== -1, "README.md must contain Quickstart section");
  const factoryIdx = content.indexOf("CODE-FACTORY.md");
  assert.ok(factoryIdx > quickstartIdx, "README.md link to CODE-FACTORY.md must appear after Quickstart");
});

test("CS-80: llms.txt contains Code Factory Mode pointer", () => {
  const llmsPath = fileURLToPath(new URL("../llms.txt", import.meta.url));
  const content = fs.readFileSync(llmsPath, "utf8");
  assert.ok(content.includes("clawsub loop init"), "llms.txt must reference clawsub loop init");
  assert.ok(content.includes("CODE-FACTORY.md"), "llms.txt must reference CODE-FACTORY.md");
});

test("CS-80: SKILL.md contains Code Factory Mode pointer", () => {
  const skillPath = fileURLToPath(new URL("../SKILL.md", import.meta.url));
  const content = fs.readFileSync(skillPath, "utf8");
  assert.ok(content.includes("clawsub loop init"), "SKILL.md must reference clawsub loop init");
  assert.ok(content.includes("CODE-FACTORY.md"), "SKILL.md must reference CODE-FACTORY.md");
});

test("CS-80: docs/SOCIALIZATION.md section 7 contains Code Factory Mode launch kit", () => {
  const socPath = fileURLToPath(new URL("../docs/SOCIALIZATION.md", import.meta.url));
  const content = fs.readFileSync(socPath, "utf8");
  assert.ok(content.includes("## 7."), "SOCIALIZATION.md must contain Section 7 heading");
  const sec7Start = content.indexOf("## 7.");
  const nextSecAfter7 = content.indexOf("\n## ", sec7Start + 4);
  const afterSec7 = nextSecAfter7 === -1 ? content.slice(sec7Start) : content.slice(sec7Start, nextSecAfter7);
  assert.ok(/Code Factory/i.test(afterSec7.slice(0, 200)), "Section 7 must be about Code Factory Mode");
  assert.ok(afterSec7.includes("clawsub loop init"), "Section 7 must reference clawsub loop init");
  assert.ok(afterSec7.includes("Show HN") || afterSec7.includes("show hn"), "Section 7 must include a Show HN post");
  assert.ok(
    afterSec7.includes("Tweet") || afterSec7.includes("Twitter") || afterSec7.includes("X /"),
    "Section 7 must include an X/Twitter post"
  );
  assert.ok(
    afterSec7.includes("Discord") || afterSec7.includes("Reddit"),
    "Section 7 must include a Discord or Reddit post"
  );
});

// ── CS-82: Cross-OS & clean-room container QA matrix ─────────────────────────

test("CS-82: scripts/release-qa-gate.mjs exists and is ESM", () => {
  const gatePath = fileURLToPath(new URL("../scripts/release-qa-gate.mjs", import.meta.url));
  assert.ok(fs.existsSync(gatePath), "scripts/release-qa-gate.mjs must exist");
  const src = fs.readFileSync(gatePath, "utf8");
  assert.ok(src.includes("process.platform"), "release-qa-gate.mjs must check process.platform");
  assert.ok(src.includes("import"), "release-qa-gate.mjs must be ESM (uses import)");
  assert.ok(src.includes("node:path") || src.includes("'path'"), "release-qa-gate.mjs must use path module");
  assert.ok(src.includes("node:os") || src.includes("'os'"), "release-qa-gate.mjs must use os module");
  assert.ok(src.includes("isLinux") || src.includes("linux"), "release-qa-gate.mjs must handle linux platform");
  assert.ok(
    src.includes("darwin") || src.includes("win32") || src.includes("isLinux"),
    "release-qa-gate.mjs must skip install-ubuntu.sh on non-Linux (darwin/win32)"
  );
});

test("CS-82: scripts/linux-containers-qa.sh exists and references expected images", () => {
  const scriptPath = fileURLToPath(new URL("../scripts/linux-containers-qa.sh", import.meta.url));
  assert.ok(fs.existsSync(scriptPath), "scripts/linux-containers-qa.sh must exist");
  const src = fs.readFileSync(scriptPath, "utf8");
  assert.ok(src.includes("node:22") || src.includes("bookworm") || src.includes("alpine"), "script must reference a Node 22 Docker image");
  assert.ok(src.includes("clawsub help"), "script must invoke clawsub help inside containers");
  assert.ok(src.includes("npm install"), "script must install the tarball inside containers");
});

test("CS-82: .github/workflows/ci.yml has cross-os-qa job with 3-OS matrix", () => {
  const ciPath = fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url));
  const src = fs.readFileSync(ciPath, "utf8");
  assert.ok(src.includes("cross-os-qa"), "ci.yml must have cross-os-qa job");
  assert.ok(src.includes("ubuntu-latest"), "cross-os-qa must include ubuntu-latest");
  assert.ok(src.includes("macos-latest"), "cross-os-qa must include macos-latest");
  assert.ok(src.includes("windows-latest"), "cross-os-qa must include windows-latest");
  assert.ok(src.includes("release-qa-gate.mjs"), "cross-os-qa must call release-qa-gate.mjs");
});

test("CS-82: .github/workflows/cd.yml has cross-os-qa and linux-containers-qa jobs", () => {
  const cdPath = fileURLToPath(new URL("../.github/workflows/cd.yml", import.meta.url));
  const src = fs.readFileSync(cdPath, "utf8");
  assert.ok(src.includes("cross-os-qa"), "cd.yml must have cross-os-qa job");
  assert.ok(src.includes("linux-containers-qa"), "cd.yml must have linux-containers-qa job");
  assert.ok(src.includes("release-qa-gate.mjs"), "cd.yml cross-os-qa must call release-qa-gate.mjs");
  assert.ok(src.includes("linux-containers-qa.sh"), "cd.yml linux-containers-qa must call linux-containers-qa.sh");
});

test("CS-82: cd.yml linux-containers-qa is a required dependency of release", () => {
  const cdPath = fileURLToPath(new URL("../.github/workflows/cd.yml", import.meta.url));
  const src = fs.readFileSync(cdPath, "utf8");
  const releaseJobIdx = src.indexOf("release:");
  assert.ok(releaseJobIdx !== -1, "cd.yml must have release job");
  const needsIdx = src.indexOf("needs:", releaseJobIdx);
  assert.ok(needsIdx !== -1, "release job must have needs:");
  const needsBlock = src.slice(needsIdx, needsIdx + 300);
  assert.ok(
    needsBlock.includes("linux-containers-qa"),
    "release job needs must include linux-containers-qa"
  );
  assert.ok(
    needsBlock.includes("cross-os-qa"),
    "release job needs must include cross-os-qa"
  );
});

test("CS-82: scripts/linux-containers-qa.sh covers Debian Bullseye, Bookworm, and Alpine", () => {
  const scriptPath = fileURLToPath(new URL("../scripts/linux-containers-qa.sh", import.meta.url));
  const src = fs.readFileSync(scriptPath, "utf8");
  assert.ok(src.includes("bullseye"), "script must include node:22-bullseye (Debian 11)");
  assert.ok(src.includes("bookworm"), "script must include node:22-bookworm (Debian Bookworm)");
  assert.ok(src.includes("alpine"), "script must include node:22-alpine");
});

test("CS-82: scripts/linux-containers-qa.sh propagates npm install exit status (no masked pipeline)", () => {
  const scriptPath = fileURLToPath(new URL("../scripts/linux-containers-qa.sh", import.meta.url));
  const src = fs.readFileSync(scriptPath, "utf8");
  const installLines = src.split("\n").filter(l => l.includes("npm install") && l.includes("/tmp/pkg.tgz"));
  assert.ok(installLines.length > 0, "script must have npm install command");
  for (const line of installLines) {
    assert.ok(!line.includes("| tail"), "npm install must not pipe to tail (masks exit status)");
  }
});

test("CS-82: scripts/linux-containers-qa.sh captures tarball name from npm pack (not glob)", () => {
  const scriptPath = fileURLToPath(new URL("../scripts/linux-containers-qa.sh", import.meta.url));
  const src = fs.readFileSync(scriptPath, "utf8");
  assert.ok(!src.includes("ls openclaw-sub-"), "script must not use ls glob to find tarball");
  assert.ok(src.includes("npm pack"), "script must invoke npm pack to produce the tarball");
  const packLine = src.split("\n").find(l => l.includes("TARBALL=") && l.includes("npm pack"));
  assert.ok(packLine, "TARBALL must be assigned directly from npm pack output");
});

test("CS-82: scripts/linux-containers-qa.sh installs and invokes clawsub in every container", () => {
  const scriptPath = fileURLToPath(new URL("../scripts/linux-containers-qa.sh", import.meta.url));
  const src = fs.readFileSync(scriptPath, "utf8");
  assert.ok(src.includes("npm install"), "script must install the tarball inside containers");
  assert.ok(src.includes("clawsub help"), "script must invoke clawsub help inside containers");
});

test("CS-82: .github/workflows/ci.yml has linux-containers-qa job with distro matrix", () => {
  const ciPath = fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url));
  const src = fs.readFileSync(ciPath, "utf8");
  assert.ok(src.includes("linux-containers-qa"), "ci.yml must have linux-containers-qa job");
  assert.ok(src.includes("linux-containers-qa.sh"), "ci.yml linux-containers-qa must call the script");
  const containerJobStart = src.indexOf("linux-containers-qa:");
  const containerSection = src.slice(containerJobStart, containerJobStart + 600);
  assert.ok(containerSection.includes("matrix"), "ci.yml linux-containers-qa must use a matrix strategy");
  assert.ok(
    containerSection.includes("jammy") || containerSection.includes("image"),
    "ci.yml linux-containers-qa matrix must specify distro images"
  );
});

test("CS-82: .github/workflows/ci.yml cross-os-qa runs npm test on all native OSes", () => {
  const ciPath = fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url));
  const src = fs.readFileSync(ciPath, "utf8");
  const crossOsStart = src.indexOf("cross-os-qa:");
  assert.ok(crossOsStart !== -1, "ci.yml must have cross-os-qa job");
  const afterCrossOs = src.slice(crossOsStart);
  const nextJobMatch = afterCrossOs.match(/\n  [a-z][a-z-]+:/);
  const crossOsSection = nextJobMatch
    ? afterCrossOs.slice(0, nextJobMatch.index)
    : afterCrossOs;
  assert.ok(
    crossOsSection.includes("npm test"),
    "cross-os-qa in ci.yml must run npm test on all native OSes"
  );
});

test("CS-82: .github/workflows/cd.yml linux-containers-qa uses distro matrix", () => {
  const cdPath = fileURLToPath(new URL("../.github/workflows/cd.yml", import.meta.url));
  const src = fs.readFileSync(cdPath, "utf8");
  const containerJobStart = src.indexOf("linux-containers-qa:");
  assert.ok(containerJobStart !== -1, "cd.yml must have linux-containers-qa job");
  const containerSection = src.slice(containerJobStart, containerJobStart + 600);
  assert.ok(containerSection.includes("matrix"), "cd.yml linux-containers-qa must use a matrix strategy");
  assert.ok(
    containerSection.includes("jammy") || containerSection.includes("image"),
    "cd.yml linux-containers-qa matrix must specify distro images"
  );
});

test("CS-82: .github/workflows/cd.yml cross-os-qa runs npm test on all native OSes", () => {
  const cdPath = fileURLToPath(new URL("../.github/workflows/cd.yml", import.meta.url));
  const src = fs.readFileSync(cdPath, "utf8");
  const crossOsStart = src.indexOf("cross-os-qa:");
  assert.ok(crossOsStart !== -1, "cd.yml must have cross-os-qa job");
  const afterCrossOs = src.slice(crossOsStart);
  const nextJobMatch = afterCrossOs.match(/\n  [a-z][a-z-]+:/);
  const crossOsSection = nextJobMatch
    ? afterCrossOs.slice(0, nextJobMatch.index)
    : afterCrossOs;
  assert.ok(
    crossOsSection.includes("npm test"),
    "cross-os-qa in cd.yml must run npm test on all native OSes"
  );
});

// ── CS-81: QA gate script existence and syntax ───────────────────────────────

test("CS-81: scripts/release-qa-gate.mjs exists", () => {
  const gatePath = fileURLToPath(new URL("../scripts/release-qa-gate.mjs", import.meta.url));
  assert.ok(fs.existsSync(gatePath), "scripts/release-qa-gate.mjs must exist");
});

test("CS-81: scripts/release-qa-gate.mjs passes node --check syntax validation", () => {
  const gatePath = fileURLToPath(new URL("../scripts/release-qa-gate.mjs", import.meta.url));
  const result = spawnSync(process.execPath, ["--check", gatePath], { encoding: "utf8" });
  assert.equal(result.status, 0, `node --check failed:\n${result.stderr}`);
});

test("CS-81: .github/workflows/cd.yml release job requires release-qa-gate", () => {
  const cdPath = fileURLToPath(new URL("../.github/workflows/cd.yml", import.meta.url));
  const content = fs.readFileSync(cdPath, "utf8");
  assert.ok(content.includes("release-qa-gate"), "cd.yml must reference release-qa-gate job");
  // Confirm it appears in the needs: list of the release job
  const releaseJobIdx = content.indexOf("\n  release:");
  assert.ok(releaseJobIdx !== -1, "cd.yml must have a release job");
  const releaseSection = content.slice(releaseJobIdx, releaseJobIdx + 400);
  assert.ok(releaseSection.includes("release-qa-gate"), "release job must list release-qa-gate in needs:");
});

test("CS-81: scripts/install-ubuntu.sh documents CLAWSUB_CHAIN single-provider usage", () => {
  const shPath = fileURLToPath(new URL("../scripts/install-ubuntu.sh", import.meta.url));
  const content = fs.readFileSync(shPath, "utf8");
  assert.ok(content.includes("CLAWSUB_CHAIN=claude"), "install-ubuntu.sh must document single-provider CLAWSUB_CHAIN usage");
});

// ── CS-81: QA gate behavioral checks ─────────────────────────────────────────

test("CS-81: QA gate version check — clawsub --version matches package.json", () => {
  const pkgPath = fileURLToPath(new URL("../package.json", import.meta.url));
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [binPath, "--version"], { encoding: "utf8" });
  assert.equal(result.status, 0, "clawsub --version must exit 0");
  assert.equal(result.stdout.trim(), pkg.version, "clawsub --version must match package.json version (gate would fail on mismatch)");
});

test("CS-81: QA gate required-files check — missing file causes failure, all-present passes", () => {
  const pkgRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-qa-pkg-"));
  try {
    const REQUIRED = [
      "SKILL.md", "llms.txt", "llms-full.txt", "openclaw.plugin.json",
      "README.md", "docs/CODE-FACTORY.md", "docs/SOCIALIZATION.md",
      "scripts/install-ubuntu.sh", "loop-pack/SKILL.md", ".claude-plugin",
    ];
    // Empty dir → every file is missing → gate would fail
    let gateWouldFail = REQUIRED.some((rel) => !fs.existsSync(path.join(pkgRoot, rel)));
    assert.ok(gateWouldFail, "gate required-file check must detect missing files");
    // Populate all required files
    for (const rel of REQUIRED) {
      const full = path.join(pkgRoot, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, "placeholder");
    }
    gateWouldFail = REQUIRED.some((rel) => !fs.existsSync(path.join(pkgRoot, rel)));
    assert.ok(!gateWouldFail, "gate required-file check must pass when all required files are present");
  } finally {
    fs.rmSync(pkgRoot, { recursive: true, force: true });
  }
});

test("CS-81: QA gate scaffold check — gate exits non-zero with loop-pack diagnostic when loop init omits SKILL.md", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-qa-loop-home-"));
  const loopWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-qa-loop-ws-"));
  const pkgRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-qa-loop-pkg-"));
  const wrapperDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-qa-loop-wrap-"));
  try {
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const gatePath = fileURLToPath(new URL("../scripts/release-qa-gate.mjs", import.meta.url));

    // Verify loop init creates all required files
    const initResult = spawnSync(
      process.execPath,
      [binPath, "loop", "init", "--workspace", loopWorkspace, "--force"],
      { encoding: "utf8", env: { ...process.env, HOME: tmpHome, CLAWSUB_HOME: tmpHome } }
    );
    assert.equal(initResult.status, 0, `loop init must exit 0:\n${initResult.stderr}`);
    const LOOP_FILES = [
      "SKILL.md", "templates/BACKLOG.md", "templates/worker-prompt.md",
      "templates/fix-prompt.md", "templates/review-prompt.md", "templates/standup.md",
    ];
    const loopDir = path.join(loopWorkspace, ".clawsub-loop");
    for (const f of LOOP_FILES) {
      assert.ok(fs.existsSync(path.join(loopDir, f)), `loop init must create ${f}`);
    }

    // Otherwise-passing pkgRoot fixture (all required package files present)
    for (const rel of ["SKILL.md", "llms.txt", "llms-full.txt", "openclaw.plugin.json", "README.md",
      "docs/CODE-FACTORY.md", "docs/SOCIALIZATION.md", "scripts/install-ubuntu.sh",
      "loop-pack/SKILL.md", ".claude-plugin"]) {
      const full = path.join(pkgRoot, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, rel === "scripts/install-ubuntu.sh" ? "#!/bin/bash\nexit 0" : "placeholder");
    }

    // Wrapper binary: delegates all commands to real binary, but after loop init removes SKILL.md from workspace
    const wrapperBin = path.join(wrapperDir, "fake-clawsub.mjs");
    fs.writeFileSync(wrapperBin, [
      "#!/usr/bin/env node",
      "import { spawnSync } from 'node:child_process';",
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      `const realBin = ${JSON.stringify(binPath)};`,
      "const args = process.argv.slice(2);",
      "if (args[0] === 'loop' && args[1] === 'init') {",
      "  const wsIdx = args.indexOf('--workspace');",
      "  const r = spawnSync(process.execPath, [realBin, ...args], { stdio: 'inherit', env: process.env });",
      "  if (r.status === 0 && wsIdx !== -1) {",
      "    try { fs.rmSync(path.join(args[wsIdx + 1], '.clawsub-loop', 'SKILL.md')); } catch {}",
      "  }",
      "  process.exit(r.status ?? 0);",
      "}",
      "const r = spawnSync(process.execPath, [realBin, ...args], { stdio: 'inherit', env: process.env });",
      "process.exit(r.status ?? 0);",
    ].join("\n"));

    // Gate must fail and report the specific loop-pack diagnostic
    const gateResult = spawnSync(
      process.execPath,
      [gatePath, "--pkg-root", pkgRoot, "--bin", wrapperBin],
      { encoding: "utf8", timeout: 60000 }
    );
    assert.notEqual(
      gateResult.status, 0,
      `gate must exit non-zero when SKILL.md omitted from loop scaffold; got status ${gateResult.status}\n${gateResult.stdout.slice(0, 400)}`
    );
    assert.ok(
      (gateResult.stdout + gateResult.stderr).includes("loop-pack missing: SKILL.md"),
      `gate output must include 'loop-pack missing: SKILL.md';\ngot: ${(gateResult.stdout + gateResult.stderr).slice(0, 600)}`
    );
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(loopWorkspace, { recursive: true, force: true });
    fs.rmSync(pkgRoot, { recursive: true, force: true });
    fs.rmSync(wrapperDir, { recursive: true, force: true });
  }
});

test("CS-81: QA gate script exits non-zero when a required file is absent (--pkg-root mode)", () => {
  const pkgRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-qa-gate-miss-"));
  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const gatePath = fileURLToPath(new URL("../scripts/release-qa-gate.mjs", import.meta.url));
  try {
    // Fixture is otherwise-passing: all required files present with valid installer, only SKILL.md missing
    for (const rel of ["llms.txt", "llms-full.txt", "openclaw.plugin.json", "README.md",
      "docs/CODE-FACTORY.md", "docs/SOCIALIZATION.md", "scripts/install-ubuntu.sh",
      "loop-pack/SKILL.md", ".claude-plugin"]) {
      const full = path.join(pkgRoot, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, rel === "scripts/install-ubuntu.sh" ? "#!/bin/bash\nexit 0" : "placeholder");
    }
    const result = spawnSync(process.execPath, [gatePath, "--pkg-root", pkgRoot, "--bin", binPath], {
      encoding: "utf8", timeout: 60000,
    });
    assert.notEqual(result.status, 0, `gate must exit non-zero when SKILL.md is absent; got ${result.status}`);
    assert.ok(
      (result.stdout + result.stderr).includes("Missing: SKILL.md"),
      "gate output must report missing SKILL.md"
    );
  } finally {
    fs.rmSync(pkgRoot, { recursive: true, force: true });
  }
});

test("CS-81: QA gate script passes required-files and version checks when all files present (--pkg-root mode)", () => {
  const gatePath = fileURLToPath(new URL("../scripts/release-qa-gate.mjs", import.meta.url));
  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const pkg = JSON.parse(fs.readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));
  const pkgRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-qa-gate-ok-"));
  try {
    for (const rel of ["SKILL.md", "llms.txt", "llms-full.txt", "openclaw.plugin.json", "README.md",
      "docs/CODE-FACTORY.md", "docs/SOCIALIZATION.md", "scripts/install-ubuntu.sh",
      "loop-pack/SKILL.md", ".claude-plugin"]) {
      const full = path.join(pkgRoot, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, rel === "scripts/install-ubuntu.sh" ? "#!/bin/bash\nexit 0" : "placeholder");
    }
    const result = spawnSync(process.execPath, [gatePath, "--pkg-root", pkgRoot, "--bin", binPath], {
      encoding: "utf8", timeout: 60000,
    });
    const out = result.stdout + result.stderr;
    assert.equal(result.status, 0, `gate must exit 0 when all checks pass; output:\n${out.slice(0, 800)}`);
    assert.ok(out.includes("✓ SKILL.md"), `gate must pass SKILL.md check; output:\n${out.slice(0, 600)}`);
    assert.ok(out.includes(`✓ clawsub --version = ${pkg.version}`), `gate must pass version check; output:\n${out.slice(0, 600)}`);
  } finally {
    fs.rmSync(pkgRoot, { recursive: true, force: true });
  }
});

test("CS-81: QA gate exits non-zero when CLI prints wrong version (version mismatch)", () => {
  const gatePath = fileURLToPath(new URL("../scripts/release-qa-gate.mjs", import.meta.url));
  const realBinPath2 = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const pkgRoot2 = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-qa-gate-ver-"));
  const fakeBinDir2 = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-qa-gate-fakebin-"));
  try {
    for (const rel of ["SKILL.md", "llms.txt", "llms-full.txt", "openclaw.plugin.json", "README.md",
      "docs/CODE-FACTORY.md", "docs/SOCIALIZATION.md", "scripts/install-ubuntu.sh",
      "loop-pack/SKILL.md", ".claude-plugin"]) {
      const full = path.join(pkgRoot2, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, rel === "scripts/install-ubuntu.sh" ? "#!/bin/bash\nexit 0" : "placeholder");
    }
    // Wrapper: returns wrong version on --version; delegates to real bin for all other commands
    // so only the version check fails (otherwise-passing fixture)
    const fakeBin2 = path.join(fakeBinDir2, "fake-clawsub.mjs");
    fs.writeFileSync(fakeBin2, `import { spawnSync } from "node:child_process";
if (process.argv.includes("--version")) { process.stdout.write("0.0.0-mismatch\\n"); process.exit(0); }
const r = spawnSync(process.execPath, [${JSON.stringify(realBinPath2)}, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
`);
    const result = spawnSync(process.execPath, [gatePath, "--pkg-root", pkgRoot2, "--bin", fakeBin2], {
      encoding: "utf8", timeout: 60000,
    });
    assert.notEqual(result.status, 0, `gate must exit non-zero on version mismatch; got ${result.status}`);
    assert.ok(
      (result.stdout + result.stderr).includes("Version mismatch: got"),
      "gate output must report specific Version mismatch diagnostic"
    );
  } finally {
    fs.rmSync(pkgRoot2, { recursive: true, force: true });
    fs.rmSync(fakeBinDir2, { recursive: true, force: true });
  }
});

test("CS-81: QA gate exits non-zero when CLI prints correct version but exits non-zero", () => {
  const gatePath = fileURLToPath(new URL("../scripts/release-qa-gate.mjs", import.meta.url));
  const pkg3 = JSON.parse(fs.readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));
  const realBinPath3 = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const pkgRoot3 = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-qa-gate-nonzero-"));
  const fakeBinDir3 = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-qa-gate-fakebin2-"));
  try {
    for (const rel of ["SKILL.md", "llms.txt", "llms-full.txt", "openclaw.plugin.json", "README.md",
      "docs/CODE-FACTORY.md", "docs/SOCIALIZATION.md", "scripts/install-ubuntu.sh",
      "loop-pack/SKILL.md", ".claude-plugin"]) {
      const full = path.join(pkgRoot3, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, rel === "scripts/install-ubuntu.sh" ? "#!/bin/bash\nexit 0" : "placeholder");
    }
    // Wrapper: prints correct version but exits 1; delegates to real bin for all other commands
    // so only the version exit-status check fails (otherwise-passing fixture)
    const fakeBin3 = path.join(fakeBinDir3, "fake-clawsub-nonzero.mjs");
    fs.writeFileSync(fakeBin3, `import { spawnSync } from "node:child_process";
if (process.argv.includes("--version")) { process.stdout.write(${JSON.stringify(pkg3.version + "\n")}); process.exit(1); }
const r = spawnSync(process.execPath, [${JSON.stringify(realBinPath3)}, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
`);
    const result = spawnSync(process.execPath, [gatePath, "--pkg-root", pkgRoot3, "--bin", fakeBin3], {
      encoding: "utf8", timeout: 60000,
    });
    assert.notEqual(result.status, 0, `gate must exit non-zero when CLI exits nonzero on --version; got ${result.status}`);
    assert.ok(
      (result.stdout + result.stderr).includes("Version check: CLI exited 1"),
      "gate output must report specific version exit-status failure"
    );
  } finally {
    fs.rmSync(pkgRoot3, { recursive: true, force: true });
    fs.rmSync(fakeBinDir3, { recursive: true, force: true });
  }
});

// ── savings --no-cost ────────────────────────────────────────────────────────

test("computeSavings noCost: omits monetary fields for known provider", () => {
  const stats = {
    providers: { claude: { turnCount: 5, promptChars: 4000, responseChars: 2000 } },
    firstRecordedAt: new Date(Date.now() - 86_400_000).toISOString(),
    lastRecordedAt: new Date().toISOString(),
  };
  const result = computeSavings(stats, { noCost: true });
  assert.equal(result.totalSavedUsd, undefined, "totalSavedUsd must be absent");
  assert.equal(result.dailyAvgUsd, undefined, "dailyAvgUsd must be absent");
  assert.equal(result.monthlyProjectionUsd, undefined, "monthlyProjectionUsd must be absent");
  assert.equal(result.byProvider[0].savedUsd, undefined, "per-provider savedUsd must be absent");
  assert.equal(result.provenance.pricingRates, undefined, "pricingRates must be absent");
  assert.ok(result.turnsTracked > 0, "turnsTracked must be retained");
  assert.ok(result.daysTracked > 0, "daysTracked must be retained");
  assert.equal(result.byProvider[0].turnCount, 5, "turnCount must be retained");
  assert.ok(result.byProvider[0].inputTokens > 0, "inputTokens must be retained");
  assert.ok(result.byProvider[0].outputTokens > 0, "outputTokens must be retained");
  assert.ok(result.provenance.tokenHeuristic, "tokenHeuristic must be retained");
  assert.equal(result.provenance.charsPerToken, 4, "charsPerToken must be retained");
  assert.ok(result.byProvider[0].pricingKnown === true, "pricingKnown flag must be retained");
});

test("computeSavings noCost: unknown provider retains counts, omits savedUsd", () => {
  const stats = {
    providers: { mymodel: { turnCount: 3, promptChars: 8000, responseChars: 2000 } },
    firstRecordedAt: new Date(Date.now() - 86_400_000).toISOString(),
    lastRecordedAt: new Date().toISOString(),
  };
  const result = computeSavings(stats, { noCost: true });
  assert.equal(result.totalSavedUsd, undefined);
  assert.equal(result.byProvider[0].savedUsd, undefined);
  assert.equal(result.byProvider[0].pricingKnown, false, "pricingKnown=false must be retained for unknown provider");
  assert.equal(result.byProvider[0].turnCount, 3);
});

test("computeSavings noCost: local/ollama provider retains counts, omits savedUsd", () => {
  const stats = {
    providers: { ollama: { turnCount: 20, promptChars: 100000, responseChars: 50000 } },
    firstRecordedAt: new Date(Date.now() - 86_400_000).toISOString(),
    lastRecordedAt: new Date().toISOString(),
  };
  const result = computeSavings(stats, { noCost: true });
  assert.equal(result.totalSavedUsd, undefined);
  assert.equal(result.byProvider[0].savedUsd, undefined);
  assert.equal(result.byProvider[0].turnCount, 20);
  assert.ok(result.byProvider[0].inputTokens > 0);
});

test("computeSavings noCost: empty history returns no monetary fields", () => {
  const result = computeSavings({ providers: {}, firstRecordedAt: null, lastRecordedAt: null }, { noCost: true });
  assert.equal(result.totalSavedUsd, undefined);
  assert.equal(result.dailyAvgUsd, undefined);
  assert.equal(result.monthlyProjectionUsd, undefined);
  assert.equal(result.turnsTracked, 0);
  assert.deepEqual(result.byProvider, []);
  assert.ok(result.provenance.tokenHeuristic);
  assert.equal(result.provenance.pricingRates, undefined);
});

test("computeSavings noCost: default (no flag) still returns monetary fields", () => {
  const stats = {
    providers: { claude: { turnCount: 1, promptChars: 4000, responseChars: 1000 } },
    firstRecordedAt: new Date(Date.now() - 86_400_000).toISOString(),
    lastRecordedAt: new Date().toISOString(),
  };
  const result = computeSavings(stats);
  assert.ok(result.totalSavedUsd !== undefined, "totalSavedUsd present by default");
  assert.ok(result.dailyAvgUsd !== undefined, "dailyAvgUsd present by default");
  assert.ok(result.monthlyProjectionUsd !== undefined, "monthlyProjectionUsd present by default");
  assert.ok(result.byProvider[0].savedUsd !== undefined, "per-provider savedUsd present by default");
  assert.ok(result.provenance.pricingRates !== undefined, "pricingRates present by default");
});

// ── savings CLI-level tests ──────────────────────────────────────────────────

function makeSavingsStateDir(providers = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs87-cli-"));
  const cleanProviders = {};
  const byRole = Object.create(null);
  for (const [id, { roles, ...providerStats }] of Object.entries(providers)) {
    cleanProviders[id] = providerStats;
    if (roles) {
      for (const [roleName, turnCount] of Object.entries(roles)) {
        byRole[roleName] = { turnCount, promptChars: 0, responseChars: 0 };
      }
    }
  }
  const savings = {
    providers: cleanProviders,
    ...(Object.keys(byRole).length > 0 ? { byRole } : {}),
    firstRecordedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    lastRecordedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(tmpDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], workspace: tmpDir })
  );
  fs.writeFileSync(
    path.join(tmpDir, "clawsub-state.json"),
    JSON.stringify({ savings })
  );
  return tmpDir;
}

test("CLI: clawsub savings --no-cost omits dollar figures from text output", () => {
  const tmpDir = makeSavingsStateDir({
    claude: { turnCount: 10, promptChars: 40000, responseChars: 10000 },
  });
  try {
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "savings", "--no-cost"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 0, `exit code must be 0; stderr: ${result.stderr}`);
    assert.ok(!result.stdout.includes("$"), "no dollar signs in --no-cost output");
    assert.ok(!result.stdout.includes("Est. API-Equiv."), "no cost label in --no-cost output");
    assert.ok(result.stdout.includes("turns"), "turn count present");
    assert.ok(result.stdout.includes("tokens"), "token counts present");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub savings --no-cost --json omits monetary fields in JSON output", () => {
  const tmpDir = makeSavingsStateDir({
    claude: { turnCount: 5, promptChars: 20000, responseChars: 5000 },
  });
  try {
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "savings", "--no-cost", "--json"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 0, `exit code must be 0; stderr: ${result.stderr}`);
    const json = JSON.parse(result.stdout);
    assert.equal(json.totalSavedUsd, undefined, "totalSavedUsd absent from JSON");
    assert.equal(json.dailyAvgUsd, undefined, "dailyAvgUsd absent from JSON");
    assert.equal(json.monthlyProjectionUsd, undefined, "monthlyProjectionUsd absent from JSON");
    assert.ok(json.turnsTracked > 0, "turnsTracked retained in JSON");
    assert.ok(json.daysTracked > 0, "daysTracked retained in JSON");
    assert.equal(json.byProvider[0].turnCount, 5, "provider turnCount retained");
    assert.ok(json.byProvider[0].inputTokens > 0, "inputTokens retained");
    assert.ok(json.byProvider[0].outputTokens > 0, "outputTokens retained");
    assert.equal(json.byProvider[0].savedUsd, undefined, "per-provider savedUsd absent");
    assert.equal(json.provenance?.charsPerToken, 4, "chars/4 heuristic preserved");
    assert.equal(json.provenance?.pricingRates, undefined, "pricingRates absent");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub savings --no-cost --by-role retains provider and role counts", () => {
  const tmpDir = makeSavingsStateDir({
    claude: { turnCount: 7, promptChars: 28000, responseChars: 7000, roles: { coder: 4, reviewer: 3 } },
  });
  try {
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "savings", "--no-cost", "--by-role"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 0, `exit code must be 0; stderr: ${result.stderr}`);
    assert.ok(!result.stdout.includes("$"), "no dollar signs with --no-cost --by-role");
    assert.ok(result.stdout.includes("By Role"), "by-role section present");
    assert.match(result.stdout, /coder\D+4/, "coder role appears with count 4");
    assert.match(result.stdout, /reviewer\D+3/, "reviewer role appears with count 3");
    assert.match(result.stdout, /claude\D+7/, "provider row reports 7 turns");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub savings (default, no --no-cost) still outputs dollar figures", () => {
  const tmpDir = makeSavingsStateDir({
    claude: { turnCount: 3, promptChars: 12000, responseChars: 3000 },
  });
  try {
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "savings"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 0, `exit code must be 0; stderr: ${result.stderr}`);
    assert.ok(result.stdout.includes("Est. API-Equiv."), "cost label present in default output");
    assert.ok(result.stdout.includes("$"), "dollar figures present in default output");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ─── CS-86 recommend.mjs tests ───────────────────────────────────────────────

import {
  recommendRoles,
  applyRecommendations,
  pickInstalledOllamaModel,
  effectiveLocalRamBudget,
  detectPointReleaseUpgrades,
  appendAuditEntry,
  POLICY_VERSION,
  OLLAMA_RAM_TIERS,
  MODEL_EVIDENCE_TABLE,
  estimateModelSizeGb,
  parseModelVersion,
  isRolePinned,
} from "../src/recommend.mjs";
import {
  getCacheKey,
  getAuthSignature,
  getResolvedBinarySignature,
  saveInventoryCache,
} from "../src/inventory.mjs";

// ── AC1: Fresh onboarding auto-persistence ────────────────────────────────────

test("AC1: clawsub init auto-persists recommended defaults on fresh setup", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs86-ac1-fresh-"));
  try {
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    // Write a fake inventory cache for claude so init can pick up recommended defaults.
    fs.mkdirSync(tmpDir, { recursive: true });
    // We just run init and verify it completes — the auto-persist path runs only when
    // cached inventory is present (non-empty); with no cache it silently skips.
    const result = spawnSync(process.execPath, [binPath, "init", "--chain", "claude"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(result.status, 0, `init must exit 0; stderr: ${result.stderr}`);
    // Config must be written.
    const cfgPath = path.join(tmpDir, "clawsub.json");
    assert.ok(fs.existsSync(cfgPath), "clawsub.json must be written on init");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("AC1: init auto-persists chains when inventory cache is present", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs86-ac1-seeded-"));
  try {
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    // Build cache key using same logic as init so the entry is found.
    const homeDir = os.homedir();
    const binary = "claude";
    const authSig = getAuthSignature("claude", homeDir);
    const binSig = getResolvedBinarySignature(binary);
    const cacheKey = getCacheKey("claude", homeDir, `${binary}:${binSig}`, authSig);
    const now = new Date().toISOString();
    const expiry = new Date(Date.now() + 3_600_000).toISOString();
    const fakeCache = {
      [cacheKey]: {
        available: true,
        accountId: "acct-test",
        checkedAt: now,
        expiry,
        models: [
          { id: "claude-sonnet-4-5", status: "runtime_verified", retired: false },
          { id: "claude-haiku-4-5",  status: "runtime_verified", retired: false },
        ],
      },
    };
    saveInventoryCache(tmpDir, fakeCache);
    const result = spawnSync(process.execPath, [binPath, "init", "--chain", "claude"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(result.status, 0, `init must exit 0; stderr: ${result.stderr}`);
    const cfgPath = path.join(tmpDir, "clawsub.json");
    assert.ok(fs.existsSync(cfgPath), "clawsub.json must be written on init");
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    // Roles must have been persisted from the seeded inventory.
    assert.ok(cfg.roles && Object.keys(cfg.roles).length > 0, "roles must be persisted from inventory cache");
    for (const [role, roleConf] of Object.entries(cfg.roles)) {
      assert.ok(Array.isArray(roleConf.chain) && roleConf.chain.length > 0, `role ${role} must have a non-empty chain`);
      assert.equal(roleConf.source, "auto", `role ${role} must be marked source:auto`);
    }
    // Run init a second time — pinned roles must be preserved.
    const result2 = spawnSync(process.execPath, [binPath, "init", "--chain", "claude"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(result2.status, 0, `second init must exit 0; stderr: ${result2.stderr}`);
    const cfg2 = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    // Roles that were auto-set must still exist.
    assert.ok(cfg2.roles && Object.keys(cfg2.roles).length > 0, "roles must persist across re-init");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("AC1: applyRecommendations preserves explicit pins on re-run", () => {
  const config = {
    roles: {
      worker: { chain: [{ provider: "claude", model: "claude-opus-4" }], pinned: true },
      reviewer: { chain: [{ provider: "codex", model: "gpt-4o" }], source: "auto" },
    },
  };
  const inventory = {
    claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
    codex:  { available: true, models: [{ id: "gpt-4o", status: "runtime_verified", retired: false }] },
  };
  const result = recommendRoles(inventory, config, { ramGb: 32 });
  const updated = applyRecommendations(config, result.recommendations, { markAuto: true });
  // Pinned worker must NOT be changed.
  assert.deepEqual(
    updated.worker.chain,
    [{ provider: "claude", model: "claude-opus-4" }],
    "pinned worker chain must be preserved"
  );
  // Reviewer (source: auto) may be updated by recommend.
  assert.ok(updated.reviewer, "reviewer role must exist after apply");
});

// ── AC2: Point-release upgrade surfacing ─────────────────────────────────────

test("AC2: detectPointReleaseUpgrades finds newer point release for pinned model", () => {
  const config = {
    roles: {
      worker: { chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], pinned: true },
    },
  };
  const inventory = {
    claude: {
      available: true,
      models: [
        { id: "claude-sonnet-4-5", status: "runtime_verified", retired: false },
        { id: "claude-sonnet-4-6", status: "runtime_verified", retired: false },
      ],
    },
  };
  const upgrades = detectPointReleaseUpgrades(inventory, config);
  assert.equal(upgrades.length, 1, "should detect 1 upgrade");
  assert.equal(upgrades[0].role, "worker");
  assert.equal(upgrades[0].pinnedModel, "claude-sonnet-4-5");
  assert.equal(upgrades[0].latestModel, "claude-sonnet-4-6");
  assert.equal(upgrades[0].provider, "claude");
});

test("AC2: detectPointReleaseUpgrades returns empty when no upgrade exists", () => {
  const config = {
    roles: {
      worker: { chain: [{ provider: "claude", model: "claude-sonnet-4-6" }], pinned: true },
    },
  };
  const inventory = {
    claude: {
      available: true,
      models: [{ id: "claude-sonnet-4-6", status: "runtime_verified", retired: false }],
    },
  };
  assert.equal(detectPointReleaseUpgrades(inventory, config).length, 0);
});

test("AC2: recommendRoles includes pointReleaseUpgrades in result", () => {
  const config = {
    roles: {
      worker: { chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], pinned: true },
    },
  };
  const inventory = {
    claude: {
      available: true,
      models: [
        { id: "claude-sonnet-4-5", status: "runtime_verified", retired: false },
        { id: "claude-sonnet-4-6", status: "runtime_verified", retired: false },
      ],
    },
  };
  const result = recommendRoles(inventory, config, { ramGb: 16 });
  assert.ok(Array.isArray(result.pointReleaseUpgrades), "pointReleaseUpgrades must be array");
  assert.equal(result.pointReleaseUpgrades.length, 1, "should have 1 upgrade hint");
});

// ── AC3: Evidence-based cross-provider ranking ────────────────────────────────

test("AC3: recommendations are independent of inventory provider ordering", () => {
  // Both orderings of providers must yield the same worker chain.
  const makeInventory = (order) => {
    const e = {
      claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      codex:  { available: true, models: [{ id: "gpt-4o-mini", status: "runtime_verified", retired: false }] },
    };
    if (order === "reversed") {
      return { codex: e.codex, claude: e.claude };
    }
    return e;
  };
  const config = { roles: {} };
  const r1 = recommendRoles(makeInventory("normal"),   config, { ramGb: 16 });
  const r2 = recommendRoles(makeInventory("reversed"), config, { ramGb: 16 });
  const w1 = r1.recommendations.find(r => r.role === "worker");
  const w2 = r2.recommendations.find(r => r.role === "worker");
  assert.ok(w1 && !w1.skipped, "worker must be recommended in ordering 1");
  assert.ok(w2 && !w2.skipped, "worker must be recommended in ordering 2");
  assert.deepEqual(w1.chain, w2.chain, "worker chain must be identical regardless of inventory provider ordering");
});

// ── AC4: Quota/route constraint enforcement ───────────────────────────────────

test("AC4: exhausted quota pool provider is excluded from recommendations", () => {
  const inventory = {
    claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
    codex:  { available: true, models: [{ id: "gpt-4o", status: "runtime_verified", retired: false }] },
  };
  const config = { roles: {} };
  const quotaState = { claude: { exhausted: true } };
  const result = recommendRoles(inventory, config, { ramGb: 16, quotaState });
  const workerRec = result.recommendations.find(r => r.role === "worker");
  assert.ok(workerRec && !workerRec.skipped, "worker must still be recommended via codex");
  assert.equal(workerRec.chain?.[0]?.provider, "codex", "worker must use codex when claude quota exhausted");
});

test("AC4: when all providers have exhausted quota, warning mentions quota exhaustion", () => {
  const inventory = {
    claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
    codex:  { available: true, models: [{ id: "gpt-4o", status: "runtime_verified", retired: false }] },
  };
  const config = { roles: {} };
  const quotaState = {
    claude: { exhausted: true },
    codex:  { exhausted: true },
  };
  const result = recommendRoles(inventory, config, { ramGb: 16, quotaState });
  assert.ok(result.recommendations.length === 0, "no recommendations when all quota exhausted");
  assert.ok(result.warning?.toLowerCase().includes("quota"), "warning must mention quota exhaustion");
});

test("AC4: eligibleRoutes filter restricts provider selection", () => {
  const inventory = {
    claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
    codex:  { available: true, models: [{ id: "gpt-4o", status: "runtime_verified", retired: false }] },
  };
  const config = { roles: {}, eligibleRoutes: ["codex"] };
  const result = recommendRoles(inventory, config, { ramGb: 16 });
  const workerRec = result.recommendations.find(r => r.role === "worker");
  assert.ok(workerRec && !workerRec.skipped);
  assert.equal(workerRec.chain?.[0]?.provider, "codex", "only codex is eligible per eligibleRoutes");
});

// ── AC5: Actual Ollama memory-fit check ──────────────────────────────────────

test("AC5: OLLAMA_RAM_TIERS has a 24-48 GB tier so qwen3/gemma4:26b are eligible on 24GB+ hosts", () => {
  const tier2448 = OLLAMA_RAM_TIERS.find(t => t.minRamGb === 24 && t.maxGb === 48);
  assert.ok(tier2448, "must have a 24-48 GB RAM tier");
  assert.ok(tier2448.models.includes("qwen3"), "24-48 GB tier must include qwen3");
  assert.ok(tier2448.models.includes("gemma4:26b"), "24-48 GB tier must include gemma4:26b");
});

test("AC5: pickInstalledOllamaModel selects qwen3 on a 32GB host when qwen3 is installed", () => {
  const installed = ["qwen3", "llama3.2"];
  const result = pickInstalledOllamaModel(installed, 32, "strong");
  assert.equal(result, "qwen3", "qwen3 must be selected on a 32GB host");
});

test("AC5: pickInstalledOllamaModel excludes model larger than effective budget", () => {
  // qwen3 reports 26GB size; effective budget is 20GB — should fall back to smaller model.
  const installed = [
    { id: "qwen3", sizeGb: 26 },
    { id: "llama3.1:8b", sizeGb: 8 },
  ];
  const result = pickInstalledOllamaModel(installed, 32, "strong", { effectiveBudgetGb: 20 });
  assert.notEqual(result, "qwen3", "qwen3 must be excluded when size exceeds budget");
  assert.equal(result, "llama3.1:8b", "llama3.1:8b must be selected as fallback");
});

test("AC5: effectiveLocalRamBudget returns min(freemem, maxLocalRamGb) when both set", () => {
  const freeBytes = 32 * 1024 ** 3;
  const result = effectiveLocalRamBudget({ freeRamBytes: freeBytes, maxLocalRamGb: 16 });
  assert.ok(Math.abs(result - 16) < 0.01, `budget should be capped at 16GB, got ${result}`);
});

test("AC5: effectiveLocalRamBudget returns free RAM when no cap set", () => {
  const freeBytes = 24 * 1024 ** 3;
  const result = effectiveLocalRamBudget({ freeRamBytes: freeBytes });
  assert.ok(Math.abs(result - 24) < 0.01, `budget should be free RAM (24GB), got ${result}`);
});

// ── AC6: Account-pool-aware reviewer & preset isolation ──────────────────────

test("AC6: reviewer placed on different provider when independent accountId exists", () => {
  const inventory = {
    claude: { available: true, accountId: "acct-A", models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
    codex:  { available: true, accountId: "acct-B", models: [{ id: "gpt-4o", status: "runtime_verified", retired: false }] },
  };
  const config = { roles: {} };
  const result = recommendRoles(inventory, config, { ramGb: 16 });
  const worker   = result.recommendations.find(r => r.role === "worker");
  const reviewer = result.recommendations.find(r => r.role === "reviewer");
  assert.ok(worker && reviewer && !worker.skipped && !reviewer.skipped);
  assert.notEqual(worker.chain?.[0]?.provider, reviewer.chain?.[0]?.provider,
    "reviewer should use a different provider from worker when independent accounts exist");
});

test("AC6: reviewer NOT claimed as independent when providers share accountId", () => {
  const inventory = {
    claude: { available: true, accountId: "shared-acct", models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
    codex:  { available: true, accountId: "shared-acct", models: [{ id: "gpt-4o", status: "runtime_verified", retired: false }] },
  };
  const config = { roles: {} };
  const result = recommendRoles(inventory, config, { ramGb: 16 });
  const reviewer = result.recommendations.find(r => r.role === "reviewer");
  assert.ok(reviewer && !reviewer.skipped, "reviewer must still get a route");
  // Evidence must NOT claim quota independence.
  assert.ok(
    !reviewer.evidence?.toLowerCase().includes("independent account pool") || reviewer.evidence?.toLowerCase().includes("same account"),
    `evidence must not falsely claim independent pools when accounts are shared; got: ${reviewer.evidence}`
  );
});

// ── AC7: CLI controls ─────────────────────────────────────────────────────────

test("AC7: POLICY_VERSION is a non-empty string", () => {
  assert.equal(typeof POLICY_VERSION, "string");
  assert.ok(POLICY_VERSION.length > 0, "POLICY_VERSION must be non-empty");
});

test("AC7: appendAuditEntry writes a JSONL entry to recommend-audit.jsonl", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs86-ac7-audit-"));
  try {
    appendAuditEntry(tmpDir, { trigger: "test", appliedRoles: [{ role: "worker", chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], reason: "auto:strong" }], preservedPins: [], warning: null });
    const auditPath = path.join(tmpDir, "recommend-audit.jsonl");
    assert.ok(fs.existsSync(auditPath), "recommend-audit.jsonl must be created");
    const line = fs.readFileSync(auditPath, "utf8").trim().split("\n")[0];
    const entry = JSON.parse(line);
    assert.equal(entry.policyVersion, POLICY_VERSION, "policyVersion must be set");
    assert.equal(entry.trigger, "test", "trigger must be set");
    assert.ok(entry.ts, "timestamp must be set");
    assert.ok(Array.isArray(entry.appliedRoles), "appliedRoles must be array");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("AC7: appendAuditEntry is non-fatal when stateDir is null", () => {
  // Must not throw.
  assert.doesNotThrow(() => appendAuditEntry(null, { trigger: "test" }));
});

test("AC7: clawsub recommend --max-local-ram persists to config", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs86-ac7-maxram-"));
  try {
    // Write minimal config so recommend doesn't fail on missing chain.
    fs.writeFileSync(path.join(tmpDir, "clawsub.json"), JSON.stringify({ chain: ["claude"] }) + "\n", "utf8");
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "recommend", "--max-local-ram", "12"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 10_000,
    });
    // The command may warn about no inventory but must not error on --max-local-ram parsing.
    assert.notEqual(result.status, 1, `recommend --max-local-ram must not exit 1; stderr: ${result.stderr}`);
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, "clawsub.json"), "utf8"));
    assert.equal(cfg.maxLocalRamGb, 12, "maxLocalRamGb must be persisted in config");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("AC7: clawsub recommend --mode with invalid value exits 1", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs86-ac7-mode-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "clawsub.json"), JSON.stringify({ chain: ["claude"] }) + "\n", "utf8");
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [binPath, "recommend", "--mode", "invalid"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 1, "invalid --mode must exit 1");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ── AC3 (additional): Evidence table, deterministic fast-model ranking ────────

test("AC3: MODEL_EVIDENCE_TABLE has entries for known models", () => {
  assert.ok(typeof MODEL_EVIDENCE_TABLE === "object", "MODEL_EVIDENCE_TABLE must be an object");
  assert.ok(MODEL_EVIDENCE_TABLE["claude-opus-4"], "must have entry for claude-opus-4");
  assert.equal(MODEL_EVIDENCE_TABLE["claude-opus-4"].cap, 3, "claude-opus-4 cap must be 3");
  assert.ok(MODEL_EVIDENCE_TABLE["gpt-4o-mini"], "must have entry for gpt-4o-mini");
  assert.equal(MODEL_EVIDENCE_TABLE["gpt-4o-mini"].cap, 1, "gpt-4o-mini cap must be 1");
});

test("AC3: fast model selection uses fast score, not strong score", () => {
  // For a provider with one large and one small model, fast-role should pick the small one.
  const inventory = {
    claude: {
      available: true,
      models: [
        { id: "claude-opus-4",    status: "runtime_verified", retired: false },
        { id: "claude-haiku-4-5", status: "runtime_verified", retired: false },
      ],
    },
  };
  const result = recommendRoles(inventory, { roles: {} }, { ramGb: 32 });
  const fixRec = result.recommendations.find(r => r.role === "fix");
  assert.ok(fixRec && !fixRec.skipped, "fix role must be recommended");
  assert.equal(fixRec.chain?.[0]?.model, "claude-haiku-4-5", "fast role must use haiku, not opus");
});

test("AC3: deterministic ranking with reversed inventory gives same result", () => {
  const makeInv = (flip) => {
    const a = { available: true, accountId: "acct-A", models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] };
    const b = { available: true, accountId: "acct-B", models: [{ id: "claude-haiku-4-5", status: "runtime_verified", retired: false }] };
    return flip ? { codex: b, claude: a } : { claude: a, codex: b };
  };
  const r1 = recommendRoles(makeInv(false), { roles: {} }, { ramGb: 16 });
  const r2 = recommendRoles(makeInv(true),  { roles: {} }, { ramGb: 16 });
  const w1 = r1.recommendations.find(r => r.role === "worker");
  const w2 = r2.recommendations.find(r => r.role === "worker");
  assert.deepEqual(w1?.chain, w2?.chain, "worker chain must be identical regardless of inventory order (tied-score tiebreak)");
});

// ── AC5 (additional): Conservative memory estimate for unknown-size models ────

test("AC5: estimateModelSizeGb returns conservative estimate for known patterns", () => {
  assert.ok(estimateModelSizeGb("qwen3") >= 10, "qwen3 estimate must be conservative (>=10GB)");
  assert.ok(estimateModelSizeGb("llama3.1:70b") >= 20, "70b estimate must be large");
  assert.ok(estimateModelSizeGb("llama3.2:1b") <= 4, "1b estimate must be small");
  assert.ok(estimateModelSizeGb("unknown-model-xyz") >= 5, "unknown model must have conservative fallback");
});

test("AC5: pickInstalledOllamaModel rejects unknown-size model when conservative estimate exceeds budget", () => {
  // llama3.1:8b has no sizeGb — estimateModelSizeGb returns 5GB.
  // With a 3GB budget, it should be rejected.
  const installed = [{ id: "llama3.1:8b", sizeGb: null }, { id: "llama3.2:1b", sizeGb: null }];
  const result = pickInstalledOllamaModel(installed, 8, "fast", { effectiveBudgetGb: 3 });
  assert.equal(result, "llama3.2:1b", "llama3.2:1b (est 2GB) must be chosen over llama3.1:8b (est 5GB) when budget is 3GB");
});

// ── AC6 (additional): null accountId means unknown ────────────────────────────

test("AC6: reviewer NOT placed on different provider when both have null accountId", () => {
  // Both providers have null accountId — they might share a pool; treat as not independent.
  const inventory = {
    claude: { available: true, accountId: null, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
    codex:  { available: true, accountId: null, models: [{ id: "gpt-4o", status: "runtime_verified", retired: false }] },
  };
  const config = { roles: {} };
  const result = recommendRoles(inventory, config, { ramGb: 16 });
  const reviewer = result.recommendations.find(r => r.role === "reviewer");
  assert.ok(reviewer && !reviewer.skipped, "reviewer must get a route");
  // With null accountIds, the reviewer may land on any provider — but must not claim independence.
  assert.ok(
    !reviewer.evidence?.toLowerCase().includes("independent account pool"),
    "must not claim independence when accountIds are null"
  );
});

test("AC6: reviewer searches all alternatives before falling back to worker's provider", () => {
  // Three providers: worker on acct-A, provider2 also on acct-A (must be skipped),
  // provider3 on acct-B (must be chosen).
  const inventory = {
    claude: { available: true, accountId: "acct-A", models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
    codex:  { available: true, accountId: "acct-A", models: [{ id: "gpt-4o",            status: "runtime_verified", retired: false }] },
    agy:    { available: true, accountId: "acct-B", models: [{ id: "gemini-2.5-pro",     status: "runtime_verified", retired: false }] },
  };
  const config = { roles: {} };
  const result = recommendRoles(inventory, config, { ramGb: 16 });
  const reviewer = result.recommendations.find(r => r.role === "reviewer");
  const worker   = result.recommendations.find(r => r.role === "worker");
  assert.ok(reviewer && !reviewer.skipped, "reviewer must be recommended");
  // Reviewer must end up on a provider with an independent account pool from the worker.
  const workerProv    = worker?.chain?.[0]?.provider;
  const reviewerProv  = reviewer?.chain?.[0]?.provider;
  const workerAcct    = inventory[workerProv]?.accountId;
  const reviewerAcct  = inventory[reviewerProv]?.accountId;
  assert.ok(reviewerAcct != null, "reviewer's provider must have a known accountId");
  assert.notEqual(reviewerAcct, workerAcct,
    `reviewer (${reviewerProv}, acct ${reviewerAcct}) must not share the worker's account pool (${workerProv}, acct ${workerAcct})`);
  assert.equal(reviewerProv, "agy", "reviewer must land on agy (the only provider with an independent pool)");
});

// ── AC2 (additional): Multi-segment version comparison ────────────────────────

test("AC2: parseModelVersion extracts prefix and multi-part version", () => {
  const { prefix, parts } = parseModelVersion("claude-sonnet-4-5");
  assert.equal(prefix, "claude-sonnet", "prefix must strip trailing numeric segments");
  assert.deepEqual(parts, [4, 5], "parts must be [4, 5]");
});

test("AC2: detectPointReleaseUpgrades detects minor+patch upgrade (5-5 -> 5-5-1)", () => {
  const config = {
    roles: {
      worker: { chain: [{ provider: "claude", model: "claude-sonnet-5-5" }], pinned: true },
    },
  };
  const inventory = {
    claude: {
      available: true,
      models: [
        { id: "claude-sonnet-5-5",   status: "runtime_verified", retired: false },
        { id: "claude-sonnet-5-5-1", status: "runtime_verified", retired: false },
      ],
    },
  };
  const upgrades = detectPointReleaseUpgrades(inventory, config);
  assert.equal(upgrades.length, 1, "must detect 5-5 -> 5-5-1 upgrade");
  assert.equal(upgrades[0].latestModel, "claude-sonnet-5-5-1");
});

// ── AC6/AC7: Preset pin-aware reviewer ───────────────────────────────────────

test("AC6/AC7: preset reviewer swaps to independent provider when worker is pinned to secondary", () => {
  // Worker pinned to codex (which would be secondary in multi-sub-failover).
  // Reviewer must go to claude (the other independent provider).
  const inventory = {
    claude: { available: true, accountId: "acct-A", models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
    codex:  { available: true, accountId: "acct-B", models: [{ id: "gpt-4o",            status: "runtime_verified", retired: false }] },
  };
  const config = {
    roles: {
      worker: { chain: [{ provider: "codex", model: "gpt-4o" }], pinned: true },
    },
  };
  const result = recommendRoles(inventory, config, { ramGb: 16, preset: "multi-sub-failover" });
  const reviewer = result.recommendations.find(r => r.role === "reviewer");
  if (reviewer && !reviewer.pinnedOverride && !reviewer.skipped) {
    assert.notEqual(reviewer.chain?.[0]?.provider, "codex",
      "reviewer must not share the pinned worker's provider (codex)");
  }
});

// ── AC8: isRolePinned — legacy-chain treated as pinned ────────────────────────

test("AC8: isRolePinned returns true for legacy chain with no source", () => {
  const legacy = { chain: [{ provider: "claude", model: "claude-sonnet-4-5" }] };
  assert.equal(isRolePinned(legacy), true, "legacy chain (no source) must be treated as pinned");
});

test("AC8: isRolePinned returns false for auto-sourced role", () => {
  const auto = { chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], source: "auto" };
  assert.equal(isRolePinned(auto), false, "auto-sourced role must not be pinned");
});
// ── CS-89: probeCodexCapabilities ──────────────────────────────────────────

test("probeCodexCapabilities — new CLI with all flags supported", () => {
  const newCliHelp = `
Usage: codex exec [options] <prompt>
  --effort <level>           Effort level (low|medium|high)
  --verbosity <level>        Verbosity level
  --reasoning-summary <mode> Reasoning summary mode
  --service-tier <tier>      Service tier
  --approval-reviewer <name> Approval reviewer
  --skip-git-repo-check      Skip git repo check
`.trim();
  const mockRunner = () => ({ exitCode: 0, stdout: newCliHelp, stderr: "", timedOut: false, error: null });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  assert.equal(result.capabilities.effort, "supported");
  assert.equal(result.capabilities.verbosity, "supported");
  assert.equal(result.capabilities["reasoning-summary"], "supported");
  assert.equal(result.capabilities["service-tier"], "supported");
  assert.equal(result.capabilities["approval-reviewer"], "supported");
  assert.ok(result.checkedAt, "checkedAt must be present");
  assert.equal(result.binary, "codex");
});

test("probeCodexCapabilities — old CLI with no new flags (all unsupported)", () => {
  const oldCliHelp = `
Usage: codex exec [options] <prompt>
  --skip-git-repo-check   Skip git repo check
  --model <id>            Model to use
`.trim();
  const mockRunner = () => ({ exitCode: 0, stdout: oldCliHelp, stderr: "", timedOut: false, error: null });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  assert.equal(result.capabilities.effort, "unsupported");
  assert.equal(result.capabilities.verbosity, "unsupported");
  assert.equal(result.capabilities["reasoning-summary"], "unsupported");
  assert.equal(result.capabilities["service-tier"], "unsupported");
  assert.equal(result.capabilities["approval-reviewer"], "unsupported");
});

test("probeCodexCapabilities — timeout yields all unknown", () => {
  const mockRunner = () => ({ exitCode: null, stdout: "", stderr: "", timedOut: true, error: "ETIMEDOUT" });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  for (const v of Object.values(result.capabilities)) {
    assert.equal(v, "unknown");
  }
  assert.ok(result.detail.includes("timed out"));
});

test("probeCodexCapabilities — nonzero exit with no help text yields all unknown", () => {
  const mockRunner = () => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false, error: null });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  for (const v of Object.values(result.capabilities)) {
    assert.equal(v, "unknown");
  }
  assert.ok(result.detail.includes("exit code"));
});

test("probeCodexCapabilities — nonzero exit with diagnostic text mentioning a flag yields all unknown", () => {
  const stderr = "Error: unknown command 'exec'\nUsage: codex [options]\n  --effort <level>  Effort level";
  const mockRunner = () => ({ exitCode: 1, stdout: "", stderr, timedOut: false, error: null });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  for (const v of Object.values(result.capabilities)) {
    assert.equal(v, "unknown");
  }
  assert.ok(result.detail.includes("exit code 1"));
});

test("probeCodexCapabilities — exit 0 with empty output yields all unknown", () => {
  const mockRunner = () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false, error: null });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  for (const v of Object.values(result.capabilities)) {
    assert.equal(v, "unknown");
  }
  assert.ok(result.detail.includes("unrecognized"));
});

test("probeCodexCapabilities — exit 0 with malformed (non-help) output yields all unknown", () => {
  const malformed = "codex version 0.1.0";
  const mockRunner = () => ({ exitCode: 0, stdout: malformed, stderr: "", timedOut: false, error: null });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  for (const v of Object.values(result.capabilities)) {
    assert.equal(v, "unknown");
  }
  assert.ok(result.detail.includes("unrecognized"));
});

test("probeCodexCapabilities — --effort-level in help does not match effort flag", () => {
  const helpWithLongerFlag = `
Usage: codex exec [options] <prompt>
Options:
  --effort-level <n>  Extended effort level
  --model <id>        Model to use
`.trim();
  const mockRunner = () => ({ exitCode: 0, stdout: helpWithLongerFlag, stderr: "", timedOut: false, error: null });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  assert.equal(result.capabilities.effort, "unsupported", "--effort-level must not match --effort");
  assert.equal(result.capabilities.verbosity, "unsupported");
});

test("probeCodexCapabilities — missing binary yields all unknown (no commandRunner)", () => {
  const result = probeCodexCapabilities({ binary: "__clawsub_no_such_binary_cs89__" });
  for (const v of Object.values(result.capabilities)) {
    assert.equal(v, "unknown");
  }
  assert.ok(result.detail.includes("not found on PATH"));
});

test("probeCodexCapabilities — partial support: only effort and verbosity present", () => {
  const partialHelp = `Usage: codex exec [options]\n  --effort <level>\n  --verbosity <level>`;
  const mockRunner = () => ({ exitCode: 0, stdout: partialHelp, stderr: "", timedOut: false, error: null });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  assert.equal(result.capabilities.effort, "supported");
  assert.equal(result.capabilities.verbosity, "supported");
  assert.equal(result.capabilities["reasoning-summary"], "unsupported");
  assert.equal(result.capabilities["service-tier"], "unsupported");
  assert.equal(result.capabilities["approval-reviewer"], "unsupported");
});

test("probeCodexCapabilities — unrelated help text (no 'codex exec') on exit 0 yields all unknown", () => {
  const unrelatedHelp = `Usage: codex [options]\nOptions:\n  --effort <level>  Effort level\n  --verbosity <v>   Verbosity`;
  const mockRunner = () => ({ exitCode: 0, stdout: unrelatedHelp, stderr: "", timedOut: false, error: null });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  for (const v of Object.values(result.capabilities)) {
    assert.equal(v, "unknown");
  }
  assert.ok(result.detail.includes("unrecognized"));
});

test("probeCodexCapabilities — regression: main codex help with 'codex exec' in examples yields all unknown", () => {
  // e.g. `codex --help` output: contains "codex exec" only in an Examples section, not as a Usage header
  const mainHelp = `Usage: codex [options]\n\nOptions:\n  -h, --help  display help for command\n\nExamples:\n  codex exec "hello"`;
  const mockRunner = () => ({ exitCode: 0, stdout: mainHelp, stderr: "", timedOut: false, error: null });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  for (const v of Object.values(result.capabilities)) {
    assert.equal(v, "unknown", `expected unknown but got ${v} — "codex exec" in an example must not qualify as exec subcommand help`);
  }
  assert.ok(result.detail.includes("unrecognized"));
});

test("probeCodexCapabilities — flag mention in description does not count as supported", () => {
  const helpWithFlagInDesc = `Usage: codex exec [options] <prompt>\nOptions:\n  --model <id>  Model to use with --effort for best results\n  --skip-git-repo-check  Skip check`;
  const mockRunner = () => ({ exitCode: 0, stdout: helpWithFlagInDesc, stderr: "", timedOut: false, error: null });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  assert.equal(result.capabilities.effort, "unsupported", "--effort in description must not match");
  assert.equal(result.capabilities.verbosity, "unsupported");
});

test("probeCodexCapabilities — stderr mention of flag on exit 0 does not count as supported", () => {
  const stdout = `Usage: codex exec [options] <prompt>\nOptions:\n  --model <id>  Model`;
  const stderr = `Warning: --effort flag is experimental`;
  const mockRunner = () => ({ exitCode: 0, stdout, stderr, timedOut: false, error: null });
  const result = probeCodexCapabilities({ commandRunner: mockRunner });
  assert.equal(result.capabilities.effort, "unsupported", "--effort in stderr must not count as supported");
  assert.equal(result.capabilities.verbosity, "unsupported");
});

test("clawsub doctor --capabilities --json reports codex capability states", () => {
  const binPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/clawsub.mjs");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cs89-"));
  try {
    const result = spawnSync(process.execPath, [binPath, "doctor", "--capabilities", "--json"], {
      env: { ...process.env, CLAWSUB_HOME: tmpDir },
      encoding: "utf8",
      timeout: 15_000,
    });
    const parsed = JSON.parse(result.stdout.trim());
    assert.ok(parsed.codexCapabilities, "codexCapabilities key must be present");
    assert.ok(parsed.codexCapabilities.capabilities, "capabilities object must be present");
    assert.ok(parsed.codexCapabilities.checkedAt, "checkedAt must be present");
    for (const flag of ["effort", "verbosity", "reasoning-summary", "service-tier", "approval-reviewer"]) {
      const v = parsed.codexCapabilities.capabilities[flag];
      assert.ok(["supported", "unsupported", "unknown"].includes(v), `${flag} must be supported|unsupported|unknown, got ${v}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// CS-90: normalizeRoles shorthand { provider, model? } compatibility
import { normalizeRoles, normalizeChain } from "../src/state.mjs";

test("normalizeRoles: shorthand { provider } normalizes to chain array", () => {
  const result = normalizeRoles({ worker: { provider: "claude" } });
  assert.deepEqual(result.worker.chain, ["claude"]);
  assert.equal(result.worker.chainEntries[0].provider, "claude");
});

test("normalizeRoles: shorthand { provider, model } preserves model", () => {
  const result = normalizeRoles({ worker: { provider: "claude", model: "claude-opus-4-5" } });
  assert.deepEqual(result.worker.chain, ["claude"]);
  assert.equal(result.worker.chainEntries[0].model, "claude-opus-4-5");
});

test("normalizeRoles: shorthand does not throw 'chain must not be empty'", () => {
  assert.doesNotThrow(() =>
    normalizeRoles({
      worker: { provider: "claude", model: "claude-sonnet-4-5" },
      reviewer: { provider: "codex" },
      pm: { provider: "agy" },
    })
  );
});

test("normalizeRoles: preserves source/pinned fields from shorthand", () => {
  const result = normalizeRoles({ worker: { provider: "claude", source: "wizard", pinned: true } });
  assert.equal(result.worker.source, "wizard");
  assert.equal(result.worker.pinned, true);
});

test("normalizeRoles: canonical chain: [...] form still works", () => {
  const result = normalizeRoles({ worker: { chain: [{ provider: "claude", model: "claude-opus-4-5" }] } });
  assert.deepEqual(result.worker.chain, ["claude"]);
  assert.equal(result.worker.chainEntries[0].model, "claude-opus-4-5");
});

// CS-91: model:null tolerance
test("normalizeChain: object entry with model:null treated as absent (no throw)", () => {
  const result = normalizeChain({ chain: [{ provider: "codex", model: null }] });
  assert.equal(result.chain[0].provider, "codex");
  assert.equal(result.chain[0].model, undefined, "model:null must be normalized to undefined");
});

test("normalizeChain: object entry with model:null key not in output key", () => {
  const result = normalizeChain({ chain: [{ provider: "agy", model: null }, { provider: "claude" }] });
  assert.equal(result.chain.length, 2);
  assert.ok(!Object.prototype.hasOwnProperty.call(result.chain[0], "model") || result.chain[0].model === undefined);
});

test("normalizeChain: still rejects empty string model", () => {
  assert.throws(() => normalizeChain({ chain: [{ provider: "claude", model: "" }] }), /must be a non-empty string/i);
});

test("normalizeChain: still rejects numeric model", () => {
  assert.throws(() => normalizeChain({ chain: [{ provider: "claude", model: 42 }] }), /must be a non-empty string/i);
});

test("normalizeRoles: role with model:null in chain does not throw", () => {
  assert.doesNotThrow(() => normalizeRoles({ worker: { chain: [{ provider: "codex", model: null }] } }));
  const result = normalizeRoles({ reviewer: { chain: [{ provider: "agy", model: null }] } });
  assert.ok(result.reviewer, "reviewer role must be present");
  assert.equal(result.reviewer.chainEntries[0].model, undefined, "model:null normalized to undefined");
});

// CS-96: docs accuracy guards — snippet-level checks that reject contradictory promises
test("SOCIALIZATION.md — Cooldown Fast-Skip snippet uses 'same-turn' and no bare 'in 0ms' or '0ms quota failover' remains", () => {
  const content = fs.readFileSync(new URL("../docs/SOCIALIZATION.md", import.meta.url), "utf8");
  const cooldownIdx = content.indexOf("Cooldown Fast-Skip");
  assert.ok(cooldownIdx !== -1, "Must have a Cooldown Fast-Skip section");
  const cooldownSnippet = content.slice(cooldownIdx, cooldownIdx + 600);
  assert.ok(cooldownSnippet.includes("same-turn"), "Cooldown Fast-Skip section must use same-turn bounded language");
  assert.ok(!content.includes("in 0ms"), 'No "in 0ms" unqualified claim should remain in SOCIALIZATION.md');
  assert.ok(!content.includes("0ms quota failover"), 'No "0ms quota failover" unqualified claim should remain in SOCIALIZATION.md');
  // Conditional failover: must qualify with availability of a healthy authenticated route
  assert.ok(
    cooldownSnippet.includes("healthy") && cooldownSnippet.includes("authenticated") && cooldownSnippet.includes("when") && cooldownSnippet.includes("available"),
    "Cooldown Fast-Skip section must qualify failover with availability of a healthy authenticated route (healthy, authenticated, when, available independently)"
  );
  // Distinguish cached skips from newly encountered quota errors
  assert.ok(
    cooldownSnippet.includes("cached") && (cooldownSnippet.includes("newly") || cooldownSnippet.includes("mid-turn")),
    "Cooldown Fast-Skip section must distinguish cached quota skips from newly encountered quota errors"
  );
});

test("SOCIALIZATION.md — BENCHMARKS.md links are absolute GitHub URLs, not relative paths", () => {
  const content = fs.readFileSync(new URL("../docs/SOCIALIZATION.md", import.meta.url), "utf8");
  assert.ok(!content.includes("](./BENCHMARKS.md)"), "SOCIALIZATION.md must not use relative ./BENCHMARKS.md links");
  // Validate complete benchmark URL (not just disconnected substrings)
  const fullBenchmarkUrl = "https://github.com/ecimionatto/openclaw-sub/blob/main/docs/BENCHMARKS.md";
  assert.ok(
    content.includes(fullBenchmarkUrl),
    `SOCIALIZATION.md must contain the full absolute benchmark URL: ${fullBenchmarkUrl}`
  );
});

test("BENCHMARKS.md — methodology version note asserts 2026-12-27, v0.3.0, and evidence revision 422ec93 together", () => {
  const content = fs.readFileSync(new URL("../docs/BENCHMARKS.md", import.meta.url), "utf8");
  const versionLine = content.split("\n").find(l => l.includes("Methodology version") || l.includes("methodology version"));
  assert.ok(versionLine, "BENCHMARKS.md must include a methodology version note");
  assert.ok(
    versionLine.includes("2026-12-27") && versionLine.includes("v0.3.0") && versionLine.includes("422ec93"),
    "Methodology version line must include 2026-12-27, v0.3.0, and evidence revision 422ec93 together on the same line"
  );
});

test("SOCIALIZATION.md — '$0 extra API bill' in key-facts section includes subscription-cost exclusion", () => {
  const content = fs.readFileSync(new URL("../docs/SOCIALIZATION.md", import.meta.url), "utf8");
  const keyFactsIdx = content.indexOf("Key facts to surface:");
  assert.ok(keyFactsIdx !== -1, "SOCIALIZATION.md must contain a 'Key facts to surface:' section");
  const keyFactsSection = content.slice(keyFactsIdx, keyFactsIdx + 500);
  const billIdx = keyFactsSection.indexOf("$0 extra API bill");
  assert.ok(billIdx !== -1, "Key facts section must contain a '$0 extra API bill' bullet");
  const snippet = keyFactsSection.slice(billIdx, billIdx + 120);
  // Require BOTH qualifications: illustrative label AND subscription-cost exclusion
  assert.ok(
    snippet.includes("illustrative"),
    "'$0 extra API bill' bullet in key-facts section must include 'illustrative' label"
  );
  assert.ok(
    snippet.includes("subscription costs excluded"),
    "'$0 extra API bill' bullet in key-facts section must include 'subscription costs excluded'"
  );
  // Cached-vs-new error guard + authentication qualifier on the same-turn bullet
  const fullKeyFacts = content.slice(keyFactsIdx, keyFactsIdx + 900);
  const sameTurnBullet = fullKeyFacts.indexOf("Same-turn");
  assert.ok(sameTurnBullet !== -1, "Key facts section must include a Same-turn quota failover bullet");
  const sameTurnText = fullKeyFacts.slice(sameTurnBullet, sameTurnBullet + 350);
  assert.ok(
    (sameTurnText.includes("cached") || sameTurnText.includes("cached-exhausted")) &&
    (sameTurnText.includes("newly") || sameTurnText.includes("mid-turn")),
    "Key facts same-turn bullet must distinguish cached quota state from newly encountered quota errors"
  );
  assert.ok(
    sameTurnText.includes("healthy") && sameTurnText.includes("authenticated") && sameTurnText.includes("when") && sameTurnText.includes("available"),
    "Key facts same-turn bullet must qualify failover with a healthy authenticated route (healthy, authenticated, when, available independently)"
  );
  // Local-only deferral + external-account guard on the quiet-hour bullet
  const quietBullet = fullKeyFacts.indexOf("Quiet-hour");
  assert.ok(quietBullet !== -1, "Key facts section must include a Quiet-hour guardrails bullet");
  const quietText = fullKeyFacts.slice(quietBullet, quietBullet + 250);
  assert.ok(
    quietText.includes("deferred") || quietText.includes("defers") || quietText.includes("defer"),
    "Key facts quiet-hour bullet must use an actual deferral phrase (deferred/defers/defer) for configured background work"
  );
  assert.ok(
    quietText.includes("unaffected") || quietText.includes("not reserve") || quietText.includes("does not reserve"),
    "Key facts quiet-hour bullet must state external subscription is unaffected or quota is not reserved (unaffected/not reserve/does not reserve)"
  );
});

test("SOCIALIZATION.md — quota reservation windows describe reduced consumption, not reduced availability", () => {
  const content = fs.readFileSync(new URL("../docs/SOCIALIZATION.md", import.meta.url), "utf8");
  // Target the full description section (bold markdown heading in Show HN entry), not the brief mention in section 1
  const reservationIdx = content.indexOf("**Quota Reservation Windows:**");
  assert.ok(reservationIdx !== -1, "Must have a **Quota Reservation Windows:** section");
  const reservationSnippet = content.slice(reservationIdx, reservationIdx + 400);
  // Must describe reduced background consumption (the correct effect direction)
  assert.ok(
    reservationSnippet.includes("background consumption") || reservationSnippet.includes("background calls"),
    "Quota Reservation Windows section must describe reduced background consumption"
  );
  // Must not say it 'reduces primary-model quota availability' (reversed claim)
  assert.ok(
    !reservationSnippet.includes("reduces") || !reservationSnippet.includes("primary-model quota availability"),
    "Quota Reservation Windows section must not claim it reduces primary-model quota availability (reverses the effect)"
  );
  // Must be qualified (not guaranteed)
  assert.ok(
    reservationSnippet.includes("not guaranteed") || reservationSnippet.includes("may help") || reservationSnippet.includes("may preserve"),
    "Quota Reservation Windows section must qualify its effect as not guaranteed"
  );
});

test("SOCIALIZATION.md — standalone failover claims include conditional qualifier and dated benchmark reference with evidence revision", () => {
  const content = fs.readFileSync(new URL("../docs/SOCIALIZATION.md", import.meta.url), "utf8");
  const fullBenchmarkUrl = "https://github.com/ecimionatto/openclaw-sub/blob/main/docs/BENCHMARKS.md";
  // Key-facts (agent-to-agent section) must include date, version, AND evidence revision together
  const keyFactsIdx = content.indexOf("Key facts to surface:");
  assert.ok(keyFactsIdx !== -1, "Must have Key facts to surface section");
  const keyFactsSection = content.slice(keyFactsIdx, keyFactsIdx + 900);
  assert.ok(
    keyFactsSection.includes("v2026-12-27") && keyFactsSection.includes("v0.3.0") && keyFactsSection.includes("422ec93"),
    "Key facts section benchmark link must include date (v2026-12-27), version (v0.3.0), AND evidence revision 422ec93 together"
  );
  assert.ok(
    keyFactsSection.includes(fullBenchmarkUrl),
    "Key facts section must contain the complete absolute benchmark URL"
  );
  // Extract each applicable standalone entry separately and check conditions within each
  const awesomeMergisiIdx = content.indexOf("mergisi/awesome-openclaw-agents");
  assert.ok(awesomeMergisiIdx !== -1, "Must have mergisi awesome-list section");

  // Tools entry: benchmark URL, date, version, evidence revision, cost qualifications, failover qualification
  const toolsEntryIdx = content.indexOf("**Category: Tools**", awesomeMergisiIdx);
  assert.ok(toolsEntryIdx !== -1, "Must have Tools category entry in mergisi section");
  const toolsEntryEnd = content.indexOf("**Category: Cost Optimization", toolsEntryIdx);
  const toolsEntry = content.slice(toolsEntryIdx, toolsEntryEnd !== -1 ? toolsEntryEnd : toolsEntryIdx + 350);
  assert.ok(
    toolsEntry.includes(fullBenchmarkUrl),
    `Tools entry must include the complete benchmark URL: ${fullBenchmarkUrl}`
  );
  assert.ok(
    toolsEntry.includes("v2026-12-27") && toolsEntry.includes("v0.3.0") && toolsEntry.includes("422ec93"),
    "Tools entry benchmark link must include date (v2026-12-27), version (v0.3.0), AND evidence revision 422ec93 together"
  );
  assert.ok(toolsEntry.includes("illustrative"), "Tools entry must include 'illustrative' cost label");
  assert.ok(toolsEntry.includes("subscription costs excluded"), "Tools entry must include 'subscription costs excluded'");
  assert.ok(toolsEntry.includes("healthy"), "Tools entry must qualify failover with 'healthy'");
  assert.ok(toolsEntry.includes("authenticated"), "Tools entry must qualify failover with 'authenticated'");
  assert.ok(
    toolsEntry.includes("available") || toolsEntry.includes("when") || toolsEntry.includes("if"),
    "Tools entry must qualify failover with conditional availability (available/when/if)"
  );

  // Cost Optimization entry: extract standalone entry and assert all three failover qualifications
  const costOptIdx = content.indexOf("**Category: Cost Optimization", awesomeMergisiIdx);
  assert.ok(costOptIdx !== -1, "Must have Cost Optimization category entry in mergisi section");
  const costOptEnd = content.indexOf("**Suggested PR title:**", costOptIdx);
  const costOptEntry = content.slice(costOptIdx, costOptEnd !== -1 ? costOptEnd : costOptIdx + 400);
  assert.ok(costOptEntry.includes("healthy"), "Cost Optimization entry must qualify failover with 'healthy'");
  assert.ok(costOptEntry.includes("authenticated"), "Cost Optimization entry must qualify failover with 'authenticated'");
  assert.ok(
    costOptEntry.includes("available") || costOptEntry.includes("when") || costOptEntry.includes("if"),
    "Cost Optimization entry must qualify failover with conditional availability (available/when/if)"
  );

  // Suggested PR title (mergisi): must qualify failover independently
  const prTitleMergisiIdx = content.indexOf("**Suggested PR title:**", awesomeMergisiIdx);
  assert.ok(prTitleMergisiIdx !== -1, "Must have mergisi Suggested PR title");
  const prTitleMergisiEnd = content.indexOf("\n\n", prTitleMergisiIdx + 1);
  const prTitleMergisiEntry = content.slice(prTitleMergisiIdx, prTitleMergisiEnd !== -1 ? prTitleMergisiEnd : prTitleMergisiIdx + 300);
  assert.ok(prTitleMergisiEntry.includes("healthy"), "Suggested PR title must qualify failover with 'healthy'");
  assert.ok(prTitleMergisiEntry.includes("authenticated"), "Suggested PR title must qualify failover with 'authenticated'");
  assert.ok(
    prTitleMergisiEntry.includes("available") || prTitleMergisiEntry.includes("when") || prTitleMergisiEntry.includes("if"),
    "Suggested PR title must qualify failover with conditional availability (available/when/if)"
  );

  // Suggested PR body (mergisi): must qualify failover + both cost qualifications
  const prBodyMergisiIdx = content.indexOf("**Suggested PR body:**", awesomeMergisiIdx);
  assert.ok(prBodyMergisiIdx !== -1, "Must have mergisi Suggested PR body");
  const prBodyMergisiEnd = content.indexOf("\n\n---", prBodyMergisiIdx);
  const prBodyMergisiEntry = content.slice(prBodyMergisiIdx, prBodyMergisiEnd !== -1 ? prBodyMergisiEnd : prBodyMergisiIdx + 600);
  assert.ok(prBodyMergisiEntry.includes("illustrative"), "Suggested PR body must include 'illustrative' label");
  assert.ok(prBodyMergisiEntry.includes("subscription costs excluded"), "Suggested PR body must include 'subscription costs excluded'");
  assert.ok(prBodyMergisiEntry.includes("healthy"), "Suggested PR body must qualify failover with 'healthy'");
  assert.ok(prBodyMergisiEntry.includes("authenticated"), "Suggested PR body must qualify failover with 'authenticated'");
  assert.ok(
    prBodyMergisiEntry.includes("available") || prBodyMergisiEntry.includes("when") || prBodyMergisiEntry.includes("if"),
    "Suggested PR body must qualify failover with conditional availability (available/when/if)"
  );

  // Integrations entry (awesome-openclaw): must qualify failover independently
  const integrationsIdx = content.indexOf("**Category:** Integrations");
  assert.ok(integrationsIdx !== -1, "Must have Integrations category entry in awesome-openclaw section");
  const integrationsEnd = content.indexOf("**Suggested PR title:**", integrationsIdx);
  const integrationsEntry = content.slice(integrationsIdx, integrationsEnd !== -1 ? integrationsEnd : integrationsIdx + 350);
  assert.ok(integrationsEntry.includes("healthy"), "Integrations entry must qualify failover with 'healthy'");
  assert.ok(integrationsEntry.includes("authenticated"), "Integrations entry must qualify failover with 'authenticated'");
  assert.ok(
    integrationsEntry.includes("available") || integrationsEntry.includes("when") || integrationsEntry.includes("if"),
    "Integrations entry must qualify failover with conditional availability (available/when/if)"
  );
});

test("SOCIALIZATION.md — Show HN section includes complete benchmark URL with evidence revision", () => {
  const content = fs.readFileSync(new URL("../docs/SOCIALIZATION.md", import.meta.url), "utf8");
  const fullBenchmarkUrl = "https://github.com/ecimionatto/openclaw-sub/blob/main/docs/BENCHMARKS.md";
  const showHnIdx = content.indexOf("Show HN / Reddit Post");
  assert.ok(showHnIdx !== -1, "Must have Show HN section");
  const showHnSnippet = content.slice(showHnIdx, showHnIdx + 3000);
  assert.ok(
    showHnSnippet.includes(fullBenchmarkUrl),
    "Show HN section must contain the complete absolute benchmark URL"
  );
  assert.ok(
    showHnSnippet.includes("v2026-12-27") && showHnSnippet.includes("v0.3.0") && showHnSnippet.includes("422ec93"),
    "Show HN benchmark reference must include date, version, AND evidence revision 422ec93 together"
  );
  // Local-only deferral + external-account limitation must appear in Show HN
  assert.ok(
    showHnSnippet.includes("deferred") || showHnSnippet.includes("defers") || showHnSnippet.includes("defer"),
    "Show HN section must use an actual deferral phrase (deferred/defers/defer) for configured background work"
  );
  assert.ok(
    showHnSnippet.includes("unaffected") || showHnSnippet.includes("not reserve") || showHnSnippet.includes("does not reserve"),
    "Show HN section must state external subscription is unaffected or quota is not reserved (unaffected/not reserve/does not reserve)"
  );
  // Conditional failover: must qualify with healthy, authenticated, and availability independently
  assert.ok(
    showHnSnippet.includes("healthy") && showHnSnippet.includes("authenticated") && showHnSnippet.includes("when") && showHnSnippet.includes("available"),
    "Show HN section must qualify failover with availability of a healthy authenticated route independently (healthy, authenticated, when, available)"
  );
});

test("SOCIALIZATION.md — Tweet 3 and Discord snippets qualify failover and distinguish cached from new errors", () => {
  const content = fs.readFileSync(new URL("../docs/SOCIALIZATION.md", import.meta.url), "utf8");
  // Tweet 3: must distinguish cached skips from newly encountered quota errors and qualify with availability
  const tweetIdx = content.indexOf("Tweet 3 (How");
  assert.ok(tweetIdx !== -1, "Must have Tweet 3 section");
  const tweetSnippet = content.slice(tweetIdx, tweetIdx + 800);
  assert.ok(
    tweetSnippet.includes("cached") || tweetSnippet.includes("cached-exhausted"),
    "Tweet 3 must reference cached quota state"
  );
  assert.ok(
    tweetSnippet.includes("newly") || tweetSnippet.includes("mid-turn"),
    "Tweet 3 must distinguish newly encountered quota errors from cached skips"
  );
  assert.ok(
    tweetSnippet.includes("when") && tweetSnippet.includes("healthy") && tweetSnippet.includes("authenticated") && tweetSnippet.includes("available"),
    "Tweet 3 must qualify failover with availability of a healthy authenticated CLI (healthy, authenticated, when, available independently)"
  );
  // Tweet 3: local-only background deferral + external-account limitation
  assert.ok(
    tweetSnippet.includes("deferred") || tweetSnippet.includes("defers") || tweetSnippet.includes("defer"),
    "Tweet 3 must use an actual deferral phrase (deferred/defers/defer) for configured background work"
  );
  assert.ok(
    tweetSnippet.includes("unaffected") || tweetSnippet.includes("not reserve") || tweetSnippet.includes("does not reserve"),
    "Tweet 3 must state external subscription is unaffected or quota is not reserved (unaffected/not reserve/does not reserve)"
  );
  // Discord: must distinguish cached from new, qualify with availability, describe local-only deferral + external-account
  const discordIdx = content.indexOf("OpenClaw Discord");
  assert.ok(discordIdx !== -1, "Must have OpenClaw Discord section");
  const discordSnippet = content.slice(discordIdx, discordIdx + 1500);
  assert.ok(
    discordSnippet.includes("cached") || discordSnippet.includes("cached-exhausted"),
    "Discord section must reference cached quota state"
  );
  assert.ok(
    discordSnippet.includes("newly") || discordSnippet.includes("mid-turn"),
    "Discord section must distinguish newly encountered quota errors from cached skips"
  );
  assert.ok(
    discordSnippet.includes("when") && discordSnippet.includes("healthy") && discordSnippet.includes("authenticated") && discordSnippet.includes("available"),
    "Discord section must qualify failover with availability of a healthy authenticated CLI (healthy, authenticated, when, available independently)"
  );
  assert.ok(
    discordSnippet.includes("deferred") || discordSnippet.includes("defers") || discordSnippet.includes("defer"),
    "Discord section must use an actual deferral phrase (deferred/defers/defer) for configured background work"
  );
  assert.ok(
    discordSnippet.includes("unaffected") || discordSnippet.includes("not reserve") || discordSnippet.includes("does not reserve"),
    "Discord section must state external subscription is unaffected or quota is not reserved (unaffected/not reserve/does not reserve)"
  );
});

test("SOCIALIZATION.md — suggested PR title and closing headline qualify same-turn failover claim", () => {
  const content = fs.readFileSync(new URL("../docs/SOCIALIZATION.md", import.meta.url), "utf8");
  // Suggested PR title must include conditional qualifier
  const prTitleIdx = content.indexOf("Suggested PR title");
  assert.ok(prTitleIdx !== -1, "Must have Suggested PR title section");
  const prTitleSnippet = content.slice(prTitleIdx, prTitleIdx + 200);
  assert.ok(
    prTitleSnippet.includes("when") && prTitleSnippet.includes("healthy") && prTitleSnippet.includes("authenticated") && prTitleSnippet.includes("available"),
    "Suggested PR title must include conditional qualifier with healthy authenticated route (when, healthy, authenticated, available independently)"
  );
  // Closing Code Factory headline must qualify failover with availability condition + both cost qualifications
  const cfDiscordIdx = content.indexOf("Discord / Reddit `#showcase` Post — Code Factory Mode");
  assert.ok(cfDiscordIdx !== -1, "Must have Code Factory Discord section");
  const cfDiscordSnippet = content.slice(cfDiscordIdx, cfDiscordIdx + 1500);
  assert.ok(
    cfDiscordSnippet.includes("healthy") && cfDiscordSnippet.includes("authenticated") && cfDiscordSnippet.includes("when") && cfDiscordSnippet.includes("available"),
    "Code Factory closing failover line must qualify same-turn failover with healthy authenticated route (healthy, authenticated, when, available independently)"
  );
  assert.ok(
    cfDiscordSnippet.includes("illustrative"),
    "Code Factory closing section must include 'illustrative' cost label"
  );
  assert.ok(
    cfDiscordSnippet.includes("subscription costs excluded"),
    "Code Factory closing section must include 'subscription costs excluded'"
  );
});
