import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { routePrompt } from "../src/router.mjs";
import { saveState } from "../src/state.mjs";

const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));

let _tmpHome;
let _origHome;
let _origClawsubHome;
test.before(() => {
  _tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-auth-test-"));
  _origHome = process.env.HOME;
  _origClawsubHome = process.env.CLAWSUB_HOME;
  process.env.CLAWSUB_HOME = _tmpHome;
  process.env.HOME = _tmpHome;
});
test.after(() => {
  if (_origClawsubHome !== undefined) process.env.CLAWSUB_HOME = _origClawsubHome;
  else delete process.env.CLAWSUB_HOME;
  if (_origHome !== undefined) process.env.HOME = _origHome;
  else delete process.env.HOME;
  fs.rmSync(_tmpHome, { recursive: true, force: true });
});

const baseConfig = (chain) => ({
  chain,
  workspace: "/tmp",
  quietWindows: [],
  quotaReservationWindows: [],
  enableSessionBaton: false,
});

const authErrRunner = () => ({ exitCode: 1, stdout: "", stderr: "not logged in", latencyMs: 5, error: null });
const okRunner = () => ({ exitCode: 0, stdout: "ok response", stderr: "", latencyMs: 5, error: null });

test("success result includes authExpiredHints when a prior provider had auth_expired", () => {
  let call = 0;
  const runnerSeq = [authErrRunner, okRunner];
  const runner = (spec) => runnerSeq[call++](spec);

  const result = routePrompt("hello", {
    config: baseConfig(["claude", "codex"]),
    state: { providers: {} },
    batonStore: {},
    runner,
  });

  assert.equal(result.ok, true, "should succeed via codex fallback");
  assert.ok(Array.isArray(result.authExpiredHints) && result.authExpiredHints.length > 0,
    "should include authExpiredHints array");
  const hint = result.authExpiredHints[0];
  assert.equal(hint.provider, "claude");
  assert.ok(hint.remediation, "should include remediation");
  assert.match(hint.remediation, /openclaw models auth login/);
  assert.ok(hint.loginHint, "should include provider loginHint");
  assert.equal(hint.loginHint, "claude login", "loginHint should be the native claude login command");
});

test("auth_expired provider is not re-invoked on second call within cooldown", () => {
  const state = { providers: {} };
  let claudeCallCount = 0;
  const runner = (spec) => {
    if (spec.command === "claude") { claudeCallCount++; return authErrRunner(); }
    return okRunner();
  };

  const config = baseConfig(["claude", "codex"]);

  routePrompt("hello1", { config, state, batonStore: {}, runner });
  routePrompt("hello2", { config, state, batonStore: {}, runner });

  assert.equal(claudeCallCount, 1, "claude should only be invoked once across both runs");
});

test("auth_expired provider is still skipped just before 6h cooldown ends", () => {
  const fiveHoursFromNow = new Date(Date.now() + 5 * 3600_000).toISOString();
  const state = {
    providers: {
      claude: {
        status: "auth_expired",
        cooldownUntil: fiveHoursFromNow,
        remediation: "openclaw models auth login --provider claude --force",
      },
    },
  };
  let claudeCallCount = 0;
  const runner = (spec) => {
    if (spec.command === "claude") { claudeCallCount++; return okRunner(); }
    return okRunner();
  };

  routePrompt("hello", { config: baseConfig(["claude", "codex"]), state, batonStore: {}, runner });
  assert.equal(claudeCallCount, 0, "claude should not be retried while still in 6h cooldown");
});

test("auth_expired provider is retried after 6h cooldown expires", () => {
  const pastDate = new Date(Date.now() - 1000).toISOString();
  const state = {
    providers: {
      claude: {
        status: "auth_expired",
        cooldownUntil: pastDate,
        remediation: "openclaw models auth login --provider claude --force",
      },
    },
  };
  let claudeCallCount = 0;
  const runner = (spec) => {
    if (spec.command === "claude") { claudeCallCount++; return okRunner(); }
    return okRunner();
  };

  routePrompt("hello", { config: baseConfig(["claude"]), state, batonStore: {}, runner });
  assert.equal(claudeCallCount, 1, "claude should be retried once cooldown expires");
});

test("auth_expired provider is retried after clawsub reset clears state", () => {
  const fiveHoursFromNow = new Date(Date.now() + 5 * 3600_000).toISOString();
  saveState(
    {
      providers: {
        claude: {
          status: "auth_expired",
          cooldownUntil: fiveHoursFromNow,
          remediation: "openclaw models auth login --provider claude --force",
        },
      },
    },
    _tmpHome
  );

  let claudeCallCount = 0;
  const runner = (spec) => {
    if (spec.command === "claude") { claudeCallCount++; return okRunner(); }
    return okRunner();
  };

  routePrompt("hello1", { config: baseConfig(["claude"]), batonStore: {}, runner });
  assert.equal(claudeCallCount, 0, "claude should be skipped while in cooldown");

  const resetResult = spawnSync(process.execPath, [binPath, "reset", "claude"], {
    env: { ...process.env, CLAWSUB_HOME: _tmpHome, HOME: _tmpHome },
  });
  assert.equal(resetResult.status, 0, "clawsub reset should exit 0");

  routePrompt("hello2", { config: baseConfig(["claude"]), batonStore: {}, runner });
  assert.equal(claudeCallCount, 1, "claude should be retried after state is reset");
});

test("router records auth failure with cooldownUntil approximately 6h from now", () => {
  const before = Date.now();
  const state = { providers: {} };
  const runner = (spec) => {
    if (spec.command === "claude") return authErrRunner();
    return okRunner();
  };

  routePrompt("hello", { config: baseConfig(["claude", "codex"]), state, batonStore: {}, runner });

  const claudeState = state.providers["claude"];
  assert.equal(claudeState?.status, "auth_expired", "should record auth_expired status");
  const cooldownMs = new Date(claudeState.cooldownUntil).getTime() - before;
  assert.ok(cooldownMs >= 6 * 3600_000 - 10_000, `cooldown should be ≥ 6h, got ${cooldownMs}ms`);
  assert.ok(cooldownMs <= 6 * 3600_000 + 10_000, `cooldown should be ≤ 6h+10s, got ${cooldownMs}ms`);
});

test("second call result still includes authExpiredHints for the skipped provider", () => {
  const state = { providers: {} };
  const runner = (spec) => {
    if (spec.command === "claude") { return authErrRunner(); }
    return okRunner();
  };

  const config = baseConfig(["claude", "codex"]);

  routePrompt("hello1", { config, state, batonStore: {}, runner });
  const result2 = routePrompt("hello2", { config, state, batonStore: {}, runner });

  assert.equal(result2.ok, true);
  assert.ok(result2.authExpiredHints?.length > 0,
    "second call should still surface hint for auth_expired claude");
  assert.equal(result2.authExpiredHints[0].provider, "claude");
  assert.equal(result2.authExpiredHints[0].loginHint, "claude login");
  assert.ok(result2.authExpiredHints[0].remediation.includes("openclaw models auth login --provider anthropic --force"), "remediation should contain mapped OpenClaw provider ID");
  assert.ok(result2.authExpiredHints[0].remediation.includes("claude login"), "remediation should contain native login hint");
});

test("success with no auth errors has no authExpiredHints", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: okRunner,
  });

  assert.equal(result.ok, true);
  assert.equal(result.authExpiredHints?.length ?? 0, 0, "should not have authExpiredHints");
});

test("all-auth-expired result includes auth_expired token and login commands in output", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: authErrRunner,
  });

  assert.equal(result.ok, false);
  assert.match(result.output, /auth_expired/);
  assert.match(result.output, /claude login/);
  assert.match(result.output, /openclaw models auth login/);
});

// ── CS-51: Missing bearer/basic auth classified as auth failure, not quota ──

import { isAuthError, isQuotaError } from "../src/quota.mjs";

test("missing bearer token classifies as auth error not quota", () => {
  const msg = "Error: bearer token is missing from the request";
  assert.equal(isAuthError(msg), true, "should be auth error");
  assert.equal(isQuotaError(msg), false, "should not be quota error");
});

test("HTTP 401 response classifies as auth error not quota", () => {
  const msg = "Request failed with HTTP 401 Unauthorized";
  assert.equal(isAuthError(msg), true, "should be auth error");
  assert.equal(isQuotaError(msg), false, "should not be quota error");
});

test("basic auth failure classifies as auth error not quota", () => {
  const msg = "basic auth credentials are required";
  assert.equal(isAuthError(msg), true, "should be auth error");
  assert.equal(isQuotaError(msg), false, "should not be quota error");
});

test("router classifies missing bearer token as auth_expired, not quota_exhausted", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: () => ({ exitCode: 1, stdout: "", stderr: "Error: bearer token is missing from the request", latencyMs: 5, error: null }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.attempts[0].status, "auth_expired", "bearer token missing should be auth_expired not quota_exhausted");
  assert.ok(!result.output.includes("Earliest reset"), "auth failure should not produce a quota reset ETA");
});

test("quota response that incidentally mentions bearer token is NOT misclassified as auth_expired", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: () => ({ exitCode: 1, stdout: "", stderr: "rate_limit_error: use bearer token for a paid plan", latencyMs: 5, error: null }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.attempts[0].status, "quota_exhausted", "quota response with incidental bearer mention should be quota_exhausted not auth_expired");
});

test("basic auth combined phrasing classifies as auth_expired", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: () => ({ exitCode: 1, stdout: "", stderr: "Missing bearer or basic authentication in header", latencyMs: 5, error: null }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.attempts[0].status, "auth_expired");
  assert.ok(!result.output.includes("Earliest reset"), "combined auth failure should not produce a quota reset ETA");
});

test("missing basic authentication classifies as auth_expired", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: () => ({ exitCode: 1, stdout: "", stderr: "missing basic authentication", latencyMs: 5, error: null }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.attempts[0].status, "auth_expired");
});

test("quota message mentioning bearer token not misclassified as auth_expired", () => {
  const msg = "no requests remaining for this bearer token";
  assert.equal(isAuthError(msg), false, "should NOT be auth error");
  assert.equal(isQuotaError("rate_limit_error: " + msg), true, "rate_limit_error should still be quota");
});

test("quota message mentioning basic auth credentials not misclassified as auth_expired", () => {
  const msg = "usage limit reached for basic auth credentials";
  assert.equal(isAuthError(msg), false, "should NOT be auth error");
});

test("router classifies HTTP 401 with overlapping quota wording as auth_expired, no reset ETA", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: () => ({
      exitCode: 1,
      stdout: "",
      stderr: "HTTP 401 Unauthorized: usage_limit_reached - your bearer token is missing or invalid",
      latencyMs: 5,
      error: null,
    }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.attempts[0].status, "auth_expired", "HTTP 401 with quota wording should be auth_expired not quota_exhausted");
  assert.ok(!result.output.includes("Earliest reset"), "auth failure should not produce a quota reset ETA");
  assert.ok(!result.output.includes("quota cooldown"), "auth failure should not describe quota cooldown");
});
