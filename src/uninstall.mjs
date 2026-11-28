import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getBatonPath } from "./baton.mjs";
import { getConfigPath, getDefaultStateDir, getStatePath } from "./state.mjs";
import { getVersionHistoryPath } from "./versions.mjs";

export const CLAWSUB_BACKUP_SUFFIX = ".clawsub-backup-";

// The actual paths writeOpenClawJson merges into ~/.openclaw/openclaw.json
export const CLAWSUB_OPENCLAW_PATHS = [
  ["plugins", "entries", "anthropic", "config", "sessionCatalog", "enabled"],
  ["plugins", "entries", "codex", "config", "sessionCatalog", "enabled"],
];

export function findOldestOpenClawBackup(dir) {
  const resolvedDir = dir || getDefaultStateDir();
  let files;
  try {
    files = fs.readdirSync(resolvedDir);
  } catch {
    return null;
  }
  const backups = files
    .filter((f) => f.startsWith("openclaw.json" + CLAWSUB_BACKUP_SUFFIX))
    .sort();
  return backups.length > 0 ? path.join(resolvedDir, backups[0]) : null;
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

function isSameRealPath(a, b) {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}

function removeAtPath(obj, segments) {
  if (!segments.length || obj === null || typeof obj !== "object") return obj;
  const [head, ...rest] = segments;
  if (!(head in obj)) return obj;
  if (rest.length === 0) {
    const copy = { ...obj };
    delete copy[head];
    return copy;
  }
  const updated = removeAtPath(obj[head], rest);
  if (updated === obj[head]) return obj;
  return { ...obj, [head]: updated };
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

  // Restore ~/.openclaw/openclaw.json from backup written by writeOpenClawJson during init
  const ocDir = path.join(homeDir, ".openclaw");
  const ocJsonPath = path.join(ocDir, "openclaw.json");
  const ocBackupPath = findOldestOpenClawBackup(ocDir);

  if (ocBackupPath) {
    if (!dryRun) fs.copyFileSync(ocBackupPath, ocJsonPath);
    restored.push({ from: ocBackupPath, to: ocJsonPath });
    try {
      for (const name of fs.readdirSync(ocDir)) {
        if (name.startsWith("openclaw.json" + CLAWSUB_BACKUP_SUFFIX)) {
          const p = path.join(ocDir, name);
          if (removeIfExists(p, dryRun)) removed.push(p);
        }
      }
    } catch {}
  } else {
    let ocContent = null;
    try {
      ocContent = JSON.parse(fs.readFileSync(ocJsonPath, "utf8"));
    } catch {}
    if (ocContent !== null) {
      let cleaned = ocContent;
      let changed = false;
      for (const keyPath of CLAWSUB_OPENCLAW_PATHS) {
        const updated = removeAtPath(cleaned, keyPath);
        if (updated !== cleaned) { cleaned = updated; changed = true; }
      }
      if (changed) {
        if (!dryRun)
          fs.writeFileSync(ocJsonPath, JSON.stringify(cleaned, null, 2) + "\n", "utf8");
        removed.push(ocJsonPath + " (clawsub paths)");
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

  // Remove only clawsub-generated shim files from the bin dir, then rmdir if empty
  const binDir = path.join(stateDir, "bin");
  try {
    const binFiles = fs.readdirSync(binDir);
    for (const f of binFiles) {
      if (f.startsWith("clawsub-")) {
        const p = path.join(binDir, f);
        if (removeIfExists(p, dryRun)) removed.push(p);
      }
    }
    if (!dryRun) {
      try {
        const remaining = fs.readdirSync(binDir);
        if (remaining.length === 0) fs.rmdirSync(binDir);
      } catch {}
    }
  } catch {}

  // Protect the package's own skills/clawsub — resolve from import.meta.url so it's
  // never deleted when workspace happens to be the openclaw-sub repo root itself.
  const pkgSkillDir = path.resolve(fileURLToPath(new URL("../skills/clawsub", import.meta.url)));

  const workspaceSkillDirs = workspace
    ? [
        path.join(workspace, ".claude", "skills", "clawsub"),
        path.join(workspace, "skills", "clawsub"),
        path.join(workspace, ".agents", "skills", "clawsub"),
      ]
    : [];

  const globalSkillDirs = [path.join(homeDir, ".openclaw", "skills", "clawsub")];

  for (const dir of [...workspaceSkillDirs, ...globalSkillDirs]) {
    if (isSameRealPath(pkgSkillDir, dir)) continue;
    if (removeClawsubSkillDir(dir, dryRun)) removed.push(dir);
  }

  return { dryRun, restored, removed };
}
