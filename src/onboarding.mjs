import fs from "node:fs";
import path from "node:path";
import { PRESETS, effectiveLocalRamBudget, resolveOllamaModelAuto } from "./recommend.mjs";

const SECRET_FIELD_RE = /token|secret|key|password|credential|auth/i;

export function redactSecrets(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_FIELD_RE.test(k) && typeof v === "string" && v.length > 0) {
      out[k] = `${v.slice(0, 2)}***`;
    } else {
      out[k] = v;
    }
  }
  return out;
}

// Allowlist of safe scalar task fields — blocks arbitrary payloads and nested credentials
const ALLOWED_TASK_FIELDS = ["id", "name", "schedule", "type", "description", "cron", "enabled", "target"];

// A valid cron expression: 5 or 6 whitespace-separated tokens using only cron-safe chars
function isValidCronString(s) {
  if (typeof s !== "string" || s.length > 100) return false;
  const parts = s.trim().split(/\s+/);
  return parts.length >= 5 && parts.length <= 6 && parts.every((p) => /^[\d*/\-,?LWC#]+$/.test(p));
}

// A long unbroken base64/hex run is likely a credential, not a name or description
const CREDENTIAL_RE = /[A-Za-z0-9+/=_-]{40,}/;

const SAFE_TARGET_CHANNELS = new Set(["telegram", "discord", "whatsapp", "slack", "local", "cli", "email", "msteams", "teams", "webhook"]);

const SAFE_DURATION_RE = /^\d+(\.\d+)?(ms|s|m|h|d)?$/;

const SAFE_SCHEDULE_TYPES = new Set(["cron", "interval", "once", "recurring", "onetime", "daily", "weekly", "monthly"]);

function sanitizeScheduleObject(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return undefined;
  const safe = {};
  if (typeof obj.type === "string") {
    const t = obj.type.toLowerCase().trim();
    if (SAFE_SCHEDULE_TYPES.has(t)) safe.type = t;
  }
  if (typeof obj.interval === "number") {
    safe.interval = obj.interval;
  } else if (typeof obj.interval === "string" && SAFE_DURATION_RE.test(obj.interval)) {
    safe.interval = obj.interval;
  }
  if (typeof obj.everyMs === "number" && obj.everyMs > 0) safe.everyMs = obj.everyMs;
  if (typeof obj.expr === "string" && isValidCronString(obj.expr)) safe.expr = obj.expr.trim();
  if (typeof obj.cron === "string" && isValidCronString(obj.cron)) safe.cron = obj.cron.trim();
  if (typeof obj.at === "string") {
    const at = obj.at.slice(0, 30);
    if (/^\d{4}-\d{2}-\d{2}(T[\d:.Z+-]{1,25})?$/.test(at) || /^\d{2}:\d{2}(:\d{2})?$/.test(at)) {
      safe.at = at;
    }
  }
  return Object.keys(safe).length > 0 ? safe : undefined;
}

function sanitizeTask(task) {
  if (!task || typeof task !== "object" || Array.isArray(task)) return {};
  const safe = {};
  for (const k of ALLOWED_TASK_FIELDS) {
    const v = task[k];
    if (v === undefined) continue;
    if (k === "schedule") {
      if (typeof v === "string") {
        if (isValidCronString(v)) safe[k] = v.trim();
      } else if (typeof v === "object" && !Array.isArray(v)) {
        const obj = sanitizeScheduleObject(v);
        if (obj) safe[k] = obj;
      }
    } else if (k === "cron") {
      if (typeof v === "string" && isValidCronString(v)) safe[k] = v.trim();
    } else if (k === "target") {
      if (typeof v === "string") {
        const s = v.trim().toLowerCase();
        if (SAFE_TARGET_CHANNELS.has(s)) safe[k] = s;
      } else if (typeof v === "object" && !Array.isArray(v)) {
        const obj = {};
        for (const [tk, tv] of Object.entries(v)) {
          if (tk !== "channel" && tk !== "type") continue;
          if (typeof tv !== "string") continue;
          const ch = tv.toLowerCase().trim();
          if (SAFE_TARGET_CHANNELS.has(ch)) obj[tk] = ch;
        }
        if (Object.keys(obj).length > 0) safe[k] = obj;
      }
    } else if (k === "name" || k === "description") {
      if (typeof v !== "object") {
        const s = String(v).slice(0, 200);
        if (!CREDENTIAL_RE.test(s)) safe[k] = s;
      }
    } else {
      if (typeof v !== "object") safe[k] = v;
    }
  }
  return safe;
}

const SKILL_DIRS = [
  (homeDir) => path.join(homeDir, ".openclaw", "skills"),
  (homeDir) => path.join(homeDir, ".claude", "skills"),
  (homeDir) => path.join(homeDir, ".claude", "agents", "skills"),
  (homeDir) => path.join(homeDir, ".agents", "skills"),
];

function listSkillsFromDir(dir) {
  if (!fs.existsSync(dir)) return [];
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const skills = [];
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".md")) {
        skills.push({ name: path.basename(entry.name, ".md"), source: dir });
      } else if (entry.isDirectory()) {
        // Directory-layout skills: a directory containing SKILL.md
        const skillMd = path.join(dir, entry.name, "SKILL.md");
        if (fs.existsSync(skillMd)) {
          skills.push({ name: entry.name, source: path.join(dir, entry.name) });
        }
      }
    }
    return skills;
  } catch {
    return [];
  }
}

export function captureHarnessContext({ homeDir, workspaceDir }) {
  const openclawDir = path.join(homeDir, ".openclaw");

  // Resolve the OpenClaw-configured workspace and embedded automations/crons.
  // openclaw.json is the primary harness config; config.json is legacy fallback.
  let openclawWorkspace = null;
  let embeddedAutomations = null;
  let embeddedCrons = null;

  for (const cfgName of ["openclaw.json", "config.json"]) {
    const cfgPath = path.join(openclawDir, cfgName);
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      if (cfg && typeof cfg === "object") {
        if (openclawWorkspace === null) {
          if (typeof cfg.workspace === "string") {
            openclawWorkspace = cfg.workspace;
          } else if (cfg.agents?.defaults?.workspace && typeof cfg.agents.defaults.workspace === "string") {
            openclawWorkspace = cfg.agents.defaults.workspace;
          }
        }
        if (embeddedAutomations === null && Array.isArray(cfg.automations)) {
          embeddedAutomations = cfg.automations;
        }
        if (embeddedCrons === null && Array.isArray(cfg.crons)) {
          embeddedCrons = cfg.crons;
        }
      }
    } catch {
      // malformed config — skip
    }
    if (openclawWorkspace !== null && embeddedAutomations !== null && embeddedCrons !== null) break;
  }

  const effectiveWorkspaceDir = workspaceDir ?? openclawWorkspace;

  const skills = [];
  const seen = new Set();

  for (const dirFn of SKILL_DIRS) {
    for (const s of listSkillsFromDir(dirFn(homeDir))) {
      if (!seen.has(s.name)) {
        seen.add(s.name);
        skills.push(s);
      }
    }
  }

  if (effectiveWorkspaceDir) {
    for (const subdir of ["skills", path.join(".agents", "skills")]) {
      for (const s of listSkillsFromDir(path.join(effectiveWorkspaceDir, subdir))) {
        if (!seen.has(s.name)) {
          seen.add(s.name);
          skills.push(s);
        }
      }
    }
  }

  const asyncTasks = [];
  const cronJobs = [];

  function scheduleToString(s) {
    if (typeof s === 'string') return isValidCronString(s) ? s : null;
    if (s && typeof s === 'object') {
      if (typeof s.cron === 'string' && isValidCronString(s.cron)) return s.cron;
      if (typeof s.expr === 'string' && isValidCronString(s.expr)) return s.expr;
      if (typeof s.everyMs === 'number' && s.everyMs > 0) return 'every ' + s.everyMs + 'ms';
      if (typeof s.interval === 'number' && s.interval > 0) return 'every ' + s.interval + 'ms';
      if (typeof s.interval === 'string') return s.interval.slice(0, 50);
    }
    return null;
  }

  function ingestAutomations(raw) {
    if (!Array.isArray(raw)) return;
    for (const task of raw) {
      const safe = sanitizeTask(task);
      asyncTasks.push(safe);
      const sched = scheduleToString(safe.schedule) ?? (typeof safe.cron === 'string' ? safe.cron : null);
      if (sched) {
        cronJobs.push({ id: safe.id, name: safe.name, schedule: sched, ...(safe.target !== undefined ? { target: safe.target } : {}) });
      }
    }
  }

  function ingestCrons(raw) {
    if (!Array.isArray(raw)) return;
    for (const job of raw) {
      const safe = sanitizeTask(job);
      const sched = scheduleToString(safe.schedule) ?? (typeof safe.cron === 'string' ? safe.cron : null);
      if (sched && safe.id && !cronJobs.some((j) => j.id === safe.id)) {
        cronJobs.push({ id: safe.id, name: safe.name, schedule: sched, ...(safe.target !== undefined ? { target: safe.target } : {}) });
      }
    }
  }

  // Prefer embedded arrays from openclaw.json; fall back to dedicated files
  if (embeddedAutomations) {
    ingestAutomations(embeddedAutomations);
  } else {
    const automationsPath = path.join(openclawDir, "automations.json");
    if (fs.existsSync(automationsPath)) {
      try { ingestAutomations(JSON.parse(fs.readFileSync(automationsPath, "utf8"))); } catch { /* skip */ }
    }
  }

  if (embeddedCrons) {
    ingestCrons(embeddedCrons);
  } else {
    const cronsPath = path.join(openclawDir, "crons.json");
    if (fs.existsSync(cronsPath)) {
      try { ingestCrons(JSON.parse(fs.readFileSync(cronsPath, "utf8"))); } catch { /* skip */ }
    }
  }

  // Also check ~/.openclaw/cron/jobs.json (jobs-array layout used by some OpenClaw versions)
  const cronJobsPath = path.join(openclawDir, "cron", "jobs.json");
  if (fs.existsSync(cronJobsPath)) {
    try {
      const cronData = JSON.parse(fs.readFileSync(cronJobsPath, "utf8"));
      ingestCrons(Array.isArray(cronData.jobs) ? cronData.jobs : Array.isArray(cronData) ? cronData : []);
    } catch { /* skip */ }
  }

  return {
    workspaceDir: effectiveWorkspaceDir ?? null,
    skills,
    asyncTasks,
    cronJobs,
  };
}

// Per-provider tiered model names: strong (high-capability) and fast (low-latency/cheap)
export const TIERED_PROVIDER_MODELS = {
  claude:  { strong: "claude-sonnet-4-5", fast: "claude-haiku-4-5" },
  codex:   { strong: "gpt-4o",            fast: "gpt-4o-mini" },
  agy:     { strong: "gemini-2.0-pro",    fast: "gemini-2.0-flash" },
  ollama:  { strong: "llama3.2",          fast: "llama3.2:1b" },
};

// Priority order: worker prefers strong reasoning, heartbeat prefers fast/cheap
const PROVIDER_TIER = {
  claude: { worker: 1, reviewer: 1, pm: 1, research: 1, heartbeat: 3 },
  codex: { worker: 2, reviewer: 2, pm: 2, research: 2, heartbeat: 2 },
  agy: { worker: 3, reviewer: 3, pm: 3, research: 3, heartbeat: 1 },
  ollama: { worker: 4, reviewer: 4, pm: 4, research: 4, heartbeat: 2 },
};

const ROLES = ["worker", "reviewer", "pm", "research", "heartbeat"];

// Score a provider for a given role by verified capability (lower = better).
// Verification results override static tier: a strong-verified provider outranks a fast-only
// provider for worker; a fast-verified provider outranks a strong-only for heartbeat.
function verifiedScore(p, role) {
  const vm = p.verifiedModels;
  if (!vm) return 50;
  if (role === "heartbeat") {
    if (vm.fast) return 0;
    if (vm.strong) return 1;
    return 50;
  }
  if (vm.strong) return 0;
  if (vm.fast) return 1;
  return 50;
}

// Select the model from a provider appropriate for the given role.
function pickModelForRole(p, role) {
  const vm = p.verifiedModels;
  if (role === "heartbeat") return vm?.fast ?? vm?.strong ?? p.model ?? undefined;
  return vm?.strong ?? vm?.fast ?? p.model ?? undefined;
}

function pickBestForRole(providers, role, exclude = new Set()) {
  const candidates = providers.filter((p) => !exclude.has(p.id));
  // When every candidate is excluded, fall back to the full set rather than blindly returning
  // the first provider — still pick the one with the best tier score for this role.
  const pool = candidates.length > 0 ? candidates : providers;
  return pool.reduce((best, p) => {
    const bs = verifiedScore(best, role) * 100 + ((PROVIDER_TIER[best.id] ?? {})[role] ?? 99);
    const ps = verifiedScore(p, role) * 100 + ((PROVIDER_TIER[p.id] ?? {})[role] ?? 99);
    return ps < bs ? p : best;
  });
}

export function buildRoleMatrix(validProviders) {
  if (!validProviders || validProviders.length === 0) {
    throw new Error("at least one valid provider is required to build a role matrix");
  }

  const chain = [...validProviders]
    .sort((a, b) => {
      const as = verifiedScore(a, "worker") * 100 + ((PROVIDER_TIER[a.id] ?? {})["worker"] ?? 99);
      const bs = verifiedScore(b, "worker") * 100 + ((PROVIDER_TIER[b.id] ?? {})["worker"] ?? 99);
      return as - bs;
    })
    .map((p) => {
      const m = pickModelForRole(p, "worker");
      return { provider: p.id, ...(m ? { model: m } : {}), optional: false };
    });

  let warning = null;
  const roles = {};

  if (validProviders.length === 1) {
    warning = `Only 1 provider configured (${validProviders[0].id}). Add a second provider for cross-provider failover redundancy.`;
    const p = validProviders[0];
    const tiered = TIERED_PROVIDER_MODELS[p.id];
    const hasVerification = p.verifiedModels != null;
    const verifiedStrong = p.verifiedModels?.strong ?? null;
    const verifiedFast = p.verifiedModels?.fast ?? null;
    // When verification was performed: never substitute an unverified tier — use fast for all roles if strong failed.
    // When no verification info: fall back to tiered defaults.
    const strongModel = hasVerification
      ? (verifiedStrong ?? verifiedFast ?? p.model ?? null)
      : (p.model ?? tiered?.strong ?? null);
    const fastModel = hasVerification
      ? (verifiedFast ?? verifiedStrong ?? p.model ?? null)
      : (tiered?.fast ?? p.model ?? null);
    for (const role of ROLES) {
      const model = role === "heartbeat" ? fastModel : strongModel;
      roles[role] = { chain: [{ provider: p.id, ...(model ? { model } : {}) }] };
    }
    return { chain, roles, warning };
  }

  function roleEntry(prov, role) {
    const model = pickModelForRole(prov, role);
    return { chain: [{ provider: prov.id, ...(model ? { model } : {}) }] };
  }

  if (validProviders.length === 2) {
    const workerProv = pickBestForRole(validProviders, "worker");
    const reviewerProv = validProviders.find((p) => p.id !== workerProv.id) ?? validProviders[1];
    roles.worker = roleEntry(workerProv, "worker");
    roles.reviewer = roleEntry(reviewerProv, "reviewer");
    roles.pm = roleEntry(workerProv, "pm");
    roles.research = roleEntry(reviewerProv, "research");
    const heartbeatProv = pickBestForRole(validProviders, "heartbeat");
    roles.heartbeat = roleEntry(heartbeatProv, "heartbeat");
    return { chain, roles, warning };
  }

  // 3+ providers: each role gets its own independent provider family
  const workerProv = pickBestForRole(validProviders, "worker");
  roles.worker = roleEntry(workerProv, "worker");

  const reviewerProv = pickBestForRole(validProviders, "reviewer", new Set([workerProv.id]));
  roles.reviewer = roleEntry(reviewerProv, "reviewer");

  // pm excludes worker AND reviewer for independent fallback ordering
  const pmProv = pickBestForRole(validProviders, "pm", new Set([workerProv.id, reviewerProv.id]));
  roles.pm = roleEntry(pmProv, "pm");

  // research excludes worker, reviewer, AND pm; when all 3 providers are exhausted, picks the
  // best-tier provider from the full set rather than falling back to index 0
  const researchProv = pickBestForRole(
    validProviders,
    "research",
    new Set([workerProv.id, reviewerProv.id, pmProv.id])
  );
  roles.research = roleEntry(researchProv, "research");

  const heartbeatProv = pickBestForRole(validProviders, "heartbeat");
  roles.heartbeat = roleEntry(heartbeatProv, "heartbeat");

  return { chain, roles, warning };
}

// Pure planning phase — no FS writes
export function planWizard({ homeDir, workspaceDir, probeResults, preset, presetOpts = {} }) {
  const validProviders = (probeResults ?? [])
    .filter((r) => r.ok)
    .map((r) => ({ id: r.id, model: r.model ?? undefined, verifiedModels: r.verifiedModels ?? null }));

  if (validProviders.length === 0) {
    // Use only safe IDs in the diagnostic, never raw probe error strings
    const failedList = (probeResults ?? []).map((r) => `${r.id}: auth failed`).join(", ");
    // Still build a skeleton matrix so callers can emit a preview line before the error
    const skeletonChain = (probeResults ?? []).map((r) => ({ provider: r.id, optional: true }));
    const skeletonMatrix = { chain: skeletonChain, roles: {}, warning: "No providers authenticated — skeleton matrix only" };
    const harnessContext = captureHarnessContext({ homeDir, workspaceDir });
    return {
      ok: false,
      error: `0 valid providers — at least one provider must pass auth validation.${failedList ? ` Failures: ${failedList}` : " No providers configured."}`,
      matrix: skeletonMatrix,
      harnessContext,
    };
  }

  let matrix;
  if (preset && PRESETS[preset]) {
    const presetDef = PRESETS[preset];
    const supportedLocal = validProviders.filter((v) => presetDef.supportedProviders.includes(v.id));
    if (supportedLocal.length === 0) {
      return { ok: false, error: `${preset} preset requires at least one of: ${presetDef.supportedProviders.join(", ")}` };
    }
    const resolvedOpts = preset === "local-open-weights"
      ? { ...presetOpts, freeRamBytes: presetOpts.freeRamBytes ?? undefined }
      : presetOpts;
    const roles = presetDef.buildRoles(supportedLocal, undefined, resolvedOpts);
    const chain = supportedLocal.map((v) => ({ provider: v.id, optional: false, failover: false }));
    matrix = { chain, roles };
  } else {
    try {
      matrix = buildRoleMatrix(validProviders);
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  const harnessContext = captureHarnessContext({ homeDir, workspaceDir });
  return { ok: true, matrix, harnessContext };
}

function writeWizardConfig({ stateDir, matrix, harnessContext, workspaceDir }) {
  fs.mkdirSync(stateDir, { recursive: true });

  const configPath = path.join(stateDir, "clawsub.json");
  let backupPath = null;

  if (fs.existsSync(configPath)) {
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const base = `${configPath}.${ts}`;
    backupPath = `${base}.bak`;
    try {
      fs.copyFileSync(configPath, backupPath, fs.constants.COPYFILE_EXCL);
    } catch {
      // Exclusive create failed (collision) — add random suffix
      backupPath = `${base}.${Math.random().toString(36).slice(2, 8)}.bak`;
      fs.copyFileSync(configPath, backupPath);
    }
  }

  const existing = (() => {
    try {
      return fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, "utf8")) : {};
    } catch {
      return {};
    }
  })();

  const config = {
    ...existing,
    chain: matrix.chain,
    roles: matrix.roles,
    // Ensure the generated fallback chain is active even if a preexisting failover:false was present
    failover: true,
    workspace: harnessContext.workspaceDir ?? workspaceDir ?? null,
    harnessContext,
    _wizardTs: new Date().toISOString(),
  };

  // Atomic replace: use a process-unique tmp file so concurrent wizard runs never share the same
  // temp path, then rename so an interrupted write cannot corrupt the active config.
  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2) + "\n", "utf8");
    fs.renameSync(tmpPath, configPath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }

  return { backupPath };
}

export function runWizard({ homeDir, workspaceDir, stateDir, dryRun, providers, probeResults, interactive, plan: existingPlan, preset, presetOpts }) {
  // Accept a pre-computed plan to ensure the written config matches the preview shown to the user.
  const plan = existingPlan ?? planWizard({ homeDir, workspaceDir, probeResults, preset, presetOpts });
  if (!plan.ok) return plan;

  if (dryRun) {
    return { ok: true, matrix: plan.matrix, harnessContext: plan.harnessContext, dryRun: true, backupPath: null };
  }

  try {
    const { backupPath } = writeWizardConfig({
      stateDir,
      matrix: plan.matrix,
      harnessContext: plan.harnessContext,
      workspaceDir,
    });
    return { ok: true, matrix: plan.matrix, harnessContext: plan.harnessContext, dryRun: false, backupPath };
  } catch (err) {
    return { ok: false, error: `Config write failed: ${err.message}` };
  }
}

export function formatWizardPreview({ matrix, harnessContext, dryRun }) {
  const lines = [];
  lines.push(dryRun ? "--- Wizard Preview (dry-run) ---" : "--- Wizard Plan ---");
  lines.push(`Chain: ${matrix.chain.map((e) => e.provider).join(" → ")}`);
  if (matrix.warning) lines.push(`Warning: ${matrix.warning}`);
  lines.push("Roles:");
  for (const [role, cfg] of Object.entries(matrix.roles)) {
    const entry = cfg.chain?.[0] ?? cfg;
    lines.push(`  ${role.padEnd(10)}: ${entry.provider}${entry.model ? `:${entry.model}` : ""}`);
  }
  const skillNames = harnessContext.skills.map((s) => s.name);
  lines.push(`Skills (${harnessContext.skills.length}): ${skillNames.length ? skillNames.join(", ") : "none"}`);
  const taskNames = harnessContext.asyncTasks.map((t) => {
    const base = t.name ?? t.id ?? "?";
    const target = typeof t.target === "string" ? t.target : (t.target && typeof t.target === "object" ? JSON.stringify(t.target) : null);
    return target ? `${base} (target: ${target})` : base;
  });
  lines.push(`Async tasks (${harnessContext.asyncTasks.length}): ${taskNames.length ? taskNames.join(", ") : "none"}`);
  if (harnessContext.cronJobs?.length) {
    lines.push(
      `Cron jobs: ${harnessContext.cronJobs.map((j) => {
        const target = j.target
          ? ` → ${typeof j.target === 'string' ? j.target : JSON.stringify(j.target)}`
          : '';
        return `${j.name ?? j.id} (${j.schedule}${target})`;
      }).join(", ")}`
    );
  }
  if (harnessContext.workspaceDir) lines.push(`Workspace: ${harnessContext.workspaceDir}`);
  return lines.join("\n");
}
