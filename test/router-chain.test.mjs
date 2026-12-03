import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { routePrompt } from "../src/router.mjs";
import { loadConfig, loadState } from "../src/state.mjs";

// HOME isolation: redirect all default state dir lookups to a temp directory
let _tmpHome;
let _origHome;
test.before(() => {
  _tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-test-home-"));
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

const baseConfig = (chain, extra = {}) => ({
  chain,
  workspace: "/tmp",
  quietWindows: [],
  quotaReservationWindows: [],
  enableSessionBaton: false,
  ...extra,
});

const okRunner = () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 5, error: null });
const errRunner = () => ({ exitCode: 1, stdout: "", stderr: "error", latencyMs: 5, error: null });

test("entry.model is forwarded to buildCommand as --model flag (claude)", () => {
  const captured = [];
  const capturingRunner = (spec) => {
    captured.push(spec);
    return okRunner();
  };

  routePrompt("hello", {
    config: baseConfig([{ provider: "claude", model: "opus", optional: false }]),
    state: { providers: {} },
    batonStore: {},
    runner: capturingRunner,
  });

  assert.equal(captured.length, 1);
  const args = captured[0].args;
  const idx = args.indexOf("--model");
  assert.ok(idx >= 0, `--model not in args: ${JSON.stringify(args)}`);
  assert.equal(args[idx + 1], "opus");
});

test("entry.args are forwarded to buildCommand as extra arguments", () => {
  const captured = [];
  const capturingRunner = (spec) => {
    captured.push(spec);
    return okRunner();
  };

  routePrompt("hello", {
    config: baseConfig([{ provider: "claude", args: ["--dangerously-skip-permissions"], optional: false }]),
    state: { providers: {} },
    batonStore: {},
    runner: capturingRunner,
  });

  assert.ok(captured[0].args.includes("--dangerously-skip-permissions"), `args: ${JSON.stringify(captured[0].args)}`);
});

test("entry.model takes precedence over providerOptions.model", () => {
  const captured = [];
  const capturingRunner = (spec) => {
    captured.push(spec);
    return okRunner();
  };

  routePrompt("hello", {
    config: {
      ...baseConfig([{ provider: "claude", model: "opus", optional: false }]),
      providerOptions: { claude: { model: "sonnet" } },
    },
    state: { providers: {} },
    batonStore: {},
    runner: capturingRunner,
  });

  assert.equal(captured.length, 1);
  const args = captured[0].args;
  const idx = args.indexOf("--model");
  assert.ok(idx >= 0, `--model not in args: ${JSON.stringify(args)}`);
  assert.equal(args[idx + 1], "opus", "entry.model should override providerOptions.model");
});

test("providerOptions.model is used when entry has no model", () => {
  const captured = [];
  const capturingRunner = (spec) => {
    captured.push(spec);
    return okRunner();
  };

  routePrompt("hello", {
    config: {
      ...baseConfig([{ provider: "claude", optional: false }]),
      providerOptions: { claude: { model: "sonnet" } },
    },
    state: { providers: {} },
    batonStore: {},
    runner: capturingRunner,
  });

  assert.equal(captured.length, 1);
  const args = captured[0].args;
  const idx = args.indexOf("--model");
  assert.ok(idx >= 0, `--model not in args: ${JSON.stringify(args)}`);
  assert.equal(args[idx + 1], "sonnet", "providerOptions.model should be used when entry has no model");
});

test("per-entry state key: claude:opus cooldown does not block claude:sonnet", () => {
  const now = new Date("2025-01-01T12:00:00Z");
  const cooldownUntil = new Date(now.getTime() + 60 * 60_000).toISOString();

  const state = { providers: { "claude:opus": { status: "cooldown", cooldownUntil } } };
  const result = routePrompt("hello", {
    now,
    config: baseConfig([
      { provider: "claude", model: "opus", optional: false },
      { provider: "claude", model: "sonnet", optional: false },
    ]),
    state,
    batonStore: {},
    runner: () => ({ exitCode: 0, stdout: "sonnet-reply", stderr: "", latencyMs: 5, error: null }),
  });

  assert.equal(result.ok, true);
  assert.equal(result.output, "sonnet-reply");
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].status, "skipped_cooldown");
  assert.equal(result.attempts[0].key, "claude:opus");
  assert.equal(result.attempts[1].status, "ok");
  assert.equal(result.attempts[1].key, "claude:sonnet");
});

test("per-entry auth_expired keying: claude:opus auth_expired does not affect claude:sonnet", () => {
  const now = new Date("2025-01-01T12:00:00Z");
  const cooldownUntil = new Date(now.getTime() + 60 * 60_000).toISOString();

  const state = {
    providers: {
      "claude:opus": { status: "auth_expired", cooldownUntil },
    },
  };
  const result = routePrompt("hello", {
    now,
    config: baseConfig([
      { provider: "claude", model: "opus", optional: false },
      { provider: "claude", model: "sonnet", optional: false },
    ]),
    state,
    batonStore: {},
    runner: () => ({ exitCode: 0, stdout: "sonnet-ok", stderr: "", latencyMs: 5, error: null }),
  });

  assert.equal(result.ok, true);
  assert.equal(result.output, "sonnet-ok");
  assert.equal(result.attempts[0].status, "auth_expired");
  assert.equal(result.attempts[0].key, "claude:opus");
  assert.equal(result.attempts[1].status, "ok");
  assert.equal(result.attempts[1].key, "claude:sonnet");
});

test("optional entry with binary not on PATH → skipped_optional, next entry used", () => {
  const mockDetect = (binary) => ({
    installed: binary === "codex",
    binary,
    version: binary === "codex" ? "1.0.0" : null,
  });

  const result = routePrompt("hello", {
    config: baseConfig([
      { provider: "claude", optional: true },
      { provider: "codex", optional: false },
    ]),
    state: { providers: {} },
    batonStore: {},
    detectBinary: mockDetect,
    runner: () => ({ exitCode: 0, stdout: "codex-reply", stderr: "", latencyMs: 5, error: null }),
  });

  assert.equal(result.ok, true);
  assert.equal(result.output, "codex-reply");
  assert.equal(result.attempts[0].status, "skipped_optional");
  assert.equal(result.attempts[0].provider, "claude");
  assert.equal(result.attempts[1].status, "ok");
});

test("optional entry with binary on PATH is not skipped", () => {
  const mockDetect = (binary) => ({ installed: binary === "claude", binary, version: "installed" });

  const result = routePrompt("hello", {
    config: baseConfig([{ provider: "claude", optional: true }]),
    state: { providers: {} },
    batonStore: {},
    detectBinary: mockDetect,
    runner: okRunner,
  });

  assert.equal(result.ok, true);
  assert.equal(result.attempts[0].status, "ok");
});

test("entry failover:false stops chain after exec error without trying next entry", () => {
  const result = routePrompt("hello", {
    config: baseConfig([
      { provider: "claude", optional: false, failover: false },
      { provider: "codex", optional: false },
    ]),
    state: { providers: {} },
    batonStore: {},
    runner: errRunner,
  });

  assert.equal(result.ok, false);
  assert.equal(result.attempts.length, 1, "should stop after failover:false entry");
  assert.equal(result.attempts[0].provider, "claude");
  assert.equal(result.attempts[0].status, "exec_error");
  assert.equal(result.stoppedByFailover, true);
});

test("failover:false stop returns the failing entry's error (not generic chain-exhausted message)", () => {
  const result = routePrompt("hello", {
    config: baseConfig([
      { provider: "claude", optional: false, failover: false },
      { provider: "codex", optional: false },
    ]),
    state: { providers: {} },
    batonStore: {},
    runner: () => ({ exitCode: 1, stdout: "", stderr: "auth required", latencyMs: 5, error: null }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.stoppedByFailover, true);
  assert.ok(!result.output?.includes("All configured subscription CLIs"), "should not show generic chain-exhausted message");
  assert.ok(result.output?.includes("auth required"), `output should contain runner's error, got: ${result.output}`);
});

test("failover:false stop on heartbeat does not return ok:true with NO_REPLY", () => {
  const result = routePrompt("NO_REPLY heartbeat", {
    config: baseConfig([
      { provider: "claude", optional: false, failover: false },
      { provider: "codex", optional: false },
    ]),
    state: { providers: {} },
    batonStore: {},
    runner: errRunner,
  });

  assert.equal(result.ok, false);
  assert.equal(result.stoppedByFailover, true, "stoppedByFailover case should take precedence over heartbeat NO_REPLY");
});

test("top-level failover:false stops chain after first exec error", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude", "codex"], { failover: false }),
    state: { providers: {} },
    batonStore: {},
    runner: errRunner,
  });

  assert.equal(result.ok, false);
  assert.equal(result.attempts.length, 1, "top-level failover:false should stop after first entry");
  assert.equal(result.attempts[0].provider, "claude");
});

test("state is persisted to stateDir and reloadable with entry.key key", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-chain-test-"));
  try {
    routePrompt("hello", {
      config: baseConfig([{ provider: "claude", model: "sonnet", optional: false }]),
      stateDir: tmpDir,
      batonStore: {},
      runner: okRunner,
    });

    const reloaded = loadState(tmpDir);
    assert.ok(reloaded.providers["claude:sonnet"], "state must be keyed by claude:sonnet");
    assert.equal(reloaded.providers["claude:sonnet"].status, "healthy");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("failover:false on quota error stops chain and persists cooldown to disk", () => {
  const now = new Date("2025-06-01T10:00:00Z");
  const quotaMsg = "You've hit your 5-hour limit. Resets at 10:00pm.";
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-chain-test-"));
  try {
    const result = routePrompt("hello", {
      now,
      config: baseConfig([
        { provider: "claude", optional: false, failover: false },
        { provider: "codex", optional: false },
      ]),
      stateDir: tmpDir,
      batonStore: {},
      runner: () => ({ exitCode: 1, stdout: "", stderr: quotaMsg, latencyMs: 5, error: null }),
    });

    assert.equal(result.ok, false);
    assert.equal(result.stoppedByFailover, true);
    assert.equal(result.attempts.length, 1);
    assert.equal(result.attempts[0].status, "quota_exhausted");

    const reloaded = loadState(tmpDir);
    assert.ok(reloaded.providers["claude"]?.cooldownUntil, "cooldown should be persisted to disk");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("config from loadConfig (with chainEntries) is handled correctly by routePrompt", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "router-chain-test-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "clawsub.json"),
      JSON.stringify({ chain: [{ provider: "claude", model: "sonnet", optional: false }], workspace: "/tmp" })
    );
    const config = loadConfig(tmpDir);
    assert.ok(Array.isArray(config.chainEntries), "loadConfig should produce chainEntries");
    assert.equal(config.chainEntries[0].key, "claude:sonnet");

    const result = routePrompt("hello", {
      config: { ...config, enableSessionBaton: false },
      state: { providers: {} },
      batonStore: {},
      runner: okRunner,
    });

    assert.equal(result.ok, true);
    assert.equal(result.key, "claude:sonnet");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("failover:false stop on quota error returns actual quota message", () => {
  const quotaMsg = "You've hit your 5-hour limit. Resets at 10:00pm.";
  const result = routePrompt("hello", {
    now: new Date("2025-01-01T12:00:00Z"),
    config: baseConfig([
      { provider: "claude", optional: false, failover: false },
      { provider: "codex", optional: false },
    ]),
    state: { providers: {} },
    batonStore: {},
    runner: () => ({ exitCode: 1, stdout: "", stderr: quotaMsg, latencyMs: 5, error: null }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.stoppedByFailover, true);
  assert.equal(result.attempts[0].status, "quota_exhausted");
  assert.ok(result.output?.includes(quotaMsg), `output should contain quota message, got: ${result.output}`);
  assert.ok(result.output?.includes("Cooldown until:"), `output should include cooldown, got: ${result.output}`);
});

test("failover:false stop on auth error returns auth message and remediation", () => {
  const authMsg = "OAuth token refresh failed";
  const result = routePrompt("hello", {
    now: new Date("2025-01-01T12:00:00Z"),
    config: baseConfig([
      { provider: "claude", optional: false, failover: false },
      { provider: "codex", optional: false },
    ]),
    state: { providers: {} },
    batonStore: {},
    runner: () => ({ exitCode: 1, stdout: "", stderr: authMsg, latencyMs: 5, error: null }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.stoppedByFailover, true);
  assert.equal(result.attempts[0].status, "auth_expired");
  assert.ok(result.output?.includes(authMsg), `output should contain auth message, got: ${result.output}`);
  assert.ok(result.output?.includes("Fix:"), `output should include remediation, got: ${result.output}`);
});

test("onlyProvider uses configured model, args and failover from matching entry", () => {
  const captured = [];
  const capturingRunner = (spec) => {
    captured.push(spec);
    return okRunner();
  };

  const result = routePrompt("hello", {
    config: {
      ...baseConfig([{ provider: "claude", model: "opus", args: ["--dangerously-skip-permissions"], optional: false, failover: false }]),
    },
    state: { providers: {} },
    batonStore: {},
    runner: capturingRunner,
    onlyProvider: "claude",
  });

  assert.equal(result.ok, true);
  assert.equal(captured.length, 1);
  const idx = captured[0].args.indexOf("--model");
  assert.ok(idx >= 0, `--model not in args: ${JSON.stringify(captured[0].args)}`);
  assert.equal(captured[0].args[idx + 1], "opus");
  assert.ok(captured[0].args.includes("--dangerously-skip-permissions"), `entry.args not forwarded: ${JSON.stringify(captured[0].args)}`);
});

test("onlyProvider with failover:false stops and sets stoppedByFailover on runner failure", () => {
  const result = routePrompt("hello", {
    config: {
      ...baseConfig([{ provider: "claude", model: "opus", optional: false, failover: false }]),
    },
    state: { providers: {} },
    batonStore: {},
    runner: errRunner,
    onlyProvider: "claude",
  });

  assert.equal(result.ok, false);
  assert.equal(result.stoppedByFailover, true);
});

test("onlyProvider respects per-entry cooldown keyed by provider:model", () => {
  const now = new Date("2025-01-01T12:00:00Z");
  const cooldownUntil = new Date(now.getTime() + 60 * 60_000).toISOString();

  const result = routePrompt("hello", {
    now,
    config: baseConfig([{ provider: "claude", model: "opus", optional: false }]),
    state: { providers: { "claude:opus": { status: "cooldown", cooldownUntil } } },
    batonStore: {},
    runner: okRunner,
    onlyProvider: "claude:opus",
  });

  assert.equal(result.ok, false);
  assert.equal(result.attempts[0].status, "skipped_cooldown");
  assert.equal(result.attempts[0].key, "claude:opus");
});

// ── CS-51: Timeout forwarding, chain deadline, timed_out classification ──

test("perAttemptTimeoutMs is forwarded to runner as timeoutMs", () => {
  const captured = [];
  const capturingRunner = (spec) => { captured.push(spec); return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 5, error: null }; };

  routePrompt("hello", {
    config: { ...baseConfig(["claude"]), perAttemptTimeoutMs: 42000 },
    state: { providers: {} },
    batonStore: {},
    runner: capturingRunner,
  });

  assert.equal(captured.length, 1);
  assert.equal(captured[0].timeoutMs, 42000, `expected timeoutMs=42000, got ${captured[0].timeoutMs}`);
});

test("ETIMEDOUT runner result is classified as timed_out, chain continues to healthy second entry", () => {
  let call = 0;
  const runner = () => {
    if (call++ === 0) return { exitCode: 1, stdout: "", stderr: "", latencyMs: 100, timedOut: true, error: null };
    return { exitCode: 0, stdout: "codex-ok", stderr: "", latencyMs: 5, timedOut: false, error: null };
  };

  const result = routePrompt("hello", {
    config: baseConfig(["claude", "codex"]),
    state: { providers: {} },
    batonStore: {},
    runner,
    perAttemptTimeoutMs: 100,
  });

  assert.equal(result.ok, true, "should succeed via codex after claude times out");
  assert.equal(result.output, "codex-ok");
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].status, "timed_out");
  assert.equal(result.attempts[0].provider, "claude");
  assert.equal(result.attempts[1].status, "ok");
});

test("all-failed chain terminates without spinning: exactly N attempts for N entries", () => {
  let callCount = 0;
  const runner = () => { callCount++; return { exitCode: 1, stdout: "", stderr: "err", latencyMs: 5, error: null }; };

  const result = routePrompt("hello", {
    config: baseConfig(["claude", "codex", "agy"]),
    state: { providers: {} },
    batonStore: {},
    runner,
  });

  assert.equal(result.ok, false);
  assert.equal(callCount, 3, "runner called exactly once per entry");
  assert.equal(result.attempts.length, 3);
});

test("chainDeadlineMs clips effectiveTimeoutMs for subsequent entries", () => {
  const capturedTimeouts = [];
  const runner = (spec) => {
    capturedTimeouts.push(spec.timeoutMs);
    return { exitCode: 1, stdout: "", stderr: "err", latencyMs: 80, error: null };
  };

  routePrompt("hello", {
    config: baseConfig(["claude", "codex"]),
    state: { providers: {} },
    batonStore: {},
    runner,
    perAttemptTimeoutMs: 1000,
    chainDeadlineMs: 150,
  });

  assert.equal(capturedTimeouts.length, 2);
  assert.ok(capturedTimeouts[0] >= 148 && capturedTimeouts[0] <= 150, `first entry gets full remaining budget near 150ms, got ${capturedTimeouts[0]}`);
  assert.ok(capturedTimeouts[1] >= 68 && capturedTimeouts[1] <= 70, `second entry gets ~70ms remaining (150-80), got ${capturedTimeouts[1]}`);
});

test("skipped_budget when no chain budget remains after first attempt", () => {
  const runner = () => ({ exitCode: 1, stdout: "", stderr: "err", latencyMs: 200, error: null });

  const result = routePrompt("hello", {
    config: baseConfig(["claude", "codex"]),
    state: { providers: {} },
    batonStore: {},
    runner,
    chainDeadlineMs: 100,
  });

  assert.equal(result.ok, false);
  assert.equal(result.attempts[0].status, "exec_error");
  assert.equal(result.attempts[1].status, "skipped_budget");
});

test("exhausted chain message includes per-entry causes for timed_out entries", () => {
  const runner = () => ({ exitCode: 1, stdout: "", stderr: "", latencyMs: 10, timedOut: true, error: null });

  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner,
    perAttemptTimeoutMs: 10,
  });

  assert.equal(result.ok, false);
  assert.match(result.output, /timed_out/, "output should mention timed_out");
});

test("failover:false on ETIMEDOUT stops chain and sets stoppedByFailover", () => {
  const result = routePrompt("hello", {
    config: baseConfig([
      { provider: "claude", optional: false, failover: false },
      { provider: "codex", optional: false },
    ]),
    state: { providers: {} },
    batonStore: {},
    runner: () => ({ exitCode: 1, stdout: "", stderr: "", latencyMs: 10, timedOut: true, error: null }),
    perAttemptTimeoutMs: 10,
  });

  assert.equal(result.ok, false);
  assert.equal(result.stoppedByFailover, true);
  assert.equal(result.attempts.length, 1);
  assert.equal(result.attempts[0].status, "timed_out");
});

test("chain deadline: timed_out first entry forwards remaining budget to healthy second entry", () => {
  const capturedTimeouts = [];
  let call = 0;
  const runner = (spec) => {
    capturedTimeouts.push(spec.timeoutMs);
    if (call++ === 0) return { exitCode: 1, stdout: "", stderr: "", latencyMs: 80, timedOut: true, error: null };
    return { exitCode: 0, stdout: "codex-ok", stderr: "", latencyMs: 5, timedOut: false, error: null };
  };

  const result = routePrompt("hello", {
    config: baseConfig(["claude", "codex"]),
    state: { providers: {} },
    batonStore: {},
    runner,
    perAttemptTimeoutMs: 1000,
    chainDeadlineMs: 150,
  });

  assert.equal(result.ok, true, "should succeed via codex");
  assert.equal(result.output, "codex-ok");
  assert.ok(capturedTimeouts[0] >= 148 && capturedTimeouts[0] <= 150, `first entry gets full 150ms remaining, got ${capturedTimeouts[0]}`);
  assert.ok(capturedTimeouts[1] >= 68 && capturedTimeouts[1] <= 70, `second entry gets ~70ms remaining (150-80), got ${capturedTimeouts[1]}`);
});

test("chain deadline exhausted: all remaining entries recorded as skipped_budget", () => {
  const runner = () => ({ exitCode: 1, stdout: "", stderr: "err", latencyMs: 200, timedOut: false, error: null });

  const result = routePrompt("hello", {
    config: baseConfig(["claude", "codex", "agy"]),
    state: { providers: {} },
    batonStore: {},
    runner,
    chainDeadlineMs: 100,
  });

  assert.equal(result.ok, false);
  assert.equal(result.attempts[0].status, "exec_error", "first entry ran and failed");
  assert.equal(result.attempts[1].status, "skipped_budget", "second entry skipped by budget");
  assert.equal(result.attempts[2].status, "skipped_budget", "third entry also skipped by budget");
  assert.equal(result.attempts.length, 3, "all three entries accounted for");
});

test("mixed failure output: reset ETA appears only for quota entry, not for timed_out entry", () => {
  const quotaUntil = new Date(Date.now() + 90 * 60_000).toISOString();
  const state = {
    providers: {
      claude: { status: "cooldown", cooldownUntil: quotaUntil, lastLimitAt: new Date().toISOString() },
    },
  };
  const runner = () => ({ exitCode: 1, stdout: "", stderr: "", latencyMs: 10, timedOut: true, error: null });

  const result = routePrompt("hello", {
    config: baseConfig(["claude", "codex"]),
    state,
    batonStore: {},
    runner,
    perAttemptTimeoutMs: 10,
  });

  assert.equal(result.ok, false);
  assert.match(result.output, /timed_out/, "output includes timed_out for codex");
  assert.match(result.output, /quota cooldown/, "output mentions quota cooldown for claude");
  const codexLine = result.output.split("\n").find(l => l.trim().startsWith("codex:"));
  assert.ok(codexLine, "output has a dedicated entry line for codex");
  assert.ok(!codexLine.includes("reset") && !codexLine.includes("min."), "codex entry line has no reset ETA");
});

test("defaultCommandRunner: returns timedOut:true via ETIMEDOUT when child ignores SIGTERM", async () => {
  const { defaultCommandRunner } = await import("../src/providers.mjs");
  const script = `process.on('SIGTERM', () => {}); setTimeout(() => {}, 60000);`;
  const start = Date.now();
  const res = defaultCommandRunner({
    command: process.execPath,
    args: ["-e", script],
    input: undefined,
    timeoutMs: 200,
    cwd: process.cwd(),
  });
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 2000, `should complete within 2s, took ${elapsed}ms`);
  assert.equal(res.timedOut, true, "should be marked timedOut");
});

test("defaultCommandRunner: non-timeout SIGKILL is NOT marked timedOut", async () => {
  const { defaultCommandRunner } = await import("../src/providers.mjs");
  const script = `process.kill(process.pid, 'SIGKILL');`;
  const res = defaultCommandRunner({
    command: process.execPath,
    args: ["-e", script],
    input: undefined,
    timeoutMs: 5000,
    cwd: process.cwd(),
  });
  assert.equal(res.timedOut, false, "external SIGKILL should NOT be timedOut");
});

// ── CS-51: Budget config validation ──

test("perAttemptTimeoutMs: 0 returns configError", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: okRunner,
    perAttemptTimeoutMs: 0,
  });
  assert.equal(result.ok, false);
  assert.equal(result.configError, true);
  assert.match(result.output, /perAttemptTimeoutMs/);
});

test("perAttemptTimeoutMs: -1 returns configError", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: okRunner,
    perAttemptTimeoutMs: -1,
  });
  assert.equal(result.ok, false);
  assert.equal(result.configError, true);
});

test("perAttemptTimeoutMs: string returns configError", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: okRunner,
    perAttemptTimeoutMs: "300000",
  });
  assert.equal(result.ok, false);
  assert.equal(result.configError, true);
});

test("perAttemptTimeoutMs: float returns configError", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: okRunner,
    perAttemptTimeoutMs: 1.5,
  });
  assert.equal(result.ok, false);
  assert.equal(result.configError, true);
});

test("chainDeadlineMs: 0 returns configError", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: okRunner,
    chainDeadlineMs: 0,
  });
  assert.equal(result.ok, false);
  assert.equal(result.configError, true);
  assert.match(result.output, /chainDeadlineMs/);
});

test("chainDeadlineMs: -1 returns configError", () => {
  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: okRunner,
    chainDeadlineMs: -1,
  });
  assert.equal(result.ok, false);
  assert.equal(result.configError, true);
});

test("omitting perAttemptTimeoutMs and chainDeadlineMs uses 900000ms default and no deadline", () => {
  const captured = [];
  const capturingRunner = (spec) => { captured.push(spec); return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 5, error: null }; };

  const result = routePrompt("hello", {
    config: baseConfig(["claude"]),
    state: { providers: {} },
    batonStore: {},
    runner: capturingRunner,
  });

  assert.equal(result.ok, true);
  assert.equal(captured[0].timeoutMs, 900_000, "default perAttemptTimeoutMs should be 900000");
});
