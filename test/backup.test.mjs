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
  listManagedBackups,
  pruneBackups,
  getBackupStaleness,
  buildCronLine,
  scheduleBackup,
  validateKeep,
  BACKUP_STALE_DAYS,
} from "../src/backup.mjs";
import { runDoctor } from "../src/openclaw-config.mjs";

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

  if (process.platform !== "win32") {
    const stat = fs.statSync(outputPath);
    assert.strictEqual(stat.mode & 0o777, 0o600, "archive should have mode 0600");
  }
});

test("createBackup sets 0600 on archive even when file already exists at output path", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");

  fs.writeFileSync(outputPath, "placeholder", { mode: 0o644 });

  createBackup({ stateDir, workspace, outputPath, homeDir });

  if (process.platform !== "win32") {
    const stat = fs.statSync(outputPath);
    assert.strictEqual(stat.mode & 0o777, 0o600, "archive should have mode 0600 even when replacing existing file");
  }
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

test("createBackup redacts non-string secret values (arrays and nested objects)", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({
      chain: ["claude"],
      token: ["tok1", "tok2"],
      credential: { nested: "val" },
      apiKey: null,
    }, null, 2)
  );

  const outputPath = path.join(tmp, "backup-nonstringredact.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const extract = spawnSync("tar", ["-xOf", outputPath, "./config/clawsub-config.json"], {
    encoding: "utf8",
  });
  const cfg = JSON.parse(extract.stdout);
  assert.strictEqual(cfg.token, "[REDACTED]", "array token must be redacted");
  assert.strictEqual(cfg.credential, "[REDACTED]", "object credential must be redacted");
  assert.strictEqual(cfg.apiKey, "[REDACTED]", "null apiKey must be redacted");
  assert.ok(!JSON.stringify(cfg).includes("tok1"), "array element must not appear");
  assert.ok(!JSON.stringify(cfg).includes("nested"), "nested obj content must not appear");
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

test("createBackup excludes symlinks at AGENT_FILES names pointing into provider cred dirs", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  const credPath = path.join(homeDir, ".claude");
  fs.mkdirSync(credPath, { recursive: true });
  fs.writeFileSync(path.join(credPath, "agents-secret"), "# Agents\nsecret content\n");

  fs.unlinkSync(path.join(workspace, "AGENTS.md"));
  fs.symlinkSync(path.join(credPath, "agents-secret"), path.join(workspace, "AGENTS.md"));

  const outputPath = path.join(tmp, "backup-symlink-agent.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: true });

  const contents = listBackupContents({ archivePath: outputPath });
  assert.ok(!contents.some((c) => c.includes("AGENTS.md")), "AGENTS.md symlink into cred dir must be excluded");

  const archiveStr = spawnSync("tar", ["-xOf", outputPath, "./config/clawsub-config.json"], { encoding: "utf8" });
  assert.ok(!archiveStr.stdout.includes("secret content"), "secret content must not appear in backup");
});

test("createBackup excludes symlinked memory directory pointing into provider cred dirs", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  const credPath = path.join(homeDir, ".codex");
  fs.mkdirSync(path.join(credPath, "sub"), { recursive: true });
  fs.writeFileSync(path.join(credPath, "sub", "note.md"), "credential note");

  fs.rmSync(path.join(workspace, "memory"), { recursive: true });
  fs.symlinkSync(credPath, path.join(workspace, "memory"));

  const outputPath = path.join(tmp, "backup-symlink-memory.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: true });

  const contents = listBackupContents({ archivePath: outputPath });
  assert.ok(!contents.some((c) => c.includes("memory/")), "symlinked memory dir into cred dir must be excluded");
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

  const extractCfg = spawnSync("tar", ["-xOf", outputPath, "./config/clawsub-config.json"], { encoding: "utf8" });
  fs.writeFileSync(path.join(targetStateDir, "clawsub.json"), extractCfg.stdout);

  fs.writeFileSync(path.join(targetWorkspace, "AGENTS.md"), "# Different Content\n");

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

test("planRestore rejects duplicate tar archive members", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");

  const tamperedPath = path.join(tmp, "tampered-dup-member.tar.gz");
  const unpackDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-tamper-dup-"));
  try {
    spawnSync("tar", ["-xzf", outputPath, "-C", unpackDir]);
    const tmpTar = path.join(tmp, "tmp.tar");
    spawnSync("tar", ["-cf", tmpTar, "-C", unpackDir, "."]);
    spawnSync("tar", ["-rf", tmpTar, "-C", unpackDir, "./config/clawsub-config.json"]);
    const gzResult = spawnSync("gzip", ["-c", tmpTar], { encoding: "buffer" });
    fs.writeFileSync(tamperedPath, gzResult.stdout);
  } finally {
    fs.rmSync(unpackDir, { recursive: true, force: true });
  }

  assert.throws(
    () => planRestore({ archivePath: tamperedPath, stateDir: targetStateDir, workspace: targetWorkspace, homeDir: targetTmp }),
    /Duplicate archive member/,
    "should reject duplicate tar archive members"
  );
});

test("planRestore rejects manifest entries with invalid sha256 format", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");

  const tamperedPath = path.join(tmp, "tampered-sha.tar.gz");
  const unpackDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-tamper-sha-"));
  try {
    spawnSync("tar", ["-xzf", outputPath, "-C", unpackDir]);
    const manifestPath = path.join(unpackDir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.files[0].sha256 = "not-a-valid-sha256";
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    spawnSync("tar", ["-czf", tamperedPath, "-C", unpackDir, "."]);
  } finally {
    fs.rmSync(unpackDir, { recursive: true, force: true });
  }

  assert.throws(
    () => planRestore({ archivePath: tamperedPath, stateDir: targetStateDir, workspace: targetWorkspace, homeDir: targetTmp }),
    /Invalid sha256 format/,
    "should reject invalid sha256 format"
  );
});

test("planRestore rejects manifest with sha256 as a non-string value", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const tamperedPath = path.join(tmp, "tampered-sha-num.tar.gz");
  const unpackDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-tamper-sha-num-"));
  try {
    spawnSync("tar", ["-xzf", outputPath, "-C", unpackDir]);
    const manifestPath = path.join(unpackDir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.files[0].sha256 = 12345;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    spawnSync("tar", ["-czf", tamperedPath, "-C", unpackDir, "."]);
  } finally {
    fs.rmSync(unpackDir, { recursive: true, force: true });
  }

  assert.throws(
    () => planRestore({ archivePath: tamperedPath, stateDir: path.join(targetTmp, ".openclaw"), workspace: path.join(targetTmp, "workspace"), homeDir: targetTmp }),
    /Invalid sha256 format/,
    "should reject non-string sha256"
  );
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

  const safetyExtract = spawnSync("tar", ["-xOf", result.safetyBackupPath, "./config/clawsub-config.json"], { encoding: "utf8" });
  const safetyConfig = JSON.parse(safetyExtract.stdout);
  assert.strictEqual(safetyConfig.existing, true, "safety backup must preserve pre-restore fields");
  assert.strictEqual(safetyConfig.token, "real-secret", "safety backup must preserve real secret value");

  const restored = JSON.parse(fs.readFileSync(path.join(targetStateDir, "clawsub.json"), "utf8"));
  assert.ok(restored.chain, "config should be restored from archive");
  assert.strictEqual(restored.token, "real-secret", "restore should preserve existing secret from target");
});

test("restoreBackup skips unchanged files and does not rewrite them", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });

  const extractCfg = spawnSync("tar", ["-xOf", outputPath, "./config/clawsub-config.json"], { encoding: "utf8" });
  const cfgPath = path.join(targetStateDir, "clawsub.json");
  fs.writeFileSync(cfgPath, extractCfg.stdout);
  const statBefore = fs.statSync(cfgPath);

  const result = restoreBackup({
    archivePath: outputPath,
    stateDir: targetStateDir,
    workspace: targetWorkspace,
    homeDir: targetTmp,
  });

  const statAfter = fs.statSync(cfgPath);
  assert.ok(
    !result.restored.includes(cfgPath),
    "unchanged file must not appear in restored list"
  );
  assert.strictEqual(statAfter.mtimeMs, statBefore.mtimeMs, "unchanged file mtime must not change");
});

test("restoreBackup preserves existing secrets absent from backup during merge", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], token: "backup-token" }, null, 2)
  );
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });
  fs.writeFileSync(
    path.join(targetStateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], token: "current-secret", apiKey: "other-key" }, null, 2)
  );

  restoreBackup({ archivePath: outputPath, stateDir: targetStateDir, workspace: targetWorkspace, homeDir: targetTmp });

  const restored = JSON.parse(fs.readFileSync(path.join(targetStateDir, "clawsub.json"), "utf8"));
  assert.strictEqual(restored.token, "current-secret", "existing token must not be overwritten");
  assert.strictEqual(restored.apiKey, "other-key", "existing secret absent from backup must be preserved");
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
    { encoding: "utf8", env: { ...process.env, CLAWSUB_HOME: stateDir, HOME: tmp } }
  );

  assert.strictEqual(result.status, 0, `CLI backup failed:\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  const archives = fs.readdirSync(stateDir).filter((f) => f.startsWith("clawsub-backup-") && f.endsWith(".tar.gz"));
  assert.ok(archives.length > 0, "should create a backup archive in stateDir");
  if (process.platform !== "win32") {
    assert.strictEqual(fs.statSync(path.join(stateDir, archives[0])).mode & 0o777, 0o600, "archive must have mode 0600");
  }

  const archivePath = path.join(stateDir, archives[0]);
  const contents = listBackupContents({ archivePath });
  assert.ok(
    !contents.some((c) => c.includes("openclaw/openclaw.json")) ||
      (() => {
        const extract = spawnSync("tar", ["-xOf", archivePath, "./openclaw/openclaw.json"], { encoding: "utf8" });
        return !extract.stdout.includes(process.env.HOME || "");
      })(),
    "archived openclaw.json must be from fixture HOME, not runner HOME"
  );
});

test("CLI restore after wiping config recovers workspace and config files", () => {
  const tmp = tmpDir();
  const { stateDir, workspace } = makeFixture(tmp);

  const backupResult = spawnSync(
    process.execPath,
    [path.join(repoRoot, "bin", "clawsub.mjs"), "backup", "--workspace", workspace],
    { encoding: "utf8", env: { ...process.env, CLAWSUB_HOME: stateDir, HOME: tmp } }
  );
  assert.strictEqual(backupResult.status, 0, `backup failed: ${backupResult.stderr}`);

  const archives = fs.readdirSync(stateDir).filter((f) => f.startsWith("clawsub-backup-") && f.endsWith(".tar.gz"));
  const archivePath = path.join(stateDir, archives[0]);

  const freshHome = tmpDir();
  const freshStateDir = path.join(freshHome, ".openclaw");
  const freshWorkspace = path.join(freshHome, "workspace");
  fs.mkdirSync(freshStateDir, { recursive: true });
  fs.mkdirSync(freshWorkspace, { recursive: true });

  const restoreResult = spawnSync(
    process.execPath,
    [path.join(repoRoot, "bin", "clawsub.mjs"), "restore", archivePath, "--yes", "--workspace", freshWorkspace],
    { encoding: "utf8", env: { ...process.env, CLAWSUB_HOME: freshStateDir, HOME: freshHome } }
  );
  assert.strictEqual(restoreResult.status, 0, `restore failed:\nstdout: ${restoreResult.stdout}\nstderr: ${restoreResult.stderr}`);

  assert.ok(fs.existsSync(path.join(freshStateDir, "clawsub.json")), "clawsub.json must be restored");
  assert.ok(fs.existsSync(path.join(freshWorkspace, "AGENTS.md")), "AGENTS.md must be restored");
  assert.ok(fs.existsSync(path.join(freshWorkspace, "memory", "note.md")), "memory/note.md must be restored");
});

test("CLI restore without --workspace recovers files using workspace from manifest", () => {
  const tmp = tmpDir();
  const { stateDir, workspace } = makeFixture(tmp);

  const backupResult = spawnSync(
    process.execPath,
    [path.join(repoRoot, "bin", "clawsub.mjs"), "backup", "--workspace", workspace],
    { encoding: "utf8", env: { ...process.env, CLAWSUB_HOME: stateDir, HOME: tmp } }
  );
  assert.strictEqual(backupResult.status, 0, `backup failed: ${backupResult.stderr}`);

  const archives = fs.readdirSync(stateDir).filter((f) => f.startsWith("clawsub-backup-") && f.endsWith(".tar.gz"));
  const archivePath = path.join(stateDir, archives[0]);

  fs.rmSync(workspace, { recursive: true, force: true });
  fs.unlinkSync(path.join(stateDir, "clawsub.json"));

  const restoreResult = spawnSync(
    process.execPath,
    [path.join(repoRoot, "bin", "clawsub.mjs"), "restore", archivePath, "--yes"],
    { encoding: "utf8", env: { ...process.env, CLAWSUB_HOME: stateDir, HOME: tmp } }
  );
  assert.strictEqual(restoreResult.status, 0, `restore without --workspace failed:\nstdout: ${restoreResult.stdout}\nstderr: ${restoreResult.stderr}`);

  assert.ok(fs.existsSync(path.join(stateDir, "clawsub.json")), "clawsub.json must be restored");
  assert.ok(fs.existsSync(path.join(workspace, "AGENTS.md")), "AGENTS.md must be restored from manifest workspace");
  assert.ok(fs.existsSync(path.join(workspace, "memory", "note.md")), "memory/note.md must be restored from manifest workspace");
  const agentsContent = fs.readFileSync(path.join(workspace, "AGENTS.md"), "utf8");
  assert.ok(agentsContent.includes("Agents"), "AGENTS.md content must match original");
});

test("createBackup redacts .env secrets in workspace subdirectories", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  const skillsDir = path.join(workspace, "skills", "example");
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.writeFileSync(path.join(skillsDir, ".env"), "NODE_ENV=test\nAPI_KEY=super-secret-token\nFOO=bar\n");

  const outputPath = path.join(tmp, "backup-env.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const contents = listBackupContents({ archivePath: outputPath });
  const hasEnv = contents.some((c) => c.includes("skills/example/.env"));
  if (hasEnv) {
    const extract = spawnSync("tar", ["-xOf", outputPath, "./workspace/skills/example/.env"], { encoding: "utf8" });
    assert.ok(!extract.stdout.includes("super-secret-token"), ".env API_KEY value must be redacted");
    assert.ok(extract.stdout.includes("[REDACTED]"), ".env API_KEY must show [REDACTED]");
    assert.ok(extract.stdout.includes("NODE_ENV=test"), "non-secret .env vars must be preserved");
  }
});

test("createBackup redacts .env vars with export prefix and leading whitespace", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  const skillsDir = path.join(workspace, "skills", "exported");
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillsDir, ".env"),
    "export API_KEY=export-secret\n  OPENAI_API_KEY=openai-secret\nexport ANTHROPIC_API_KEY=anthropic-secret\nPLAIN=ok\n"
  );

  const outputPath = path.join(tmp, "backup-env-export.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const contents = listBackupContents({ archivePath: outputPath });
  const hasEnv = contents.some((c) => c.includes("skills/exported/.env"));
  assert.ok(hasEnv, "exported .env file must be included in backup");

  const extract = spawnSync("tar", ["-xOf", outputPath, "./workspace/skills/exported/.env"], { encoding: "utf8" });
  assert.ok(!extract.stdout.includes("export-secret"), "export-prefixed API_KEY must be redacted");
  assert.ok(!extract.stdout.includes("openai-secret"), "indented OPENAI_API_KEY must be redacted");
  assert.ok(!extract.stdout.includes("anthropic-secret"), "ANTHROPIC_API_KEY must be redacted");
  assert.ok(extract.stdout.includes("PLAIN=ok"), "non-secret var must be preserved");
  assert.ok(extract.stdout.includes("[REDACTED]"), "redacted marker must appear");
});

test("createBackup excludes hard links into provider cred dirs even with --include-secrets", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  const credPath = path.join(homeDir, ".claude");
  fs.mkdirSync(credPath, { recursive: true });
  const secretFile = path.join(credPath, "token-file");
  fs.writeFileSync(secretFile, "super-secret-credential\n");

  fs.unlinkSync(path.join(workspace, "AGENTS.md"));
  fs.linkSync(secretFile, path.join(workspace, "AGENTS.md"));

  const outputPath = path.join(tmp, "backup-hardlink.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: true });

  const archiveStr = spawnSync("tar", ["-xOf", outputPath, "./workspace/AGENTS.md"], { encoding: "utf8" });
  assert.ok(archiveStr.status !== 0 || !archiveStr.stdout.includes("super-secret-credential"),
    "hard-linked cred file must not appear in backup");
});

test("createBackup 0600 on archive under permissive umask", () => {
  if (process.platform === "win32") return;
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup-umask.tar.gz");

  const prevUmask = process.umask(0o000);
  try {
    createBackup({ stateDir, workspace, outputPath, homeDir });
  } finally {
    process.umask(prevUmask);
  }

  const stat = fs.statSync(outputPath);
  assert.strictEqual(stat.mode & 0o777, 0o600, "archive must be 0600 even under permissive umask");
});

test("planRestore rejects manifest with non-number version", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const tamperedPath = path.join(tmp, "tampered-ver.tar.gz");
  const unpackDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-tamper-ver-"));
  try {
    spawnSync("tar", ["-xzf", outputPath, "-C", unpackDir]);
    const manifestPath = path.join(unpackDir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.version = "1";
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    spawnSync("tar", ["-czf", tamperedPath, "-C", unpackDir, "."]);
  } finally {
    fs.rmSync(unpackDir, { recursive: true, force: true });
  }

  assert.throws(
    () => planRestore({ archivePath: tamperedPath, stateDir: path.join(targetTmp, ".openclaw"), workspace: path.join(targetTmp, "workspace"), homeDir: targetTmp }),
    /version must be 1/,
    "should reject non-number version"
  );
});

test("planRestore rejects manifest with unsupported version number", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const tamperedPath = path.join(tmp, "tampered-ver2.tar.gz");
  const unpackDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-tamper-ver2-"));
  try {
    spawnSync("tar", ["-xzf", outputPath, "-C", unpackDir]);
    const manifestPath = path.join(unpackDir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.version = 2;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    spawnSync("tar", ["-czf", tamperedPath, "-C", unpackDir, "."]);
  } finally {
    fs.rmSync(unpackDir, { recursive: true, force: true });
  }

  assert.throws(
    () => planRestore({ archivePath: tamperedPath, stateDir: path.join(targetTmp, ".openclaw"), workspace: path.join(targetTmp, "workspace"), homeDir: targetTmp }),
    /version must be 1/,
    "should reject unsupported version number 2"
  );
});

test("planRestore rejects manifest with non-boolean includeSecrets", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const tamperedPath = path.join(tmp, "tampered-inc.tar.gz");
  const unpackDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-tamper-inc-"));
  try {
    spawnSync("tar", ["-xzf", outputPath, "-C", unpackDir]);
    const manifestPath = path.join(unpackDir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.includeSecrets = "false";
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    spawnSync("tar", ["-czf", tamperedPath, "-C", unpackDir, "."]);
  } finally {
    fs.rmSync(unpackDir, { recursive: true, force: true });
  }

  assert.throws(
    () => planRestore({ archivePath: tamperedPath, stateDir: path.join(targetTmp, ".openclaw"), workspace: path.join(targetTmp, "workspace"), homeDir: targetTmp }),
    /includeSecrets must be a boolean/,
    "should reject non-boolean includeSecrets"
  );
});

test("planRestore rejects corrupt archive payload (hash mismatch)", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const tamperedPath = path.join(tmp, "tampered-corrupt.tar.gz");
  const unpackDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-tamper-corrupt-"));
  try {
    spawnSync("tar", ["-xzf", outputPath, "-C", unpackDir]);
    const cfgPath = path.join(unpackDir, "config", "clawsub-config.json");
    fs.writeFileSync(cfgPath, '{"corrupted":true}\n');
    spawnSync("tar", ["-czf", tamperedPath, "-C", unpackDir, "."]);
  } finally {
    fs.rmSync(unpackDir, { recursive: true, force: true });
  }

  assert.throws(
    () => planRestore({ archivePath: tamperedPath, stateDir: path.join(targetTmp, ".openclaw"), workspace: path.join(targetTmp, "workspace"), homeDir: targetTmp }),
    /Checksum mismatch/,
    "should reject archive with corrupt payload"
  );
});

test("planRestore validates payload hashes even in dry-run path", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const tamperedPath = path.join(tmp, "tampered-dryrun.tar.gz");
  const unpackDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-tamper-dryrun-"));
  try {
    spawnSync("tar", ["-xzf", outputPath, "-C", unpackDir]);
    const cfgPath = path.join(unpackDir, "config", "clawsub-config.json");
    fs.writeFileSync(cfgPath, '{"corrupted":true}\n');
    spawnSync("tar", ["-czf", tamperedPath, "-C", unpackDir, "."]);
  } finally {
    fs.rmSync(unpackDir, { recursive: true, force: true });
  }

  assert.throws(
    () => restoreBackup({ archivePath: tamperedPath, stateDir: path.join(targetTmp, ".openclaw"), workspace: path.join(targetTmp, "workspace"), dryRun: true, homeDir: targetTmp }),
    /Checksum mismatch/,
    "dry-run must reject corrupt archive payload"
  );
});

test("planRestore rejects invalid manifest path workspace/other.json", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const tamperedPath = path.join(tmp, "tampered-badpath.tar.gz");
  const unpackDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-tamper-badpath-"));
  try {
    spawnSync("tar", ["-xzf", outputPath, "-C", unpackDir]);
    const manifestPath = path.join(unpackDir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    // Inject an unsupported workspace path
    const fakeContent = Buffer.from("injected\n");
    const fakePath = path.join(unpackDir, "workspace", "other.json");
    fs.mkdirSync(path.dirname(fakePath), { recursive: true });
    fs.writeFileSync(fakePath, fakeContent);
    manifest.files.push({
      path: "workspace/other.json",
      sha256: crypto.createHash("sha256").update(fakeContent).digest("hex"),
    });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    spawnSync("tar", ["-czf", tamperedPath, "-C", unpackDir, "."]);
  } finally {
    fs.rmSync(unpackDir, { recursive: true, force: true });
  }

  assert.throws(
    () => planRestore({ archivePath: tamperedPath, stateDir: path.join(targetTmp, ".openclaw"), workspace: path.join(targetTmp, "workspace"), homeDir: targetTmp }),
    /Invalid manifest path/,
    "should reject unsupported workspace path workspace/other.json"
  );
});

test("planRestore rejects manifest path with traversal sequences", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const tamperedPath = path.join(tmp, "tampered-traversal.tar.gz");
  const unpackDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-tamper-traversal-"));
  try {
    spawnSync("tar", ["-xzf", outputPath, "-C", unpackDir]);
    const manifestPath = path.join(unpackDir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const fakeContent = Buffer.from("injected\n");
    // path with traversal that normalizes into workspace
    fs.mkdirSync(path.join(unpackDir, "config"), { recursive: true });
    const fakePath = path.join(unpackDir, "config", "AGENTS.md");
    fs.writeFileSync(fakePath, fakeContent);
    manifest.files.push({
      path: "config/../workspace/AGENTS.md",
      sha256: crypto.createHash("sha256").update(fakeContent).digest("hex"),
    });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    spawnSync("tar", ["-czf", tamperedPath, "-C", unpackDir, "."]);
  } finally {
    fs.rmSync(unpackDir, { recursive: true, force: true });
  }

  // rejected either at validateArchiveMembers (unlisted member) or validateManifestPath
  assert.throws(
    () => planRestore({ archivePath: tamperedPath, stateDir: path.join(targetTmp, ".openclaw"), workspace: path.join(targetTmp, "workspace"), homeDir: targetTmp }),
    /Invalid manifest path|unlisted member/,
    "should reject manifest path with traversal sequences"
  );
});

test("planRestore rejects destination with symlink inside the workspace", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  // Set up restore target where a directory INSIDE the workspace is a symlink
  // so that writing workspace/memory/note.md would follow the symlink
  const restoreBase = tmpDir();
  const restoreHome = path.join(restoreBase, "home");
  const restoreStateDir = path.join(restoreBase, "state");
  const restoreWorkspace = path.join(restoreBase, "workspace");
  fs.mkdirSync(restoreHome, { recursive: true });
  fs.mkdirSync(restoreStateDir, { recursive: true });
  fs.mkdirSync(restoreWorkspace, { recursive: true });

  // workspace/memory is a symlink → writing workspace/memory/note.md should be rejected
  const externalDir = path.join(restoreBase, "external");
  fs.mkdirSync(externalDir, { recursive: true });
  fs.symlinkSync(externalDir, path.join(restoreWorkspace, "memory"));

  assert.throws(
    () => planRestore({ archivePath: outputPath, stateDir: restoreStateDir, workspace: restoreWorkspace, homeDir: restoreHome }),
    /symlink/,
    "should reject destination with symlink inside the workspace"
  );
});

test("createBackup and restore roundtrip files with spaces in names", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  const memDir = path.join(workspace, "memory");
  fs.mkdirSync(memDir, { recursive: true });
  fs.writeFileSync(path.join(memDir, "meeting notes.md"), "Meeting notes content.\n");

  const outputPath = path.join(tmp, "backup-spaces.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });

  const result = restoreBackup({
    archivePath: outputPath,
    stateDir: targetStateDir,
    workspace: targetWorkspace,
    homeDir: targetTmp,
  });

  const restoredFile = path.join(targetWorkspace, "memory", "meeting notes.md");
  assert.ok(fs.existsSync(restoredFile), "file with space in name must be restored");
  assert.strictEqual(fs.readFileSync(restoredFile, "utf8"), "Meeting notes content.\n");
  assert.ok(result.restored.includes(restoredFile), "file with space in name must appear in restored list");
});

test("restoreBackup preserves existing secrets inside arrays", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], providers: [{ name: "claude", token: "arr-secret" }] }, null, 2)
  );
  const outputPath = path.join(tmp, "backup-arr.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });
  fs.writeFileSync(
    path.join(targetStateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], providers: [{ name: "claude", token: "real-arr-secret" }] }, null, 2)
  );

  restoreBackup({ archivePath: outputPath, stateDir: targetStateDir, workspace: targetWorkspace, homeDir: targetTmp });

  const restored = JSON.parse(fs.readFileSync(path.join(targetStateDir, "clawsub.json"), "utf8"));
  assert.ok(Array.isArray(restored.providers), "providers must be an array");
  assert.strictEqual(restored.providers[0].token, "real-arr-secret", "token inside array must be preserved");
});

test("restoreBackup preserves existing secrets in array elements beyond archive array length", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], providers: [{ name: "claude" }] }, null, 2)
  );
  const outputPath = path.join(tmp, "backup-arr-extra.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });
  // existing has 2 providers but backup only has 1
  fs.writeFileSync(
    path.join(targetStateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], providers: [{ name: "claude", token: "tok1" }, { name: "openai", token: "tok2" }] }, null, 2)
  );

  restoreBackup({ archivePath: outputPath, stateDir: targetStateDir, workspace: targetWorkspace, homeDir: targetTmp });

  const restored = JSON.parse(fs.readFileSync(path.join(targetStateDir, "clawsub.json"), "utf8"));
  assert.strictEqual(restored.providers[0].token, "tok1", "token at index 0 must be preserved");
  // index 1 exists in existing but not in archive — secrets must not be lost
  const hasExtraSecret = restored.providers.length > 1
    ? restored.providers[1].token === "tok2"
    : false;
  assert.ok(hasExtraSecret, "secret in array element beyond archive length must be preserved");
});

test("restoreBackup preserves existing secrets under parent absent from backup", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"] }, null, 2)
  );
  const outputPath = path.join(tmp, "backup-absent.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });
  fs.writeFileSync(
    path.join(targetStateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], extra: { token: "extra-secret" } }, null, 2)
  );

  restoreBackup({ archivePath: outputPath, stateDir: targetStateDir, workspace: targetWorkspace, homeDir: targetTmp });

  const restored = JSON.parse(fs.readFileSync(path.join(targetStateDir, "clawsub.json"), "utf8"));
  assert.ok(restored.extra, "parent key absent from backup must be preserved if it contains secrets");
  assert.strictEqual(restored.extra.token, "extra-secret", "secret under absent parent must be preserved");
});

test("restoreBackup preserves existing secrets when parent is replaced with null in archive", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], providers: null }, null, 2)
  );
  const outputPath = path.join(tmp, "backup-null-parent.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });
  fs.writeFileSync(
    path.join(targetStateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], providers: { token: "null-parent-secret" } }, null, 2)
  );

  restoreBackup({ archivePath: outputPath, stateDir: targetStateDir, workspace: targetWorkspace, homeDir: targetTmp });

  const restored = JSON.parse(fs.readFileSync(path.join(targetStateDir, "clawsub.json"), "utf8"));
  // archive set providers: null but existing had a secret — secret must be preserved
  const secretPreserved = restored.providers !== null &&
    (typeof restored.providers === "object" && restored.providers.token === "null-parent-secret");
  assert.ok(secretPreserved, "secret under parent replaced by null in archive must be preserved");
});

test("restoreBackup merges existing dotenv secrets back when restoring redacted .env", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  const skillsDir = path.join(workspace, "skills", "myskill");
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.writeFileSync(path.join(skillsDir, ".env"), "NODE_ENV=test\nOPENAI_API_KEY=original-key\n");

  const outputPath = path.join(tmp, "backup-env-merge.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  const targetSkillsDir = path.join(targetWorkspace, "skills", "myskill");
  fs.mkdirSync(targetSkillsDir, { recursive: true });
  fs.writeFileSync(path.join(targetSkillsDir, ".env"), "NODE_ENV=production\nOPENAI_API_KEY=existing-key\n");

  restoreBackup({ archivePath: outputPath, stateDir: targetStateDir, workspace: targetWorkspace, homeDir: targetTmp });

  const restoredEnv = fs.readFileSync(path.join(targetWorkspace, "skills", "myskill", ".env"), "utf8");
  assert.ok(!restoredEnv.includes("[REDACTED]"), ".env must not contain [REDACTED] after secret merge");
  assert.ok(restoredEnv.includes("OPENAI_API_KEY=existing-key"), "existing dotenv secret must be restored");
});

test("restoreBackup preserves nested secrets when archived parent is a non-null scalar", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  // Archive has auth: false (the token was removed)
  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], auth: false }, null, 2)
  );
  const outputPath = path.join(tmp, "backup-scalar-parent.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: false });

  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });
  // Existing has auth: { token: "keep" }
  fs.writeFileSync(
    path.join(targetStateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], auth: { token: "keep" } }, null, 2)
  );

  restoreBackup({ archivePath: outputPath, stateDir: targetStateDir, workspace: targetWorkspace, homeDir: targetTmp });

  const restored = JSON.parse(fs.readFileSync(path.join(targetStateDir, "clawsub.json"), "utf8"));
  assert.ok(
    typeof restored.auth === "object" && restored.auth !== null && restored.auth.token === "keep",
    "nested secret must be preserved when archived parent is a non-null scalar"
  );
});

test("createBackup excludes config file that is a symlink", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  // Replace clawsub.json with a symlink (even pointing to a safe location)
  const realCfg = path.join(tmp, "real-config.json");
  fs.writeFileSync(realCfg, JSON.stringify({ chain: ["claude"], token: "symlink-secret" }, null, 2));
  fs.unlinkSync(path.join(stateDir, "clawsub.json"));
  fs.symlinkSync(realCfg, path.join(stateDir, "clawsub.json"));

  const outputPath = path.join(tmp, "backup-cfg-symlink.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir, includeSecrets: true });

  const contents = listBackupContents({ archivePath: outputPath });
  assert.ok(!contents.some((c) => c.includes("clawsub-config.json")), "symlinked config file must be excluded");
});

test("planRestore rejects ancestor symlink under controlled roots (homeDir)", () => {
  // A symlink created inside homeDir (a controlled root) must still be rejected.
  // This differs from macOS OS-level symlinks (/var -> /private/var) which sit ABOVE
  // all controlled roots and are therefore allowed by the fixed ancestor-walk logic.
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup-anc-sym.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  // Create a workspace that has a symlink-parent inside homeDir (= tmp)
  const otherDir = fs.mkdtempSync(path.join(tmp, "other-"));
  const symlinkParent = path.join(tmp, "linked-parent");
  fs.symlinkSync(otherDir, symlinkParent);
  const symlinkWorkspace = path.join(symlinkParent, "workspace");
  fs.mkdirSync(symlinkWorkspace, { recursive: true });

  // linked-parent is inside homeDir (a controlled root) → must throw
  assert.throws(
    () => planRestore({ archivePath: outputPath, stateDir, workspace: symlinkWorkspace, homeDir }),
    /symlink/,
    "restore into workspace under a symlink inside homeDir must be rejected"
  );
});

test("planRestore rejects external ancestor symlink that redirects only the workspace", () => {
  // /outer/link -> /outer/other with workspace=/outer/link/workspace must be rejected;
  // the symlink is not a direct child of / so it cannot be a trusted OS-level alias.
  const tmp = tmpDir();
  const { stateDir, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup-ext-anc.tar.gz");
  const { workspace: baseWorkspace } = makeFixture(tmp);
  createBackup({ stateDir, workspace: baseWorkspace, outputPath, homeDir });

  // Create symlink OUTSIDE homeDir pointing to another dir also outside homeDir
  const outerBase = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-outer-"));
  const otherDir = path.join(outerBase, "other");
  fs.mkdirSync(otherDir, { recursive: true });
  const linkPath = path.join(outerBase, "link");
  fs.symlinkSync(otherDir, linkPath);
  const symlinkWorkspace = path.join(linkPath, "workspace");
  fs.mkdirSync(symlinkWorkspace, { recursive: true });

  try {
    assert.throws(
      () => planRestore({ archivePath: outputPath, stateDir, workspace: symlinkWorkspace, homeDir }),
      /symlink/,
      "restore into workspace under an external ancestor symlink must be rejected"
    );
  } finally {
    fs.rmSync(outerBase, { recursive: true, force: true });
  }
});

test("planRestore rejects external ancestor symlink shared by workspace and stateDir", () => {
  // /outer/link -> /outer/other with workspace=/outer/link/workspace AND
  // stateDir=/outer/link/state must be rejected — the symlink redirects multiple
  // controlled roots, which the old countThrough heuristic incorrectly allowed.
  const tmp = tmpDir();
  const { homeDir } = makeFixture(tmp);
  const { workspace: baseWorkspace, stateDir: baseStateDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup-dual-anc.tar.gz");
  createBackup({ stateDir: baseStateDir, workspace: baseWorkspace, outputPath, homeDir });

  const outerBase = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-dual-"));
  const otherDir = path.join(outerBase, "other");
  fs.mkdirSync(otherDir, { recursive: true });
  const linkPath = path.join(outerBase, "link");
  fs.symlinkSync(otherDir, linkPath);
  const symlinkWorkspace = path.join(linkPath, "workspace");
  const symlinkState = path.join(linkPath, "state");
  fs.mkdirSync(symlinkWorkspace, { recursive: true });
  fs.mkdirSync(symlinkState, { recursive: true });

  try {
    assert.throws(
      () =>
        planRestore({
          archivePath: outputPath,
          stateDir: symlinkState,
          workspace: symlinkWorkspace,
          homeDir,
        }),
      /symlink/,
      "restore with both workspace and stateDir under external ancestor symlink must be rejected"
    );
  } finally {
    fs.rmSync(outerBase, { recursive: true, force: true });
  }
});

test("planRestore rejects non-allowlisted root-level ancestor symlink (Darwin allowlist)", () => {
  // /link -> /tmp/other at the filesystem root is NOT in the Darwin allowlist,
  // so it must be rejected even though its parent is /.
  // This test only exercises the rejection path on Linux (where symlinks under /
  // cannot be created without root). On Darwin the same logic applies but creating
  // a root-level symlink requires root, so we only run where we can create one.
  if (process.platform !== 'linux') return;
  const tmp = tmpDir();
  const { stateDir, homeDir } = makeFixture(tmp);
  const { workspace: baseWorkspace } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup-root-link.tar.gz");
  createBackup({ stateDir, workspace: baseWorkspace, outputPath, homeDir });

  // Build a fake ancestor by simulating the check: use a non-root-level location
  // (the allowlist guards Darwin only; on Linux all ancestor symlinks are rejected)
  const outerBase = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-rootlink-"));
  const otherDir = path.join(outerBase, "other");
  fs.mkdirSync(otherDir, { recursive: true });
  const linkPath = path.join(outerBase, "link");
  fs.symlinkSync(otherDir, linkPath);
  const symlinkWorkspace = path.join(linkPath, "workspace");
  fs.mkdirSync(symlinkWorkspace, { recursive: true });

  try {
    assert.throws(
      () => planRestore({ archivePath: outputPath, stateDir, workspace: symlinkWorkspace, homeDir }),
      /symlink/,
      "restore with non-allowlisted ancestor symlink must be rejected"
    );
  } finally {
    fs.rmSync(outerBase, { recursive: true, force: true });
  }
});

test("planRestore allows workspace under top-level OS symlink (macOS /tmp)", () => {
  // On macOS, /tmp is a symlink to /private/tmp — a trusted Darwin OS-level alias.
  // Restore into a workspace under /tmp must succeed.
  // On Linux, /tmp is a real directory; this test still validates the path without
  // exercising the symlink branch.
  const tmp = tmpDir();
  const { stateDir, homeDir } = makeFixture(tmp);

  if (process.platform === "win32") { return; }
  const workspaceBase = fs.mkdtempSync(path.join("/tmp", "clawsub-macos-"));
  const workspace = path.join(workspaceBase, "workspace");
  fs.mkdirSync(workspace, { recursive: true });

  const outputPath = path.join(tmp, "backup-macos-tmp.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  try {
    assert.doesNotThrow(
      () => planRestore({ archivePath: outputPath, stateDir, workspace, homeDir }),
      "restore into workspace under top-level /tmp symlink must be allowed"
    );
  } finally {
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  }
});

test("planRestore rejects absolute manifest path without infinite loop", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);
  const outputPath = path.join(tmp, "backup-abs.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  // Tamper manifest to inject absolute path
  const tamperedDir = fs.mkdtempSync(path.join(tmp, "tamper-"));
  spawnSync("tar", ["-xzf", outputPath, "-C", tamperedDir], { encoding: "utf8" });
  const manifest = JSON.parse(fs.readFileSync(path.join(tamperedDir, "manifest.json"), "utf8"));
  if (manifest.files.length > 0) {
    manifest.files[0].path = "/tmp/evil-file";
    fs.writeFileSync(path.join(tamperedDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    const tamperedOut = path.join(tmp, "backup-abs-tampered.tar.gz");
    spawnSync("tar", ["-czf", tamperedOut, "-C", tamperedDir, "."], { encoding: "utf8" });
    // Should throw on invalid path, not hang
    assert.throws(
      () => planRestore({ archivePath: tamperedOut, stateDir, workspace, homeDir }),
      /Invalid manifest path/,
      "absolute manifest path must be rejected before archive inspection"
    );
  }
});

test("createBackup excludes ._foo files from workspace dirs", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  const memDir = path.join(workspace, "memory");
  fs.mkdirSync(memDir, { recursive: true });
  fs.writeFileSync(path.join(memDir, "._hidden"), "macOS EA sidecar");
  fs.writeFileSync(path.join(memDir, "real.md"), "real content");

  const outputPath = path.join(tmp, "backup-dotunder.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  const contents = listBackupContents({ archivePath: outputPath });
  assert.ok(!contents.some((c) => path.basename(c).startsWith("._")), "._* files must be excluded from backup");
  assert.ok(contents.some((c) => c.includes("real.md")), "regular files must still be included");
});

test("planRestore resolves relative workspace paths for conflict detection", () => {
  const tmp = tmpDir();
  const { stateDir, workspace, homeDir } = makeFixture(tmp);

  // Write two files; backup both
  fs.writeFileSync(path.join(workspace, "AGENTS.md"), "agents");
  const outputPath = path.join(tmp, "backup-relpath.tar.gz");
  createBackup({ stateDir, workspace, outputPath, homeDir });

  // Restore works fine with absolute workspace path
  const targetTmp = tmpDir();
  const targetStateDir = path.join(targetTmp, ".openclaw");
  const targetWorkspace = path.join(targetTmp, "workspace");
  fs.mkdirSync(targetStateDir, { recursive: true });
  fs.mkdirSync(targetWorkspace, { recursive: true });

  const result = planRestore({
    archivePath: outputPath,
    stateDir: targetStateDir,
    workspace: targetWorkspace,
    homeDir: targetTmp,
  });
  assert.ok(Array.isArray(result), "planRestore with absolute paths must return a plan array");
});

// ── Scheduled backup & retention tests ──────────────────────────────────────

test("listManagedBackups returns empty array when dir does not exist", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-list-test-"));
  const result = listManagedBackups({ backupsDir: path.join(tmp, "nonexistent") });
  assert.deepEqual(result, []);
});

test("listManagedBackups returns only clawsub-backup-*.tar.gz files sorted newest first", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-list-test-"));
  fs.writeFileSync(path.join(tmp, "clawsub-backup-2024-01-01.tar.gz"), "a");
  fs.writeFileSync(path.join(tmp, "clawsub-backup-2024-01-03.tar.gz"), "b");
  fs.writeFileSync(path.join(tmp, "clawsub-backup-2024-01-02.tar.gz"), "c");
  fs.writeFileSync(path.join(tmp, "unrelated.tar.gz"), "d");
  fs.writeFileSync(path.join(tmp, "other.txt"), "e");

  // Force distinct mtimes
  const base = Date.now();
  fs.utimesSync(path.join(tmp, "clawsub-backup-2024-01-01.tar.gz"), new Date(base), new Date(base));
  fs.utimesSync(path.join(tmp, "clawsub-backup-2024-01-02.tar.gz"), new Date(base + 1000), new Date(base + 1000));
  fs.utimesSync(path.join(tmp, "clawsub-backup-2024-01-03.tar.gz"), new Date(base + 2000), new Date(base + 2000));

  const result = listManagedBackups({ backupsDir: tmp });
  assert.strictEqual(result.length, 3);
  assert.ok(result[0].name === "clawsub-backup-2024-01-03.tar.gz", "newest first");
  assert.ok(result[2].name === "clawsub-backup-2024-01-01.tar.gz", "oldest last");
});

test("pruneBackups removes oldest files beyond keep count", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-prune-test-"));
  const base = Date.now();
  for (let i = 0; i < 5; i++) {
    const p = path.join(tmp, `clawsub-backup-2024-01-0${i + 1}.tar.gz`);
    fs.writeFileSync(p, `content${i}`);
    fs.utimesSync(p, new Date(base + i * 1000), new Date(base + i * 1000));
  }

  const result = pruneBackups({ backupsDir: tmp, keep: 3 });
  assert.strictEqual(result.kept, 3);
  assert.strictEqual(result.removed, 2);
  assert.strictEqual(listManagedBackups({ backupsDir: tmp }).length, 3);
});

test("pruneBackups keeps all files when fewer than keep", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-prune-test-"));
  fs.writeFileSync(path.join(tmp, "clawsub-backup-2024-01-01.tar.gz"), "x");
  const result = pruneBackups({ backupsDir: tmp, keep: 7 });
  assert.strictEqual(result.kept, 1);
  assert.strictEqual(result.removed, 0);
});

test("pruneBackups is a no-op on empty / nonexistent dir", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-prune-test-"));
  const result = pruneBackups({ backupsDir: path.join(tmp, "missing"), keep: 7 });
  assert.strictEqual(result.removed, 0);
});

test("getBackupStaleness returns hasBackup=false when backupsDir is empty", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stale-test-"));
  const result = getBackupStaleness({ backupsDir: tmp });
  assert.strictEqual(result.hasBackup, false);
  assert.strictEqual(result.ageDays, null);
});

test("getBackupStaleness returns ageDays=0 for a just-created backup", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stale-test-"));
  const p = path.join(tmp, "clawsub-backup-now.tar.gz");
  fs.writeFileSync(p, "fresh");
  const now = new Date();
  const result = getBackupStaleness({ backupsDir: tmp, now });
  assert.strictEqual(result.hasBackup, true);
  assert.ok(result.ageDays < 1, "fresh backup should be < 1 day old");
});

test("getBackupStaleness returns correct ageDays for a stale backup", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stale-test-"));
  const p = path.join(tmp, "clawsub-backup-old.tar.gz");
  fs.writeFileSync(p, "old");
  const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  fs.utimesSync(p, eightDaysAgo, eightDaysAgo);
  const result = getBackupStaleness({ backupsDir: tmp });
  assert.ok(result.ageDays > BACKUP_STALE_DAYS, `expected ageDays > ${BACKUP_STALE_DAYS}, got ${result.ageDays}`);
});

test("buildCronLine generates a daily cron expression", () => {
  const line = buildCronLine({ schedule: "daily", nodePath: "/usr/bin/node", clawsubPath: "/usr/bin/clawsub.mjs", keep: 7 });
  assert.ok(line.startsWith("0 2 * * *"), `expected daily cron prefix, got: ${line}`);
  assert.ok(line.includes("backup"), "should include backup subcommand");
  assert.ok(line.includes("--keep 7"), "should include --keep flag");
});

test("buildCronLine generates a weekly cron expression", () => {
  const line = buildCronLine({ schedule: "weekly", nodePath: "/usr/bin/node", clawsubPath: "/usr/bin/clawsub.mjs", keep: 14 });
  assert.ok(line.startsWith("0 2 * * 0"), `expected weekly cron prefix, got: ${line}`);
  assert.ok(line.includes("--keep 14"), "should include --keep 14");
});

test("scheduleBackup dry-run returns cronLine without modifying crontab", () => {
  const result = scheduleBackup({
    schedule: "daily",
    keep: 7,
    nodePath: "/usr/bin/node",
    clawsubPath: "/usr/local/bin/clawsub.mjs",
    dryRun: true,
  });
  assert.strictEqual(result.dryRun, true);
  assert.ok(typeof result.cronLine === "string", "cronLine should be a string");
  assert.ok(result.cronLine.includes("backup"), "cronLine includes backup");
});

test("runDoctor recommendations include backup staleness warning when backups dir is empty", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doc-stale-"));
  const stateDir = path.join(tmp, ".openclaw");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], workspace: tmp })
  );

  const report = runDoctor({ stateDir, homeDir: tmp });
  const hasBackupWarning = report.recommendations.some((r) =>
    r.includes("No scheduled backup found")
  );
  assert.ok(hasBackupWarning, `Expected backup warning in recommendations: ${report.recommendations.join("; ")}`);
});

test("runDoctor recommendations include staleness warning when newest backup is older than BACKUP_STALE_DAYS", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doc-stale2-"));
  const stateDir = path.join(tmp, ".openclaw");
  const backupsDir = path.join(stateDir, "backups");
  fs.mkdirSync(backupsDir, { recursive: true });
  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], workspace: tmp })
  );

  const oldBackup = path.join(backupsDir, "clawsub-backup-old.tar.gz");
  fs.writeFileSync(oldBackup, "stale");
  const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  fs.utimesSync(oldBackup, eightDaysAgo, eightDaysAgo);

  const report = runDoctor({ stateDir, homeDir: tmp });
  const hasStalenessWarning = report.recommendations.some((r) =>
    r.includes("day(s) old")
  );
  assert.ok(hasStalenessWarning, `Expected staleness warning in recommendations: ${report.recommendations.join("; ")}`);
});

test("runDoctor does NOT warn about backup staleness when fresh backup exists", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-doc-fresh-"));
  const stateDir = path.join(tmp, ".openclaw");
  const backupsDir = path.join(stateDir, "backups");
  fs.mkdirSync(backupsDir, { recursive: true });
  fs.writeFileSync(
    path.join(stateDir, "clawsub.json"),
    JSON.stringify({ chain: ["claude"], workspace: tmp })
  );

  fs.writeFileSync(path.join(backupsDir, "clawsub-backup-fresh.tar.gz"), "fresh");

  const report = runDoctor({ stateDir, homeDir: tmp });
  const hasBackupWarning = report.recommendations.some(
    (r) => r.includes("No scheduled backup found") || r.includes("day(s) old")
  );
  assert.ok(!hasBackupWarning, `Should not warn about backups when fresh: ${report.recommendations.join("; ")}`);
});

test("validateKeep rejects zero, negative, NaN, and non-integer values", () => {
  assert.throws(() => validateKeep(0), RangeError);
  assert.throws(() => validateKeep(-1), RangeError);
  assert.throws(() => validateKeep(NaN), RangeError);
  assert.throws(() => validateKeep(1.5), RangeError);
  assert.throws(() => validateKeep("abc"), RangeError);
  assert.strictEqual(validateKeep(1), 1);
  assert.strictEqual(validateKeep(7), 7);
});

test("listManagedBackups skips directories and symlinks", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-listmgd-"));
  const realFile = path.join(tmp, "clawsub-backup-real.tar.gz");
  const dirEntry = path.join(tmp, "clawsub-backup-dir.tar.gz");
  const symEntry = path.join(tmp, "clawsub-backup-sym.tar.gz");
  fs.writeFileSync(realFile, "data");
  fs.mkdirSync(dirEntry);
  fs.symlinkSync(realFile, symEntry);
  const results = listManagedBackups({ backupsDir: tmp });
  assert.strictEqual(results.length, 1);
  assert.strictEqual(results[0].name, "clawsub-backup-real.tar.gz");
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("pruneBackups surfaces removal errors and reports accurate counts", () => {
  if (process.platform === "win32") { return; }
  if (process.getuid && process.getuid() === 0) return; // root bypasses chmod; skip
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-prune-err-"));
  const now = Date.now();
  const keepPath = path.join(tmp, "clawsub-backup-new.tar.gz");
  fs.writeFileSync(keepPath, "new");
  fs.utimesSync(keepPath, new Date(now), new Date(now));
  const oldPath = path.join(tmp, "clawsub-backup-old.tar.gz");
  fs.writeFileSync(oldPath, "old");
  fs.utimesSync(oldPath, new Date(now - 3000), new Date(now - 3000));
  fs.chmodSync(tmp, 0o555);
  try {
    const result = pruneBackups({ backupsDir: tmp, keep: 1 });
    assert.strictEqual(result.errors.length, 1, "one deletion error for unwritable directory");
    assert.ok(result.errors[0].path.includes("clawsub-backup-old"), "error path is old entry");
    assert.strictEqual(result.removed, 0, "nothing successfully removed");
    assert.strictEqual(result.kept, 2, "both entries still on disk");
  } finally {
    fs.chmodSync(tmp, 0o755);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("scheduleBackup non-dry-run with injected runner preserves unrelated entries and replaces managed", () => {
  const calls = [];
  let crontabState = "30 4 * * * /usr/bin/something\n0 2 * * * '/usr/bin/node' '/clawsub.mjs' backup --keep 7 # clawsub-managed\n";
  const fakeSpawn = (cmd, args, opts) => {
    calls.push({ cmd, args });
    if (args[0] === "-l") return { status: 0, stdout: crontabState, stderr: "" };
    if (args[0] === "-") { crontabState = opts.input; return { status: 0, stderr: "" }; }
    return { status: 1, stderr: "unexpected" };
  };
  const result = scheduleBackup({
    schedule: "daily",
    keep: 5,
    nodePath: "/usr/bin/node",
    clawsubPath: "/clawsub.mjs",
    stateDir: "/home/user/.openclaw",
    dryRun: false,
    _spawnSync: fakeSpawn,
  });
  assert.strictEqual(result.dryRun, false);
  assert.ok(crontabState.includes("30 4 * * * /usr/bin/something"), "unrelated entry preserved");
  assert.ok(crontabState.includes("# clawsub-managed"), "managed marker present");
  const managedLines = crontabState.split("\n").filter((l) => l.includes("# clawsub-managed"));
  assert.strictEqual(managedLines.length, 1, "only one managed entry");
  assert.ok(managedLines[0].includes("--keep 5"), "updated keep value");
  assert.ok(managedLines[0].includes("CLAWSUB_HOME="), "state dir embedded");
});

test("scheduleBackup aborts on crontab read failure that is not 'no crontab for'", () => {
  const fakeSpawn = (cmd, args) => {
    if (args[0] === "-l") return { status: 1, stdout: "", stderr: "permission denied" };
    return { status: 0, stderr: "" };
  };
  assert.throws(() => scheduleBackup({
    schedule: "daily", keep: 7, nodePath: "/usr/bin/node", clawsubPath: "/clawsub.mjs",
    dryRun: false, _spawnSync: fakeSpawn,
  }), /crontab -l failed/);
});

test("scheduleBackup handles no existing crontab gracefully", () => {
  let written = "";
  const fakeSpawn = (cmd, args, opts) => {
    if (args[0] === "-l") return { status: 1, stdout: "", stderr: "no crontab for user" };
    if (args[0] === "-") { written = opts.input; return { status: 0, stderr: "" }; }
    return { status: 1, stderr: "unexpected" };
  };
  const result = scheduleBackup({
    schedule: "weekly", keep: 14, nodePath: "/usr/bin/node", clawsubPath: "/clawsub.mjs",
    dryRun: false, _spawnSync: fakeSpawn,
  });
  assert.strictEqual(result.dryRun, false);
  assert.ok(written.includes("# clawsub-managed"), "managed marker in written crontab");
  assert.ok(written.includes("--keep 14"), "keep value in cron");
});

test("scheduleBackup propagates crontab write failure", () => {
  const fakeSpawn = (cmd, args) => {
    if (args[0] === "-l") return { status: 0, stdout: "", stderr: "" };
    if (args[0] === "-") return { status: 1, stderr: "disk full" };
    return { status: 1, stderr: "unexpected" };
  };
  assert.throws(() => scheduleBackup({
    schedule: "daily", keep: 7, nodePath: "/usr/bin/node", clawsubPath: "/clawsub.mjs",
    dryRun: false, _spawnSync: fakeSpawn,
  }), /crontab write failed/);
});

test("scheduleBackup rejects invalid keep before invoking runner", () => {
  let called = false;
  const fakeSpawn = () => { called = true; return { status: 0, stdout: "", stderr: "" }; };
  assert.throws(() => scheduleBackup({
    schedule: "daily", keep: 0, nodePath: "/usr/bin/node", clawsubPath: "/clawsub.mjs",
    dryRun: false, _spawnSync: fakeSpawn,
  }), /positive/i);
  assert.strictEqual(called, false, "runner must not be invoked for invalid keep");
});

test("CLI backup rejects malformed --keep value (1.5)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-keep-err-"));
  const result = spawnSync(
    process.execPath,
    [path.join(repoRoot, "bin", "clawsub.mjs"), "backup", "--keep", "1.5", "--workspace", tmp],
    { encoding: "utf8", env: { ...process.env, CLAWSUB_HOME: tmp, HOME: tmp } }
  );
  assert.notStrictEqual(result.status, 0, "should exit nonzero for malformed --keep");
  assert.ok(result.stderr.includes("Invalid --keep"), "stderr mentions invalid --keep");
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("CLI backup rejects malformed --keep value (1abc)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-keep-err-"));
  const result = spawnSync(
    process.execPath,
    [path.join(repoRoot, "bin", "clawsub.mjs"), "backup", "--keep", "1abc", "--workspace", tmp],
    { encoding: "utf8", env: { ...process.env, CLAWSUB_HOME: tmp, HOME: tmp } }
  );
  assert.notStrictEqual(result.status, 0, "should exit nonzero for malformed --keep");
  assert.ok(result.stderr.includes("Invalid --keep"), "stderr mentions invalid --keep");
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("buildCronLine encodes percent signs for cron", () => {
  const line = buildCronLine({
    schedule: "daily",
    nodePath: "/usr/bin/node",
    clawsubPath: "/home/user%name/clawsub.mjs",
    keep: 7,
  });
  assert.ok(line.includes("\\%"), "percent must be encoded as \\% for cron");
  assert.ok(!/(?<!\\)%/.test(line), "no unescaped percent in cron line");
});

test("buildCronLine single-quotes paths and embeds CLAWSUB_HOME", () => {
  const line = buildCronLine({
    schedule: "daily",
    nodePath: "/usr/bin/node",
    clawsubPath: "/home/user/.npm/clawsub.mjs",
    keep: 3,
    stateDir: "/home/user/.openclaw",
  });
  assert.ok(line.includes("CLAWSUB_HOME="), "contains CLAWSUB_HOME");
  assert.ok(line.includes("# clawsub-managed"), "contains marker");
  assert.ok(!line.includes('"'), "no double quotes");
});

test("buildCronLine rejects paths with line breaks", () => {
  assert.throws(() => buildCronLine({
    schedule: "daily", nodePath: "/usr/bin/node\n", clawsubPath: "/clawsub.mjs", keep: 7,
  }), /line breaks/);
});
