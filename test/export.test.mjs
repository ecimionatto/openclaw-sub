import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { exportProfile, importProfile, restorePaths, sanitizePaths } from "../src/export.mjs";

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

test("exportProfile produces valid portable profile", () => {
  const stateDir = tmpDir();
  const home = "/home/testexport";
  const ws = "/home/testexport/projects/agent";

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({
      chain: ["claude", "codex"],
      failover: true,
      workspace: ws,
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
  assert.ok(!str.includes(home), "homedir should be sanitized");
  assert.ok(!str.includes(ws), "workspace should be sanitized");
});

test("exportProfile strips secret-looking fields", () => {
  const stateDir = tmpDir();
  const home = "/home/testexport2";
  const ws = "/home/testexport2/ws";

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({
      chain: ["claude"],
      failover: false,
      workspace: ws,
      apiKey: "super-secret-key",
      authToken: "tok_1234",
    }) + "\n",
    "utf8"
  );

  const profile = exportProfile({ stateDir, homedir: home, workspace: ws });
  const str = JSON.stringify(profile);
  assert.ok(!str.includes("super-secret-key"), "API key stripped");
  assert.ok(!str.includes("tok_1234"), "auth token stripped");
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

test("importProfile throws on invalid schema", () => {
  const stateDir = tmpDir();
  const profileDir = tmpDir();
  const profilePath = path.join(profileDir, "bad.json");

  fs.writeFileSync(profilePath, JSON.stringify({ notAChain: true }), "utf8");

  assert.throws(
    () => importProfile({ profilePath, stateDir, dryRun: true, homedir: "/home/x", workspace: "/home/x/ws" }),
    /chain/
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
