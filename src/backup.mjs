import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const AGENT_FILES = ["AGENTS.md", "SOUL.md", "USER.md", "MEMORY.md", "HEARTBEAT.md"];
const AGENT_DIRS = ["memory", "skills", path.join(".agents", "skills")];

const SECRET_KEYS_RE = /^(token|api_?key|password|secret|credential|auth_?token|access_?token|refresh_?token|private_?key)$/i;

function redactJsonSecrets(buf) {
  let text;
  try {
    const obj = JSON.parse(buf.toString("utf8"));
    const redacted = redactObj(obj);
    text = JSON.stringify(redacted, null, 2) + "\n";
  } catch {
    return buf;
  }
  return Buffer.from(text, "utf8");
}

function redactObj(val) {
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(redactObj);
  return Object.fromEntries(
    Object.entries(val).map(([k, v]) => [
      k,
      SECRET_KEYS_RE.test(k) && typeof v === "string" ? "[REDACTED]" : redactObj(v),
    ])
  );
}

function collectDirEntries(srcDir, destDir, entries) {
  for (const item of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, item.name);
    const destPath = path.join(destDir, item.name);
    if (item.isDirectory()) {
      collectDirEntries(srcPath, destPath, entries);
    } else if (item.isFile()) {
      entries.push({ src: srcPath, dest: destPath });
    }
  }
}

function collectFiles({ stateDir, workspace, homeDir }) {
  const entries = [];

  const configMap = {
    [path.join(stateDir, "clawsub.json")]: "config/clawsub-config.json",
    [path.join(stateDir, "clawsub-state.json")]: "config/clawsub-state.json",
    [path.join(stateDir, "clawsub-baton.json")]: "config/clawsub-baton.json",
    [path.join(homeDir, ".openclaw", "openclaw.json")]: "openclaw/openclaw.json",
  };

  for (const [src, dest] of Object.entries(configMap)) {
    if (fs.existsSync(src)) entries.push({ src, dest });
  }

  for (const file of AGENT_FILES) {
    const src = path.join(workspace, file);
    if (fs.existsSync(src)) entries.push({ src, dest: path.join("workspace", file) });
  }

  for (const dir of AGENT_DIRS) {
    const src = path.join(workspace, dir);
    if (fs.existsSync(src)) collectDirEntries(src, path.join("workspace", dir), entries);
  }

  return entries;
}

export function createBackup({
  stateDir,
  workspace,
  outputPath,
  includeSecrets = false,
  homeDir = os.homedir(),
}) {
  const entries = collectFiles({ stateDir, workspace, homeDir });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-backup-"));

  try {
    const manifest = {
      version: 1,
      createdAt: new Date().toISOString(),
      includeSecrets,
      files: [],
    };

    for (const { src, dest } of entries) {
      const destPath = path.join(tmpDir, dest);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });

      let content = fs.readFileSync(src);
      if (!includeSecrets && src.endsWith(".json")) {
        content = redactJsonSecrets(content);
      }

      fs.writeFileSync(destPath, content);
      manifest.files.push({
        path: dest,
        sha256: crypto.createHash("sha256").update(content).digest("hex"),
      });
    }

    fs.writeFileSync(
      path.join(tmpDir, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
      "utf8"
    );

    const result = spawnSync("tar", ["-czf", outputPath, "-C", tmpDir, "."], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`tar failed: ${result.stderr || result.error}`);

    return { outputPath, fileCount: manifest.files.length, manifest };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function readBackupManifest({ archivePath }) {
  const result = spawnSync(
    "tar",
    ["-xOf", archivePath, "./manifest.json"],
    { encoding: "utf8" }
  );
  if (result.status !== 0) throw new Error(`Cannot read manifest: ${result.stderr || result.error}`);
  return JSON.parse(result.stdout);
}

export function listBackupContents({ archivePath }) {
  const result = spawnSync("tar", ["-tzf", archivePath], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Cannot list archive: ${result.stderr || result.error}`);
  return result.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

function mapDestToAbsolute({ destPath, stateDir, workspace, homeDir }) {
  if (destPath === "manifest.json") return null;
  if (destPath.startsWith("config/")) {
    const filename = path.basename(destPath);
    const nameMap = {
      "clawsub-config.json": "clawsub.json",
      "clawsub-state.json": "clawsub-state.json",
      "clawsub-baton.json": "clawsub-baton.json",
    };
    const realName = nameMap[filename] || filename;
    return path.join(stateDir, realName);
  }
  if (destPath.startsWith("openclaw/")) {
    return path.join(homeDir, ".openclaw", path.basename(destPath));
  }
  if (destPath.startsWith("workspace/")) {
    return path.join(workspace, destPath.slice("workspace/".length));
  }
  return null;
}

export function planRestore({ archivePath, stateDir, workspace, homeDir = os.homedir() }) {
  const manifest = readBackupManifest({ archivePath });
  return manifest.files.map(({ path: destPath, sha256: archiveSha }) => {
    const absPath = mapDestToAbsolute({ destPath, stateDir, workspace, homeDir });
    if (!absPath) return null;

    let currentSha = null;
    let status;
    if (fs.existsSync(absPath)) {
      currentSha = crypto
        .createHash("sha256")
        .update(fs.readFileSync(absPath))
        .digest("hex");
      status = currentSha === archiveSha ? "unchanged" : "overwrite";
    } else {
      status = "new";
    }
    return { archivePath: destPath, absPath, status, archiveSha, currentSha };
  }).filter(Boolean);
}

export function restoreBackup({
  archivePath,
  stateDir,
  workspace,
  dryRun = false,
  homeDir = os.homedir(),
}) {
  const plan = planRestore({ archivePath, stateDir, workspace, homeDir });

  if (dryRun) {
    return { dryRun: true, plan };
  }

  const safetyPath = path.join(
    path.dirname(archivePath),
    `clawsub-pre-restore-${Date.now()}.tar.gz`
  );
  const safety = createBackup({ stateDir, workspace, outputPath: safetyPath, homeDir });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-restore-"));
  try {
    const result = spawnSync("tar", ["-xzf", archivePath, "-C", tmpDir], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`tar extract failed: ${result.stderr || result.error}`);

    const restored = [];
    for (const { archivePath: destPath, absPath } of plan) {
      const srcPath = path.join(tmpDir, destPath);
      if (!fs.existsSync(srcPath)) continue;
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.copyFileSync(srcPath, absPath);
      restored.push(absPath);
    }

    return {
      dryRun: false,
      plan,
      restored,
      safetyBackupPath: safety.outputPath,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
