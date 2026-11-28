import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getBatonPath } from "./baton.mjs";
import { getConfigPath, getDefaultStateDir, getStatePath } from "./state.mjs";
import { getVersionHistoryPath } from "./versions.mjs";

export const CLAWSUB_BACKUP_SUFFIX = ".clawsub-backup-";
export const CLAWSUB_OPENCLAW_KEYS = ["clawsub"];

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

function isClawsubSkillMd(filePath) {
  try {
    const lines = fs.readFileSync(filePath, "utf8").split("\n").slice(0, 10);
    return lines.some((l) => l.trim() === "name: clawsub");
  } catch {
    return false;
  }
}

function removeClawsubSkillDir(dir, dryRun) {
  const skillMdPath = path.join(dir, "SKILL.md");
  if (!isClawsubSkillMd(skillMdPath)) return false;
  if (!dryRun) {
    fs.unlinkSync(skillMdPath);
    try {
      const remaining = fs.readdirSync(dir);
      if (remaining.length === 0) fs.rmdirSync(dir);
    } catch {}
  }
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
      const cfgRaw = JSON.parse(fs.readFileSync(getConfigPath(stateDir), "utf8"));
      workspace = cfgRaw.workspace;
    } catch {}
    // No fallback to process.cwd() — skip workspace skill dirs if workspace is unknown
  }

  const openclawJsonPath = path.join(stateDir, "openclaw.json");
  const backupPath = findOldestOpenClawBackup(stateDir);

  if (backupPath) {
    if (!dryRun) fs.copyFileSync(backupPath, openclawJsonPath);
    restored.push({ from: backupPath, to: openclawJsonPath });
  } else {
    let ocContent = null;
    try {
      ocContent = JSON.parse(fs.readFileSync(openclawJsonPath, "utf8"));
    } catch {}
    if (ocContent !== null) {
      const cleaned = Object.fromEntries(
        Object.entries(ocContent).filter(([k]) => !CLAWSUB_OPENCLAW_KEYS.includes(k))
      );
      if (Object.keys(cleaned).length !== Object.keys(ocContent).length) {
        if (!dryRun)
          fs.writeFileSync(openclawJsonPath, JSON.stringify(cleaned, null, 2) + "\n", "utf8");
        removed.push(openclawJsonPath + " (clawsub keys)");
      }
    }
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
  try {
    fs.accessSync(binDir);
    if (!dryRun) fs.rmSync(binDir, { recursive: true, force: true });
    removed.push(binDir);
  } catch {}

  const workspaceSkillDirs = workspace
    ? [
        path.join(workspace, ".claude", "skills", "clawsub"),
        path.join(workspace, "skills", "clawsub"),
        path.join(workspace, ".agents", "skills", "clawsub"),
      ]
    : [];

  const globalSkillDirs = [path.join(homeDir, ".openclaw", "skills", "clawsub")];

  for (const dir of [...workspaceSkillDirs, ...globalSkillDirs]) {
    if (removeClawsubSkillDir(dir, dryRun)) removed.push(dir);
  }

  return { dryRun, restored, removed };
}
