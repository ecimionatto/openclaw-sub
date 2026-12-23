import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, recordTurnSavings, saveState, loadState } from "../src/state.mjs";
import { computeSavings } from "../src/savings.mjs";
import { routePrompt } from "../src/router.mjs";
import { recordCompletedTurn, loadBatonStore } from "../src/baton.mjs";
import { spawnSync } from "node:child_process";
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

  it("uses role chain — worker gets codex, never touches claude", () => {
    const dir = makeTmpDir();
    const config = makeConfig(dir, {
      worker: { chain: ["codex"] },
      reviewer: { chain: ["agy"] },
    });
    const attempts = [];
    const runner = ({ command }) => {
      const provider = command.includes("claude") ? "claude" : command.includes("codex") ? "codex" : "agy";
      attempts.push(provider);
      if (provider === "codex") return { exitCode: 0, stdout: "ok from codex", stderr: "", latencyMs: 10 };
      return { exitCode: 1, stdout: "", stderr: "fail", latencyMs: 10 };
    };
    const res = routePrompt("hello", { config, stateDir: dir, role: "worker", runner, detectBinary: () => ({ installed: true }) });
    assert.equal(res.ok, true);
    assert.equal(res.provider, "codex");
    assert.deepEqual(attempts, ["codex"], "only codex attempted for worker role, top-level claude never touched");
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
    assert.equal(providers[0], "claude", "top-level chain starts with claude for unknown role");
    assert.deepEqual(providers, ["claude"], "only claude tried since it succeeds");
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

describe("round-trip coverage", () => {
  it("role-scoped routePrompt saves role in baton turn on disk", () => {
    const dir = makeTmpDir();
    writeConfig(dir, {
      chain: ["claude", "codex"],
      roles: { worker: { chain: ["codex"] } },
    });
    const config = loadConfig(dir);
    const runner = () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10 });
    routePrompt("do work", { config, stateDir: dir, role: "worker", runner, detectBinary: () => ({ installed: true }) });
    const store = loadBatonStore(dir);
    const turns = store.sessions?.main?.turns || [];
    assert.ok(turns.length > 0, "at least one baton turn saved to disk");
    assert.equal(turns[turns.length - 1].role, "worker", "role carried in baton turn on disk");
  });

  it("baton turn without role has no role key", () => {
    const store = { sessions: {}, updatedAt: null };
    recordCompletedTurn(store, {
      sessionKey: "main",
      provider: "claude",
      prompt: "do work",
      response: "done",
    });
    assert.ok(!("role" in store.sessions.main.turns[0]), "no role key when omitted");
  });

  it("savings byRole persists to disk and reloads with correct counts", () => {
    const dir = makeTmpDir();
    const state = loadState(dir);
    recordTurnSavings(state, "claude", { promptChars: 100, responseChars: 200, role: "worker" });
    saveState(state, dir);
    const reloaded = loadState(dir);
    assert.ok(reloaded.savings.byRole?.worker, "byRole.worker persists to disk");
    assert.equal(reloaded.savings.byRole.worker.turnCount, 1, "turnCount reloaded");
  });

  it("__proto__ role name in config selects its configured chain without prototype pollution", () => {
    const dir = makeTmpDir();
    fs.writeFileSync(
      path.join(dir, "clawsub.json"),
      '{"chain":["claude"],"roles":{"__proto__":{"chain":["codex"]},"worker":{"chain":["agy"]}}}'
    );
    const config = loadConfig(dir);
    assert.ok(typeof Object.prototype.toString === "function", "Object.prototype not corrupted after loadConfig");
    const providers = [];
    const runner = ({ command }) => {
      const p = command.includes("claude") ? "claude" : command.includes("codex") ? "codex" : "agy";
      providers.push(p);
      return { exitCode: 0, stdout: `ok from ${p}`, stderr: "", latencyMs: 10 };
    };
    routePrompt("hello", { config, stateDir: dir, role: "__proto__", runner, detectBinary: () => ({ installed: true }) });
    assert.ok(typeof Object.prototype.toString === "function", "Object.prototype not corrupted after routePrompt");
    assert.ok(providers.length > 0, "some provider was tried for __proto__ role");
    assert.ok(!providers.includes("claude"), "top-level claude not used when __proto__ role has its own chain");
  });

  it("savings byRole stores __proto__ as own property, persists to disk, and reloads correctly", () => {
    const dir = makeTmpDir();
    // Seed with a different role first, save and reload so byRole is deserialized from JSON (no __proto__ key yet)
    const state0 = loadState(dir);
    recordTurnSavings(state0, "claude", { promptChars: 100, responseChars: 200, role: "worker" });
    saveState(state0, dir);
    const state = loadState(dir);
    recordTurnSavings(state, "claude", { promptChars: 100, responseChars: 200, role: "__proto__" });
    assert.ok(Object.prototype.hasOwnProperty.call(state.savings.byRole, "__proto__"), "__proto__ stored as own property before save");
    saveState(state, dir);
    const reloaded = loadState(dir);
    assert.ok(Object.prototype.hasOwnProperty.call(reloaded.savings.byRole, "__proto__"), "__proto__ stored as own property after reload");
    assert.equal(reloaded.savings.byRole["__proto__"].turnCount, 1, "turnCount persists after JSON round-trip");
    assert.ok(typeof Object.prototype.toString === "function", "Object.prototype not corrupted");
  });

  it("init --role validation: bare flag detected early (single boolean path)", () => {
    const tmpHome = makeTmpDir();
    const result = spawnSync(
      process.execPath,
      [path.resolve("./bin/clawsub.mjs"), "init", "--role"],
      {
        encoding: "utf8",
        timeout: 5000,
        env: { PATH: process.env.PATH, HOME: tmpHome, CLAWSUB_HOME: tmpHome, NO_COLOR: "1" },
      }
    );
    assert.notEqual(result.status, 0, "bare --role must exit non-zero");
    assert.ok(
      (result.stderr || "").includes("--role") || (result.stdout || "").includes("--role"),
      "error references --role"
    );
    const output = (result.stdout || "") + (result.stderr || "");
    assert.ok(!output.includes("[1/5]"), "validation must fail before setup begins");
  });

  it("init --role validation: repeated --role array including bare flag fails before setup", () => {
    const tmpHome = makeTmpDir();
    const result = spawnSync(
      process.execPath,
      [path.resolve("./bin/clawsub.mjs"), "init", "--chain", "claude", "--role", "worker=claude", "--role"],
      {
        encoding: "utf8",
        timeout: 5000,
        env: { PATH: process.env.PATH, HOME: tmpHome, CLAWSUB_HOME: tmpHome, NO_COLOR: "1" },
      }
    );
    assert.notEqual(result.status, 0, "bare --role in repeated array must exit non-zero");
    const output = (result.stdout || "") + (result.stderr || "");
    assert.ok(!output.includes("[1/5]"), "validation must fail before setup begins");
  });

  it("init --role validation: malformed flag (no =) fails before setup", () => {
    const tmpHome = makeTmpDir();
    const result = spawnSync(
      process.execPath,
      [path.resolve("./bin/clawsub.mjs"), "init", "--chain", "claude", "--role", "workernoeq"],
      {
        encoding: "utf8",
        timeout: 5000,
        env: { PATH: process.env.PATH, HOME: tmpHome, CLAWSUB_HOME: tmpHome, NO_COLOR: "1" },
      }
    );
    assert.notEqual(result.status, 0, "malformed --role must exit non-zero");
    const output = (result.stdout || "") + (result.stderr || "");
    assert.ok(!output.includes("[1/5]"), "validation must fail before setup begins");
  });

  it("init preserves untouched roles including own __proto__, model qualifiers, and entry-level failover when no --role flags given", () => {
    if (process.platform === "win32") { return; }
    const tmpHome = makeTmpDir();
    // Write JSON directly as a string so __proto__ is a literal key (not a prototype setter)
    const rawJson = `{"chain":["claude"],"workspace":${JSON.stringify(tmpHome)},"roles":{"__proto__":{"chain":["codex"]},"worker":{"chain":[{"provider":"codex","model":"o3","failover":false}]},"reviewer":{"chain":["agy"]}}}`;
    fs.writeFileSync(path.join(tmpHome, "clawsub.json"), rawJson);
    const result = spawnSync(
      process.execPath,
      [path.resolve("./bin/clawsub.mjs"), "init", "--chain", "claude", "--workspace", tmpHome],
      {
        encoding: "utf8",
        timeout: 10000,
        env: { PATH: process.env.PATH, HOME: tmpHome, CLAWSUB_HOME: tmpHome, NO_COLOR: "1" },
      }
    );
    assert.equal(result.status, 0, "init must exit 0 on success");
    const savedRaw = fs.readFileSync(path.join(tmpHome, "clawsub.json"), "utf8");
    assert.notEqual(savedRaw, rawJson, "init must rewrite the config file");
    const saved = JSON.parse(savedRaw);
    assert.ok(saved.roles, "roles preserved after init");
    assert.ok(Object.hasOwn(saved.roles, "__proto__"), "__proto__ is own property of saved.roles");
    const workerChain = saved.roles?.worker?.chain;
    assert.ok(Array.isArray(workerChain) && workerChain.length > 0, "worker chain preserved");
    const hasEntryFailover = workerChain.some(e => typeof e === "object" && e.failover === false);
    assert.ok(hasEntryFailover, "entry-level failover:false preserved in worker chain");
    const hasModelQualifier = workerChain.some(e => typeof e === "object" && e.model === "o3");
    assert.ok(hasModelQualifier, "model qualifier preserved in worker chain");
    assert.ok(saved.roles?.reviewer, "reviewer role preserved");
  });
});
