import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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
  loadState,
  loopInit,
  parseResetTime,
  PROVIDER_PRICING,
  recordTurnSavings,
  recordVersionSnapshot,
  routePrompt,
  runDoctor,
  saveState,
  normalizeQuotaTelemetry,
  assessQuotaHealth,
  DEFAULT_QUOTA_CONFIG,
  QUOTA_STALE_MS,
  recordQuotaHealthTransition,
  getUnreadQuotaNotices,
  markQuotaNoticesRead,
} from "../src/index.mjs";
import { inspectOpenClawJson } from "../src/openclaw-config.mjs";
import { generateSystemdService, installSystemdService, resolvePATHDirs } from "../src/ubuntu-systemd.mjs";
import pluginEntry, { buildAgyCliBackend, parseAgyJsonlEvent, parseGeminiJsonlEvent, parseJSONL, resolveAgyCommand } from "../src/plugin.mjs";

test("isQuotaError detects Claude 5-hour/weekly limits, Codex 429s, and Gemini ResourceExhausted", () => {
  assert.equal(isQuotaError('{"type":"result","error":"usage_limit_reached: resets 6:50pm"}'), true);
  assert.equal(isQuotaError("You've hit your 5-hour limit. Resets at 10:00pm."), true);
  assert.equal(isQuotaError("You've hit your weekly limit. Resets Nov 28, 10:00am."), true);
  assert.equal(isQuotaError("Error: HTTP 429 Too Many Requests"), true);
  assert.equal(isQuotaError("GoogleGenerativeAIError: ResourceExhausted: Quota exceeded"), true);
  assert.equal(isQuotaError("Normal assistant response with 200 OK"), false);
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
  assert.ok(result.attempts[0].remediation.includes("--provider claude"));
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
  const rootSkillPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../SKILL.md");
  const pkgSkillPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../skills/clawsub/SKILL.md");
  assert.equal(
    fs.readFileSync(rootSkillPath, "utf8"),
    fs.readFileSync(pkgSkillPath, "utf8"),
    "Root SKILL.md must be byte-identical to skills/clawsub/SKILL.md"
  );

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
  const result = generateSystemdService({ nodeBinDir: "/usr/local/bin", homeDir: "/tmp/fakehome", checkGateway: false });
  assert.ok(path.isAbsolute(result.suggestedPath), "suggestedPath must be absolute");
  assert.ok(result.suggestedPath.startsWith("/tmp/fakehome"), "suggestedPath must be under homeDir");
});

test("generateSystemdService PATH includes nodeBinDir and ~/.local/bin", () => {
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
    { env: { ...process.env, HOME: tmpDir, PATH: `${tmpDir}:${process.env.PATH}` }, encoding: "utf8" }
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
  });

  assert.equal(result.ok, true);
  assert.equal(result.legacyServiceExists, true);
  assert.ok(called.includes("systemctl --user disable openclaw-sub"), "must disable legacy service");
  assert.ok(called.includes("systemctl --user stop openclaw-sub"), "must stop legacy service");
  assert.equal(result.migrateResult.disabled, true);
  assert.equal(result.migrateResult.stopped, true);
});

test("resolvePATHDirs includes each tool dir and npm global bin, dedupes shared dirs", () => {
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
    { env: { ...process.env, HOME: tmpDir, PATH: `${tmpDir}:${process.env.PATH}` }, encoding: "utf8" }
  );
  assert.equal(result.status, 1, "exit code must be 1 when disable or stop fails");
});

test("install-systemd --dry-run --migrate prints legacy service path and disable/stop commands", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-drymigrate-"));
  const legacyDir = path.join(tmpDir, ".config", "systemd", "user");
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, "openclaw-gateway.service"), "[Unit]\nDescription=gateway\n");
  fs.writeFileSync(path.join(legacyDir, "openclaw-sub.service"), "[Unit]\nDescription=legacy\n");

  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [binPath, "install-systemd", "--dry-run", "--migrate"],
    { env: { ...process.env, HOME: tmpDir }, encoding: "utf8" }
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
  assert.match(codexReceived.prompt, /Mid-Turn Credit Exhaustion Handoff from claude/);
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
    turn2.output.includes("openclaw models auth login --provider claude --force"),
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
    assert.ok(slice.includes("Suggested PR title"), `${list} subsection must have a Suggested PR title`);
    assert.ok(slice.includes("Suggested PR body"), `${list} subsection must have a Suggested PR body`);
  }

  assert.ok(content.includes("## 6."), "SOCIALIZATION.md must contain Section 6 heading");
  const sec6Start = content.indexOf("## 6.");
  const afterSec6 = content.slice(sec6Start);
  const nextSecHeading = afterSec6.search(/\n## \d/);
  const sec6 = nextSecHeading === -1 ? afterSec6 : afterSec6.slice(0, nextSecHeading);
  assert.ok(sec6.includes("openclaw-sub"), "Section 6 fenced block must reference openclaw-sub");
  assert.ok(
    sec6.includes("npx github:ecimionatto/openclaw-sub init"),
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
test("check-install-docs: passes when CLAWSUB_REGISTRY_STATUS=published regardless of doc content", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkdocs-"));
  try {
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
  const scriptPath = fileURLToPath(new URL("../scripts/check-install-docs.mjs", import.meta.url));
  // The actual repo docs have been updated to use npx github:... so this should pass
  const result = spawnSync(process.execPath, [scriptPath], {
    env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "404" },
    encoding: "utf8",
    cwd: fileURLToPath(new URL("..", import.meta.url)),
  });
  assert.equal(result.status, 0, `should pass when docs are clean; stderr: ${result.stderr}\nstdout: ${result.stdout}`);
});

test("check-install-docs: exits 1 when CLAWSUB_REGISTRY_STATUS=404 and a doc contains bare npx openclaw-sub", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-chkdocs2-"));
  try {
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

// ── npm-publish.sh tests (run the actual script against a stub npm) ─────────
const PUBLISH_SCRIPT = new URL("../scripts/npm-publish.sh", import.meta.url).pathname;

test("npm-publish.sh guard: cd.yml delegates to scripts/npm-publish.sh", () => {
  const cdYml = fs.readFileSync(
    new URL("../.github/workflows/cd.yml", import.meta.url).pathname,
    "utf8"
  );
  assert.ok(cdYml.includes("scripts/npm-publish.sh"), "cd.yml must call scripts/npm-publish.sh");
});

test("npm-publish.sh: OIDC success publishes and exits 0", () => {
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
  const e2eYml = fs.readFileSync(
    new URL("../.github/workflows/e2e.yml", import.meta.url).pathname,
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
  const gatePath = new URL("../scripts/gate-v1.sh", import.meta.url).pathname;
  assert.ok(fs.existsSync(gatePath), "scripts/gate-v1.sh must exist");
  const stat = fs.statSync(gatePath);
  assert.ok(stat.mode & 0o111, "scripts/gate-v1.sh must be executable");
});

test("package.json has gate:v1 script pointing to scripts/gate-v1.sh", () => {
  const pkg = JSON.parse(
    fs.readFileSync(new URL("../package.json", import.meta.url).pathname, "utf8")
  );
  assert.ok(pkg.scripts["gate:v1"], "package.json must have a gate:v1 script");
  assert.ok(
    pkg.scripts["gate:v1"].includes("scripts/gate-v1.sh"),
    "gate:v1 script must delegate to scripts/gate-v1.sh"
  );
});

test("gate-v1.sh exits 0 when all fixture scenarios pass", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-v1-pass-"));
  const scenariosDir = path.join(tmpDir, "scenarios");
  const stubsDir = path.join(tmpDir, "stubs");
  fs.mkdirSync(scenariosDir, { recursive: true });
  fs.mkdirSync(stubsDir, { recursive: true });
  fs.writeFileSync(path.join(scenariosDir, "01-pass.sh"), "#!/bin/sh\necho '  PASS: fixture'\n", { mode: 0o755 });
  const fakeBin = path.join(tmpDir, "clawsub");
  fs.writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const gatePath = new URL("../scripts/gate-v1.sh", import.meta.url).pathname;
  const result = spawnSync("bash", [gatePath], {
    env: { ...process.env, CLAWSUB: fakeBin, SCENARIOS_DIR: scenariosDir, STUBS_DIR: stubsDir },
    encoding: "utf8",
  });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  assert.strictEqual(result.status, 0, `gate should exit 0 on all-pass; stderr: ${result.stderr}`);
});

test("gate-v1.sh exits 1 when a fixture scenario fails", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-v1-fail-"));
  const scenariosDir = path.join(tmpDir, "scenarios");
  const stubsDir = path.join(tmpDir, "stubs");
  fs.mkdirSync(scenariosDir, { recursive: true });
  fs.mkdirSync(stubsDir, { recursive: true });
  fs.writeFileSync(path.join(scenariosDir, "01-fail.sh"), "#!/bin/sh\necho '  FAIL: fixture'\nexit 1\n", { mode: 0o755 });
  const fakeBin = path.join(tmpDir, "clawsub");
  fs.writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const gatePath = new URL("../scripts/gate-v1.sh", import.meta.url).pathname;
  const result = spawnSync("bash", [gatePath], {
    env: { ...process.env, CLAWSUB: fakeBin, SCENARIOS_DIR: scenariosDir, STUBS_DIR: stubsDir },
    encoding: "utf8",
  });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  assert.strictEqual(result.status, 1, `gate should exit 1 on failure; stderr: ${result.stderr}`);
});

test("gate-v1.sh exits 1 when a fixture scenario is blocked (exit 42)", () => {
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
  const gatePath = new URL("../scripts/gate-v1.sh", import.meta.url).pathname;
  const result = spawnSync("bash", [gatePath], {
    env: { ...process.env, CLAWSUB: fakeBin, SCENARIOS_DIR: scenariosDir, STUBS_DIR: stubsDir },
    encoding: "utf8",
  });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  assert.strictEqual(result.status, 1, `gate should exit 1 when blocked; stderr: ${result.stderr}`);
});

test("gate-v1.sh exits 1 when a blocked scenario unexpectedly passes", () => {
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
  const gatePath = new URL("../scripts/gate-v1.sh", import.meta.url).pathname;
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
    providerId: "claude", source: "src-a", allowanceUsed: 500, allowanceTotal: 1000,
    checkedAt: new Date().toISOString(),
  });
  const t2 = normalizeQuotaTelemetry({
    providerId: "codex", source: "src-b", allowanceUsed: 500, allowanceTotal: 1000,
    checkedAt: new Date().toISOString(),
  });
  const result = assessQuotaHealth([t, t2]);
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
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 795, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const result = assessQuotaHealth([t1, t2]);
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
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: staleAt }, now);
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.level, "warning");
  assert.ok(result.reason.toLowerCase().includes("redundancy"));
  assert.ok(result.reason.includes("1"));
});

test("assessQuotaHealth: two verified independent routes is healthy (not degraded)", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const result = assessQuotaHealth([t1, t2]);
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
  const t1_stale = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: staleAt }, now);
  const t1_fresh = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const degraded = assessQuotaHealth([t1_stale, t2]);
  assert.equal(degraded.level, "warning");
  const recovered = assessQuotaHealth([t1_fresh, t2]);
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
});

test("assessQuotaHealth: distinct accountIds are independent pools", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t2 = normalizeQuotaTelemetry({ providerId: "claude", accountId: "acct-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.pools.length, 2);
  assert.equal(result.level, "ok");
});

test("assessQuotaHealth: same source different accountId stays in separate pools", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude:sonnet", source: "anthropic", accountId: "acct-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const t2 = normalizeQuotaTelemetry({ providerId: "claude:opus", source: "anthropic", accountId: "acct-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() });
  const result = assessQuotaHealth([t1, t2]);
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
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.level, "warning");
  assert.match(result.reason, /1 verified independent route remains/);
});

test("assessQuotaHealth: two verified known pools with low usage — ok", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 200, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.level, "ok");
});

test("assessQuotaHealth: recovery driven by readiness — unknown quota becomes known", () => {
  const now = new Date();
  const tUnknown = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 200, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const degraded = assessQuotaHealth([tUnknown, t2]);
  assert.equal(degraded.level, "warning");
  const tKnown = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 200, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const recovered = assessQuotaHealth([tKnown, t2]);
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
});

// ── CS-53: ratio overflow (issue #342) ───────────────────────────────────────

test("normalizeQuotaTelemetry: ratio overflow is capped, unknown:false, serializes cleanly", () => {
  const now = new Date();
  const result = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: Number.MAX_VALUE, allowanceTotal: Number.MIN_VALUE, checkedAt: now.toISOString() }, now);
  assert.equal(result.unknown, false);
  assert.ok(Number.isFinite(result.ratio), "ratio must be finite");
  assert.ok(Number.isFinite(result.pct), "pct must be finite");
  assert.ok(result.ratio > 100, "overflow ratio must exceed 100 to preserve threshold ordering");
  const serialized = JSON.parse(JSON.stringify(result));
  assert.notEqual(serialized.ratio, null);
  assert.notEqual(serialized.pct, null);
  assert.ok(serialized.ratio > 100, "serialized ratio must exceed 100");
});

test("assessQuotaHealth: overflow pool triggers alert and serializes pool values and reason", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: Number.MAX_VALUE, allowanceTotal: Number.MIN_VALUE, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1]);
  assert.equal(result.level, "critical");
  const serialized = JSON.parse(JSON.stringify(result));
  assert.ok(serialized.pools[0].pct > 100, "serialized pool pct must exceed 100");
  assert.ok(serialized.reason.includes("%"), "reason must include percentage");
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
  const result = assessQuotaHealth([t1, t2]);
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
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", checkedAt: now.toISOString() }, now);
  assert.equal(t1.unknown, true);
  assert.equal(t2.unknown, true);
  const result = assessQuotaHealth([t1, t2], {}, { claude: true, codex: true });
  assert.equal(result.level, "ok");
});

test("assessQuotaHealth: recovery when only readiness changes (not quota data)", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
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
  assert.ok(ovPool.ratio > bigPool.ratio, "overflow ratio must exceed finite 1e17-scale ratio");
  assert.ok(serialized.reason.includes("%"), "reason must include %");
});

// ── CS-53: readiness evidence independent of quota freshness (issue #411) ────────

test("assessQuotaHealth: empty readiness map treats as zero verified routes — defers background", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", allowanceUsed: 100, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2], {}, {});
  assert.equal(result.level, "warning");
  assert.match(result.reason, /0 verified independent routes remain/);
  assert.equal(result.shouldDeferBackground, true);
});

test("assessQuotaHealth: zero verified routes with unavailable quota percentages", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", checkedAt: now.toISOString() }, now);
  assert.equal(t1.unknown, true);
  assert.equal(t2.unknown, true);
  const result = assessQuotaHealth([t1, t2], {}, { claude: false, codex: false });
  assert.equal(result.level, "warning");
  assert.match(result.reason, /0 verified independent routes remain/);
});

test("assessQuotaHealth: one verified route with unavailable quota percentage", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", checkedAt: now.toISOString() }, now);
  assert.equal(t1.unknown, true);
  const result = assessQuotaHealth([t1, t2], {}, { claude: true, codex: false });
  assert.equal(result.level, "warning");
  assert.match(result.reason, /1 verified independent route remains/);
});

test("assessQuotaHealth: recovery when only readiness changes — unavailable quota percentages", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude", source: "src-a", checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "codex", source: "src-b", checkedAt: now.toISOString() }, now);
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
  const result = assessQuotaHealth([t1, t2]);
  assert.equal(result.pools.length, 2);
  const sources = result.pools.map((p) => p.source).sort();
  assert.deepEqual(sources, ["src-a", "src-b"]);
  assert.ok(result.pools.every((p) => p.entries.length === 1), "each pool holds exactly its own entry");
  assert.equal(result.level, "ok");
});

test("assessQuotaHealth: same source different accountId — exact pool membership per account", () => {
  const now = new Date();
  const t1 = normalizeQuotaTelemetry({ providerId: "claude:sonnet", source: "anthropic", accountId: "acct-a", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const t2 = normalizeQuotaTelemetry({ providerId: "claude:opus", source: "anthropic", accountId: "acct-b", allowanceUsed: 300, allowanceTotal: 1000, checkedAt: now.toISOString() }, now);
  const result = assessQuotaHealth([t1, t2]);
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
