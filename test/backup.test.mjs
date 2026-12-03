import assert from "node:assert/strict";
import crypto from "node:crypto";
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
  assert.strictEqual(result.manifest.files.length, result.fileCount);
  assert.ok(result.manifest.createdAt);
  assert.strictEqual(result.manifest.version, 1);

  const contents = listBackupContents({ archivePath: outputPath });
  assert.ok(contents.some((c) => c.includes("manifest.json")));
  assert.ok(contents.some((c) => c.includes("config/clawsub-config.json")));
  assert.ok(contents.some((c) => c.includes("workspace/AGENTS.md")));
  assert.ok(contents.some((c) => c.includes("workspace/MEMORY.md")));
  assert.ok(contents.some((c) => c.includes("workspace/memory/note.md")));
});

test("createBackup sets restrictive permissions on archive", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");

  createBackup({ stateDir, workspace, outputPath, homeDir });

  const stat = fs.statSync(outputPath);
  assert.strictEqual(stat.mode & 0o777, 0o600, "archive should have mode 0600");
});

test("createBackup redacts secrets by default", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");

  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const extract = spawnSync("tar", ["-xOf", outputPath, "./config/clawsub-config.json"], {
    encoding: "utf8",
  });
  const cfg = JSON.parse(extract.stdout);
  assert.strictEqual(cfg.token, "[REDACTED]", "token should be redacted");
  assert.ok(!JSON.stringify(cfg).includes("secret-abc"), "raw secret value must not appear");
});

test("createBackup redacts clientSecret and Authorization fields", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], clientSecret: "cs-xyz", Authorization: "Bearer tok" }, null, 2)
  );

  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const extract = spawnSync("tar", ["-xOf", outputPath, "./config/clawsub-config.json"], {
    encoding: "utf8",
  });
  const cfg = JSON.parse(extract.stdout);
  assert.strictEqual(cfg.clientSecret, "[REDACTED]");
  assert.strictEqual(cfg.Authorization, "[REDACTED]");
});

test("createBackup sanitizes malformed JSON instead of leaking raw content", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    'not valid json but token: "super-secret" is here'
  );

  const outputPath = path.join(tmp, "backup-malformed.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const extract = spawnSync("tar", ["-xOf", outputPath, "./config/clawsub-config.json"], {
    encoding: "utf8",
  });
  assert.ok(!extract.stdout.includes("super-secret"), "malformed JSON must not leak raw content");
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

test("createBackup never includes ~/.claude ~/.codex ~/.gemini even via reachable symlinks", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  for (const credDir of [".claude", ".codex", ".gemini"]) {
    const credPath = path.join(homeDir, credDir);
    fs.mkdirSync(credPath, { recursive: true });
    fs.writeFileSync(path.join(credPath, "token"), "secret-cred");
    // Create a symlink from workspace pointing into the credential dir
    const linkPath = path.join(workspace, `link-to-${credDir}.md`);
    fs.symlinkSync(path.join(credPath, "token"), linkPath);
  }

  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: true });

  const contents = listBackupContents({ archivePath: outputPath });
  for (const credDir of [".claude", ".codex", ".gemini"]) {
    assert.ok(!contents.some((c) => c.includes(credDir)), `${credDir} must not appear in backup`);
    assert.ok(!contents.some((c) => c.includes(`link-to-${credDir}`)), `symlink into ${credDir} must not appear`);
  }
});

test("readBackupManifest sha256 matches actual archive member content", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const manifest = readBackupManifest({ archivePath: outputPath });
  assert.strictEqual(manifest.version, 1);
  assert.ok(Array.isArray(manifest.files));

  for (const { path: destPath, sha256: expectedSha } of manifest.files) {
    assert.ok(expectedSha, `sha256 must be present for ${destPath}`);
    const extract = spawnSync("tar", ["-xOf", outputPath, `./${destPath}`], { encoding: "buffer" });
    assert.strictEqual(extract.status, 0, `should be able to extract ${destPath}`);
    const actualSha = crypto.createHash("sha256").update(extract.stdout).digest("hex");
    assert.strictEqual(actualSha, expectedSha, `sha256 mismatch for ${destPath}`);
  }
});

test("planRestore classifies all three statuses: new, overwrite, unchanged", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });

  // "unchanged": write the exact archived content (redacted config)
  const extractCfg = spawnSync("tar", ["-xOf", outputPath, "./config/clawsub-config.json"], { encoding: "utf8" });
  fs.writeFileSync(path.join(targetStateDir, "clawsub.json"), extractCfg.stdout);

  // "overwrite": write different content for AGENTS.md
  fs.writeFileSync(path.join(targetWorkspace, "AGENTS.md"), "# Different Content\n");

  // "new": leave MEMORY.md, clawsub-state.json absent

  const plan = planRestore({ archivePath: outputPath, stateDir: targetStateDir, workspace: targetWorkspace, homeDir: targetTmp });

  const byStatus = {};
  for (const e of plan) {
    if (!byStatus[e.status]) byStatus[e.status] = e;
  }

  assert.ok(byStatus.unchanged, `must have an 'unchanged' entry`);
  assert.ok(byStatus.overwrite, `must have an 'overwrite' entry`);
  assert.ok(byStatus.new, `must have a 'new' entry`);

  assert.ok(byStatus.unchanged.absPath.includes("clawsub.json"), "unchanged entry should be clawsub.json");
  assert.ok(byStatus.overwrite.absPath.includes("AGENTS.md"), "overwrite entry should be AGENTS.md");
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
  assert.ok(!fs.existsSync(targetStateDir), "dry-run must not create state dir");
});

test("restoreBackup writes files and creates pre-restore safety backup preserving secrets", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });

  const preRestoreContent = JSON.stringify({ existing: true, token: "real-secret" }, null, 2);
  fs.writeFileSync(path.join(targetStateDir, "clawsub.json"), preRestoreContent);

  const result = restoreBackup({
    archivePath: outputPath,
    stateDir: targetStateDir,
    workspace: targetWorkspace,
    homeDir: targetTmp,
  });

  assert.strictEqual(result.dryRun, false);
  assert.ok(result.restored.length > 0, "should restore at least one file");
  assert.ok(fs.existsSync(result.safetyBackupPath), "pre-restore safety backup must exist");

  // Safety backup uses includeSecrets=true, so it must capture real pre-restore secrets
  const safetyExtract = spawnSync("tar", ["-xOf", result.safetyBackupPath, "./config/clawsub-config.json"], { encoding: "utf8" });
  const safetyConfig = JSON.parse(safetyExtract.stdout);
  assert.strictEqual(safetyConfig.existing, true, "safety backup must preserve pre-restore fields");
  assert.strictEqual(safetyConfig.token, "real-secret", "safety backup must preserve real secret value");

  // Restored file must have archive content; since backup was redacted and target had real token, merge preserves it
  const restored = JSON.parse(fs.readFileSync(path.join(targetStateDir, "clawsub.json"), "utf8"));
  assert.ok(restored.chain, "config should be restored from archive");
  assert.strictEqual(restored.token, "real-secret", "restore should preserve existing secret from target");
});

test("restoreBackup preserves existing secrets when restoring redacted backup", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });
  fs.writeFileSync(path.join(targetStateDir, "clawsub.json"), JSON.stringify({ chain: ["claude"], token: "current-secret" }, null, 2));

  restoreBackup({ archivePath: outputPath, stateDir: targetStateDir, workspace: targetWorkspace, homeDir: targetTmp });

  const restored = JSON.parse(fs.readFileSync(path.join(targetStateDir, "clawsub.json"), "utf8"));
  assert.strictEqual(restored.token, "current-secret", "existing secret must not be overwritten with [REDACTED]");
});

test("createBackup stores workspace and stateDir in manifest", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const manifest = readBackupManifest({ archivePath: outputPath });
  assert.strictEqual(manifest.workspace, workspace);
  assert.strictEqual(manifest.stateDir, stateDir);
});

test("CLI backup creates archive in stateDir when no --output is given", () => {
  const tmp = tmpDir();
  const { stateDir, workspace } = makeFixture(tmp);

  const result = spawnSync(
    process.execPath,
    [path.join(repoRoot, "bin", "clawsub.mjs"), "backup", "--workspace", workspace],
    { encoding: "utf8", env: { ...process.env, CLAWSUB_HOME: stateDir } }
  );

  assert.strictEqual(result.status, 0, `CLI backup failed:\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  const archives = fs.readdirSync(stateDir).filter((f) => f.startsWith("clawsub-backup-") && f.endsWith(".tar.gz"));
  assert.ok(archives.length > 0, "should create a backup archive in stateDir");
  assert.strictEqual(fs.statSync(path.join(stateDir, archives[0])).mode & 0o777, 0o600, "archive must have mode 0600");
});
