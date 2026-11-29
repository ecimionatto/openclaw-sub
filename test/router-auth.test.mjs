import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { routePrompt } from "../src/router.mjs";

let _tmpHome;
let _origHome;
test.before(() => {
  _tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-auth-test-"));
  _origHome = process.env.HOME;
  process.env.CLAWSUB_HOME = _tmpHome;
  process.env.HOME = _tmpHome;
});
test.after(() => {
  delete process.env.CLAWSUB_HOME;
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
  const runners = [authErrRunner, okRunner];
  let call = 0;
  const runner = (spec) => runners[call++](spec);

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

test("second call result still includes authExpiredHints for the skipped provider", () => {
  const state = { providers: {} };
  let call = 0;
  const runners = [authErrRunner, okRunner, okRunner];
  const runner = (spec) => {
    if (spec.command === "claude") { call++; return authErrRunner(); }
    return okRunner();
  };

  const config = baseConfig(["claude", "codex"]);

  routePrompt("hello1", { config, state, batonStore: {}, runner });
  const result2 = routePrompt("hello2", { config, state, batonStore: {}, runner });

  assert.equal(result2.ok, true);
  assert.ok(result2.authExpiredHints?.length > 0,
    "second call should still surface hint for auth_expired claude");
  assert.equal(result2.authExpiredHints[0].provider, "claude");
});

test("success with no auth errors has empty authExpiredHints", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: okRunner,
  });

  assert.equal(result.ok, true);
  assert.equal(result.authExpiredHints?.length ?? 0, 0, "should not have authExpiredHints");
});

test("all-auth-expired result includes auth hint in output text", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: authErrRunner,
  });

  assert.equal(result.ok, false);
  assert.match(result.output, /auth expired/i);
  assert.match(result.output, /openclaw models auth login/);
});
