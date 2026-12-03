import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDefaultStateDir, loadConfig } from "./state.mjs";
import { CLAWSUB_VERSION } from "./versions.mjs";

const SECRET_KEY_RE = /token|secret|key|password|credential|auth|api_key/i;
const SECRET_URL_RE = /([?&](?:token|key|secret|password|api_key|auth)=)[^&\s"']*/gi;
const SECRET_URL_USERINFO_RE = /(https?:\/\/)[^@\s"']*:[^@\s"']*@/gi;
const SECRET_URL_USERNAME_RE = /(https?:\/\/)[^:@\s"']+@/gi;
const SECRET_BEARER_RE = /(Bearer\s+)\S+/gi;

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
    const homeRe = new RegExp("(?<![^\\s=\"\\'])" + escapeRegex(homedir) + "(?=/|$|\\s)", "g");
    return mapStrings(obj, v => v.replace(homeRe, "$HOME"));
  }
  const wsRe = new RegExp("(?<![^\\s=\"\\'])" + escapeRegex(workspace) + "(?=/|$|\\s)", "g");
  const homeRe = new RegExp("(?<![^\\s=\"\\'])" + escapeRegex(homedir) + "(?=/|$|\\s)", "g");
  return mapStrings(obj, v => v.replace(wsRe, "$WORKSPACE").replace(homeRe, "$HOME"));
}

export function restorePaths(obj, homedir, workspace) {
  return mapStrings(obj, v =>
    v.replace(/(?<![^\s="'])(\$WORKSPACE|\$HOME)(?=\/|$|\s)/g, (_, m) =>
      m === "$WORKSPACE" ? workspace : homedir
    )
  );
}

export function redactSecrets(obj) {
  if (typeof obj === "string") {
    return obj
      .replace(SECRET_URL_USERINFO_RE, (_, scheme) => scheme + "REDACTED@")
      .replace(SECRET_URL_USERNAME_RE, (_, scheme) => scheme + "REDACTED@")
      .replace(SECRET_URL_RE, (_, prefix) => prefix + "REDACTED")
      .replace(SECRET_BEARER_RE, (_, prefix) => prefix + "REDACTED")
      .replace(/^(--?[\w-]+=)\S+/, (match, flagPrefix) =>
        SECRET_KEY_RE.test(flagPrefix.slice(0, -1)) ? flagPrefix + "REDACTED" : match
      );
  }
  if (typeof obj !== "object" || obj === null) return obj;
  if (Array.isArray(obj)) {
    const result = [];
    for (let i = 0; i < obj.length; i++) {
      if (
        typeof obj[i] === "string" &&
        /^--?[\w-]+$/.test(obj[i]) &&
        SECRET_KEY_RE.test(obj[i]) &&
        i + 1 < obj.length &&
        typeof obj[i + 1] === "string"
      ) {
        result.push(obj[i]);
        result.push("REDACTED");
        i++;
      } else {
        result.push(redactSecrets(obj[i]));
      }
    }
    return result;
  }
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
  if (typeof entry === "string") {
    if (entry.trim() === "") throw new Error(`Profile chain[${i}] string must be non-empty and non-whitespace`);
    return;
  }
  if (typeof entry !== "object" || entry === null) {
    throw new Error(`Profile chain[${i}] must be a string or object`);
  }
  if (typeof entry.provider !== "string" || entry.provider.trim() === "") {
    throw new Error(`Profile chain[${i}].provider must be a non-empty non-whitespace string`);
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
  if ("args" in entry) {
    if (!Array.isArray(entry.args)) {
      throw new Error(`Profile chain[${i}].args must be an array`);
    }
    entry.args.forEach((a, j) => {
      if (typeof a !== "string") {
        throw new Error(`Profile chain[${i}].args[${j}] must be a string`);
      }
    });
  }
}

function validateWindowArray(arr, field) {
  if (!Array.isArray(arr)) throw new Error(`Profile ${field} must be an array`);
  arr.forEach((w, i) => {
    if (typeof w !== "string") {
      throw new Error(`Profile ${field}[${i}] must be a string in HH:MM-HH:MM format`);
    }
    const m = w.match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
    if (!m) {
      throw new Error(`Profile ${field}[${i}] must be a string in HH:MM-HH:MM format`);
    }
    const [h1, m1, h2, m2] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if (h1 > 23 || m1 > 59 || h2 > 23 || m2 > 59) {
      throw new Error(`Profile ${field}[${i}] has out-of-range time components (got ${w})`);
    }
  });
}

function validateProfile(profile) {
  if (typeof profile !== "object" || profile === null || Array.isArray(profile)) {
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
  if (profile.defaultCooldownMinutes !== undefined) {
    if (
      typeof profile.defaultCooldownMinutes !== "number" ||
      !isFinite(profile.defaultCooldownMinutes) ||
      profile.defaultCooldownMinutes < 0
    ) {
      throw new Error("Profile defaultCooldownMinutes must be a non-negative finite number");
    }
  }
  if (profile.cooldownBufferMinutes !== undefined) {
    if (
      typeof profile.cooldownBufferMinutes !== "number" ||
      !isFinite(profile.cooldownBufferMinutes) ||
      profile.cooldownBufferMinutes < 0
    ) {
      throw new Error("Profile cooldownBufferMinutes must be a non-negative finite number");
    }
  }
  if (profile.persona !== undefined) {
    if (Array.isArray(profile.persona) || typeof profile.persona !== "object" || profile.persona === null) {
      throw new Error("Profile persona must be an object");
    }
    if ("persona" in profile.persona && typeof profile.persona.persona !== "string") {
      throw new Error("Profile persona.persona must be a string");
    }
    if ("rules" in profile.persona && typeof profile.persona.rules !== "string") {
      throw new Error("Profile persona.rules must be a string");
    }
  }
  if (profile.plugins !== undefined) {
    if (!Array.isArray(profile.plugins)) throw new Error("Profile plugins must be an array");
    profile.plugins.forEach((p, i) => {
      if (typeof p !== "object" || p === null || Array.isArray(p)) {
        throw new Error(`Profile plugins[${i}] must be an object`);
      }
      if ("id" in p && (typeof p.id !== "string" || p.id.trim() === "")) {
        throw new Error(`Profile plugins[${i}].id must be a non-empty non-whitespace string`);
      }
    });
  }
  if (profile.skills !== undefined) {
    if (!Array.isArray(profile.skills)) throw new Error("Profile skills must be an array");
    profile.skills.forEach((s, i) => {
      if (typeof s !== "object" || s === null || Array.isArray(s)) {
        throw new Error(`Profile skills[${i}] must be an object`);
      }
      if ("id" in s && (typeof s.id !== "string" || s.id.trim() === "")) {
        throw new Error(`Profile skills[${i}].id must be a non-empty non-whitespace string`);
      }
    });
  }
}

function readExistingConfig(configPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Config at ${configPath} must be a JSON object (got ${Array.isArray(parsed) ? "array" : typeof parsed})`);
    }
    return parsed;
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
    const sidecarPlugins = readJsonOrUndef(path.join(resolvedStateDir, "plugins.json"));
    const basePlugins = Array.isArray(sidecarPlugins) ? sidecarPlugins
      : Array.isArray(existingConfig.plugins) ? existingConfig.plugins : [];
    merged.plugins = mergeListsById(basePlugins, restored.plugins);
  }
  if (restored.skills !== undefined) {
    const sidecarSkills = readJsonOrUndef(path.join(resolvedStateDir, "skills.json"));
    const baseSkills = Array.isArray(sidecarSkills) ? sidecarSkills
      : Array.isArray(existingConfig.skills) ? existingConfig.skills : [];
    merged.skills = mergeListsById(baseSkills, restored.skills);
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

  const pid = process.pid;
  const stages = [];

  function stageWrite(filePath, content) {
    const rnd = Math.random().toString(36).slice(2, 10);
    const tmpPath = `${filePath}.tmp.${pid}.${stages.length}.${rnd}`;
    let mode = 0o600;
    try { mode = fs.statSync(filePath).mode & 0o777; } catch {}
    try {
      fs.writeFileSync(tmpPath, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
    } catch (err) {
      for (const { tmpPath: p } of stages) try { fs.unlinkSync(p); } catch {}
      throw new Error(`Failed to stage write to ${path.basename(filePath)}: ${err.message}`);
    }
    stages.push({ tmpPath, filePath, mode });
  }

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

  // Phase 1: move existing targets aside so the commit phase is atomic-rollback-safe
  const savedOrigs = [];
  try {
    for (const { filePath } of stages) {
      if (fs.existsSync(filePath) && !fs.statSync(filePath).isDirectory()) {
        const savedPath = `${filePath}.orig.${pid}.${savedOrigs.length}`;
        fs.renameSync(filePath, savedPath);
        savedOrigs.push({ filePath, savedPath });
      } else {
        savedOrigs.push({ filePath, savedPath: null });
      }
    }
  } catch (saveErr) {
    for (const { filePath, savedPath } of savedOrigs) {
      if (savedPath) try { fs.renameSync(savedPath, filePath); } catch {}
    }
    for (const { tmpPath } of stages) try { fs.unlinkSync(tmpPath); } catch {}
    throw new Error(`Import failed saving originals: ${saveErr.message}`);
  }

  // Phase 2: commit staged files
  try {
    for (const { tmpPath, filePath, mode } of stages) {
      try { fs.chmodSync(tmpPath, mode); } catch {}
      fs.renameSync(tmpPath, filePath);
    }
  } catch (commitErr) {
    for (const { filePath, savedPath } of savedOrigs) {
      if (savedPath) {
        try { fs.renameSync(savedPath, filePath); } catch {}
      } else {
        try { fs.unlinkSync(filePath); } catch {}
      }
    }
    for (const { tmpPath } of stages) try { fs.unlinkSync(tmpPath); } catch {}
    throw new Error(`Import commit failed, rolled back: ${commitErr.message}`);
  }

  // Phase 3: clean up saved originals
  for (const { savedPath } of savedOrigs) {
    if (savedPath) try { fs.unlinkSync(savedPath); } catch {}
  }

  return { dryRun: false, merged, backup };
}
