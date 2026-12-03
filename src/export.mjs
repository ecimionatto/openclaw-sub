import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDefaultStateDir, loadConfig } from "./state.mjs";
import { CLAWSUB_VERSION } from "./versions.mjs";

const SECRET_KEY_RE = /token|secret|key|password|credential|auth|api_key/i;
const SECRET_URL_RE = /([?&](?:token|key|secret|password|api_key|auth)=)[^&\s"']*/gi;

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mapStrings(obj, fn) {
  if (typeof obj === "string") return fn(obj);
  if (typeof obj !== "object" || obj === null) return obj;
  if (Array.isArray(obj)) return obj.map(v => mapStrings(v, fn));
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, mapStrings(v, fn)]));
}

export function sanitizePaths(obj, homedir, workspace) {
  if (!workspace || workspace.length <= 1) {
    const homeRe = new RegExp(escapeRegex(homedir) + "(?=/|$|\\s)", "g");
    return mapStrings(obj, v => v.replace(homeRe, "$HOME"));
  }
  const wsRe = new RegExp(escapeRegex(workspace) + "(?=/|$|\\s)", "g");
  const homeRe = new RegExp(escapeRegex(homedir) + "(?=/|$|\\s)", "g");
  return mapStrings(obj, v => v.replace(wsRe, "$WORKSPACE").replace(homeRe, "$HOME"));
}

export function restorePaths(obj, homedir, workspace) {
  return mapStrings(obj, v =>
    v.replace(/\$WORKSPACE(?=\/|$|\s)/g, workspace).replace(/\$HOME(?=\/|$|\s)/g, homedir)
  );
}

export function redactSecrets(obj) {
  if (typeof obj === "string") return obj.replace(SECRET_URL_RE, (_, prefix) => prefix + "REDACTED");
  if (typeof obj !== "object" || obj === null) return obj;
  if (Array.isArray(obj)) return obj.map(redactSecrets);
  return Object.fromEntries(
    Object.entries(obj)
      .filter(([k]) => !SECRET_KEY_RE.test(k))
      .map(([k, v]) => [k, redactSecrets(v)])
  );
}

function readJsonOrUndef(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return undefined;
    throw new Error(`Failed to read ${path.basename(filePath)}: ${err.message}`);
  }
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

  const plugins = readJsonOrUndef(path.join(resolvedStateDir, "plugins.json"));
  if (plugins !== undefined) profile.plugins = plugins;

  const skills = readJsonOrUndef(path.join(resolvedStateDir, "skills.json"));
  if (skills !== undefined) profile.skills = skills;

  if (includePersona) {
    profile.persona = {};
    const personaPath = path.join(resolvedStateDir, "persona.md");
    const rulesPath = path.join(resolvedStateDir, "rules.md");
    if (fs.existsSync(personaPath)) {
      profile.persona.persona = fs.readFileSync(personaPath, "utf8");
    }
    if (fs.existsSync(rulesPath)) {
      profile.persona.rules = fs.readFileSync(rulesPath, "utf8");
    }
  }

  return sanitizePaths(redactSecrets(profile), resolvedHomedir, resolvedWorkspace);
}

function validateChainEntry(entry, i) {
  if (typeof entry === "string") return;
  if (typeof entry !== "object" || entry === null) {
    throw new Error(`Profile chain[${i}] must be a string or object`);
  }
  if (typeof entry.provider !== "string" || entry.provider === "") {
    throw new Error(`Profile chain[${i}].provider must be a non-empty string`);
  }
  if ("model" in entry && (typeof entry.model !== "string" || entry.model === "")) {
    throw new Error(`Profile chain[${i}].model must be a non-empty string or absent`);
  }
  if ("optional" in entry && typeof entry.optional !== "boolean") {
    throw new Error(`Profile chain[${i}].optional must be a boolean`);
  }
  if ("failover" in entry && typeof entry.failover !== "boolean") {
    throw new Error(`Profile chain[${i}].failover must be a boolean`);
  }
}

function validateWindowArray(arr, field) {
  if (!Array.isArray(arr)) throw new Error(`Profile ${field} must be an array`);
  arr.forEach((w, i) => {
    if (typeof w !== "string" || !/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(w)) {
      throw new Error(`Profile ${field}[${i}] must be a string in HH:MM-HH:MM format`);
    }
  });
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
  profile.chain.forEach(validateChainEntry);
  if (profile.quietWindows !== undefined) validateWindowArray(profile.quietWindows, "quietWindows");
  if (profile.quotaReservationWindows !== undefined) validateWindowArray(profile.quotaReservationWindows, "quotaReservationWindows");
  if (profile.defaultCooldownMinutes !== undefined && typeof profile.defaultCooldownMinutes !== "number") {
    throw new Error("Profile defaultCooldownMinutes must be a number");
  }
  if (profile.cooldownBufferMinutes !== undefined && typeof profile.cooldownBufferMinutes !== "number") {
    throw new Error("Profile cooldownBufferMinutes must be a number");
  }
  if (profile.persona !== undefined) {
    if (typeof profile.persona !== "object" || profile.persona === null) {
      throw new Error("Profile persona must be an object");
    }
    if ("persona" in profile.persona && typeof profile.persona.persona !== "string") {
      throw new Error("Profile persona.persona must be a string");
    }
    if ("rules" in profile.persona && typeof profile.persona.rules !== "string") {
      throw new Error("Profile persona.rules must be a string");
    }
  }
}

function readExistingConfig(configPath) {
  try {
    return JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw new Error(`Failed to read existing config at ${configPath}: ${err.message}`);
  }
}

function mergeListsById(local, incoming) {
  const hasIds = incoming.some(e => e && typeof e === "object" && "id" in e);
  if (!hasIds) {
    const seen = new Set(local.map(e => JSON.stringify(e)));
    return [...local, ...incoming.filter(e => !seen.has(JSON.stringify(e)))];
  }
  const localIds = new Set(local.filter(e => e?.id).map(e => e.id));
  return [...local, ...incoming.filter(e => !e?.id || !localIds.has(e.id))];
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
  const existingConfig = readExistingConfig(configPath);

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

  if (restored.plugins !== undefined) {
    merged.plugins = mergeListsById(existingConfig.plugins || [], restored.plugins);
  }
  if (restored.skills !== undefined) {
    merged.skills = mergeListsById(existingConfig.skills || [], restored.skills);
  }

  if (dryRun) {
    return { dryRun: true, merged, backup: null };
  }

  fs.mkdirSync(resolvedStateDir, { recursive: true });

  let backup = null;
  if (fs.existsSync(configPath)) {
    const ts = new Date().toISOString().replace(/[:.]/g, "-") + "-" + Math.random().toString(36).slice(2, 8);
    backup = `${configPath}.bak.${ts}`;
    fs.copyFileSync(configPath, backup);
  }

  // Stage all writes to tmp files first so no live file is touched until all content is ready
  const pid = process.pid;
  const stages = [];
  function stageWrite(filePath, content) {
    const tmpPath = `${filePath}.tmp.${pid}.${stages.length}`;
    fs.writeFileSync(tmpPath, content, "utf8");
    stages.push({ tmpPath, filePath });
  }

  try {
    stageWrite(configPath, JSON.stringify(merged, null, 2) + "\n");

    if (restored.persona) {
      if ("persona" in restored.persona) {
        stageWrite(path.join(resolvedStateDir, "persona.md"), restored.persona.persona);
      }
      if ("rules" in restored.persona) {
        stageWrite(path.join(resolvedStateDir, "rules.md"), restored.persona.rules);
      }
    }

    if (restored.plugins !== undefined) {
      stageWrite(path.join(resolvedStateDir, "plugins.json"), JSON.stringify(merged.plugins, null, 2) + "\n");
    }
    if (restored.skills !== undefined) {
      stageWrite(path.join(resolvedStateDir, "skills.json"), JSON.stringify(merged.skills, null, 2) + "\n");
    }

    for (const { tmpPath, filePath } of stages) {
      fs.renameSync(tmpPath, filePath);
    }
  } catch (err) {
    for (const { tmpPath } of stages) {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
    throw new Error(`Import failed, staged writes cleaned up: ${err.message}`);
  }

  return { dryRun: false, merged, backup };
}
