import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, recordTurnSavings } from "../src/state.mjs";
import { computeSavings } from "../src/savings.mjs";
import { routePrompt } from "../src/router.mjs";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-role-test-"));
}

function writeConfig(dir, cfg) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "clawsub.json"), JSON.stringify(cfg, null, 2));
}

describe("roles config normalization", () => {
  it("loadConfig normalizes roles map when present", () => {
    const dir = makeTmpDir();
    writeConfig(dir, {
      chain: ["claude", "codex", "agy"],
      roles: {
        worker: { chain: ["claude", "codex"] },
        reviewer: { chain: ["codex"] },
        pm: { chain: ["agy"], systemPrompt: "You are a PM." },
      },
    });
    const config = loadConfig(dir);
    assert.ok(config.roles, "roles should be present");
    assert.ok(Array.isArray(config.roles.worker.chainEntries), "worker chainEntries normalized");
    assert.equal(config.roles.worker.chainEntries[0].provider, "claude");
    assert.equal(config.roles.reviewer.chainEntries[0].provider, "codex");
    assert.equal(config.roles.pm.systemPrompt, "You are a PM.");
  });

  it("loadConfig with no roles returns no roles key", () => {
    const dir = makeTmpDir();
    writeConfig(dir, { chain: ["claude", "codex"] });
    const config = loadConfig(dir);
    assert.ok(!config.roles || Object.keys(config.roles).length === 0);
  });

  it("loadConfig throws on invalid role chain", () => {
    const dir = makeTmpDir();
    writeConfig(dir, {
      chain: ["claude"],
      roles: { worker: { chain: ["unknown_provider"] } },
    });
    assert.throws(() => loadConfig(dir), /Unknown provider/);
  });
});

describe("routePrompt with role", () => {
  function makeConfig(dir, roles) {
    writeConfig(dir, {
      chain: ["claude", "codex", "agy"],
      roles,
    });
    return loadConfig(dir);
  }

  it("uses role chain — worker gets claude first, never tries codex", () => {
    const dir = makeTmpDir();
    const config = makeConfig(dir, {
      worker: { chain: ["claude"] },
      reviewer: { chain: ["codex"] },
    });
    const attempts = [];
    const runner = ({ command }) => {
      const provider = command.includes("claude") ? "claude" : command.includes("codex") ? "codex" : "agy";
      attempts.push(provider);
      if (provider === "claude") return { exitCode: 0, stdout: "ok from claude", stderr: "", latencyMs: 10 };
      return { exitCode: 1, stdout: "", stderr: "fail", latencyMs: 10 };
    };
    const res = routePrompt("hello", { config, stateDir: dir, role: "worker", runner, detectBinary: () => ({ installed: true }) });
    assert.equal(res.ok, true);
    assert.equal(res.provider, "claude");
    assert.ok(!attempts.includes("codex"), "reviewer chain (codex) should not be tried for worker role");
  });

  it("uses role chain — reviewer gets codex first, never touches claude", () => {
    const dir = makeTmpDir();
    const config = makeConfig(dir, {
      worker: { chain: ["claude"] },
      reviewer: { chain: ["codex"] },
    });
    const claudeCalled = { value: false };
    const runner = ({ command }) => {
      if (command.includes("claude")) { claudeCalled.value = true; return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10 }; }
      return { exitCode: 0, stdout: "ok from codex", stderr: "", latencyMs: 10 };
    };
    const res = routePrompt("hello", { config, stateDir: dir, role: "reviewer", runner, detectBinary: () => ({ installed: true }) });
    assert.equal(res.ok, true);
    assert.equal(claudeCalled.value, false, "claude quota should not be touched for reviewer role");
  });

  it("falls back to top-level chain when role is not configured", () => {
    const dir = makeTmpDir();
    const config = makeConfig(dir, { worker: { chain: ["claude"] } });
    const providers = [];
    const runner = ({ command }) => {
      const p = command.includes("claude") ? "claude" : command.includes("codex") ? "codex" : "agy";
      providers.push(p);
      return { exitCode: 0, stdout: `ok from ${p}`, stderr: "", latencyMs: 10 };
    };
    const res = routePrompt("hello", { config, stateDir: dir, role: "unknown_role", runner, detectBinary: () => ({ installed: true }) });
    assert.equal(res.ok, true);
    assert.ok(providers.length > 0);
  });

  it("falls back to top-level chain when no role specified", () => {
    const dir = makeTmpDir();
    const config = makeConfig(dir, { worker: { chain: ["codex"] } });
    const providers = [];
    const runner = ({ command }) => {
      const p = command.includes("claude") ? "claude" : command.includes("codex") ? "codex" : "agy";
      providers.push(p);
      return { exitCode: 0, stdout: `ok from ${p}`, stderr: "", latencyMs: 10 };
    };
    const res = routePrompt("hello", { config, stateDir: dir, runner, detectBinary: () => ({ installed: true }) });
    assert.equal(res.ok, true);
    assert.equal(providers[0], "claude", "top-level chain starts with claude");
  });

  it("role-specific failover stops chain after first failure when role sets failover:false", () => {
    const dir = makeTmpDir();
    const config = makeConfig(dir, {
      worker: { chain: ["claude", "codex"], failover: false },
    });
    const attempts = [];
    const runner = ({ command }) => {
      const p = command.includes("claude") ? "claude" : command.includes("codex") ? "codex" : "agy";
      attempts.push(p);
      return { exitCode: 1, stdout: "", stderr: "fail", latencyMs: 10 };
    };
    const res = routePrompt("hello", { config, stateDir: dir, role: "worker", runner, detectBinary: () => ({ installed: true }) });
    assert.equal(res.ok, false);
    assert.deepEqual(attempts, ["claude"], "failover:false must stop after first failure, never try codex");
  });

  it("role systemPrompt is prepended to prompt sent to provider", () => {
    const dir = makeTmpDir();
    const config = makeConfig(dir, {
      worker: { chain: ["claude"], systemPrompt: "You are a worker bot." },
    });
    let capturedInput = null;
    const runner = (spec) => {
      capturedInput = spec.input || "";
      return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10 };
    };
    routePrompt("do the task", { config, stateDir: dir, role: "worker", runner, detectBinary: () => ({ installed: true }) });
    assert.ok(capturedInput && capturedInput.includes("You are a worker bot."), "systemPrompt should be in prompt sent to provider");
    assert.ok(capturedInput && capturedInput.includes("do the task"), "original prompt preserved");
  });

  it("prototype-unsafe role names (constructor) fall back to top-level chain", () => {
    const dir = makeTmpDir();
    writeConfig(dir, {
      chain: ["claude", "codex", "agy"],
      roles: { worker: { chain: ["codex"] } },
    });
    const config = loadConfig(dir);
    const providers = [];
    const runner = ({ command }) => {
      const p = command.includes("claude") ? "claude" : command.includes("codex") ? "codex" : "agy";
      providers.push(p);
      return { exitCode: 0, stdout: `ok from ${p}`, stderr: "", latencyMs: 10 };
    };
    const res = routePrompt("hello", { config, stateDir: dir, role: "constructor", runner, detectBinary: () => ({ installed: true }) });
    assert.equal(res.ok, true);
    assert.equal(providers[0], "claude", "top-level chain used, not constructor builtin");
  });

  it("reviewer role selects codex exactly (not claude)", () => {
    const dir = makeTmpDir();
    const config = makeConfig(dir, {
      worker: { chain: ["claude"] },
      reviewer: { chain: ["codex"] },
    });
    const providers = [];
    const runner = ({ command }) => {
      const p = command.includes("claude") ? "claude" : command.includes("codex") ? "codex" : "agy";
      providers.push(p);
      if (p === "codex") return { exitCode: 0, stdout: "reviewed", stderr: "", latencyMs: 10 };
      return { exitCode: 1, stdout: "", stderr: "fail", latencyMs: 10 };
    };
    const res = routePrompt("review this", { config, stateDir: dir, role: "reviewer", runner, detectBinary: () => ({ installed: true }) });
    assert.equal(res.ok, true);
    assert.equal(res.provider, "codex", "reviewer must route to codex");
    assert.deepEqual(providers, ["codex"], "only codex attempted for reviewer role");
  });
});

describe("savings by role", () => {
  it("recordTurnSavings tracks by role when role provided", () => {
    const state = { savings: { providers: {}, byRole: {}, firstRecordedAt: null, lastRecordedAt: null } };
    recordTurnSavings(state, "claude", { promptChars: 100, responseChars: 200, role: "worker" });
    recordTurnSavings(state, "codex", { promptChars: 50, responseChars: 100, role: "reviewer" });
    assert.equal(state.savings.byRole.worker.turnCount, 1);
    assert.equal(state.savings.byRole.reviewer.turnCount, 1);
  });

  it("recordTurnSavings still works without role", () => {
    const state = { savings: { providers: {}, firstRecordedAt: null, lastRecordedAt: null } };
    recordTurnSavings(state, "claude", { promptChars: 100, responseChars: 200 });
    assert.equal(state.savings.providers.claude.turnCount, 1);
  });

  it("computeSavings byRole returns per-role breakdown", () => {
    const savings = {
      providers: { claude: { turnCount: 3, promptChars: 300, responseChars: 600 } },
      byRole: {
        worker: { turnCount: 2, promptChars: 200, responseChars: 400 },
        reviewer: { turnCount: 1, promptChars: 100, responseChars: 200 },
      },
      firstRecordedAt: new Date(Date.now() - 86400000).toISOString(),
      lastRecordedAt: new Date().toISOString(),
    };
    const result = computeSavings(savings);
    assert.ok(Array.isArray(result.byRole), "byRole should be an array");
    assert.ok(result.byRole.some(r => r.role === "worker"), "worker role present");
    assert.ok(result.byRole.some(r => r.role === "reviewer"), "reviewer role present");
    assert.equal(result.byRole.find(r => r.role === "worker").turnCount, 2);
  });

  it("savings byRole tracks prototype-unsafe names safely", () => {
    const state = { savings: { providers: {}, byRole: {}, firstRecordedAt: null, lastRecordedAt: null } };
    recordTurnSavings(state, "claude", { promptChars: 100, responseChars: 200, role: "constructor" });
    assert.ok(Object.prototype.hasOwnProperty.call(state.savings.byRole, "constructor"), "constructor stored as own property");
    assert.equal(state.savings.byRole["constructor"].turnCount, 1);
  });
});
