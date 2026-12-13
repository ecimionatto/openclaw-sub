import fs from "node:fs";
import path from "node:path";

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
const ALLOWED_TASK_FIELDS = ["id", "name", "schedule", "type", "description", "cron", "enabled"];

function sanitizeTask(task) {
  if (!task || typeof task !== "object" || Array.isArray(task)) return {};
  const safe = {};
  for (const k of ALLOWED_TASK_FIELDS) {
    const v = task[k];
    if (v !== undefined && typeof v !== "object") {
      safe[k] = v;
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

  if (workspaceDir) {
    for (const subdir of ["skills", path.join(".agents", "skills")]) {
      for (const s of listSkillsFromDir(path.join(workspaceDir, subdir))) {
        if (!seen.has(s.name)) {
          seen.add(s.name);
          skills.push(s);
        }
      }
    }
  }

  const asyncTasks = [];
  const cronJobs = [];
  const openclawDir = path.join(homeDir, ".openclaw");
  const automationsPath = path.join(openclawDir, "automations.json");
  if (fs.existsSync(automationsPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(automationsPath, "utf8"));
      if (Array.isArray(raw)) {
        for (const task of raw) {
          const safe = sanitizeTask(task);
          asyncTasks.push(safe);
          const sched = safe.schedule ?? safe.cron;
          if (sched) {
            cronJobs.push({ id: safe.id, name: safe.name, schedule: sched });
          }
        }
      }
    } catch {
      // malformed automations.json — skip
    }
  }

  // Capture OpenClaw harness workspace from its config file
  let openclawWorkspace = null;
  const harnessConfigPath = path.join(openclawDir, "config.json");
  if (fs.existsSync(harnessConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(harnessConfigPath, "utf8"));
      if (cfg && typeof cfg === "object" && typeof cfg.workspace === "string") {
        openclawWorkspace = cfg.workspace;
      }
    } catch {
      // malformed harness config — skip
    }
  }

  return {
    workspaceDir: workspaceDir ?? openclawWorkspace ?? null,
    skills,
    asyncTasks,
    cronJobs,
  };
}

// Priority order: worker prefers strong reasoning, heartbeat prefers fast/cheap
const PROVIDER_TIER = {
  claude: { worker: 1, reviewer: 1, pm: 1, research: 1, heartbeat: 3 },
  codex: { worker: 2, reviewer: 2, pm: 2, research: 2, heartbeat: 2 },
  agy: { worker: 3, reviewer: 3, pm: 3, research: 3, heartbeat: 1 },
  ollama: { worker: 4, reviewer: 4, pm: 4, research: 4, heartbeat: 2 },
};

const ROLES = ["worker", "reviewer", "pm", "research", "heartbeat"];

function pickBestForRole(providers, role, exclude = new Set()) {
  const candidates = providers.filter((p) => !exclude.has(p.id));
  if (candidates.length === 0) return providers[0];
  return candidates.reduce((best, p) => {
    const bt = (PROVIDER_TIER[best.id] ?? {})[role] ?? 99;
    const pt = (PROVIDER_TIER[p.id] ?? {})[role] ?? 99;
    return pt < bt ? p : best;
  });
}

export function buildRoleMatrix(validProviders) {
  if (!validProviders || validProviders.length === 0) {
    throw new Error("at least one valid provider is required to build a role matrix");
  }

  const chain = validProviders.map((p) => ({
    provider: p.id,
    model: p.model ?? undefined,
    optional: false,
  }));

  let warning = null;
  const roles = {};

  if (validProviders.length === 1) {
    warning = `Only 1 provider configured (${validProviders[0].id}). Add a second provider for cross-provider failover redundancy.`;
    for (const role of ROLES) {
      roles[role] = { provider: validProviders[0].id, model: validProviders[0].model ?? undefined };
    }
    return { chain, roles, warning };
  }

  if (validProviders.length === 2) {
    const workerProv = pickBestForRole(validProviders, "worker");
    const reviewerProv = validProviders.find((p) => p.id !== workerProv.id) ?? validProviders[1];
    roles.worker = { provider: workerProv.id, model: workerProv.model ?? undefined };
    roles.reviewer = { provider: reviewerProv.id, model: reviewerProv.model ?? undefined };
    roles.pm = { provider: workerProv.id, model: workerProv.model ?? undefined };
    roles.research = { provider: reviewerProv.id, model: reviewerProv.model ?? undefined };
    const heartbeatProv = pickBestForRole(validProviders, "heartbeat");
    roles.heartbeat = { provider: heartbeatProv.id, model: heartbeatProv.model ?? undefined };
    return { chain, roles, warning };
  }

  // 3+ providers: each role gets its own independent provider family
  const workerProv = pickBestForRole(validProviders, "worker");
  roles.worker = { provider: workerProv.id, model: workerProv.model ?? undefined };

  const reviewerProv = pickBestForRole(validProviders, "reviewer", new Set([workerProv.id]));
  roles.reviewer = { provider: reviewerProv.id, model: reviewerProv.model ?? undefined };

  // pm excludes worker AND reviewer for independent fallback ordering
  const pmProv = pickBestForRole(validProviders, "pm", new Set([workerProv.id, reviewerProv.id]));
  roles.pm = { provider: pmProv.id, model: pmProv.model ?? undefined };

  // research excludes worker, reviewer, AND pm for independent fallback ordering
  const researchProv = pickBestForRole(
    validProviders,
    "research",
    new Set([workerProv.id, reviewerProv.id, pmProv.id])
  );
  roles.research = { provider: researchProv.id, model: researchProv.model ?? undefined };

  const heartbeatProv = pickBestForRole(validProviders, "heartbeat");
  roles.heartbeat = { provider: heartbeatProv.id, model: heartbeatProv.model ?? undefined };

  return { chain, roles, warning };
}

// Pure planning phase — no FS writes
export function planWizard({ homeDir, workspaceDir, probeResults }) {
  const validProviders = (probeResults ?? [])
    .filter((r) => r.ok)
    .map((r) => ({ id: r.id, model: r.model ?? undefined }));

  if (validProviders.length === 0) {
    const failedList = (probeResults ?? [])
      .map((r) => `${r.id}: ${r.error ?? "auth failed"}`)
      .join(", ");
    return {
      ok: false,
      error: `0 valid providers — at least one provider must pass auth validation.${failedList ? ` Failures: ${failedList}` : " No providers configured."}`,
    };
  }

  let matrix;
  try {
    matrix = buildRoleMatrix(validProviders);
  } catch (err) {
    return { ok: false, error: err.message };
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

  // Atomic replace: write to temp then rename so an interrupted write cannot corrupt the active config
  const tmpPath = `${configPath}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2) + "\n", "utf8");
    fs.renameSync(tmpPath, configPath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }

  return { backupPath };
}

export function runWizard({ homeDir, workspaceDir, stateDir, dryRun, providers, probeResults, interactive }) {
  const plan = planWizard({ homeDir, workspaceDir, probeResults });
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
    lines.push(`  ${role.padEnd(10)}: ${cfg.provider}${cfg.model ? `:${cfg.model}` : ""}`);
  }
  const skillNames = harnessContext.skills.map((s) => s.name);
  lines.push(`Skills (${harnessContext.skills.length}): ${skillNames.length ? skillNames.join(", ") : "none"}`);
  const taskNames = harnessContext.asyncTasks.map((t) => t.name ?? t.id ?? "?");
  lines.push(`Async tasks (${harnessContext.asyncTasks.length}): ${taskNames.length ? taskNames.join(", ") : "none"}`);
  if (harnessContext.cronJobs?.length) {
    lines.push(
      `Cron jobs: ${harnessContext.cronJobs.map((j) => `${j.name ?? j.id} (${j.schedule})`).join(", ")}`
    );
  }
  if (harnessContext.workspaceDir) lines.push(`Workspace: ${harnessContext.workspaceDir}`);
  return lines.join("\n");
}
