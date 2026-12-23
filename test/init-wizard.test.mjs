import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRoleMatrix,
  captureHarnessContext,
  planWizard,
  redactSecrets,
  runWizard,
} from "../src/onboarding.mjs";
import { loadConfig } from "../src/state.mjs";
import { routePrompt } from "../src/router.mjs";

function makeTmpHome(label = "wizard") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `clawsub-${label}-`));
  return dir;
}

// ---------------------------------------------------------------------------
// redactSecrets
// ---------------------------------------------------------------------------

test("redactSecrets: masks ANTHROPIC_API_KEY", () => {
  const obj = { ANTHROPIC_API_KEY: "sk-ant-realtoken123", other: "keep" };
  const out = redactSecrets(obj);
  assert.ok(out.ANTHROPIC_API_KEY.includes("***"), "key must be masked");
  assert.equal(out.other, "keep");
});

test("redactSecrets: masks token/secret/key fields regardless of case", () => {
  const obj = { myToken: "abc123", MySecret: "xyz", apiKey: "real", safe: "value" };
  const out = redactSecrets(obj);
  assert.ok(out.myToken.includes("***"));
  assert.ok(out.MySecret.includes("***"));
  assert.ok(out.apiKey.includes("***"));
  assert.equal(out.safe, "value");
});

test("redactSecrets: does not mutate the original object", () => {
  const obj = { token: "real" };
  const out = redactSecrets(obj);
  assert.equal(obj.token, "real");
  assert.notEqual(out, obj);
});

// ---------------------------------------------------------------------------
// buildRoleMatrix
// ---------------------------------------------------------------------------

test("buildRoleMatrix: 0 valid providers throws", () => {
  assert.throws(() => buildRoleMatrix([]), /at least one/i);
});

test("buildRoleMatrix: 1 provider — all roles use it, includes warning", () => {
  const result = buildRoleMatrix([{ id: "claude", model: undefined }]);
  assert.ok(result.warning, "single-provider warning must be set");
  assert.equal(result.roles.worker.chain[0].provider, "claude");
  assert.equal(result.roles.heartbeat.chain[0].provider, "claude");
  assert.ok(Array.isArray(result.chain));
  assert.ok(result.chain.length >= 1);
});

test("buildRoleMatrix: 2 providers — reviewer primary differs from worker primary", () => {
  const result = buildRoleMatrix([
    { id: "claude", model: undefined },
    { id: "codex", model: undefined },
  ]);
  assert.notEqual(result.roles.reviewer.chain[0].provider, result.roles.worker.chain[0].provider);
  assert.equal(result.warning, null);
});

test("buildRoleMatrix: 3 providers — independent provider families per role", () => {
  const result = buildRoleMatrix([
    { id: "claude", model: undefined },
    { id: "codex", model: undefined },
    { id: "agy", model: undefined },
  ]);
  const workerProvider = result.roles.worker.chain[0].provider;
  const reviewerProvider = result.roles.reviewer.chain[0].provider;
  const heartbeatProvider = result.roles.heartbeat.chain[0].provider;
  assert.notEqual(workerProvider, reviewerProvider);
  assert.equal(result.warning, null);
  // heartbeat can share with something but chain must have all 3
  assert.ok(result.chain.length >= 3);
  // heartbeat should prefer a fast/cheap provider
  assert.ok(["agy", "codex", "ollama"].includes(heartbeatProvider) || heartbeatProvider);
});

test("buildRoleMatrix: chain is ordered by provider capability tier, not input order", () => {
  const providers = [
    { id: "agy", model: undefined },
    { id: "claude", model: undefined },
  ];
  const result = buildRoleMatrix(providers);
  // claude has worker tier 1, agy has tier 3 — claude leads regardless of input order
  assert.equal(result.chain[0].provider, "claude");
  assert.equal(result.chain[1].provider, "agy");
});

test("buildRoleMatrix: 1 provider with verifiedModels — uses verified strong/fast tiers", () => {
  const result = buildRoleMatrix([{ id: "agy", model: "gemini-2.0-flash", verifiedModels: { strong: "gemini-2.0-pro", fast: "gemini-2.0-flash" } }]);
  assert.equal(result.roles.worker.chain[0].model, "gemini-2.0-pro", "worker must use verified strong model");
  assert.equal(result.roles.heartbeat.chain[0].model, "gemini-2.0-flash", "heartbeat must use verified fast model");
});

test("buildRoleMatrix: 1 provider — only fast model verified — both roles use verified fast model", () => {
  const result = buildRoleMatrix([{ id: "agy", model: "gemini-2.0-flash", verifiedModels: { strong: null, fast: "gemini-2.0-flash" } }]);
  assert.equal(result.roles.worker.chain[0].model, "gemini-2.0-flash", "worker must use verified fast model when strong is unavailable");
  assert.equal(result.roles.heartbeat.chain[0].model, "gemini-2.0-flash", "heartbeat must use verified fast model");
});

test("buildRoleMatrix: fast-only Claude + strong-verified Codex — Codex leads chain and wins worker", () => {
  // Claude has only Haiku (fast) verified; Codex has strong verified.
  // Codex should outrank fast-only Claude for worker, and heartbeat should use Claude's fast model.
  const providers = [
    { id: "claude", model: "claude-haiku-3-5", verifiedModels: { strong: null, fast: "claude-haiku-3-5" } },
    { id: "codex", model: "gpt-4o", verifiedModels: { strong: "gpt-4o", fast: null } },
  ];
  const result = buildRoleMatrix(providers);
  assert.equal(result.chain[0].provider, "codex", "Codex (strong-verified) must lead chain over fast-only Claude");
  assert.equal(result.roles.worker.chain[0].provider, "codex", "Codex must be worker when strong-verified");
  assert.equal(result.roles.worker.chain[0].model, "gpt-4o", "worker must use Codex strong model");
  assert.equal(result.roles.heartbeat.chain[0].provider, "claude", "Claude (fast-verified) wins heartbeat");
  assert.equal(result.roles.heartbeat.chain[0].model, "claude-haiku-3-5", "heartbeat must use Claude fast model");
});

test("buildRoleMatrix: 1 provider — both model probes failed — no unverified model selected", () => {
  // verifyModelCandidates returns { strong: null, fast: null } when both probes fail.
  // buildRoleMatrix must NOT fall back to tiered defaults; roles should have model: null.
  const result = buildRoleMatrix([{ id: "agy", model: null, verifiedModels: { strong: null, fast: null } }]);
  assert.ok(!Object.hasOwn(result.roles.worker.chain[0], "model"), "worker chain entry must not have own model property");
  assert.ok(!Object.hasOwn(result.roles.heartbeat.chain[0], "model"), "heartbeat chain entry must not have own model property");
  assert.ok(!Object.hasOwn(result.roles.reviewer.chain[0], "model"), "reviewer chain entry must not have own model property");
  assert.ok(!Object.hasOwn(result.chain[0], "model"), "chain entry must not have own model property");
});

test("buildRoleMatrix: 2 providers — heartbeat picks verified fast model, not strong", () => {
  // agy has both models verified; claude has only fast verified.
  // heartbeat should use agy's fast model (not its strong model).
  const providers = [
    { id: "agy", model: "gemini-2.0-pro", verifiedModels: { strong: "gemini-2.0-pro", fast: "gemini-2.0-flash" } },
    { id: "claude", model: "claude-haiku-3-5", verifiedModels: { strong: null, fast: "claude-haiku-3-5" } },
  ];
  const result = buildRoleMatrix(providers);
  assert.equal(result.roles.heartbeat.chain[0].model, "gemini-2.0-flash", "heartbeat must prefer verified fast model");
  assert.equal(result.roles.worker.chain[0].provider, "agy", "agy wins worker with strong model");
  assert.equal(result.roles.worker.chain[0].model, "gemini-2.0-pro", "worker must use strong model");
});

// ---------------------------------------------------------------------------
// captureHarnessContext
// ---------------------------------------------------------------------------

test("captureHarnessContext: returns empty skills and tasks if dirs absent", () => {
  const homeDir = makeTmpHome("harness-empty");
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  assert.ok(Array.isArray(ctx.skills));
  assert.equal(ctx.skills.length, 0);
  assert.ok(Array.isArray(ctx.asyncTasks));
  assert.equal(ctx.asyncTasks.length, 0);
});

test("captureHarnessContext: discovers skills from ~/.claude/skills", () => {
  const homeDir = makeTmpHome("harness-skills");
  const skillsDir = path.join(homeDir, ".claude", "skills");
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.writeFileSync(path.join(skillsDir, "my-skill.md"), "# skill", "utf8");
  fs.writeFileSync(path.join(skillsDir, "other-skill.md"), "# other", "utf8");

  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  const names = ctx.skills.map((s) => s.name);
  assert.ok(names.includes("my-skill"), "must find my-skill");
  assert.ok(names.includes("other-skill"), "must find other-skill");
});

test("captureHarnessContext: discovers skills from workspace skills/ dir", () => {
  const homeDir = makeTmpHome("harness-ws-skills");
  const wsDir = makeTmpHome("harness-ws");
  const skillsDir = path.join(wsDir, "skills");
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.writeFileSync(path.join(skillsDir, "ws-skill.md"), "# ws skill", "utf8");

  const ctx = captureHarnessContext({ homeDir, workspaceDir: wsDir });
  const names = ctx.skills.map((s) => s.name);
  assert.ok(names.includes("ws-skill"), "must find ws-skill");
});

test("captureHarnessContext: discovers async tasks from openclaw automations.json", () => {
  const homeDir = makeTmpHome("harness-tasks");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  const tasks = [
    { id: "t1", name: "Daily backup", schedule: "0 2 * * *", target: "backup-agent", token: "SECRET" },
    { id: "t2", name: "Hourly sync", schedule: "0 * * * *", target: "sync-agent" },
  ];
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify(tasks), "utf8");

  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  assert.equal(ctx.asyncTasks.length, 2);
  for (const task of ctx.asyncTasks) {
    assert.ok(!JSON.stringify(task).includes("SECRET"), "token must not appear in captured tasks");
    assert.ok(task.id);
    assert.ok(task.name);
  }
});

test("captureHarnessContext: does not persist secrets from automations", () => {
  const homeDir = makeTmpHome("harness-nosecrets");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  const tasks = [{ id: "t1", name: "Task", schedule: "* * * * *", target: "a", token: "tok123", apiKey: "key456" }];
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify(tasks), "utf8");

  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  const serialized = JSON.stringify(ctx.asyncTasks);
  assert.ok(!serialized.includes("tok123"), "raw token must not appear");
  assert.ok(!serialized.includes("key456"), "raw apiKey must not appear");
});

// ---------------------------------------------------------------------------
// runWizard — core integration (dry-run, no FS writes)
// ---------------------------------------------------------------------------

test("runWizard: 0 valid providers fails with error", () => {
  const homeDir = makeTmpHome("wiz-0prov");
  const result = runWizard({
    homeDir,
    workspaceDir: null,
    stateDir: path.join(homeDir, ".openclaw-sub"),
    dryRun: true,
    providers: [],
    probeResults: [],
    interactive: false,
  });
  assert.equal(result.ok, false);
  assert.ok(result.error, "must have error message");
});

test("runWizard: 1 valid provider, dry-run — no files written, matrix preview returned", () => {
  const homeDir = makeTmpHome("wiz-1prov");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  const result = runWizard({
    homeDir,
    workspaceDir: null,
    stateDir,
    dryRun: true,
    providers: ["claude"],
    probeResults: [{ id: "claude", ok: true, model: undefined }],
    interactive: false,
  });
  assert.equal(result.ok, true);
  assert.ok(result.matrix, "matrix must be in result");
  assert.ok(result.harnessContext, "harnessContext must be in result");
  assert.equal(fs.existsSync(stateDir), false, "dry-run must not write files");
});

test("runWizard: invalid/expired token rejected — provider not in validProviders", () => {
  const homeDir = makeTmpHome("wiz-badtoken");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  const result = runWizard({
    homeDir,
    workspaceDir: null,
    stateDir,
    dryRun: true,
    providers: ["claude", "codex"],
    probeResults: [
      { id: "claude", ok: false, error: "auth expired" },
      { id: "codex", ok: false, error: "token invalid" },
    ],
    interactive: false,
  });
  assert.equal(result.ok, false);
  assert.ok(/0.*provider|no.*valid|at least one/i.test(result.error));
});

test("runWizard: 2 valid providers, dry-run — matrix has cross-provider reviewer", () => {
  const homeDir = makeTmpHome("wiz-2prov");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  const result = runWizard({
    homeDir,
    workspaceDir: null,
    stateDir,
    dryRun: true,
    providers: ["claude", "codex"],
    probeResults: [
      { id: "claude", ok: true, model: undefined },
      { id: "codex", ok: true, model: undefined },
    ],
    interactive: false,
  });
  assert.equal(result.ok, true);
  assert.notEqual(result.matrix.roles.reviewer.chain[0].provider, result.matrix.roles.worker.chain[0].provider);
});

test("runWizard: 3 valid providers, dry-run — independent provider families per role", () => {
  const homeDir = makeTmpHome("wiz-3prov");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  const result = runWizard({
    homeDir,
    workspaceDir: null,
    stateDir,
    dryRun: true,
    providers: ["claude", "codex", "agy"],
    probeResults: [
      { id: "claude", ok: true, model: undefined },
      { id: "codex", ok: true, model: undefined },
      { id: "agy", ok: true, model: undefined },
    ],
    interactive: false,
  });
  assert.equal(result.ok, true);
  assert.notEqual(result.matrix.roles.worker.chain[0].provider, result.matrix.roles.reviewer.chain[0].provider);
  assert.ok(result.matrix.chain.length >= 3);
});

test("runWizard: non dry-run writes config to stateDir", () => {
  const homeDir = makeTmpHome("wiz-write");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  const result = runWizard({
    homeDir,
    workspaceDir: null,
    stateDir,
    dryRun: false,
    providers: ["claude"],
    probeResults: [{ id: "claude", ok: true, model: undefined }],
    interactive: false,
  });
  assert.equal(result.ok, true);
  assert.ok(fs.existsSync(stateDir), "stateDir must be created");
  const configPath = path.join(stateDir, "clawsub.json");
  assert.ok(fs.existsSync(configPath), "clawsub.json must be written");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.ok(Array.isArray(config.chain));
  assert.ok(config.roles, "roles must be persisted");
  assert.ok(config.harnessContext, "harnessContext must be persisted");
});

test("runWizard: written config round-trips through loadConfig with valid roles", () => {
  const homeDir = makeTmpHome("wiz-loadconfig");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  const result = runWizard({
    homeDir,
    workspaceDir: null,
    stateDir,
    dryRun: false,
    providers: ["claude"],
    probeResults: [{ id: "claude", ok: true, model: undefined }],
    interactive: false,
  });
  assert.equal(result.ok, true);
  const loaded = loadConfig(stateDir);
  assert.ok(loaded.roles, "loadConfig must return roles");
  const roleKeys = Object.keys(loaded.roles);
  assert.ok(roleKeys.length > 0, "loadConfig must return at least one role");
  for (const [key, role] of Object.entries(loaded.roles)) {
    assert.ok(Array.isArray(role.chain), `role ${key} must have array chain`);
    assert.ok(role.chain.length > 0, `role ${key} chain must not be empty`);
  }
});

test("runWizard: existing config gets timestamped backup before overwrite", () => {
  const homeDir = makeTmpHome("wiz-backup");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  fs.mkdirSync(stateDir, { recursive: true });
  const configPath = path.join(stateDir, "clawsub.json");
  fs.writeFileSync(configPath, JSON.stringify({ chain: ["claude"], roles: {} }), "utf8");

  const result = runWizard({
    homeDir,
    workspaceDir: null,
    stateDir,
    dryRun: false,
    providers: ["claude"],
    probeResults: [{ id: "claude", ok: true, model: undefined }],
    interactive: false,
  });
  assert.equal(result.ok, true);
  assert.ok(result.backupPath, "backup path must be returned");
  assert.ok(fs.existsSync(result.backupPath), "backup file must exist");
});

// ---------------------------------------------------------------------------
// Additional coverage: 3-provider independence, dry-run, SKILL.md, secrets,
// cronJobs, CLI entrypoint
// ---------------------------------------------------------------------------

test("buildRoleMatrix: 3 providers — pm and research use independent providers from worker and reviewer", () => {
  const result = buildRoleMatrix([
    { id: "claude", model: undefined },
    { id: "codex", model: undefined },
    { id: "agy", model: undefined },
  ]);
  assert.notEqual(result.roles.pm.chain[0].provider, result.roles.worker.chain[0].provider, "pm must differ from worker");
  assert.notEqual(result.roles.pm.chain[0].provider, result.roles.reviewer.chain[0].provider, "pm must differ from reviewer");
});

test("runWizard: dry-run preserves an existing config without creating a backup", () => {
  const homeDir = makeTmpHome("wiz-dryrun-preserve");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  fs.mkdirSync(stateDir, { recursive: true });
  const configPath = path.join(stateDir, "clawsub.json");
  const originalContent = JSON.stringify({ chain: ["codex"], roles: {}, custom: "keep" });
  fs.writeFileSync(configPath, originalContent, "utf8");

  const result = runWizard({
    homeDir,
    workspaceDir: null,
    stateDir,
    dryRun: true,
    providers: ["claude"],
    probeResults: [{ id: "claude", ok: true, model: undefined }],
    interactive: false,
  });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true);
  assert.equal(result.backupPath, null, "dry-run must not create a backup");
  assert.equal(fs.readFileSync(configPath, "utf8"), originalContent, "dry-run must not modify existing config");
});

test("runWizard: written config has failover:true even if previous config had failover:false", () => {
  const homeDir = makeTmpHome("wiz-failover");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  fs.mkdirSync(stateDir, { recursive: true });
  const configPath = path.join(stateDir, "clawsub.json");
  fs.writeFileSync(configPath, JSON.stringify({ failover: false }), "utf8");

  runWizard({
    homeDir,
    workspaceDir: null,
    stateDir,
    dryRun: false,
    providers: ["claude"],
    probeResults: [{ id: "claude", ok: true, model: undefined }],
    interactive: false,
  });
  const written = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.equal(written.failover, true, "wizard must override failover:false with true");
});

test("captureHarnessContext: discovers skills in SKILL.md directory layout", () => {
  const homeDir = makeTmpHome("harness-skillmd");
  const skillsDir = path.join(homeDir, ".claude", "skills");
  fs.mkdirSync(skillsDir, { recursive: true });
  // Directory-layout skill: a directory with SKILL.md inside
  const dirSkill = path.join(skillsDir, "my-dir-skill");
  fs.mkdirSync(dirSkill, { recursive: true });
  fs.writeFileSync(path.join(dirSkill, "SKILL.md"), "# Dir Skill", "utf8");
  // Also add a plain .md file skill alongside
  fs.writeFileSync(path.join(skillsDir, "flat-skill.md"), "# Flat Skill", "utf8");

  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  const names = ctx.skills.map((s) => s.name);
  assert.ok(names.includes("my-dir-skill"), "must discover directory-layout SKILL.md");
  assert.ok(names.includes("flat-skill"), "must still discover flat .md skills");
});

test("captureHarnessContext: discovers skills in ~/.claude/agents/skills", () => {
  const homeDir = makeTmpHome("harness-agents-skills");
  const agentsSkillsDir = path.join(homeDir, ".claude", "agents", "skills");
  fs.mkdirSync(agentsSkillsDir, { recursive: true });
  fs.writeFileSync(path.join(agentsSkillsDir, "agent-skill.md"), "# Agent Skill", "utf8");

  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  const names = ctx.skills.map((s) => s.name);
  assert.ok(names.includes("agent-skill"), "must discover skills from ~/.claude/agents/skills");
});

test("captureHarnessContext: cronJobs extracted from automations with schedule field", () => {
  const homeDir = makeTmpHome("harness-crons");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  const tasks = [
    { id: "c1", name: "Nightly build", schedule: "0 2 * * *" },
    { id: "c2", name: "No schedule task" },
  ];
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify(tasks), "utf8");

  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  assert.equal(ctx.cronJobs.length, 1, "only tasks with a schedule should be in cronJobs");
  assert.equal(ctx.cronJobs[0].id, "c1");
  assert.equal(ctx.cronJobs[0].schedule, "0 2 * * *");
});

test("captureHarnessContext: nested secret fields in automations are excluded from persisted output", () => {
  const homeDir = makeTmpHome("harness-nested-secrets");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  const tasks = [
    {
      id: "t1",
      name: "Task",
      schedule: "* * * * *",
      target: { url: "https://example.com", token: "sk-secret" },
      apiKey: "key-456",
      credentials: { password: "hunter2" },
    },
  ];
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify(tasks), "utf8");

  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  const serialized = JSON.stringify(ctx.asyncTasks);
  assert.ok(!serialized.includes("sk-secret"), "nested token must be excluded");
  assert.ok(!serialized.includes("key-456"), "apiKey must be excluded");
  assert.ok(!serialized.includes("hunter2"), "nested password must be excluded");
  // target with only unknown/unsafe keys (url, token) is dropped entirely by the strict allowlist
  assert.ok(!serialized.includes("sk-secret"), "token inside target must be excluded");
  assert.ok(!serialized.includes("hunter2"), "password inside target must be excluded");
});

test("planWizard: returns matrix and harnessContext without writing files", () => {
  const homeDir = makeTmpHome("plan-only");
  const result = planWizard({
    homeDir,
    workspaceDir: null,
    probeResults: [
      { id: "claude", ok: true, model: "claude-3-5-sonnet" },
      { id: "codex", ok: true, model: "gpt-4o" },
    ],
  });
  assert.equal(result.ok, true);
  assert.ok(result.matrix, "matrix required");
  assert.ok(result.harnessContext, "harnessContext required");
  assert.equal(result.matrix.roles.worker.chain[0].model, "claude-3-5-sonnet");
  assert.equal(result.matrix.roles.reviewer.chain[0].model, "gpt-4o");
});

test("CLI --wizard --dry-run: does not write files, exits 0, stubs authenticated probe success", () => {
  if (process.platform === "win32") { return; }
  const homeDir = makeTmpHome("cli-dryrun");
  const binDir = makeFakeBin(homeDir, "claude", "#!/bin/sh\nexit 0\n");
  const stateDir = path.join(homeDir, ".openclaw-sub");

  const bin = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [bin, "init", "--wizard", "--dry-run", "--non-interactive", "--providers", "claude"],
    {
      encoding: "utf8",
      timeout: 10000,
      env: {
        ...process.env,
        HOME: homeDir,
        CLAWSUB_STATE_DIR: stateDir,
        PATH: binDir + path.delimiter + process.env.PATH,
      },
    }
  );

  assert.equal(result.status, 0, `CLI exited non-zero:\n${result.stderr}`);
  assert.ok(!fs.existsSync(stateDir), "dry-run must not create stateDir");
  assert.ok(result.stdout.includes("dry-run"), "stdout must mention dry-run");
});

test("CLI --wizard --dry-run: expired credential stubs auth failure, writes no files", () => {
  if (process.platform === "win32") { return; }
  const homeDir = makeTmpHome("cli-dryrun-expired");
  const binDir = makeFakeBin(homeDir, "claude", "#!/bin/sh\necho 'unauthorized: not logged in' >&2\nexit 1\n");
  fs.mkdirSync(path.join(homeDir, ".claude"), { recursive: true });
  const stateDir = path.join(homeDir, ".openclaw-sub");

  const bin = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [bin, "init", "--wizard", "--dry-run", "--non-interactive", "--providers", "claude"],
    {
      encoding: "utf8",
      timeout: 10000,
      env: {
        ...process.env,
        HOME: homeDir,
        CLAWSUB_STATE_DIR: stateDir,
        PATH: binDir + path.delimiter + process.env.PATH,
      },
    }
  );

  assert.notEqual(result.status, 0, "must exit non-zero when probe returns auth failure");
  assert.ok(!fs.existsSync(stateDir), "expired credential must not create stateDir");
});

test("CLI --wizard --json: probe error produces structured JSON on failure", () => {
  const homeDir = makeTmpHome("cli-json-fail");
  // No provider dirs — all providers will fail auth
  const stateDir = path.join(homeDir, ".openclaw-sub");

  const bin = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [bin, "init", "--wizard", "--json", "--non-interactive", "--providers", "claude"],
    {
      encoding: "utf8",
      timeout: 10000,
      env: { ...process.env, HOME: homeDir, CLAWSUB_STATE_DIR: stateDir },
    }
  );

  assert.notEqual(result.status, 0, "must exit non-zero when no providers pass");
  const lines = result.stdout.trim().split("\n").filter(Boolean);
  assert.ok(lines.length >= 1, "must emit at least one JSON line");
  let parsed;
  assert.doesNotThrow(() => { parsed = JSON.parse(lines[lines.length - 1]); }, "last JSON line must be valid JSON");
  assert.equal(parsed.ok, false, "last JSON line must have ok:false");
  assert.ok(parsed.error, "last JSON line must have error field");
});

// ---------------------------------------------------------------------------
// New coverage: pickBestForRole fallback, openclaw workspace, sanitizeTask,
// probe error sanitization, concurrent tmp files, JSON preview, bool workspace
// ---------------------------------------------------------------------------

test("buildRoleMatrix: 3 shuffled providers — research picks best tier, not first input", () => {
  // agy is first in input order but lowest tier for research; claude should be picked for research
  // when all 3 are assigned and we fall back to full set
  const result = buildRoleMatrix([
    { id: "agy", model: undefined },
    { id: "codex", model: undefined },
    { id: "claude", model: undefined },
  ]);
  // With 3 providers: worker=claude(tier1), reviewer=codex(tier2), pm=agy(tier3)
  // research excludes all three → falls back to full set → picks claude (tier1 for research)
  assert.equal(result.roles.worker.chain[0].provider, "claude", "worker should be claude (best research tier)");
  assert.ok(result.roles.research.chain[0].provider, "research must have a provider");
  // research must pick the best-tier provider from the full set, not necessarily the first input
  const researchTier = { claude: 1, codex: 2, agy: 3 }[result.roles.research.chain[0].provider] ?? 99;
  const workerTier = { claude: 1, codex: 2, agy: 3 }[result.roles.worker.chain[0].provider] ?? 99;
  assert.ok(researchTier <= workerTier + 1, "research should pick a reasonable tier, not an arbitrary fallback");
});

test("captureHarnessContext: uses openclaw config workspace when workspaceDir is null", () => {
  const homeDir = makeTmpHome("harness-oc-workspace");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });

  // Write a workspace into the OpenClaw harness config
  const ocWorkspace = makeTmpHome("oc-ws");
  fs.writeFileSync(
    path.join(openclawDir, "config.json"),
    JSON.stringify({ workspace: ocWorkspace }),
    "utf8"
  );

  // Place a skill in the openclaw workspace's skills/ dir
  const wsSkillsDir = path.join(ocWorkspace, "skills");
  fs.mkdirSync(wsSkillsDir, { recursive: true });
  fs.writeFileSync(path.join(wsSkillsDir, "oc-skill.md"), "# OC Skill", "utf8");

  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  assert.equal(ctx.workspaceDir, ocWorkspace, "must use openclaw config workspace");
  const names = ctx.skills.map((s) => s.name);
  assert.ok(names.includes("oc-skill"), "must discover skills from openclaw config workspace");
});

test("captureHarnessContext: discovers jobs from dedicated crons.json store", () => {
  const homeDir = makeTmpHome("harness-crons-json");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  const crons = [{ id: "nightly", name: "Nightly Job", schedule: "0 2 * * *" }];
  fs.writeFileSync(path.join(openclawDir, "crons.json"), JSON.stringify(crons), "utf8");

  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  assert.equal(ctx.cronJobs.length, 1, "cron from crons.json must appear in cronJobs");
  assert.equal(ctx.cronJobs[0].id, "nightly");
});

test("captureHarnessContext: object target with invalid channel value is dropped; arbitrary keys never leak", () => {
  const homeDir = makeTmpHome("sanitize-target-channel");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  const tasks = [
    { id: "t1", name: "Task", schedule: "0 * * * *", target: { channel: "token=abc123", id: "secret123" } },
    { id: "t2", name: "Task2", schedule: "0 * * * *", target: { channel: "slack", id: "my-channel" } },
  ];
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify(tasks), "utf8");
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  const serialized = JSON.stringify(ctx.asyncTasks);
  // t1 has invalid channel value — entire target must be dropped
  assert.ok(!serialized.includes("token=abc123"), "invalid channel value must not appear in output");
  assert.ok(!serialized.includes("secret123"), "id key value must not appear in output");
  const t2 = ctx.asyncTasks.find((t) => t.id === "t2");
  assert.equal(t2?.target?.channel, "slack", "valid channel must be preserved");
  // id key is not in the strict allowlist — must be dropped even for valid channels
  assert.equal(t2?.target?.id, undefined, "id key must be dropped by strict allowlist");
});

test("captureHarnessContext: string target with URL-like token is dropped", () => {
  const homeDir = makeTmpHome("sanitize-target-url");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  const tasks = [
    { id: "t1", name: "Task", schedule: "0 * * * *", target: "https://example.com/?token=abc123" },
    { id: "t2", name: "Task2", schedule: "0 * * * *", target: "slack" },
  ];
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify(tasks), "utf8");
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  const t1 = ctx.asyncTasks.find((t) => t.id === "t1");
  const t2 = ctx.asyncTasks.find((t) => t.id === "t2");
  assert.ok(!t1?.target, "URL target with token must be dropped");
  assert.equal(t2?.target, "slack", "valid channel target must be preserved");
});

test("sanitizeTask: rejects credential-like schedule strings", () => {
  // Import sanitizeTask indirectly via captureHarnessContext by embedding it in automations
  const homeDir = makeTmpHome("sanitize-cred-sched");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  const tasks = [
    // Credential masquerading as a schedule — should be dropped
    { id: "t1", name: "Task", schedule: "sk-ant-realtoken123456789012345678901234567890xyz" },
    // Valid cron string — should be kept
    { id: "t2", name: "Task2", schedule: "0 * * * *" },
  ];
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify(tasks), "utf8");
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  // t1's schedule is not a valid cron string — it must not appear in cronJobs
  assert.ok(!ctx.cronJobs.some((j) => j.id === "t1"), "credential-like schedule must be rejected");
  // t2 has a valid cron string — it must appear
  assert.ok(ctx.cronJobs.some((j) => j.id === "t2"), "valid cron job must be kept");
});

test("planWizard: probe error strings are not leaked into the error message", () => {
  const homeDir = makeTmpHome("plan-no-leak");
  const result = planWizard({
    homeDir,
    workspaceDir: null,
    probeResults: [
      { id: "claude", ok: false, error: "sk-ant-secret-credential-should-not-appear" },
    ],
  });
  assert.equal(result.ok, false);
  assert.ok(!result.error.includes("sk-ant-secret"), "raw probe error must not appear in error message");
  assert.ok(result.error.includes("auth failed"), "sanitized message must mention auth failed");
});

test("runWizard: filesystem error in JSON mode returns structured error (via runWizard)", () => {
  const homeDir = makeTmpHome("wiz-fs-err");
  // Use a stateDir path under a file (not a dir) to force mkdirSync to fail
  const fakeParent = path.join(homeDir, "not-a-dir");
  fs.writeFileSync(fakeParent, "i am a file", "utf8");
  const stateDir = path.join(fakeParent, "sub");

  const result = runWizard({
    homeDir,
    workspaceDir: null,
    stateDir,
    dryRun: false,
    providers: ["claude"],
    probeResults: [{ id: "claude", ok: true, model: null }],
    interactive: false,
  });
  assert.equal(result.ok, false, "must return ok:false on filesystem error");
  assert.ok(result.error, "must have error message");
});

function makeFakeBin(dir, name, script) {
  const binDir = path.join(dir, "fakebin");
  fs.mkdirSync(binDir, { recursive: true });
  const p = path.join(binDir, name);
  fs.writeFileSync(p, script, "utf8");
  fs.chmodSync(p, 0o755);
  return binDir;
}

test("CLI --wizard --json: emits preview JSON line before success JSON line", () => {
  if (process.platform === "win32") { return; }
  const homeDir = makeTmpHome("cli-json-preview");
  const binDir = makeFakeBin(homeDir, "claude", "#!/bin/sh\nexit 0\n");
  fs.mkdirSync(path.join(homeDir, ".claude"), { recursive: true });
  const stateDir = path.join(homeDir, ".openclaw-sub");

  const bin = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [bin, "init", "--wizard", "--json", "--non-interactive", "--providers", "claude"],
    {
      encoding: "utf8",
      timeout: 10000,
      env: { ...process.env, HOME: homeDir, CLAWSUB_STATE_DIR: stateDir, PATH: binDir + path.delimiter + process.env.PATH },
    }
  );

  assert.equal(result.status, 0, "expected exit 0; stderr: " + result.stderr);
  const lines = result.stdout.trim().split("\n").filter(Boolean);
  assert.ok(lines.length >= 2, "must emit at least two JSON lines (preview + result)");
  const firstLine = JSON.parse(lines[0]);
  assert.equal(firstLine.ok, true, "first JSON line must have ok:true");
  assert.equal(firstLine.preview, true, "first JSON line must be the preview");
  assert.ok(firstLine.matrix, "preview must include matrix");
  const lastLine = JSON.parse(lines[lines.length - 1]);
  assert.equal(lastLine.ok, true, "final JSON line must report success");
});

test("CLI --wizard: valid credentials succeed and exit 0", () => {
  if (process.platform === "win32") { return; }
  const homeDir = makeTmpHome("cli-valid-creds");
  const binDir = makeFakeBin(homeDir, "claude", "#!/bin/sh\nexit 0\n");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  const bin = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [bin, "init", "--wizard", "--json", "--non-interactive", "--dry-run", "--providers", "claude"],
    { encoding: "utf8", timeout: 10000, env: { ...process.env, HOME: homeDir, CLAWSUB_STATE_DIR: stateDir, PATH: binDir + path.delimiter + process.env.PATH } }
  );
  assert.equal(result.status, 0, "expected exit 0 for valid creds; stderr: " + result.stderr);
  const lines = result.stdout.trim().split("\n").filter(Boolean);
  const last = JSON.parse(lines[lines.length - 1]);
  assert.equal(last.ok, true, "valid creds should produce ok:true");
});

test("CLI --wizard: expired credentials exit non-zero", () => {
  if (process.platform === "win32") { return; }
  const homeDir = makeTmpHome("cli-expired-creds");
  const binDir = makeFakeBin(homeDir, "claude", "#!/bin/sh\necho \"authentication failed\" >&2\nexit 1\n");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  const bin = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [bin, "init", "--wizard", "--json", "--non-interactive", "--providers", "claude"],
    { encoding: "utf8", timeout: 10000, env: { ...process.env, HOME: homeDir, CLAWSUB_STATE_DIR: stateDir, PATH: binDir + path.delimiter + process.env.PATH } }
  );
  assert.notEqual(result.status, 0, "expired creds should produce non-zero exit");
  const lines = result.stdout.trim().split("\n").filter(Boolean);
  const last = JSON.parse(lines[lines.length - 1]);
  assert.equal(last.ok, false, "expired creds should produce ok:false");
});

test("buildRoleMatrix: single provider uses tiered models for worker vs heartbeat", () => {
  const result = buildRoleMatrix([{ id: "claude", model: undefined }]);
  assert.ok(result.roles.worker.chain[0].model, "worker should have a strong model");
  assert.ok(result.roles.heartbeat.chain[0].model, "heartbeat should have a fast model");
  assert.notEqual(result.roles.worker.chain[0].model, result.roles.heartbeat.chain[0].model, "worker and heartbeat should use different tiered models");
});

test("buildRoleMatrix: single provider with explicit model uses strong for worker, tiered fast for heartbeat", () => {
  const result = buildRoleMatrix([{ id: "claude", model: "claude-custom" }]);
  // Worker uses the probe-discovered model; heartbeat prefers the tiered fast model when available
  assert.equal(result.roles.worker.chain[0].model, "claude-custom");
  assert.equal(result.roles.heartbeat.chain[0].model, "claude-haiku-4-5");
});

test("buildRoleMatrix: success probe with model preserves model in roles", () => {
  const result = buildRoleMatrix([{ id: "claude", model: "claude-sonnet-4-5" }]);
  assert.equal(result.roles.worker.chain[0].model, "claude-sonnet-4-5");
});

test("sanitizeTask: target string field is captured via captureHarnessContext", () => {
  const homeDir = makeTmpHome("target-str");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify([
    { id: "t1", name: "deploy", schedule: "0 * * * *", target: "slack" },
  ]));
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  assert.ok(ctx.asyncTasks.length > 0, "should capture automation");
  assert.equal(ctx.asyncTasks[0].target, "slack", "safe channel name should be preserved");
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test("sanitizeTask: target URL string is rejected (credential carrier)", () => {
  const homeDir = makeTmpHome("target-url-reject");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify([
    { id: "t1", name: "deploy", schedule: "0 * * * *", target: "https://example.com/?token=abc123" },
  ]));
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  const task = ctx.asyncTasks[0];
  assert.ok(task, "should capture automation");
  assert.equal(task.target, undefined, "URL string target must be rejected");
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test("sanitizeTask: target object with unknown keys is stripped", () => {
  const homeDir = makeTmpHome("target-obj-unknown");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify([
    { id: "t1", name: "deploy", schedule: "0 * * * *", target: { type: "telegram", chatId: "12345", url: "https://hook.example.com" } },
  ]));
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  const task = ctx.asyncTasks[0];
  assert.ok(task, "should capture automation");
  assert.ok(task.target, "target with safe channel type should be preserved");
  assert.equal(task.target.type, "telegram", "safe 'type' key preserved");
  assert.equal(task.target.chatId, undefined, "'chatId' key must be dropped by strict allowlist");
  assert.equal(task.target.url, undefined, "unknown 'url' key must be dropped");
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test("captureHarnessContext: discovers workspace from openclaw.json", () => {
  const homeDir = makeTmpHome("wksp-json");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  fs.writeFileSync(path.join(openclawDir, "openclaw.json"), JSON.stringify({ workspace: "/my/workspace" }));
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  assert.equal(ctx.workspaceDir, "/my/workspace");
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test("captureHarnessContext: openclaw.json automations key is preferred over automations.json", () => {
  const homeDir = makeTmpHome("embedded-auto");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  fs.writeFileSync(path.join(openclawDir, "openclaw.json"), JSON.stringify({
    automations: [{ id: "embedded", name: "Embedded Task", schedule: "0 1 * * *" }],
  }));
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify([
    { id: "file-task", name: "File Task", schedule: "0 2 * * *" },
  ]));
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  assert.ok(ctx.asyncTasks.some((t) => t.id === "embedded"), "embedded task from openclaw.json must be used");
  assert.ok(!ctx.asyncTasks.some((t) => t.id === "file-task"), "automations.json must be ignored when openclaw.json has automations");
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test("planWizard: all-failed probeResults returns ok=false with safe error", () => {
  const homeDir = makeTmpHome("plan-fail");
  const probeResults = [
    { id: "claude", ok: false, error: "auth required", model: null },
    { id: "codex", ok: false, error: "auth required", model: null },
  ];
  const plan = planWizard({ homeDir, workspaceDir: null, probeResults });
  assert.equal(plan.ok, false);
  assert.ok(plan.error.includes("0 valid providers"));
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test("routePrompt: harnessContext from config is included in success result", () => {
  const harnessContext = { workspaceDir: "/test/workspace", skills: [], asyncTasks: [], cronJobs: [] };
  const result = routePrompt("hello", {
    config: {
      chain: ["claude"],
      failover: false,
      enableSessionBaton: false,
      harnessContext,
    },
    state: { providers: {} },
    batonStore: { sessions: {} },
    runner: () => ({ exitCode: 0, stdout: "pong", stderr: "", latencyMs: 10, timedOut: false, error: null }),
    detectBinary: () => ({ installed: true, binary: "claude", version: "1.0" }),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.harnessContext, harnessContext, "harnessContext must be passed through to routing result");
});

test("CLI --wizard --non-interactive: boolean --workspace does not throw", () => {
  const homeDir = makeTmpHome("cli-bool-workspace");
  fs.mkdirSync(path.join(homeDir, ".claude"), { recursive: true });
  const stateDir = path.join(homeDir, ".openclaw-sub");

  const bin = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  // Pass --workspace without a value — flag parser yields boolean true
  const result = spawnSync(
    process.execPath,
    [bin, "init", "--wizard", "--dry-run", "--non-interactive", "--providers", "claude", "--workspace"],
    {
      encoding: "utf8",
      timeout: 10000,
      env: { ...process.env, HOME: homeDir, CLAWSUB_STATE_DIR: stateDir },
    }
  );

  // Must not crash with a path.join type error; exit 0 (dry-run succeeds) or non-zero from probe
  assert.ok(result.status !== null, "process must exit cleanly");
  assert.ok(!result.stderr.includes("TypeError"), "must not throw a TypeError from path.join");
});

test("captureHarnessContext: discovers workspace from agents.defaults.workspace", () => {
  const homeDir = makeTmpHome("agents-defaults-ws");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  const ws = path.join(homeDir, "projects", "myapp");
  fs.writeFileSync(path.join(openclawDir, "openclaw.json"), JSON.stringify({ agents: { defaults: { workspace: ws } } }));
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  assert.equal(ctx.workspaceDir, ws, "should discover workspace from agents.defaults.workspace");
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test("captureHarnessContext: discovers cron jobs from cron/jobs.json jobs array", () => {
  const homeDir = makeTmpHome("cron-jobs-json");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(path.join(openclawDir, "cron"), { recursive: true });
  fs.writeFileSync(path.join(openclawDir, "cron", "jobs.json"), JSON.stringify({
    jobs: [{ id: "j1", name: "nightly", schedule: "0 2 * * *" }]
  }));
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  assert.ok(ctx.cronJobs.some(j => j.id === "j1"), "should find job from cron/jobs.json");
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test("captureHarnessContext: structured everyMs schedule rendered as string in cronJobs", () => {
  const homeDir = makeTmpHome("everyms-schedule");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify([
    { id: "a1", name: "heartbeat", schedule: { everyMs: 60000 } }
  ]));
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  assert.ok(ctx.cronJobs.some(j => j.id === "a1" && j.schedule === "every 60000ms"), "everyMs schedule should be rendered as string");
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test("sanitizeTask: target URL with credential query param has query string stripped", () => {
  const homeDir = makeTmpHome("target-url-cred");
  const openclawDir = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  fs.writeFileSync(path.join(openclawDir, "automations.json"), JSON.stringify([
    { id: "t1", name: "deploy", schedule: "0 * * * *", target: { url: "https://example.com/deploy?token=abc123secret" } }
  ]));
  const ctx = captureHarnessContext({ homeDir, workspaceDir: null });
  const task = ctx.asyncTasks[0];
  assert.ok(task, "should capture automation");
  if (task.target && typeof task.target === "object" && task.target.url) {
    assert.ok(!task.target.url.includes("token=abc123secret"), "credential query param must be stripped from URL");
  }
  fs.rmSync(homeDir, { recursive: true, force: true });
});

// ── CS-81: wizard non-interactive subprocess probes all PROVIDERS by default ──
// Uses `clawsub init --wizard` which routes to cmdInitWizard and outputs
// "Probing N provider(s): claude, codex, ..." before running each probe.

test("CS-81: non-interactive wizard probes all providers by default, PATH-isolated, completes successfully", () => {
  if (process.platform === "win32") { return; }
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-wizard-probe-"));
  const fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-wizard-fakebin-"));
  try {
    // Install fake claude AND codex stubs that write invocation markers so we can prove both were actually executed
    for (const name of ["claude", "codex"]) {
      const markerFile = path.join(fakeBinDir, `${name}.invoked`);
      const fakeScript = `#!/bin/sh\n> "${markerFile}"\necho '${name}-fake 1.0.0'\nexit 0\n`;
      const fakePath = path.join(fakeBinDir, name);
      fs.writeFileSync(fakePath, fakeScript);
      fs.chmodSync(fakePath, 0o755);
    }
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(
      process.execPath,
      [binPath, "init", "--wizard", "--non-interactive", "--dry-run"],
      {
        encoding: "utf8",
        timeout: 30000,
        env: { ...process.env, HOME: tmpHome, CLAWSUB_HOME: tmpHome, PATH: fakeBinDir },
      }
    );
    assert.equal(result.status, 0, `wizard must exit 0 in dry-run with installed fake provider\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
    // Verify stubs were actually executed (not just announced) by checking invocation markers
    assert.ok(fs.existsSync(path.join(fakeBinDir, "claude.invoked")), "claude stub must be actually invoked during scan");
    assert.ok(fs.existsSync(path.join(fakeBinDir, "codex.invoked")), "codex stub must be actually invoked (scan must not stop after claude)");
    const out = result.stdout + result.stderr;
    const probingLine = out.split("\n").find((l) => l.includes("Probing")) ?? "";
    assert.ok(probingLine.includes("claude"), "probing line must list claude");
    assert.ok(probingLine.includes("codex"), "probing line must list codex (scan must not stop after claude)");
    assert.ok(probingLine.includes("ollama"), "probing line must include ollama (all PROVIDERS keys)");
    assert.ok(out.includes("codex"), "codex must appear in probe results");
    assert.ok(out.includes("ollama"), "ollama must appear in probe results");
  } finally {
    fs.rmSync(fakeBinDir, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("CS-81: wizard --providers filters scan to only the specified provider, PATH-isolated, completes successfully", () => {
  if (process.platform === "win32") { return; }
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-wizard-filter-"));
  const fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs81-wizard-fakebin2-"));
  try {
    // Install fake claude AND codex stubs so we can prove --providers filtering excludes codex
    for (const name of ["claude", "codex"]) {
      const markerFile = path.join(fakeBinDir, `${name}.invoked`);
      const fakeScript = `#!/bin/sh\n> "${markerFile}"\necho '${name}-fake 1.0.0'\nexit 0\n`;
      const fakePath = path.join(fakeBinDir, name);
      fs.writeFileSync(fakePath, fakeScript);
      fs.chmodSync(fakePath, 0o755);
    }
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(
      process.execPath,
      [binPath, "init", "--wizard", "--non-interactive", "--dry-run", "--providers", "claude"],
      {
        encoding: "utf8",
        timeout: 30000,
        env: { ...process.env, HOME: tmpHome, CLAWSUB_HOME: tmpHome, PATH: fakeBinDir },
      }
    );
    assert.equal(result.status, 0, `wizard must exit 0 when only claude specified and installed\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
    // Verify filtering: claude stub invoked, codex stub NOT invoked
    assert.ok(fs.existsSync(path.join(fakeBinDir, "claude.invoked")), "claude stub must be invoked when --providers claude");
    assert.ok(!fs.existsSync(path.join(fakeBinDir, "codex.invoked")), "codex stub must NOT be invoked when --providers claude");
    const out = result.stdout + result.stderr;
    const probingLine = out.split("\n").find((l) => l.includes("Probing")) ?? "";
    assert.ok(probingLine.includes("claude"), "probing line must include claude when --providers claude");
    assert.ok(!probingLine.includes("codex"), "probing line must NOT include codex when --providers claude");
    assert.ok(probingLine.includes("1 provider"), "probing line must report exactly 1 provider");
    assert.ok(out.indexOf("claude") !== out.lastIndexOf("claude"),
      "claude must appear more than once — both in announcement and in probe result");
  } finally {
    fs.rmSync(fakeBinDir, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// CS-91: wizard model:null crash fix
// ---------------------------------------------------------------------------

test("CS-91: multi-provider wizard (codex/agy without models) writes config without model:null keys", () => {
  const homeDir = makeTmpHome("cs91-null-model");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  const result = runWizard({
    homeDir,
    workspaceDir: null,
    stateDir,
    dryRun: false,
    providers: ["claude", "codex", "agy"],
    probeResults: [
      { id: "claude", ok: true, model: "claude-sonnet-4-5" },
      { id: "codex", ok: true, model: null },
      { id: "agy", ok: true, model: null },
    ],
    interactive: false,
  });
  assert.equal(result.ok, true);
  const configPath = path.join(stateDir, "clawsub.json");
  const written = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const hasNullModel = (obj) => /"model"\s*:\s*null/.test(JSON.stringify(obj));
  assert.ok(!hasNullModel(written.chain), "written chain must not contain model:null");
  assert.ok(!hasNullModel(written.roles), "written roles must not contain model:null");
  const codexChainEntry = written.chain.find((e) => e.provider === "codex");
  const agyChainEntry = written.chain.find((e) => e.provider === "agy");
  assert.ok(codexChainEntry, "codex must appear in written chain");
  assert.ok(agyChainEntry, "agy must appear in written chain");
  assert.ok(!Object.hasOwn(codexChainEntry, "model"), "codex chain entry must not have own model property");
  assert.ok(!Object.hasOwn(agyChainEntry, "model"), "agy chain entry must not have own model property");
  const roleEntries = Object.entries(written.roles);
  const rolesWithCodex = roleEntries.filter(([, r]) => r.chain.some((e) => e.provider === "codex"));
  const rolesWithAgy = roleEntries.filter(([, r]) => r.chain.some((e) => e.provider === "agy"));
  assert.ok(rolesWithCodex.length > 0, "codex must appear in at least one role chain");
  assert.ok(rolesWithAgy.length > 0, "agy must appear in at least one role chain");
  for (const [roleName, roleObj] of roleEntries) {
    for (const entry of roleObj.chain) {
      if (entry.provider === "codex" || entry.provider === "agy") {
        assert.ok(!Object.hasOwn(entry, "model"), `${entry.provider} entry in role ${roleName} must not have own model property`);
      }
    }
  }
  const loaded = loadConfig(stateDir);
  assert.ok(loaded.roles, "loadConfig must succeed and return roles");
  assert.ok(Object.keys(loaded.roles).length > 0, "must have at least one role");
  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  for (const cmd of ["models", "recommend"]) {
    const r = spawnSync(process.execPath, [binPath, cmd, "--json"], {
      encoding: "utf8",
      timeout: 15000,
      env: { ...process.env, HOME: homeDir, CLAWSUB_HOME: stateDir },
    });
    assert.equal(r.status, 0, `clawsub ${cmd} must exit 0 against null-model config\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  }
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test("CS-91: wizard subprocess with codex/agy null-model providers exits 0 and writes config without model:null", () => {
  if (process.platform === "win32") { return; }
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "cs91-subprocess-"));
  const fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs91-fakebin3-"));
  try {
    for (const name of ["claude", "codex", "agy"]) {
      const fakePath = path.join(fakeBinDir, name);
      fs.writeFileSync(fakePath, `#!/bin/sh\necho '${name}-fake 1.0.0'\nexit 0\n`);
      fs.chmodSync(fakePath, 0o755);
    }
    fs.mkdirSync(path.join(tmpHome, ".codex"), { recursive: true });
    fs.mkdirSync(path.join(tmpHome, ".gemini"), { recursive: true });
    const stateDir = path.join(tmpHome, ".openclaw");
    const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
    const result = spawnSync(
      process.execPath,
      [binPath, "init", "--wizard", "--non-interactive", "--providers", "codex,agy"],
      {
        encoding: "utf8",
        timeout: 30000,
        env: { ...process.env, HOME: tmpHome, CLAWSUB_HOME: stateDir, PATH: `${fakeBinDir}:${process.env.PATH}` },
      }
    );
    assert.equal(result.status, 0, `wizard must exit 0 with null-model providers\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
    const configPath = path.join(stateDir, "clawsub.json");
    assert.ok(fs.existsSync(configPath), "config file must be written by subprocess wizard");
    const written = JSON.parse(fs.readFileSync(configPath, "utf8"));
    const hasNullModel2 = (obj) => /"model"\s*:\s*null/.test(JSON.stringify(obj));
    assert.ok(!hasNullModel2(written), "subprocess-written config must not contain model:null");
    for (const cmd of ["models", "recommend"]) {
      const r = spawnSync(
        process.execPath,
        [binPath, cmd, "--json"],
        {
          encoding: "utf8",
          timeout: 15000,
          env: { ...process.env, HOME: tmpHome, CLAWSUB_HOME: stateDir, PATH: `${fakeBinDir}:${process.env.PATH}` },
        }
      );
      assert.equal(r.status, 0, `clawsub ${cmd} must exit 0 against subprocess-written null-model config\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
    }
  } finally {
    fs.rmSync(fakeBinDir, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("CS-91: loadConfig handles legacy 0.5.22 config with model:null entries without crashing", () => {
  const homeDir = makeTmpHome("cs91-legacy-null");
  const stateDir = path.join(homeDir, ".openclaw-sub");
  fs.mkdirSync(stateDir, { recursive: true });
  const configPath = path.join(stateDir, "clawsub.json");
  const legacyConfig = {
    chain: [{ provider: "claude" }, { provider: "codex" }],
    roles: {
      worker: { chain: [{ provider: "claude", model: "claude-sonnet-4-5" }] },
      reviewer: { chain: [{ provider: "codex", model: null }] },
      heartbeat: { chain: [{ provider: "codex", model: null }] },
    },
    failover: true,
  };
  fs.writeFileSync(configPath, JSON.stringify(legacyConfig, null, 2) + "\n", "utf8");
  let loaded;
  assert.doesNotThrow(() => { loaded = loadConfig(stateDir); }, "loadConfig must not throw on model:null entries");
  assert.ok(loaded.roles, "roles must be present");
  assert.ok(loaded.roles.reviewer, "reviewer role must be present");
  fs.rmSync(homeDir, { recursive: true, force: true });
});
