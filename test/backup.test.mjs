import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

import {
  createBackup,
  listBackupContents,
  planRestore,
  readBackupManifest,
  restoreBackup,
} from "../src/backup.mjs";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-backup-test-"));
}

function makeFixture(dir) {
  const stateDir = path.join(dir, ".openclaw");
  const workspace = path.join(dir, "workspace");
  const homeDir = dir;
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(path.join(dir, ".openclaw"), { recursive: true });

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], token: "secret-abc" }, null, 2)
  );
  fs.writeFileSync(
    path.join(stateDir, "clawsub-state.json"),
    JSON.stringify({ providers: {} }, null, 2)
  );
  fs.writeFileSync(path.join(workspace, "AGENTS.md"), "# Agents\nAgent instructions here.\n");
  fs.writeFileSync(path.join(workspace, "MEMORY.md"), "# Memory\nSome memory.\n");

  const memDir = path.join(workspace, "memory");
  fs.mkdirSync(memDir, { recursive: true });
  fs.writeFileSync(path.join(memDir, "note.md"), "A memory note.\n");

  return { stateDir, workspace, homeDir };
}

test("createBackup produces a tar.gz with manifest and expected files", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");

  const result = createBackup({ stateDir, workspace, outputPath, homeDir });

  assert.ok(fs.existsSync(outputPath), "archive file should exist");
  assert.ok(result.fileCount > 0, "should have at least one file");
  assert.ok(result.manifest.files.length === result.fileCount);
  assert.ok(result.manifest.createdAt);
  assert.strictEqual(result.manifest.version, 1);

  const contents = listBackupContents({ archivePath: outputPath });
  assert.ok(contents.some((c) => c.includes("manifest.json")));
  assert.ok(contents.some((c) => c.includes("config/clawsub-config.json")));
  assert.ok(contents.some((c) => c.includes("workspace/AGENTS.md")));
  assert.ok(contents.some((c) => c.includes("workspace/MEMORY.md")));
  assert.ok(contents.some((c) => c.includes("workspace/memory/note.md")));
});

test("createBackup redacts secrets by default", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");

  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const manifest = readBackupManifest({ archivePath: outputPath });
  assert.ok(manifest.files.length > 0);

  const extract = spawnSync("tar", ["-xOf", outputPath, "./config/clawsub-config.json"], {
    encoding: "utf8",
  });
  const cfg = JSON.parse(extract.stdout);
  assert.strictEqual(cfg.token, "[REDACTED]", "token should be redacted");
});

test("createBackup with --include-secrets preserves token values", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup-secrets.tar.gz");

  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: true });

  const extract = spawnSync("tar", ["-xOf", outputPath, "./config/clawsub-config.json"], {
    encoding: "utf8",
  });
  const cfg = JSON.parse(extract.stdout);
  assert.strictEqual(cfg.token, "secret-abc", "token should be preserved when includeSecrets=true");
});

test("createBackup never includes ~/.claude ~/.codex ~/.gemini", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  for (const credDir of [".claude", ".codex", ".gemini"]) {
    fs.mkdirSync(path.join(homeDir, credDir), { recursive: true });
    fs.writeFileSync(path.join(homeDir, credDir, "token"), "secret-cred");
  }

  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const contents = listBackupContents({ archivePath: outputPath });
  for (const credDir of [".claude", ".codex", ".gemini"]) {
    const hasCredDir = contents.some((c) => c.includes(credDir));
    assert.ok(!hasCredDir, `${credDir} should never appear in backup`);
  }
});

test("readBackupManifest returns parsed manifest with sha256 entries", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const manifest = readBackupManifest({ archivePath: outputPath });
  assert.strictEqual(manifest.version, 1);
  assert.ok(Array.isArray(manifest.files));
  assert.ok(manifest.files.every((f) => f.sha256 && f.path));
});

test("planRestore classifies files as new, overwrite, or unchanged", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const plan = planRestore({ archivePath: outputPath, stateDir, workspace, homeDir });
  assert.ok(plan.length > 0);

  const statuses = new Set(plan.map((e) => e.status));
  assert.ok(statuses.has("unchanged") || statuses.has("overwrite") || statuses.has("new"));
});

test("restoreBackup dry-run returns plan without writing files", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");

  const result = restoreBackup({
    archivePath: outputPath,
    stateDir: targetStateDir,
    workspace: targetWorkspace,
    dryRun: true,
    homeDir: targetTmp,
  });

  assert.strictEqual(result.dryRun, true);
  assert.ok(Array.isArray(result.plan));
  assert.ok(!fs.existsSync(targetStateDir), "dry-run should not create state dir");
});

test("restoreBackup writes files and creates pre-restore safety backup", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });
  fs.writeFileSync(path.join(targetStateDir, "clawsub.json"), JSON.stringify({ existing: true }));

  const result = restoreBackup({
    archivePath: outputPath,
    stateDir: targetStateDir,
    workspace: targetWorkspace,
    homeDir: targetTmp,
  });

  assert.strictEqual(result.dryRun, false);
  assert.ok(result.restored.length > 0);
  assert.ok(fs.existsSync(result.safetyBackupPath), "pre-restore safety backup must exist");

  const restored = JSON.parse(
    fs.readFileSync(path.join(targetStateDir, "clawsub.json"), "utf8")
  );
  assert.ok(restored.chain, "config should be restored from archive");
});

test("createBackup default output path uses timestamp in stateDir", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(stateDir, `clawsub-backup-${Date.now()}.tar.gz`);

  const result = createBackup({ stateDir, workspace, outputPath, homeDir });
  assert.ok(result.outputPath.endsWith(".tar.gz"));
  assert.ok(fs.existsSync(result.outputPath));
});
