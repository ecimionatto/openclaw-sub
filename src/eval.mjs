import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROVIDER_PRICING } from "./savings.mjs";

const PKG_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_CASES_FILE = path.join(PKG_ROOT, "evals", "default-cases.json");

const HARD_GATE_PATTERNS = [
  /model[_\s-]?not[_\s-]?found/i,
  /auth[_\s-]?expired/i,
  /authentication[_\s-]?required/i,
  /invalid[_\s-]?api[_\s-]?key/i,
  /unauthorized/i,
  /timed?\s*out/i,
];

// Same quota pool = same subscription; cross-pool diversity in fallback chain
export const QUOTA_POOL = {
  claude: "anthropic",
  codex: "openai",
  agy: "google",
  gemini: "google",
  ollama: "local",
};

// Normalize a raw provider prefix (e.g. "agy-cli", "gemini-cli") to a known QUOTA_POOL key
export function normalizeProvider(prefix) {
  if (!prefix) return prefix;
  const p = String(prefix).toLowerCase();
  if (p.startsWith("claude")) return "claude";
  if (p.startsWith("codex") || p.startsWith("openai")) return "codex";
  if (p.startsWith("agy") || p.startsWith("gemini")) return "agy";
  if (p.startsWith("ollama")) return "ollama";
  return p;
}

export function loadCases(casesFile) {
  return JSON.parse(fs.readFileSync(casesFile || DEFAULT_CASES_FILE, "utf8"));
}

export function validateCases(cases) {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new Error("eval suite must be a non-empty array of cases");
  }
  for (const c of cases) {
    if (!c.id || typeof c.id !== "string") throw new Error("each case must have a string id");
    if (!c.prompt || typeof c.prompt !== "string") throw new Error(`case ${c.id}: missing prompt`);
    if (!Array.isArray(c.rubric) || c.rubric.length === 0) throw new Error(`case ${c.id}: rubric must be a non-empty array`);
  }
}

export function validateModels(models) {
  if (!Array.isArray(models) || models.length === 0) {
    throw new Error("models must be a non-empty array");
  }
  for (const m of models) {
    if (!m.id || typeof m.id !== "string") throw new Error("each model entry must have a string id");
    if (!m.provider || typeof m.provider !== "string") throw new Error(`model ${m.id}: missing provider`);
  }
}

// Deterministic per-case assertion: each case passes (true) or fails (false).
// assertion "exact" — response must equal one rubric word (case-insensitive).
// assertion "json"  — response must be valid JSON whose top-level keys include all rubric entries.
// assertion "contains" (default) — all rubric terms must appear as substrings (AND, not OR).
export function checkCase(response, { rubric, assertion = "contains" } = {}) {
  if (!Array.isArray(rubric) || rubric.length === 0) return true;
  const text = String(response).trim();
  if (assertion === "exact") {
    return rubric.some((k) => text.toLowerCase() === String(k).toLowerCase());
  }
  if (assertion === "json") {
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
      return rubric.every((k) => String(k) in parsed);
    } catch {
      return false;
    }
  }
  const lower = text.toLowerCase();
  return rubric.every((k) => lower.includes(String(k).toLowerCase()));
}

export function isHardGated(text) {
  return HARD_GATE_PATTERNS.some((re) => re.test(String(text || "")));
}

function estimateCostUsd(provider, promptChars, responseChars) {
  const pricing = PROVIDER_PRICING[provider];
  if (!pricing) return null; // unknown pricing — not the same as zero-cost
  const CHARS_PER_TOKEN = 4;
  const inp = promptChars / CHARS_PER_TOKEN / 1_000_000;
  const out = responseChars / CHARS_PER_TOKEN / 1_000_000;
  return inp * pricing.inputPerM + out * pricing.outputPerM;
}

// Composite ranking score:
// - null cost (unknown pricing): mid-tier — cannot win solely on unknown cost
// - zero cost (local/ollama): high reward, latency still matters
// - paid: quality / cost with latency tiebreaker
export function computeScore(rubricPassRate, estimatedCostUsd, latencyMs) {
  const latencyFactor = latencyMs > 0 ? 1 / (1 + latencyMs / 60_000) : 1;
  if (estimatedCostUsd === null) {
    return rubricPassRate * 10_000 * latencyFactor;
  }
  if (estimatedCostUsd === 0) {
    return rubricPassRate * 1_000_000 * latencyFactor;
  }
  return (rubricPassRate / estimatedCostUsd) * latencyFactor;
}

export function scoreModels(models, cases, { runner } = {}) {
  if (!runner) throw new Error("runner is required");
  return models.map((model) => {
    let passedCases = 0;
    let totalCases = 0;
    let totalLatencyMs = 0;
    let totalPromptChars = 0;
    let totalResponseChars = 0;
    let available = true;
    let hardGateReason = null;

    for (const c of cases) {
      const { output = "", error = "", latencyMs = 0, exitCode = 0, timedOut = false } = runner(model, c.prompt);

      if (timedOut) {
        available = false;
        hardGateReason = `timeout after ${latencyMs}ms`;
        break;
      }
      if (exitCode !== 0) {
        available = false;
        const firstLine = String(error || output).split("\n")[0];
        hardGateReason = `exit ${exitCode}${firstLine ? ": " + firstLine : ""}`;
        break;
      }
      if (isHardGated(error) || isHardGated(output)) {
        available = false;
        hardGateReason = (error || output).split("\n")[0];
        break;
      }

      const passed = checkCase(output, c);
      totalCases++;
      passedCases += passed ? 1 : 0;
      totalLatencyMs += latencyMs;
      totalPromptChars += String(c.prompt || "").length;
      totalResponseChars += String(output).length;
    }

    if (!available) {
      return { ...model, available: false, hardGateReason, rubricPassRate: 0, latencyMs: null, estimatedCostUsd: null, score: 0 };
    }

    const rubricPassRate = totalCases > 0 ? passedCases / totalCases : 0;
    const latencyMs = totalCases > 0 ? Math.round(totalLatencyMs / totalCases) : 0;
    const estimatedCostUsd = estimateCostUsd(model.provider, totalPromptChars, totalResponseChars);
    const score = computeScore(rubricPassRate, estimatedCostUsd, latencyMs);

    return { ...model, available: true, rubricPassRate, latencyMs, estimatedCostUsd, score };
  });
}

export function recommendChain(scored) {
  const available = scored.filter((m) => m.available);
  if (available.length === 0) return { primary: null, fallbacks: [] };

  const ranked = [...available].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    // latency tiebreaker: lower is better (null sorts last)
    const la = a.latencyMs ?? Infinity;
    const lb = b.latencyMs ?? Infinity;
    return la - lb;
  });

  const primary = ranked[0];
  const primaryPool = QUOTA_POOL[primary.provider] || primary.provider;
  const usedPools = new Set([primaryPool]);
  const fallbacks = [];
  for (const m of ranked.slice(1)) {
    const pool = QUOTA_POOL[m.provider] || m.provider;
    if (!usedPools.has(pool)) {
      fallbacks.push(m);
      usedPools.add(pool);
    }
  }

  return { primary, fallbacks };
}

export function applyChain({ primary, fallbacks, homeDir } = {}) {
  if (!primary) throw new Error("No primary model to apply");
  const dir = homeDir || os.homedir();
  const ocDir = path.join(dir, ".openclaw");
  const jsonPath = path.join(ocDir, "openclaw.json");

  // Capture exact source snapshot before any writes (atomic guard)
  let sourceSnapshot = null;
  let existing = {};
  try {
    sourceSnapshot = fs.readFileSync(jsonPath, "utf8");
    existing = JSON.parse(sourceSnapshot);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }

  let backupPath = null;
  if (sourceSnapshot !== null) {
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    backupPath = path.join(ocDir, `openclaw.json.clawsub-eval-bak.${ts}`);
    // Write backup from the snapshot — not a re-read — so backup and update are always consistent
    fs.writeFileSync(backupPath, sourceSnapshot);
  }

  const agents = existing.agents && typeof existing.agents === "object" ? existing.agents : {};
  const defaults = agents.defaults && typeof agents.defaults === "object" ? agents.defaults : {};
  const model = defaults.model && typeof defaults.model === "object" ? defaults.model : {};
  const updated = {
    ...existing,
    agents: {
      ...agents,
      defaults: {
        ...defaults,
        model: {
          ...model,
          primary: primary.id,
          fallbacks: fallbacks.map((f) => f.id),
        },
      },
    },
  };

  fs.mkdirSync(ocDir, { recursive: true });
  // Atomic replacement: write to temp file then rename to avoid partial writes
  const tmpPath = jsonPath + ".clawsub-eval.tmp." + process.pid;
  fs.writeFileSync(tmpPath, JSON.stringify(updated, null, 2) + "\n");
  if (sourceSnapshot !== null) {
    try {
      const stat = fs.statSync(jsonPath);
      fs.chmodSync(tmpPath, stat.mode);
    } catch {}
  }
  fs.renameSync(tmpPath, jsonPath);

  return { jsonPath, backupPath, updated, previous: existing };
}

function parseModels(spec) {
  if (Array.isArray(spec)) return spec;
  return String(spec)
    .split(",")
    .map((s) => {
      const id = s.trim();
      const prefix = id.split("/")[0];
      const provider = normalizeProvider(prefix);
      return { id, provider };
    });
}

export function getDefaultModels(homeDir) {
  const BASE = [
    { id: "claude", provider: "claude" },
    { id: "codex", provider: "codex" },
    { id: "agy", provider: "agy" },
    { id: "ollama", provider: "ollama" },
  ];
  try {
    const jsonPath = path.join(homeDir || os.homedir(), ".openclaw", "openclaw.json");
    const cfg = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    const cfgModel = cfg?.agents?.defaults?.model || {};
    const configuredIds = [cfgModel.primary, ...(cfgModel.fallbacks || [])].filter(Boolean);
    if (configuredIds.length === 0) return BASE;
    const configuredModels = configuredIds.map((id) => ({ id, provider: normalizeProvider(id.split("/")[0]) }));
    const seen = new Set(configuredIds);
    const extra = BASE.filter((m) => !seen.has(m.id));
    return [...configuredModels, ...extra];
  } catch {
    return BASE;
  }
}

export function runEval({ casesFile, models: modelSpec, dryRun = true, apply = false, homeDir, runner } = {}) {
  const cases = loadCases(casesFile);
  validateCases(cases);

  const models = modelSpec ? parseModels(modelSpec) : getDefaultModels(homeDir);
  validateModels(models);

  if (dryRun) {
    return {
      dryRun: true,
      models: models.map((m) => m.id),
      cases: cases.map((c) => c.id),
      note: "Pass --apply to score models and apply the recommendation, or omit --dry-run.",
    };
  }

  if (!runner) throw new Error("runner is required for live scoring");

  const scored = scoreModels(models, cases, { runner });
  const recommendation = recommendChain(scored);

  let applied = null;
  if (apply) {
    if (!recommendation.primary) {
      return { dryRun: false, scored, recommendation, applied: null, error: "no eligible primary model found — cannot apply" };
    }
    applied = applyChain({ ...recommendation, homeDir });
  }

  return { dryRun: false, scored, recommendation, applied };
}
