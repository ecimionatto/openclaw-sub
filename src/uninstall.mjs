import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getBatonPath } from "./baton.mjs";
import { getDefaultStateDir, getConfigPath, getStatePath, loadConfig } from "./state.mjs";
import { getVersionHistoryPath } from "./versions.mjs";

export const CLAWSUB_BACKUP_SUFFIX = ".clawsub-backup-";

export function findOldestOpenClawBackup(stateDir) {
  const dir = stateDir || getDefaultStateDir();
  let files;
  try {
    files = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const backups = files
    .filter((f) => f.startsWith("openclaw.json" + CLAWSUB_BACKUP_SUFFIX))
    .sort();
  return backups.length > 0 ? path.join(dir, backups[0]) : null;
}

function removeIfExists(filePath, dryRun) {
  try {
    if (!dryRun) fs.unlinkSync(filePath);
    return true;
  } catch (err) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
}

function removeDirIfExists(dirPath, dryRun) {
  try {
    fs.accessSync(dirPath);
  } catch {
    return false;
  }
  if (!dryRun) fs.rmSync(dirPath, { recursive: true, force: true });
  return true;
}

export function uninstall(opts = {}) {
  const stateDir = opts.stateDir || getDefaultStateDir();
  const homeDir = opts.homeDir || os.homedir();
  const dryRun = Boolean(opts.dryRun);

  const removed = [];
  const restored = [];

  let workspace = opts.workspace;
  if (!workspace) {
    try {
      workspace = loadConfig(stateDir).workspace;
    } catch {}
    workspace = workspace || process.cwd();
  }

  const openclawJsonPath = path.join(stateDir, "openclaw.json");
  const backupPath = findOldestOpenClawBackup(stateDir);

  if (backupPath) {
    if (!dryRun) fs.copyFileSync(backupPath, openclawJsonPath);
    restored.push({ from: backupPath, to: openclawJsonPath });
  }

  const ownedFiles = [
    getConfigPath(stateDir),
    getStatePath(stateDir),
    getVersionHistoryPath(stateDir),
    path.join(stateDir, "openclaw-sub-profile.json"),
    getBatonPath(stateDir),
  ];

  for (const f of ownedFiles) {
    if (removeIfExists(f, dryRun)) removed.push(f);
  }

  try {
    for (const name of fs.readdirSync(stateDir)) {
      if (name.startsWith("openclaw.json" + CLAWSUB_BACKUP_SUFFIX)) {
        const p = path.join(stateDir, name);
        if (removeIfExists(p, dryRun)) removed.push(p);
      }
    }
  } catch {}

  const binDir = path.join(stateDir, "bin");
  if (removeDirIfExists(binDir, dryRun)) removed.push(binDir);

  const skillTargets = [
    path.join(workspace, ".claude", "skills", "clawsub"),
    path.join(workspace, "skills", "clawsub"),
    path.join(workspace, ".agents", "skills", "clawsub"),
    path.join(homeDir, ".openclaw", "skills", "clawsub"),
  ];

  for (const dir of skillTargets) {
    if (removeDirIfExists(dir, dryRun)) removed.push(dir);
  }

  return { dryRun, restored, removed };
}
