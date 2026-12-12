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

// Same quota pool = same subscription, so we want cross-pool diversity in the fallback chain.
export const QUOTA_POOL = {
  claude: "anthropic",
  codex: "openai",
  agy: "google",
  gemini: "google",
  ollama: "local",
};

export const DEFAULT_MODELS = [
  { id: "claude", provider: "claude" },
  { id: "codex", provider: "codex" },
  { id: "agy", provider: "agy" },
  { id: "ollama", provider: "ollama" },
];

export function loadCases(casesFile) {
  return JSON.parse(fs.readFileSync(casesFile || DEFAULT_CASES_FILE, "utf8"));
}

export function checkRubric(response, rubric) {
  if (!Array.isArray(rubric) || rubric.length === 0) return 1;
  const lower = String(response).toLowerCase();
  return rubric.filter((k) => lower.includes(String(k).toLowerCase())).length / rubric.length;
}

export function isHardGated(text) {
  return HARD_GATE_PATTERNS.some((re) => re.test(String(text || "")));
}

function estimateCostUsd(provider, promptChars, responseChars) {
  const pricing = PROVIDER_PRICING[provider];
  if (!pricing) return null;
  const CHARS_PER_TOKEN = 4;
  const inp = promptChars / CHARS_PER_TOKEN / 1_000_000;
  const out = responseChars / CHARS_PER_TOKEN / 1_000_000;
  return inp * pricing.inputPerM + out * pricing.outputPerM;
}

export function scoreModels(models, cases, { runner } = {}) {
  if (!runner) throw new Error("runner is required");
  return models.map((model) => {
    let rubricNumerator = 0;
    let rubricDenominator = 0;
    let totalLatencyMs = 0;
    let totalPromptChars = 0;
    let totalResponseChars = 0;
    let available = true;
    let hardGateReason = null;

    for (const c of cases) {
      const { output = "", error = "", latencyMs = 0 } = runner(model, c.prompt);

      if (isHardGated(error) || isHardGated(output)) {
        available = false;
        hardGateReason = error || output;
        break;
      }

      const rubricLen = Array.isArray(c.rubric) ? c.rubric.length : 0;
      rubricNumerator += checkRubric(output, c.rubric) * rubricLen;
      rubricDenominator += rubricLen;
      totalLatencyMs += latencyMs;
      totalPromptChars += String(c.prompt || "").length;
      totalResponseChars += String(output).length;
    }

    if (!available) {
      return { ...model, available: false, hardGateReason, rubricPassRate: 0, latencyMs: null, estimatedCostUsd: null, score: 0 };
    }

    const rubricPassRate = rubricDenominator > 0 ? rubricNumerator / rubricDenominator : 0;
    const latencyMs = cases.length > 0 ? Math.round(totalLatencyMs / cases.length) : 0;
    const estimatedCostUsd = estimateCostUsd(model.provider, totalPromptChars, totalResponseChars);

    // Quality-per-cost: $0 providers (ollama) get max benefit from their quality
    const costForScore = !estimatedCostUsd || estimatedCostUsd === 0 ? 1e-9 : estimatedCostUsd;
    const score = rubricPassRate / costForScore;

    return { ...model, available: true, rubricPassRate, latencyMs, estimatedCostUsd, score };
  });
}

export function recommendChain(scored) {
  const available = scored.filter((m) => m.available);
  if (available.length === 0) return { primary: null, fallbacks: [] };

  const ranked = [...available].sort((a, b) => b.score - a.score);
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

  let existing = {};
  try {
    existing = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }

  let backupPath = null;
  if (fs.existsSync(jsonPath)) {
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    backupPath = path.join(ocDir, `openclaw.json.clawsub-eval-bak.${ts}`);
    fs.copyFileSync(jsonPath, backupPath);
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
  fs.writeFileSync(jsonPath, JSON.stringify(updated, null, 2) + "\n");

  return { jsonPath, backupPath, updated };
}

function parseModels(spec) {
  if (Array.isArray(spec)) return spec;
  return String(spec)
    .split(",")
    .map((s) => {
      const id = s.trim();
      const provider = id.split("/")[0];
      return { id, provider };
    });
}

export function runEval({ casesFile, models: modelSpec, dryRun = true, apply = false, homeDir, runner } = {}) {
  const cases = loadCases(casesFile);
  const models = modelSpec ? parseModels(modelSpec) : DEFAULT_MODELS;

  if (dryRun) {
    return {
      dryRun: true,
      models: models.map((m) => m.id),
      cases: cases.map((c) => c.id),
      note: "Re-run without --dry-run (or with --apply) to score models and get recommendations.",
    };
  }

  const scored = scoreModels(models, cases, { runner });
  const recommendation = recommendChain(scored);

  let applied = null;
  if (apply && recommendation.primary) {
    applied = applyChain({ ...recommendation, homeDir });
  }

  return { dryRun: false, scored, recommendation, applied };
}
