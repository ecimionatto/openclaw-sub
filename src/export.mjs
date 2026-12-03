import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDefaultStateDir, loadConfig } from "./state.mjs";
import { CLAWSUB_VERSION } from "./versions.mjs";

const SECRET_KEY_RE = /token|secret|key|password|credential|auth|api_key/i;

export function sanitizePaths(obj, homedir, workspace) {
  const str = JSON.stringify(obj)
    .split(workspace).join("$WORKSPACE")
    .split(homedir).join("$HOME");
  return JSON.parse(str);
}

export function restorePaths(obj, homedir, workspace) {
  const str = JSON.stringify(obj)
    .split("$WORKSPACE").join(workspace)
    .split("$HOME").join(homedir);
  return JSON.parse(str);
}

function stripSecrets(obj) {
  if (typeof obj !== "object" || obj === null) return obj;
  if (Array.isArray(obj)) return obj.map(stripSecrets);
  return Object.fromEntries(
    Object.entries(obj)
      .filter(([k]) => !SECRET_KEY_RE.test(k))
      .map(([k, v]) => [k, stripSecrets(v)])
  );
}

export function exportProfile({ stateDir, includePersona = false, homedir, workspace } = {}) {
  const resolvedStateDir = stateDir || getDefaultStateDir();
  const resolvedHomedir = homedir || os.homedir();
  const config = loadConfig(resolvedStateDir);
  const resolvedWorkspace = workspace || config.workspace || process.cwd();

  const profile = {
    clawsubVersion: CLAWSUB_VERSION,
    exportedAt: new Date().toISOString(),
    chain: config.chainEntries || config.chain,
    failover: config.failover,
    quietWindows: config.quietWindows,
    quotaReservationWindows: config.quotaReservationWindows,
    defaultCooldownMinutes: config.defaultCooldownMinutes,
    cooldownBufferMinutes: config.cooldownBufferMinutes,
  };

  if (includePersona) {
    const personaPath = path.join(resolvedStateDir, "persona.md");
    const rulesPath = path.join(resolvedStateDir, "rules.md");
    profile.persona = {};
    if (fs.existsSync(personaPath)) {
      profile.persona.persona = fs.readFileSync(personaPath, "utf8");
    }
    if (fs.existsSync(rulesPath)) {
      profile.persona.rules = fs.readFileSync(rulesPath, "utf8");
    }
  }

  return sanitizePaths(stripSecrets(profile), resolvedHomedir, resolvedWorkspace);
}

function validateProfile(profile) {
  if (typeof profile !== "object" || profile === null) {
    throw new Error("Profile must be a JSON object");
  }
  if (!Array.isArray(profile.chain)) {
    throw new Error("Profile missing required field: chain (must be an array)");
  }
  if (typeof profile.failover !== "boolean") {
    throw new Error("Profile missing required field: failover (must be a boolean)");
  }
}

export function importProfile({ profilePath, stateDir, dryRun = false, homedir, workspace } = {}) {
  const resolvedStateDir = stateDir || getDefaultStateDir();
  const resolvedHomedir = homedir || os.homedir();

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(profilePath, "utf8"));
  } catch (err) {
    throw new Error(`Failed to read profile: ${err.message}`);
  }

  validateProfile(raw);

  const configPath = path.join(resolvedStateDir, "clawsub.json");
  const existingConfig = (() => {
    try {
      return JSON.parse(fs.readFileSync(configPath, "utf8"));
    } catch {
      return {};
    }
  })();

  const resolvedWorkspace = workspace || existingConfig.workspace || process.cwd();
  const restored = restorePaths(raw, resolvedHomedir, resolvedWorkspace);

  const merged = {
    ...existingConfig,
    chain: restored.chain,
    failover: restored.failover,
    ...(restored.quietWindows !== undefined && { quietWindows: restored.quietWindows }),
    ...(restored.quotaReservationWindows !== undefined && { quotaReservationWindows: restored.quotaReservationWindows }),
    ...(restored.defaultCooldownMinutes !== undefined && { defaultCooldownMinutes: restored.defaultCooldownMinutes }),
    ...(restored.cooldownBufferMinutes !== undefined && { cooldownBufferMinutes: restored.cooldownBufferMinutes }),
    workspace: existingConfig.workspace || resolvedWorkspace,
  };

  if (dryRun) {
    return { dryRun: true, merged, backup: null };
  }

  fs.mkdirSync(resolvedStateDir, { recursive: true });

  let backup = null;
  if (fs.existsSync(configPath)) {
    backup = configPath + ".bak";
    fs.copyFileSync(configPath, backup);
  }

  fs.writeFileSync(configPath, JSON.stringify(merged, null, 2) + "\n", "utf8");

  if (restored.persona) {
    if (restored.persona.persona) {
      fs.writeFileSync(path.join(resolvedStateDir, "persona.md"), restored.persona.persona, "utf8");
    }
    if (restored.persona.rules) {
      fs.writeFileSync(path.join(resolvedStateDir, "rules.md"), restored.persona.rules, "utf8");
    }
  }

  return { dryRun: false, merged, backup };
}
