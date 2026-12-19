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

// Subset used to gate stderr on successful exits — excludes "timed out" and bare "unauthorized" which are benign in diagnostics
const HARD_GATE_STDERR_ON_SUCCESS = [
  /model[_\s-]?not[_\s-]?found/i,
  /auth[_\s-]?expired/i,
  /authentication[_\s-]?required/i,
  /invalid[_\s-]?api[_\s-]?key/i,
];

// Exact recognized provider error codes — matched case-insensitively in structured failure records only
const KNOWN_PROVIDER_FAILURE_CODES = new Set([
  "model_not_found",
  "auth_expired",
  "authentication_required",
  "invalid_api_key",
  "unauthorized",
]);

// Baselines for cost-normalized scoring
const ZERO_COST_BASELINE_USD = 0.05;   // local ≈ $0.05/run paid equivalent (ensures 1/5 local never beats 5/5 paid at ≤$0.051)
const UNKNOWN_COST_BASELINE_USD = 1e9; // unknown pricing → quality-only tier, always ranks below any known-cost model
export const MIN_QUALITY_GATE = 0.5;   // minimum rubricPassRate for primary recommendation eligibility

// Same quota pool = same subscription; cross-pool diversity in fallback chain
export const QUOTA_POOL = {
  claude: "anthropic",
  codex: "openai",
  agy: "google",
  gemini: "google",
  ollama: "local",
};

// Exact raw prefixes accepted in model IDs — must match one of these literally (case-sensitive, exact)
const VALID_RAW_PREFIXES = new Set(["anthropic", "claude", "codex", "openai", "agy", "agy-cli", "gemini", "gemini-cli", "ollama"]);

// Normalize a raw provider prefix (e.g. "agy-cli", "gemini-cli", "anthropic") to a known QUOTA_POOL key
export function normalizeProvider(prefix) {
  if (!prefix) return prefix;
  const p = String(prefix).toLowerCase();
  if (p.startsWith("anthropic") || p.startsWith("claude")) return "claude";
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
    if (!m.id.includes("/")) throw new Error(`model ${m.id}: id must be in provider/model format (e.g. claude/sonnet), not a bare id`);
    const rawPrefix = m.id.split("/")[0]; // exact case — no toLowerCase
    const suffixParts = m.id.split("/").slice(1);
    if (/\s/.test(m.id)) throw new Error(`model ${m.id}: id must not contain whitespace`);
    if (m.id.includes("\0")) throw new Error(`model ${m.id}: id must not contain NUL bytes`);
    if (suffixParts.length === 0 || suffixParts.some((s) => s === "" || s.trim() === "")) throw new Error(`model ${m.id}: model suffix after '/' cannot be empty or contain empty segments`);
    const isOllamaId = normalizeProvider(rawPrefix) === "ollama";
    const suffixRegex = isOllamaId ? /^[a-zA-Z0-9._-]+(?::[a-zA-Z0-9._-]+)?$/ : /^[a-zA-Z0-9._-]+$/;
    if (suffixParts.some((s) => !suffixRegex.test(s))) throw new Error(`model ${m.id}: model suffix segments must contain only alphanumeric, dot, hyphen, or underscore characters`);
    if (!VALID_RAW_PREFIXES.has(rawPrefix)) throw new Error(`model ${m.id}: unrecognized provider prefix "${rawPrefix}" — use one of: ${[...VALID_RAW_PREFIXES].join(", ")}`);
    if (!m.provider || typeof m.provider !== "string") throw new Error(`model ${m.id}: missing provider`);
    const normalizedProv = normalizeProvider(m.provider);
    if (!(normalizedProv in QUOTA_POOL)) throw new Error(`model ${m.id}: unrecognized provider "${m.provider}"`);
    const normalizedPrefix = normalizeProvider(rawPrefix);
    if (normalizedProv !== normalizedPrefix) throw new Error(`model ${m.id}: provider field "${m.provider}" disagrees with id prefix "${rawPrefix}"`);
  }
}

// Deterministic per-case assertion: each case passes (true) or fails (false).
// assertion "exact" — response must equal one rubric word (case-insensitive).
// assertion "json"  — response must be valid JSON; rubric entries of "key" check presence,
//                     "key=value" check presence and string value equality.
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
      const rubricKeys = rubric.map((k) => {
        const s = String(k);
        const eqIdx = s.indexOf("=");
        return eqIdx < 0 ? s : s.slice(0, eqIdx);
      });
      if (new Set(rubricKeys).size !== rubricKeys.length) return false; // duplicate keys
      const parsedKeys = Object.keys(parsed);
      if (parsedKeys.length !== rubricKeys.length) return false;
      if (!rubricKeys.every((k) => Object.hasOwn(parsed, k))) return false;
      return rubric.every((k) => {
        const s = String(k);
        const eqIdx = s.indexOf("=");
        if (eqIdx < 0) return Object.hasOwn(parsed, s);
        const key = s.slice(0, eqIdx);
        const val = s.slice(eqIdx + 1);
        return Object.hasOwn(parsed, key) && typeof parsed[key] === "string" && parsed[key] === val;
      });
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

// Extract exact error code from a recognized provider failure record (e.g. {"error":"auth_expired"}).
// Returns the matched code string from KNOWN_PROVIDER_FAILURE_CODES, or null if not a recognized record.
// Checks parsed.error (string or object with .code) then parsed.failure (string).
// Does NOT match substrings — only exact known codes so benign messages like "recovered from auth_expired" are not gated.
function extractStructuredFailureCode(text) {
  const t = String(text || "").trim();
  if (!t.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(t);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (Object.hasOwn(parsed, "error")) {
      const e = parsed.error;
      if (typeof e === "string") {
        const norm = e.toLowerCase().replace(/[-\s]/g, "_");
        if (KNOWN_PROVIDER_FAILURE_CODES.has(norm)) return norm;
      }
      if (e && typeof e === "object" && !Array.isArray(e)) {
        const code = typeof e.code === "string" ? e.code.toLowerCase().replace(/[-\s]/g, "_") : "";
        if (code && KNOWN_PROVIDER_FAILURE_CODES.has(code)) return code;
      }
    }
    if (Object.hasOwn(parsed, "failure")) {
      const f = parsed.failure;
      if (typeof f === "string") {
        const norm = f.toLowerCase().replace(/[-\s]/g, "_");
        if (KNOWN_PROVIDER_FAILURE_CODES.has(norm)) return norm;
      }
    }
    return null;
  } catch {
    return null;
  }
}

// Detect structured provider failure records emitted on stdout/stderr
function isStructuredProviderFailure(text) {
  return extractStructuredFailureCode(text) !== null;
}

// Classify provider failure without exposing raw credentials or response content.
// Derives reason from matched error record first to avoid multi-field ambiguity.
function classifyFailure(text) {
  const t = String(text || "");
  const structuredCode = extractStructuredFailureCode(t);
  if (structuredCode) return structuredCode;
  if (/model[_\s-]?not[_\s-]?found/i.test(t)) return "model_not_found";
  if (/auth[_\s-]?expired|authentication[_\s-]?required|invalid[_\s-]?api[_\s-]?key|unauthorized/i.test(t)) return "auth_failed";
  if (/timed?\s*out/i.test(t)) return "timeout";
  const spawnMatch = t.match(/^spawn failed: ([A-Z0-9]+)/);
  if (spawnMatch) return `spawn_${spawnMatch[1].toLowerCase()}`;
  const signalMatch = t.match(/^signal: ([A-Z0-9]+)/i);
  if (signalMatch) return `signal_${signalMatch[1].toLowerCase()}`;
  return "provider_error";
}

function estimateCostUsd(provider, promptChars, responseChars) {
  const pricing = PROVIDER_PRICING[provider];
  if (!pricing) return null; // unknown pricing — not the same as zero-cost
  const CHARS_PER_TOKEN = 4;
  const inp = promptChars / CHARS_PER_TOKEN / 1_000_000;
  const out = responseChars / CHARS_PER_TOKEN / 1_000_000;
  return inp * pricing.inputPerM + out * pricing.outputPerM;
}

// Composite ranking score: cost-normalized quality with latency tiebreaker.
// All cost tiers use the same quality/cost formula with defined baselines:
//   zero cost (local): ZERO_COST_BASELINE_USD — rewards local over expensive paid, not over cheap paid
//   unknown pricing:   UNKNOWN_COST_BASELINE_USD — quality-only tier, lowest priority
//   paid:              actual estimated cost
export function computeScore(rubricPassRate, estimatedCostUsd, latencyMs) {
  const latencyFactor = latencyMs > 0 ? 1 / (1 + latencyMs / 60_000) : 1;
  // zero-cost and unknown-cost: score reflects quality × latency only; no synthetic price denominator
  if (estimatedCostUsd === null || estimatedCostUsd === 0) {
    return rubricPassRate * latencyFactor;
  }
  return (rubricPassRate / estimatedCostUsd) * latencyFactor;
}

export function scoreModels(models, cases, { runner } = {}) {
  if (!runner) throw new Error("runner is required");
  return models.map((rawModel) => {
    const model = { ...rawModel, provider: normalizeProvider(rawModel.provider) };
    let passedCases = 0;
    let totalCases = 0;
    let totalLatencyMs = 0;
    let totalPromptChars = 0;
    let totalResponseChars = 0;
    let available = true;
    let hardGateReason = null;

    for (const c of cases) {
      const { output = "", error = "", latencyMs = 0, exitCode = -1, timedOut = false, spawnErrorCode = null, signal = null } = runner(model, c.prompt);

      if (timedOut) {
        available = false;
        hardGateReason = `timeout after ${latencyMs}ms`;
        break;
      }
      // spawnErrorCode and signal are separate fields for precise classification without string parsing
      if (spawnErrorCode) {
        available = false;
        hardGateReason = `spawn_${spawnErrorCode.toLowerCase()}`;
        break;
      }
      if (signal && exitCode !== 0) {
        available = false;
        hardGateReason = `signal_${signal.toLowerCase()}`;
        break;
      }
      if (exitCode !== 0) {
        available = false;
        hardGateReason = `exit ${exitCode}: ${classifyFailure(error || output)}`;
        break;
      }
      // On successful exits, check stderr only for structured JSON provider failure records
      // (not substring patterns — benign diagnostics like "recovered from auth_expired" must not gate)
      if (isStructuredProviderFailure(error)) {
        available = false;
        hardGateReason = classifyFailure(error);
        break;
      }
      // Detect structured provider failure records on stdout (e.g. {"error":"model_not_found"})
      if (isStructuredProviderFailure(output)) {
        available = false;
        hardGateReason = classifyFailure(output);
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
      return { ...model, available: false, hardGateReason, rubricPassRate: 0, latencyMs: null, estimatedCostUsd: null, qualityPerCost: null, score: 0 };
    }

    const rubricPassRate = totalCases > 0 ? passedCases / totalCases : 0;
    const latencyMs = totalCases > 0 ? Math.round(totalLatencyMs / totalCases) : 0;
    const estimatedCostUsd = estimateCostUsd(model.provider, totalPromptChars, totalResponseChars);
    const score = computeScore(rubricPassRate, estimatedCostUsd, latencyMs);
    const qualityPerCost =
      estimatedCostUsd !== null && estimatedCostUsd > 0
        ? rubricPassRate / estimatedCostUsd
        : null; // zero-cost and unknown-cost: no meaningful cost denominator

    return { ...model, available: true, rubricPassRate, latencyMs, estimatedCostUsd, qualityPerCost, score };
  });
}

function costTierOrder(estimatedCostUsd) {
  if (estimatedCostUsd !== null && estimatedCostUsd > 0) return 0;
  if (estimatedCostUsd === 0) return 1;
  return 2;
}

export function recommendChain(scored) {
  const available = scored.filter((m) => m.available);
  if (available.length === 0) return { primary: null, fallbacks: [], qualityFloorMet: false };
  const eligible = available.filter((m) => m.rubricPassRate >= MIN_QUALITY_GATE);
  const qualityFloorMet = eligible.length > 0;
  const pool = qualityFloorMet ? eligible : available;

  const ranked = [...pool].sort((a, b) => {
    const tierDiff = costTierOrder(a.estimatedCostUsd) - costTierOrder(b.estimatedCostUsd);
    if (tierDiff !== 0) return tierDiff;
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

  return { primary, fallbacks, qualityFloorMet };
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
    const nonce = Math.random().toString(36).slice(2, 8);
    backupPath = path.join(ocDir, `openclaw.json.clawsub-eval-bak.${ts}.${nonce}`);
    // Write backup with restrictive permissions regardless of umask
    fs.writeFileSync(backupPath, sourceSnapshot, { flag: "wx", mode: 0o600 });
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
  // Atomic replacement with restrictive permissions from the start
  const tmpNonce = Math.random().toString(36).slice(2, 8);
  const tmpPath = jsonPath + ".clawsub-eval.tmp." + process.pid + "." + tmpNonce;
  fs.writeFileSync(tmpPath, JSON.stringify(updated, null, 2) + "\n", { flag: "wx", mode: 0o600 });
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
    { id: "claude/sonnet", provider: "claude" },
    { id: "codex/gpt-4o", provider: "codex" },
    { id: "agy/gemini-2.0-flash", provider: "agy" },
    { id: "ollama/llama3", provider: "ollama" },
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

export function runEval({ casesFile, models: modelSpec, dryRun = false, apply = false, homeDir, runner } = {}) {
  const cases = loadCases(casesFile);
  validateCases(cases);

  const models = modelSpec ? parseModels(modelSpec) : getDefaultModels(homeDir);
  validateModels(models);

  if (!runner) {
    // No runner → list plan only
    return {
      dryRun: true,
      models: models.map((m) => m.id),
      cases: cases.map((c) => c.id),
      note: "Pass --apply to score models and apply the recommendation, or omit --dry-run.",
    };
  }

  const scored = scoreModels(models, cases, { runner });
  const recommendation = recommendChain(scored);

  let applied = null;
  if (apply && !dryRun) {
    if (!recommendation.primary || !recommendation.qualityFloorMet) {
      return { dryRun, scored, recommendation, applied: null, error: "no model meets quality gate — cannot apply" };
    }
    applied = applyChain({ ...recommendation, homeDir });
  }

  return { dryRun, scored, recommendation, applied };
}
