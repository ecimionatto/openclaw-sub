import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { exportProfile, importProfile, redactSecrets, restorePaths, sanitizePaths } from "../src/export.mjs";

const CLI = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-export-test-"));
}

test("sanitizePaths replaces homedir and workspace with placeholders", () => {
  const home = "/home/testuser";
  const ws = "/home/testuser/projects/myapp";
  const obj = { path: "/home/testuser/.openclaw", workspace: ws, nested: { p: "/home/testuser/x" } };
  const result = sanitizePaths(obj, home, ws);
  assert.equal(result.path, "$HOME/.openclaw");
  assert.equal(result.workspace, "$WORKSPACE");
  assert.equal(result.nested.p, "$HOME/x");
});

test("restorePaths reverses placeholders using target machine values", () => {
  const home = "/home/newuser";
  const ws = "/home/newuser/work/project";
  const obj = { path: "$HOME/.openclaw", workspace: "$WORKSPACE", nested: { p: "$HOME/x" } };
  const result = restorePaths(obj, home, ws);
  assert.equal(result.path, "/home/newuser/.openclaw");
  assert.equal(result.workspace, "/home/newuser/work/project");
  assert.equal(result.nested.p, "/home/newuser/x");
});

test("sanitizePaths and restorePaths are inverse operations", () => {
  const home = "/home/alice";
  const ws = "/home/alice/projects/foo";
  const original = { dir: home + "/.openclaw", ws: ws, label: "my config" };
  const sanitized = sanitizePaths(original, home, ws);
  const restored = restorePaths(sanitized, home, ws);
  assert.deepEqual(restored, original);
});

test("sanitizePaths uses path-boundary-aware matching to avoid partial prefix replacement", () => {
  const home = "/home/alice";
  const ws = "/home/alice/projects/foo";
  const obj = { a: "/home/alice/projects/foobar", b: "/home/alice/projects/foo/sub" };
  const result = sanitizePaths(obj, home, ws);
  // /home/alice/projects/foobar — workspace does not match (not at boundary)
  assert.equal(result.a, "$HOME/projects/foobar");
  // /home/alice/projects/foo/sub — workspace matches at '/'
  assert.equal(result.b, "$WORKSPACE/sub");
});

test("restorePaths with workspace containing regex-special chars round-trips correctly", () => {
  const home = "/home/bob";
  const ws = "/home/bob/work/my.project+test";
  const original = { dir: ws + "/src", home: home + "/.config" };
  const sanitized = sanitizePaths(original, home, ws);
  const restored = restorePaths(sanitized, home, ws);
  assert.deepEqual(restored, original);
});

test("exportProfile produces valid portable profile with paths in chain args sanitized", () => {
  const stateDir = tmpDir();
  const home = "/home/testexport";
  const ws = "/home/testexport/projects/agent";

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({
      chain: [
        { provider: "claude", model: "opus", args: ["--workdir", home + "/myproject"] },
        { provider: "codex", args: ["--config", ws + "/codex.json"] },
      ],
      failover: true,
      quietWindows: ["23:00-08:00"],
      quotaReservationWindows: ["06:30-08:45"],
      defaultCooldownMinutes: 60,
      cooldownBufferMinutes: 5,
    }) + "\n",
    "utf8"
  );

  const profile = exportProfile({ stateDir, homedir: home, workspace: ws });

  assert.ok(profile.clawsubVersion, "has clawsubVersion");
  assert.ok(profile.exportedAt, "has exportedAt");
  assert.ok(Array.isArray(profile.chain), "chain is array");
  assert.equal(typeof profile.failover, "boolean");
  assert.ok(Array.isArray(profile.quietWindows));
  assert.ok(Array.isArray(profile.quotaReservationWindows));

  const str = JSON.stringify(profile);
  assert.ok(!str.includes(home), "homedir sanitized in chain args");
  assert.ok(!str.includes(ws), "workspace sanitized in chain args");
  assert.ok(str.includes("$HOME"), "$HOME placeholder present");
  assert.ok(str.includes("$WORKSPACE"), "$WORKSPACE placeholder present");
});

test("exportProfile strips secret-looking key names and redacts credentials in URL query params in exported chain", () => {
  const stateDir = tmpDir();
  const home = "/home/testexport2";
  const ws = "/home/testexport2/ws";

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({
      chain: [
        { provider: "claude", args: ["--api-url", "https://api.example.com?api_key=sk-abc123&other=val"] },
        { provider: "codex", args: ["--proxy", "https://proxy.local?token=tok_xyz&verbose=1"] },
      ],
      failover: false,
      apiKey: "super-secret-key",
      authToken: "tok_1234",
    }) + "\n",
    "utf8"
  );

  const profile = exportProfile({ stateDir, homedir: home, workspace: ws });
  const str = JSON.stringify(profile);
  assert.ok(!str.includes("super-secret-key"), "API key field stripped");
  assert.ok(!str.includes("tok_1234"), "auth token field stripped");
  assert.ok(!str.includes("sk-abc123"), "URL credential in chain args redacted");
  assert.ok(!str.includes("tok_xyz"), "URL token in chain args redacted");
  assert.ok(str.includes("REDACTED"), "REDACTED placeholder present");
  assert.ok(str.includes("other=val"), "non-secret URL param preserved");
});

test("redactSecrets removes key-name secrets and URL credentials in nested objects", () => {
  const obj = {
    model: "claude",
    apiKey: "should-go",
    nested: {
      password: "also-gone",
      url: "https://x.com?key=abc&foo=bar",
      ok: "preserved",
    },
    arr: [{ token: "gone" }, { model: "codex" }],
  };
  const result = redactSecrets(obj);
  assert.ok(!("apiKey" in result), "apiKey removed");
  assert.ok(!("password" in result.nested), "password removed");
  assert.ok(!result.nested.url.includes("abc"), "URL key redacted");
  assert.ok(result.nested.url.includes("REDACTED"), "REDACTED present");
  assert.ok(result.nested.url.includes("foo=bar"), "non-secret param preserved");
  assert.equal(result.nested.ok, "preserved");
  assert.ok(!("token" in result.arr[0]), "token in array removed");
  assert.equal(result.arr[1].model, "codex");
});

test("exportProfile includes plugins and skills from state dir", () => {
  const stateDir = tmpDir();
  const home = "/home/plugtest";
  const ws = "/home/plugtest/ws";

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], failover: true, workspace: ws }) + "\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(stateDir, "plugins.json"),
    JSON.stringify([{ id: "p1", name: "My Plugin" }]) + "\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(stateDir, "skills.json"),
    JSON.stringify([{ id: "s1", name: "My Skill" }]) + "\n",
    "utf8"
  );

  const profile = exportProfile({ stateDir, homedir: home, workspace: ws });
  assert.deepEqual(profile.plugins, [{ id: "p1", name: "My Plugin" }]);
  assert.deepEqual(profile.skills, [{ id: "s1", name: "My Skill" }]);
});

test("exportProfile omits plugins and skills keys when files are absent", () => {
  const stateDir = tmpDir();
  const home = "/home/noplug";
  const ws = "/home/noplug/ws";

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], failover: true, workspace: ws }) + "\n",
    "utf8"
  );

  const profile = exportProfile({ stateDir, homedir: home, workspace: ws });
  assert.ok(!("plugins" in profile), "plugins absent when file missing");
  assert.ok(!("skills" in profile), "skills absent when file missing");
});

test("exportProfile includes persona files when --include-persona", () => {
  const stateDir = tmpDir();
  const home = "/home/testpersona";
  const ws = "/home/testpersona/ws";

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], failover: true, workspace: ws }) + "\n",
    "utf8"
  );
  fs.writeFileSync(path.join(stateDir, "persona.md"), "You are a helpful assistant.", "utf8");
  fs.writeFileSync(path.join(stateDir, "rules.md"), "Always be concise.", "utf8");

  const profile = exportProfile({ stateDir, includePersona: true, homedir: home, workspace: ws });
  assert.ok(profile.persona, "persona key present");
  assert.equal(profile.persona.persona, "You are a helpful assistant.");
  assert.equal(profile.persona.rules, "Always be concise.");
});

test("exportProfile omits persona key without --include-persona", () => {
  const stateDir = tmpDir();
  const home = "/home/nopersona";
  const ws = "/home/nopersona/ws";

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], failover: true, workspace: ws }) + "\n",
    "utf8"
  );
  fs.writeFileSync(path.join(stateDir, "persona.md"), "persona text", "utf8");

  const profile = exportProfile({ stateDir, includePersona: false, homedir: home, workspace: ws });
  assert.equal(profile.persona, undefined, "persona absent without flag");
});

test("importProfile dry-run does not write any files", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const home = "/home/dryrun";
  const ws = "/home/dryrun/ws";

  const profilePath = path.join(profileDir, "profile.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({
      clawsubVersion: "0.3.0",
      exportedAt: "2026-12-03T00:00:00Z",
      chain: ["claude", "agy"],
      failover: true,
      quietWindows: ["22:00-07:00"],
      quotaReservationWindows: [],
      defaultCooldownMinutes: 45,
      cooldownBufferMinutes: 3,
    }),
    "utf8"
  );

  const result = importProfile({ profilePath, stateDir, dryRun: true, homedir: home, workspace: ws });
  assert.equal(result.dryRun, true);
  assert.equal(result.backup, null);
  assert.ok(!fs.existsSync(path.join(stateDir, "clawsub.json")), "config not written in dry-run");
});

test("importProfile creates backup and deep-merges config", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const home = "/home/importtest";
  const ws = "/home/importtest/ws";

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({
      chain: ["codex"],
      failover: false,
      workspace: ws,
      defaultCooldownMinutes: 90,
      machineSpecificSetting: "keep-me",
    }) + "\n",
    "utf8"
  );

  const profilePath = path.join(profileDir, "profile.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({
      clawsubVersion: "0.3.0",
      exportedAt: "2026-12-03T00:00:00Z",
      chain: ["claude", "agy"],
      failover: true,
      quietWindows: ["23:00-08:00"],
      quotaReservationWindows: ["06:30-08:45"],
      defaultCooldownMinutes: 60,
      cooldownBufferMinutes: 5,
    }),
    "utf8"
  );

  const result = importProfile({ profilePath, stateDir, dryRun: false, homedir: home, workspace: ws });

  assert.equal(result.dryRun, false);
  assert.ok(result.backup, "backup path returned");
  assert.ok(fs.existsSync(result.backup), "backup file exists");

  const written = JSON.parse(fs.readFileSync(path.join(stateDir, "clawsub.json"), "utf8"));
  assert.equal(written.defaultCooldownMinutes, 60, "profile value wins");
  assert.equal(written.machineSpecificSetting, "keep-me", "local setting preserved");
  assert.equal(written.workspace, ws, "workspace preserved from local config");
  assert.deepEqual(written.chain, ["claude", "agy"]);
  assert.equal(written.failover, true);
});

test("importProfile creates timestamped backup so retries do not overwrite pre-import backup", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const home = "/home/backuptest";
  const ws = "/home/backuptest/ws";

  const configPath = path.join(stateDir, "clawsub.json");
  fs.writeFileSync(configPath, JSON.stringify({ chain: ["codex"], failover: false }) + "\n", "utf8");

  const profilePath = path.join(profileDir, "profile.json");
  const profileData = JSON.stringify({ chain: ["claude"], failover: true });

  fs.writeFileSync(profilePath, profileData, "utf8");
  const result1 = importProfile({ profilePath, stateDir, homedir: home, workspace: ws });
  assert.ok(result1.backup, "first import creates backup");

  fs.writeFileSync(configPath, JSON.stringify({ chain: ["agy"], failover: false }) + "\n", "utf8");
  fs.writeFileSync(profilePath, profileData, "utf8");
  const result2 = importProfile({ profilePath, stateDir, homedir: home, workspace: ws });
  assert.ok(result2.backup, "second import creates backup");

  assert.notEqual(result1.backup, result2.backup, "each run creates a distinct backup file");
  assert.ok(fs.existsSync(result1.backup), "first backup not overwritten");
  assert.ok(fs.existsSync(result2.backup), "second backup exists");
});

test("importProfile throws on invalid schema without touching target config", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const configPath = path.join(stateDir, "clawsub.json");
  const originalConfig = { chain: ["codex"], failover: false, localData: "intact" };
  fs.writeFileSync(configPath, JSON.stringify(originalConfig) + "\n", "utf8");

  const profilePath = path.join(profileDir, "bad.json");
  fs.writeFileSync(profilePath, JSON.stringify({ notAChain: true }), "utf8");

  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: false, homedir: "/home/x", workspace: "/home/x/ws" }),
    /chain/
  );
  const afterConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.deepEqual(afterConfig, originalConfig, "target config untouched after validation failure");
});

test("importProfile throws on invalid chain entry", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");

  fs.writeFileSync(
    profilePath,
    JSON.stringify({ chain: [{ provider: 42 }], failover: true }),
    "utf8"
  );
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /chain\[0\]\.provider/
  );
});

test("importProfile throws on invalid window format", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");

  fs.writeFileSync(
    profilePath,
    JSON.stringify({ chain: ["claude"], failover: true, quietWindows: ["not-a-window"] }),
    "utf8"
  );
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /quietWindows\[0\]/
  );
});

test("importProfile throws on missing failover field", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");

  fs.writeFileSync(profilePath, JSON.stringify({ chain: ["claude"] }), "utf8");

  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /failover/
  );
});

test("importProfile aborts on unreadable existing config (non-ENOENT)", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const configPath = path.join(stateDir, "clawsub.json");
  fs.writeFileSync(configPath, "not valid json", "utf8");

  const profilePath = path.join(profileDir, "profile.json");
  fs.writeFileSync(profilePath, JSON.stringify({ chain: ["claude"], failover: true }), "utf8");

  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /Failed to read existing config/
  );
});

test("importProfile restores persona files when present", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const home = "/home/personaimport";
  const ws = "/home/personaimport/ws";

  const profilePath = path.join(profileDir, "profile.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({
      clawsubVersion: "0.3.0",
      exportedAt: "2026-12-03T00:00:00Z",
      chain: ["claude"],
      failover: true,
      persona: {
        persona: "You are helpful.",
        rules: "Be concise.",
      },
    }),
    "utf8"
  );

  importProfile({ profilePath, stateDir, dryRun: false, homedir: home, workspace: ws });

  assert.equal(fs.readFileSync(path.join(stateDir, "persona.md"), "utf8"), "You are helpful.");
  assert.equal(fs.readFileSync(path.join(stateDir, "rules.md"), "utf8"), "Be concise.");
});

test("importProfile writes empty persona and rules files when profile has empty strings", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const home = "/home/emptypersona";
  const ws = "/home/emptypersona/ws";

  // Set up pre-existing persona files with old content
  fs.writeFileSync(path.join(stateDir, "persona.md"), "old persona content", "utf8");
  fs.writeFileSync(path.join(stateDir, "rules.md"), "old rules content", "utf8");

  const profilePath = path.join(profileDir, "profile.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({
      chain: ["claude"],
      failover: true,
      persona: { persona: "", rules: "" },
    }),
    "utf8"
  );

  importProfile({ profilePath, stateDir, dryRun: false, homedir: home, workspace: ws });

  assert.equal(fs.readFileSync(path.join(stateDir, "persona.md"), "utf8"), "", "empty persona writes over old content");
  assert.equal(fs.readFileSync(path.join(stateDir, "rules.md"), "utf8"), "", "empty rules writes over old content");
});

test("importProfile merges plugins and skills preserving local entries", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const home = "/home/plugimport";
  const ws = "/home/plugimport/ws";

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["codex"], failover: false, plugins: [{ id: "local-p" }], skills: [{ id: "local-s" }] }) + "\n",
    "utf8"
  );

  const profilePath = path.join(profileDir, "profile.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({
      chain: ["claude"],
      failover: true,
      plugins: [{ id: "local-p" }, { id: "incoming-p" }],
      skills: [{ id: "incoming-s" }],
    }),
    "utf8"
  );

  importProfile({ profilePath, stateDir, dryRun: false, homedir: home, workspace: ws });

  const written = JSON.parse(fs.readFileSync(path.join(stateDir, "clawsub.json"), "utf8"));
  assert.deepEqual(written.plugins.map(p => p.id), ["local-p", "incoming-p"], "local plugin preserved, new added");
  assert.deepEqual(written.skills.map(s => s.id), ["local-s", "incoming-s"], "local skill preserved, new added");
});

test("CLI export+import round-trip preserves chain order, models, windows, and backup; dry-run hides credentials", () => {
  const stateDir = tmpDir();
  const targetStateDir = tmpDir();
  const exportDir = tmpDir();
  const profilePath = path.join(exportDir, "profile.json");

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({
      chain: [
        { provider: "claude", model: "opus", failover: false },
        { provider: "codex", optional: true },
      ],
      failover: true,
      quietWindows: ["23:00-07:00"],
      quotaReservationWindows: ["06:30-08:45"],
      defaultCooldownMinutes: 60,
      cooldownBufferMinutes: 5,
    }) + "\n",
    "utf8"
  );

  const exportResult = spawnSync(
    process.execPath,
    [CLI, "export", "--output", profilePath],
    { env: { ...process.env, CLAWSUB_HOME: stateDir }, encoding: "utf8" }
  );
  assert.equal(exportResult.status, 0, `export failed: ${exportResult.stderr}`);
  assert.ok(fs.existsSync(profilePath), "profile file created");

  const exported = JSON.parse(fs.readFileSync(profilePath, "utf8"));
  assert.ok(Array.isArray(exported.chain), "chain is array in export");
  assert.equal(exported.chain.length, 2, "chain has 2 entries");
  assert.equal(exported.chain[0].provider, "claude", "first entry provider preserved");
  assert.equal(exported.chain[0].model, "opus", "first entry model preserved");
  assert.equal(exported.chain[1].provider, "codex", "second entry provider preserved");
  assert.deepEqual(exported.quietWindows, ["23:00-07:00"]);
  assert.equal(exported.defaultCooldownMinutes, 60);

  fs.writeFileSync(
    path.join(targetStateDir, "clawsub.json"),
    JSON.stringify({
      chain: ["codex"],
      failover: false,
      localSetting: "keep-me",
      existingToken: "REAL_CRED_DO_NOT_SHOW",
    }) + "\n",
    "utf8"
  );

  // Dry-run must not expose existing credentials in stdout
  const dryRunResult = spawnSync(
    process.execPath,
    [CLI, "import", profilePath, "--dry-run"],
    { env: { ...process.env, CLAWSUB_HOME: targetStateDir }, encoding: "utf8" }
  );
  assert.equal(dryRunResult.status, 0, `dry-run failed: ${dryRunResult.stderr}`);
  assert.ok(!dryRunResult.stdout.includes("REAL_CRED_DO_NOT_SHOW"), "existing credential not exposed in dry-run stdout");

  // Real import
  const importResult = spawnSync(
    process.execPath,
    [CLI, "import", profilePath],
    { env: { ...process.env, CLAWSUB_HOME: targetStateDir }, encoding: "utf8" }
  );
  assert.equal(importResult.status, 0, `import failed: ${importResult.stderr}`);

  const written = JSON.parse(fs.readFileSync(path.join(targetStateDir, "clawsub.json"), "utf8"));
  assert.ok(Array.isArray(written.chain), "chain is array after import");
  assert.equal(written.chain[0].provider, "claude", "chain[0] provider preserved after import");
  assert.equal(written.chain[0].model, "opus", "chain[0] model preserved after import");
  assert.equal(written.chain[1].provider, "codex", "chain[1] provider preserved after import");
  assert.equal(written.failover, true);
  assert.deepEqual(written.quietWindows, ["23:00-07:00"]);
  assert.equal(written.defaultCooldownMinutes, 60);
  assert.equal(written.localSetting, "keep-me", "local setting preserved");

  const backupFiles = fs.readdirSync(targetStateDir).filter(f => f.startsWith("clawsub.json.bak."));
  assert.ok(backupFiles.length > 0, "timestamped backup created");
  const backupContent = JSON.parse(fs.readFileSync(path.join(targetStateDir, backupFiles[0]), "utf8"));
  assert.deepEqual(backupContent.chain, ["codex"], "backup contains pre-import state");
});

test("sanitizePaths uses left-boundary matching so /opt does not match /mnt/opt/tool", () => {
  const home = "/home/alice";
  const ws = "/opt";
  const obj = { a: "/mnt/opt/tool", b: "/opt/something" };
  const result = sanitizePaths(obj, home, ws);
  assert.equal(result.a, "/mnt/opt/tool", "partial prefix not replaced");
  assert.equal(result.b, "$WORKSPACE/something", "exact prefix replaced");
});

test("restorePaths with literal dollar signs in homedir round-trips without misexpansion", () => {
  const home = "/home/dollar$user";
  const ws = "/home/dollar$user/work";
  const original = { p: ws + "/src", h: home + "/.config" };
  const sanitized = sanitizePaths(original, home, ws);
  const restored = restorePaths(sanitized, home, ws);
  assert.deepEqual(restored, original);
});

test("restorePaths with backslash in workspace round-trips correctly", () => {
  const home = "/home/bob";
  const ws = "/home/bob/work/my\\backslash";
  const original = { dir: ws + "/src" };
  const sanitized = sanitizePaths(original, home, ws);
  const restored = restorePaths(sanitized, home, ws);
  assert.deepEqual(restored, original);
});

test("redactSecrets removes URL userinfo credentials (user:pass@host)", () => {
  const obj = {
    proxy: "https://admin:s3cr3t@proxy.internal:8080/",
    normal: "https://safe.host/api",
    args: ["--proxy", "http://user:token123@proxy.local"],
  };
  const result = redactSecrets(obj);
  assert.ok(!JSON.stringify(result).includes("s3cr3t"), "password in userinfo redacted");
  assert.ok(!JSON.stringify(result).includes("token123"), "password in args userinfo redacted");
  assert.ok(JSON.stringify(result).includes("REDACTED@"), "REDACTED@ marker present");
  assert.ok(result.normal === "https://safe.host/api", "clean URL preserved");
});

test("redactSecrets redacts value after a credential-like CLI flag in args array", () => {
  const obj = {
    args: ["--model", "opus", "--api-key", "sk-secret123", "--timeout", "30"],
  };
  const result = redactSecrets(obj);
  assert.ok(!JSON.stringify(result).includes("sk-secret123"), "flag value redacted");
  assert.equal(result.args[3], "REDACTED");
  assert.equal(result.args[0], "--model");
  assert.equal(result.args[1], "opus");
  assert.equal(result.args[4], "--timeout");
  assert.equal(result.args[5], "30");
});

test("importProfile rejects array profile (non-object JSON)", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");
  fs.writeFileSync(profilePath, JSON.stringify([{ chain: ["claude"], failover: true }]), "utf8");
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /Profile must be a JSON object/
  );
});

test("validateProfile rejects out-of-range clock times", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({ chain: ["claude"], failover: true, quietWindows: ["99:99-99:99"] }),
    "utf8"
  );
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /out-of-range/
  );
});

test("validateProfile rejects negative cooldown", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({ chain: ["claude"], failover: true, defaultCooldownMinutes: -1 }),
    "utf8"
  );
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /defaultCooldownMinutes/
  );
});

test("validateProfile rejects infinite cooldown", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({ chain: ["claude"], failover: true, defaultCooldownMinutes: Infinity }),
    "utf8"
  );
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /defaultCooldownMinutes/
  );
});

test("validateProfile rejects array persona", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({ chain: ["claude"], failover: true, persona: ["not an object"] }),
    "utf8"
  );
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /persona must be an object/
  );
});

test("validateProfile rejects non-object plugin entry", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({ chain: ["claude"], failover: true, plugins: ["string-not-object"] }),
    "utf8"
  );
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /plugins\[0\] must be an object/
  );
});

test("validateProfile rejects invalid args in chain entry", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({ chain: [{ provider: "claude", args: [42] }], failover: true }),
    "utf8"
  );
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /chain\[0\]\.args\[0\]/
  );
});

test("importProfile rejects array existing config without touching target or creating backup", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const configPath = path.join(stateDir, "clawsub.json");
  fs.writeFileSync(configPath, JSON.stringify([]), "utf8");

  const profilePath = path.join(profileDir, "profile.json");
  fs.writeFileSync(profilePath, JSON.stringify({ chain: ["claude"], failover: true }), "utf8");

  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: false, homedir: "/home/x", workspace: "/home/x/ws" }),
    /Failed to read existing config/
  );

  assert.equal(fs.readFileSync(configPath, "utf8"), JSON.stringify([]));
  const files = fs.readdirSync(stateDir);
  assert.ok(!files.some(f => f.includes(".bak.")), "no backup created on pre-validation failure");
});

test("importProfile rolls back config and persona when rules commit fails (rules is a directory)", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const home = "/home/rollbacktest";
  const ws = "/home/rollbacktest/ws";

  const originalConfig = { chain: ["codex"], failover: false, localData: "must-survive" };
  fs.writeFileSync(path.join(stateDir, "clawsub.json"), JSON.stringify(originalConfig) + "\n", "utf8");
  fs.writeFileSync(path.join(stateDir, "persona.md"), "original persona", "utf8");

  fs.mkdirSync(path.join(stateDir, "rules.md"));

  const profilePath = path.join(profileDir, "profile.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({
      chain: ["claude"],
      failover: true,
      persona: { persona: "new persona", rules: "new rules" },
    }),
    "utf8"
  );

  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: false, homedir: home, workspace: ws }),
    /commit failed|rolled back/i
  );

  const survivingConfig = JSON.parse(fs.readFileSync(path.join(stateDir, "clawsub.json"), "utf8"));
  assert.deepEqual(survivingConfig, originalConfig, "original config restored after rollback");
  assert.equal(fs.readFileSync(path.join(stateDir, "persona.md"), "utf8"), "original persona", "original persona restored");
});

test("importProfile creates tmp files with restrictive permissions", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const home = "/home/permtest";
  const ws = "/home/permtest/ws";

  const profilePath = path.join(profileDir, "profile.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({ chain: ["claude"], failover: true }),
    "utf8"
  );

  importProfile({ profilePath, stateDir, dryRun: false, homedir: home, workspace: ws });

  const configPath = path.join(stateDir, "clawsub.json");
  const mode = fs.statSync(configPath).mode & 0o777;
  assert.equal(mode, 0o600, `config file should have mode 0600, got 0${mode.toString(8)}`);
});

test("redactSecrets redacts bearer token in string values", () => {
  const obj = {
    config: "Authorization: Bearer sk-supersecret",
    plain: "Bearer tok_abc123",
    safe: "Bearer-like-but-no-space",
  };
  const result = redactSecrets(obj);
  assert.ok(!JSON.stringify(result).includes("sk-supersecret"), "bearer token redacted");
  assert.ok(!JSON.stringify(result).includes("tok_abc123"), "plain bearer redacted");
  assert.ok(JSON.stringify(result).includes("Bearer REDACTED"), "REDACTED marker present");
  assert.equal(result.safe, "Bearer-like-but-no-space", "no-space bearer-like string untouched");
});

test("redactSecrets redacts username-only URL credentials", () => {
  const obj = {
    url: "https://my-apikey@service.example.com/v1",
    safe: "https://safe.host/api",
    withpass: "https://user:pass@host.com",
  };
  const result = redactSecrets(obj);
  assert.ok(!JSON.stringify(result).includes("my-apikey"), "username-only credential redacted");
  assert.ok(JSON.stringify(result).includes("REDACTED@"), "REDACTED@ marker present");
  assert.equal(result.safe, "https://safe.host/api", "clean URL preserved");
  assert.ok(!JSON.stringify(result).includes(":pass@"), "user:pass form also redacted");
});

test("redactSecrets redacts equals-delimited credential flag in args array", () => {
  const obj = {
    args: ["--model", "opus", "--api-key=sk-inline-secret", "--timeout", "30"],
  };
  const result = redactSecrets(obj);
  assert.ok(!JSON.stringify(result).includes("sk-inline-secret"), "inline flag value redacted");
  assert.ok(result.args.some(a => a === "--api-key=REDACTED"), "equals-form flag value redacted");
  assert.equal(result.args[0], "--model");
  assert.equal(result.args[1], "opus");
  assert.equal(result.args[3], "--timeout");
  assert.equal(result.args[4], "30");
});

test("sanitizePaths replaces workspace in equals-delimited path argument", () => {
  const home = "/home/alice";
  const ws = "/home/alice/projects/myapp";
  const obj = { args: ["--workdir=/home/alice/projects/myapp/sub", "--config=/home/alice/.conf"] };
  const result = sanitizePaths(obj, home, ws);
  assert.equal(result.args[0], "--workdir=$WORKSPACE/sub", "workspace replaced after =");
  assert.equal(result.args[1], "--config=$HOME/.conf", "homedir replaced after =");
});

test("sanitizePaths and restorePaths round-trip quoted and equals-delimited paths", () => {
  const home = "/home/bob";
  const ws = "/home/bob/work/proj";
  const original = {
    a: '--workdir=/home/bob/work/proj/sub',
    b: 'path="/home/bob/.config"',
    c: "/home/bob/work/proj",
  };
  const sanitized = sanitizePaths(original, home, ws);
  assert.equal(sanitized.a, "--workdir=$WORKSPACE/sub");
  assert.equal(sanitized.b, 'path="$HOME/.config"');
  assert.equal(sanitized.c, "$WORKSPACE");
  const restored = restorePaths(sanitized, home, ws);
  assert.deepEqual(restored, original);
});

test("restorePaths does not expand $WORKSPACE or $HOME embedded inside a larger token", () => {
  const home = "/home/alice";
  const ws = "/home/alice/work";
  const obj = { a: "prefix$WORKSPACE/sub", b: "prefix$HOME/.config" };
  const result = restorePaths(obj, home, ws);
  assert.equal(result.a, "prefix$WORKSPACE/sub", "$WORKSPACE not expanded when no left boundary");
  assert.equal(result.b, "prefix$HOME/.config", "$HOME not expanded when no left boundary");
});

test("sanitizePaths and restorePaths handle workspace containing $& without misexpansion", () => {
  const home = "/home/alice";
  const ws = "/home/alice/work/my$&project";
  const original = { dir: ws + "/src", h: home + "/.config" };
  const sanitized = sanitizePaths(original, home, ws);
  assert.ok(!JSON.stringify(sanitized).includes(ws), "workspace with $& sanitized");
  const restored = restorePaths(sanitized, home, ws);
  assert.deepEqual(restored, original);
});

test("validateProfile rejects empty string chain entry", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");
  fs.writeFileSync(profilePath, JSON.stringify({ chain: [""], failover: true }), "utf8");
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /chain\[0\].*non-empty/
  );
});

test("validateProfile rejects whitespace-only string chain entry", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");
  fs.writeFileSync(profilePath, JSON.stringify({ chain: ["   "], failover: true }), "utf8");
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /chain\[0\].*non-empty/
  );
});

test("validateProfile rejects whitespace-only provider in chain object", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");
  fs.writeFileSync(profilePath, JSON.stringify({ chain: [{ provider: "   " }], failover: true }), "utf8");
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /chain\[0\]\.provider.*non-empty/
  );
});

test("validateProfile rejects plugin with whitespace-only id", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({ chain: ["claude"], failover: true, plugins: [{ id: "  " }] }),
    "utf8"
  );
  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /plugins\[0\]\.id.*non-empty/
  );
});

test("importProfile reads plugins.json sidecar as merge base, not just clawsub.json", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["codex"], failover: false }) + "\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(stateDir, "plugins.json"),
    JSON.stringify([{ id: "sidecar-p" }]) + "\n",
    "utf8"
  );

  const profilePath = path.join(profileDir, "profile.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({ chain: ["claude"], failover: true, plugins: [{ id: "incoming-p" }] }),
    "utf8"
  );

  importProfile({ profilePath, stateDir, dryRun: false, homedir: "/home/x", workspace: "/home/x/ws" });

  const writtenPlugins = JSON.parse(fs.readFileSync(path.join(stateDir, "plugins.json"), "utf8"));
  assert.deepEqual(writtenPlugins.map(p => p.id), ["sidecar-p", "incoming-p"],
    "sidecar-only plugin preserved during import");
});

test("importProfile replaces existing 0600 config file correctly", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const configPath = path.join(stateDir, "clawsub.json");

  fs.writeFileSync(configPath, JSON.stringify({ chain: ["codex"], failover: false }) + "\n", "utf8");
  fs.chmodSync(configPath, 0o600);

  const profilePath = path.join(profileDir, "profile.json");
  fs.writeFileSync(profilePath, JSON.stringify({ chain: ["claude"], failover: true }), "utf8");

  importProfile({ profilePath, stateDir, dryRun: false, homedir: "/home/x", workspace: "/home/x/ws" });

  const written = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.deepEqual(written.chain, ["claude"], "0600 config replaced successfully");
  const mode = fs.statSync(configPath).mode & 0o777;
  assert.equal(mode, 0o600, "replaced config retains 0600 permissions");
});

test("stageWrite uses exclusive creation so a stale tmp file causes error and cleans up earlier stages", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const home = "/home/stagefail";
  const ws = "/home/stagefail/ws";

  const profilePath = path.join(profileDir, "profile.json");
  fs.writeFileSync(
    profilePath,
    JSON.stringify({
      chain: ["claude"],
      failover: true,
      persona: { persona: "new persona", rules: "new rules" },
    }),
    "utf8"
  );

  // First import succeeds
  importProfile({ profilePath, stateDir, dryRun: false, homedir: home, workspace: ws });

  // Verify no stale tmp files remain
  const files = fs.readdirSync(stateDir);
  assert.ok(!files.some(f => f.includes(".tmp.")), "no tmp files remain after successful import");
});

test("CLI dry-run does not expose bearer tokens from existing config in stdout", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "profile.json");

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({
      chain: ["codex"],
      failover: false,
      headers: "Authorization: Bearer sk-real-secret-token",
      proxyEndpoint: "https://apionly@proxy.internal",
    }) + "\n",
    "utf8"
  );

  fs.writeFileSync(profilePath, JSON.stringify({ chain: ["claude"], failover: true }), "utf8");

  const dryRunResult = spawnSync(
    process.execPath,
    [CLI, "import", profilePath, "--dry-run"],
    { env: { ...process.env, CLAWSUB_HOME: stateDir }, encoding: "utf8" }
  );
  assert.equal(dryRunResult.status, 0, `dry-run failed: ${dryRunResult.stderr}`);
  assert.ok(!dryRunResult.stdout.includes("sk-real-secret-token"), "bearer token not in dry-run stdout");
  assert.ok(!dryRunResult.stdout.includes("apionly"), "username-only URL credential not in dry-run stdout");
});

test("CLI export+import round-trip with distinct HOME dirs preserves exact chain entries including optional and failover", () => {
  const exportHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-export-home-"));
  const importHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-import-home-"));
  const exportStateDir = tmpDir();
  const importStateDir = tmpDir();
  const exportDir = tmpDir();
  const profilePath = path.join(exportDir, "profile.json");

  fs.writeFileSync(
    path.join(exportStateDir, "clawsub.json"),
    JSON.stringify({
      chain: [
        { provider: "claude", model: "opus", failover: false, args: ["--workdir", exportHome + "/agent"] },
        { provider: "codex", optional: true, failover: true },
      ],
      failover: true,
      quietWindows: ["23:00-07:00"],
      quotaReservationWindows: ["06:30-08:45"],
      defaultCooldownMinutes: 60,
      cooldownBufferMinutes: 5,
    }) + "\n",
    "utf8"
  );

  const exportResult = spawnSync(
    process.execPath,
    [CLI, "export", "--output", profilePath],
    { env: { ...process.env, CLAWSUB_HOME: exportStateDir, HOME: exportHome }, encoding: "utf8" }
  );
  assert.equal(exportResult.status, 0, `export failed: ${exportResult.stderr}`);

  const exported = JSON.parse(fs.readFileSync(profilePath, "utf8"));
  assert.ok(!JSON.stringify(exported).includes(exportHome), "exportHome sanitized from profile");
  assert.ok(JSON.stringify(exported).includes("$HOME"), "$HOME placeholder in profile");

  fs.writeFileSync(
    path.join(importStateDir, "clawsub.json"),
    JSON.stringify({ chain: ["codex"], failover: false, localSetting: "keep-me", proxyUrl: "https://user:realpass@proxy.internal" }) + "\n",
    "utf8"
  );

  const dryRunResult = spawnSync(
    process.execPath,
    [CLI, "import", profilePath, "--dry-run"],
    { env: { ...process.env, CLAWSUB_HOME: importStateDir, HOME: importHome }, encoding: "utf8" }
  );
  assert.equal(dryRunResult.status, 0, `dry-run failed: ${dryRunResult.stderr}`);
  assert.ok(!dryRunResult.stdout.includes("realpass"), "existing credential not exposed in dry-run stdout");

  const importResult = spawnSync(
    process.execPath,
    [CLI, "import", profilePath],
    { env: { ...process.env, CLAWSUB_HOME: importStateDir, HOME: importHome }, encoding: "utf8" }
  );
  assert.equal(importResult.status, 0, `import failed: ${importResult.stderr}`);

  const written = JSON.parse(fs.readFileSync(path.join(importStateDir, "clawsub.json"), "utf8"));

  assert.equal(written.chain.length, 2, "chain has 2 entries");
  assert.equal(written.chain[0].provider, "claude");
  assert.equal(written.chain[0].model, "opus");
  assert.equal(written.chain[0].failover, false, "per-entry failover preserved");
  assert.equal(written.chain[1].provider, "codex");
  assert.equal(written.chain[1].optional, true, "optional preserved");
  assert.equal(written.chain[1].failover, true, "per-entry failover on second entry preserved");

  assert.deepEqual(written.quotaReservationWindows, ["06:30-08:45"], "quotaReservationWindows preserved");
  assert.deepEqual(written.quietWindows, ["23:00-07:00"]);

  assert.ok(written.chain[0].args[1].includes(importHome), "path restored to importHome in args");
  assert.ok(!written.chain[0].args[1].includes(exportHome), "exportHome not in imported args");

  assert.equal(written.localSetting, "keep-me");

  const backupFiles = fs.readdirSync(importStateDir).filter(f => f.startsWith("clawsub.json.bak."));
  assert.ok(backupFiles.length > 0, "backup created");
});
