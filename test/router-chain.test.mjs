import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { routePrompt } from "../src/router.mjs";
import { loadConfig, loadState } from "../src/state.mjs";

// HOME isolation: redirect all default state dir lookups to a temp directory
let _tmpHome;
test.before(() => {
  _tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-test-home-"));
  process.env.CLAWSUB_HOME = _tmpHome;
});
test.after(() => {
  delete process.env.CLAWSUB_HOME;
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
