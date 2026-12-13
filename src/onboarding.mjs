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

function sanitizeTask(task) {
  const safe = {};
  for (const [k, v] of Object.entries(task)) {
    if (SECRET_FIELD_RE.test(k)) continue;
    safe[k] = v;
  }
  return safe;
}

const SKILL_DIRS = [
  (homeDir) => path.join(homeDir, ".openclaw", "skills"),
  (homeDir) => path.join(homeDir, ".claude", "skills"),
];

function listSkillsFromDir(dir) {
  if (!fs.existsSync(dir)) return [];
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => ({ name: path.basename(f, ".md"), source: dir }));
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
  const automationsPath = path.join(homeDir, ".openclaw", "automations.json");
  if (fs.existsSync(automationsPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(automationsPath, "utf8"));
      if (Array.isArray(raw)) {
        for (const task of raw) {
          asyncTasks.push(sanitizeTask(task));
        }
      }
    } catch {
      // malformed automations.json — skip
    }
  }

  return {
    workspaceDir: workspaceDir ?? null,
    skills,
    asyncTasks,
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

  // 3+ providers: independent families per role
  const workerProv = pickBestForRole(validProviders, "worker");
  roles.worker = { provider: workerProv.id, model: workerProv.model ?? undefined };

  const reviewerProv = pickBestForRole(validProviders, "reviewer", new Set([workerProv.id]));
  roles.reviewer = { provider: reviewerProv.id, model: reviewerProv.model ?? undefined };

  const pmProv = pickBestForRole(validProviders, "pm", new Set([reviewerProv.id]));
  roles.pm = { provider: pmProv.id, model: pmProv.model ?? undefined };

  const researchProv = pickBestForRole(validProviders, "research", new Set([pmProv.id]));
  roles.research = { provider: researchProv.id, model: researchProv.model ?? undefined };

  const heartbeatProv = pickBestForRole(validProviders, "heartbeat");
  roles.heartbeat = { provider: heartbeatProv.id, model: heartbeatProv.model ?? undefined };

  return { chain, roles, warning };
}

export function runWizard({ homeDir, workspaceDir, stateDir, dryRun, providers, probeResults, interactive }) {
  const validProviders = (probeResults ?? [])
    .filter((r) => r.ok)
    .map((r) => ({ id: r.id, model: r.model ?? undefined }));

  if (validProviders.length === 0) {
    const failedList = (probeResults ?? []).map((r) => `${r.id}: ${r.error ?? "auth failed"}`).join(", ");
    return {
      ok: false,
      error: `0 valid providers — at least one provider must pass auth validation. ${failedList ? `Failures: ${failedList}` : "No providers configured."}`,
    };
  }

  let matrix;
  try {
    matrix = buildRoleMatrix(validProviders);
  } catch (err) {
    return { ok: false, error: err.message };
  }

  const harnessContext = captureHarnessContext({ homeDir, workspaceDir });

  if (dryRun) {
    return { ok: true, matrix, harnessContext, dryRun: true, backupPath: null };
  }

  fs.mkdirSync(stateDir, { recursive: true });

  const configPath = path.join(stateDir, "clawsub.json");
  let backupPath = null;

  if (fs.existsSync(configPath)) {
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    backupPath = `${configPath}.${ts}.bak`;
    fs.copyFileSync(configPath, backupPath);
  }

  const existing = fs.existsSync(configPath)
    ? (() => { try { return JSON.parse(fs.readFileSync(configPath, "utf8")); } catch { return {}; } })()
    : {};

  const config = {
    ...existing,
    chain: matrix.chain,
    roles: matrix.roles,
    harnessContext,
    _wizardTs: new Date().toISOString(),
  };

  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");

  return { ok: true, matrix, harnessContext, dryRun: false, backupPath };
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
  lines.push(`Skills discovered: ${harnessContext.skills.length}`);
  lines.push(`Async tasks discovered: ${harnessContext.asyncTasks.length}`);
  if (harnessContext.workspaceDir) lines.push(`Workspace: ${harnessContext.workspaceDir}`);
  return lines.join("\n");
}
