import os from "node:os";
import fs from "node:fs";
import path from "node:path";

// Policy version written to audit entries so changes are traceable.
export const POLICY_VERSION = "cs-86-1";

// Functional agent roles — strictly task-based, no human-persona catalogs.
export const FUNCTIONAL_ROLES = ["orchestrator", "worker", "reviewer", "fix", "standup"];
// Optional escalation-only role backed by the strongest available model/tier.
export const OPTIONAL_ROLES = ["advisor"];
export const ALL_ROLES = [...FUNCTIONAL_ROLES, ...OPTIONAL_ROLES];

// Which model tier each role needs: "strong" (high-capability) vs "fast" (low-latency).
const ROLE_TIER = {
  orchestrator: "strong",
  worker: "strong",
  reviewer: "strong",
  fix: "fast",
  standup: "fast",
  advisor: "strong",
};

// RAM thresholds for local Ollama model selection.
// minRamGb: minimum host RAM required to run models in this tier.
// maxGb: upper bound used by pickOllamaModelForRam to bucket a host into the right tier.
// AC5: Added the 24-48 GB tier so qwen3/gemma4:26b are eligible on 24GB+ hosts.
export const OLLAMA_RAM_TIERS = [
  { minRamGb: 0,  maxGb: 8,        label: "tiny",         models: ["llama3.2:1b", "gemma2:2b", "qwen2.5:0.5b"] },
  { minRamGb: 8,  maxGb: 16,       label: "medium",       models: ["gemma4:e2b", "gemma4:e4b", "llama3.2"] },
  { minRamGb: 16, maxGb: 24,       label: "medium-large", models: ["gemma4:e4b", "llama3.1:8b", "mistral"] },
  { minRamGb: 24, maxGb: 48,       label: "large-24",     models: ["qwen3", "gemma4:26b", "llama3.1:70b"] },
  { minRamGb: 48, maxGb: Infinity, label: "large",        models: ["qwen3", "gemma4:26b", "llama3.1:70b"] },
];

// RAM tiers for the local-open-weights zero-login preset.
// Primary model (index 0) is selected by resolveOllamaModelAuto; secondary is a fallback for small-disk hosts.
// CI/smoke default: smollm2:135m (always fits in any host).
export const LOCAL_OPENWEIGHTS_RAM_TIERS = [
  { maxGb: 8,        models: ["smollm2:135m", "qwen2.5-coder:1.5b"] },
  { maxGb: 24,       models: ["qwen2.5-coder:7b", "gemma4:e4b"] },
  { maxGb: 64,       models: ["qwen2.5-coder:14b", "gemma4:26b"] },
  { maxGb: Infinity, models: ["qwen2.5-coder:32b"] },
];

// Picks the primary model for the given host RAM (GB), never exceeding available RAM.
// Falls back to smollm2:135m as the universal CI/smoke default.
export function resolveOllamaModelAuto(ramGb) {
  const tier = LOCAL_OPENWEIGHTS_RAM_TIERS.find((t) => ramGb < t.maxGb);
  return (tier ?? LOCAL_OPENWEIGHTS_RAM_TIERS[LOCAL_OPENWEIGHTS_RAM_TIERS.length - 1]).models[0];
}

// Named preset profiles with machine-readable metadata.
// Each preset yields a chain + per-role config that init --preset can apply.
export const PRESETS = {
  "single-sub-tiered": {
    name: "single-sub-tiered",
    description: "All roles share one subscription provider, tiered by capability (strong for orchestrator/worker/reviewer/advisor, fast for fix/standup).",
    supportedProviders: ["claude", "codex", "agy", "ollama"],
    minProviders: 1,
    independentQuotaPools: false,
    localFallback: false,
    buildRoles(providers) {
      const p = providers[0];
      if (!p) return {};
      return {
        orchestrator: { chain: [{ provider: p.id, model: p.strongModel }] },
        worker:       { chain: [{ provider: p.id, model: p.strongModel }] },
        reviewer:     { chain: [{ provider: p.id, model: p.strongModel }] },
        fix:          { chain: [{ provider: p.id, model: p.fastModel ?? p.strongModel }] },
        standup:      { chain: [{ provider: p.id, model: p.fastModel ?? p.strongModel }] },
      };
    },
  },
  "multi-sub-failover": {
    name: "multi-sub-failover",
    description: "Critical roles are assigned to separate subscription providers for quota isolation; roles cascade to available providers on exhaustion.",
    supportedProviders: ["claude", "codex", "agy"],
    minProviders: 2,
    independentQuotaPools: true,
    localFallback: false,
    buildRoles(providers) {
      if (providers.length < 2) return {};
      const [primary, secondary, tertiary] = providers;
      const fallback = tertiary ?? secondary;
      return {
        orchestrator: { chain: [{ provider: primary.id, model: primary.strongModel }, { provider: secondary.id, model: secondary.strongModel }] },
        worker:       { chain: [{ provider: primary.id, model: primary.strongModel }, { provider: secondary.id, model: secondary.strongModel }] },
        reviewer:     { chain: [{ provider: secondary.id, model: secondary.strongModel }, { provider: primary.id, model: primary.strongModel }] },
        fix:          { chain: [{ provider: fallback.id, model: fallback.fastModel ?? fallback.strongModel }, { provider: primary.id, model: primary.fastModel ?? primary.strongModel }] },
        standup:      { chain: [{ provider: fallback.id, model: fallback.fastModel ?? fallback.strongModel }] },
      };
    },
  },
  "hybrid-local-fallback": {
    name: "hybrid-local-fallback",
    description: "Cloud subscriptions for critical roles, local Ollama fallback for latency-insensitive tasks (fix, standup). Requires Ollama installed with a RAM-eligible model.",
    supportedProviders: ["claude", "codex", "agy", "ollama"],
    minProviders: 1,
    independentQuotaPools: false,
    localFallback: true,
    // Validates that the preset has both an eligible cloud provider AND an eligible local Ollama model.
    validate(providers) {
      const hasCloud = providers.some(p => p.id !== "ollama" && p.strongModel != null);
      const hasLocal = providers.some(p => p.id === "ollama" && (p.strongModel != null || p.fastModel != null));
      if (!hasCloud) return "hybrid-local-fallback requires at least 1 eligible cloud provider (claude/codex/agy)";
      if (!hasLocal) return "hybrid-local-fallback requires Ollama installed with a RAM-eligible model";
      return null;
    },
    buildRoles(providers, ollamaModel) {
      const cloud = providers.filter(p => p.id !== "ollama");
      const ollama = providers.find(p => p.id === "ollama");
      const primary = cloud[0] ?? providers[0];
      const secondary = cloud[1] ?? null;
      const fallbackChain = ollama
        ? [{ provider: "ollama", model: ollamaModel ?? ollama.strongModel }]
        : [];
      const workerChain = secondary
        ? [{ provider: primary.id, model: primary.strongModel }, { provider: secondary.id, model: secondary.strongModel }]
        : [{ provider: primary.id, model: primary.strongModel }];
      return {
        orchestrator: { chain: workerChain },
        worker:       { chain: workerChain },
        reviewer:     { chain: secondary
          ? [{ provider: secondary.id, model: secondary.strongModel }, { provider: primary.id, model: primary.strongModel }]
          : [{ provider: primary.id, model: primary.strongModel }] },
        fix:          { chain: [...(primary ? [{ provider: primary.id, model: primary.fastModel ?? primary.strongModel }] : []), ...fallbackChain] },
        standup:      { chain: [...fallbackChain, ...(primary ? [{ provider: primary.id, model: primary.fastModel ?? primary.strongModel }] : [])] },
      };
    },
  },

  "local-open-weights": {
    name: "local-open-weights",
    description: "100% local, $0/month open-weights starter. No login required. Auto-selects the best Ollama or OpenAI-compatible local model for host RAM. Privacy-first.",
    supportedProviders: ["ollama", "local-openai"],
    minProviders: 1,
    independentQuotaPools: false,
    localFallback: true,
    buildRoles(providers, ollamaModel, opts = {}) {
      const ollama = providers.find(p => p.id === "ollama");
      const localOpenAI = providers.find(p => p.id === "local-openai");
      const local = ollama ?? localOpenAI;
      if (!local) return {};
      let model;
      if (local.id === "ollama") {
        const envModel = process.env.CLAWSUB_OLLAMA_MODEL;
        const isExplicitAuto = envModel === "auto";
        const autoResolved = isExplicitAuto ? resolveOllamaModelAuto(effectiveLocalRamBudget(opts)) : (envModel || null);
        model = isExplicitAuto ? autoResolved : (ollamaModel ?? autoResolved ?? local.strongModel ?? local.fastModel ?? "smollm2:135m");
      } else {
        model = local.strongModel ?? local.fastModel ?? "default";
      }
      const chain = [{ provider: local.id, model }];
      return {
        orchestrator: { chain },
        worker:       { chain },
        reviewer:     { chain },
        fix:          { chain },
        standup:      { chain },
      };
    },
  },
};

// Reads total system RAM in GB via os.totalmem() (testable override via opts.totalRamBytes).
export function getHostRamGb(opts = {}) {
  const bytes = opts.totalRamBytes != null ? opts.totalRamBytes : os.totalmem();
  return bytes / (1024 ** 3);
}

// AC5: Compute effective local RAM budget for Ollama model selection.
// On Darwin, os.freemem() only counts wired pages and excludes reclaimable file cache,
// so a heavily cached host shows near-zero free RAM even when plenty is available.
// opts.freeRamBytes overrides for unit tests; opts.platform overrides os.platform().
// opts.maxLocalRamGb caps the budget at the user-configured maximum.
export function effectiveLocalRamBudget(opts = {}) {
  let freeBytes;
  if (opts.freeRamBytes != null) {
    freeBytes = opts.freeRamBytes;
  } else {
    const plat = opts.platform ?? os.platform();
    freeBytes = plat === "darwin"
      ? Math.max(os.freemem(), os.totalmem() * 0.5)
      : os.freemem();
  }
  const freeGb = freeBytes / (1024 ** 3);
  const maxGb = opts.maxLocalRamGb ?? null;
  return maxGb != null ? Math.min(freeGb, maxGb) : freeGb;
}

// Picks the best Ollama model for available RAM and desired tier, never exceeding RAM.
export function pickOllamaModelForRam(ramGb, tier = "strong") {
  const eligibleTier = OLLAMA_RAM_TIERS.find(t => ramGb < t.maxGb);
  if (!eligibleTier) return null;
  const models = eligibleTier.models;
  if (tier === "fast") return models[0] ?? null;
  return models[models.length - 1] ?? null;
}

// Conservative size estimate for Ollama models with no reported size field.
// Used to guard against selecting models that likely won't fit in the effective RAM budget.
// Estimates are conservative upper-bounds for typical quantized variants.
export function estimateModelSizeGb(modelId) {
  const id = (modelId ?? "").toLowerCase();
  if (/:70b|llama3\.1:70b/.test(id)) return 42; // 70B quantized ~38-42GB
  if (/gemma4:26b/.test(id)) return 28;          // 27B quantized ~24-28GB
  if (/qwen3$/.test(id)) return 28;              // qwen3 32B quantized ~20-26GB
  if (/:13b|:14b|:27b/.test(id)) return 15;
  if (/:8b|:7b|mistral$/.test(id)) return 5;
  if (/:1b|:2b/.test(id)) return 2;
  return 8; // conservative unknown default
}

// From installed Ollama models and RAM, pick the best fitting model for the given tier.
// AC5: Validates each model against its actual `size` field (in GB) when available;
// for unknown-size models, uses a conservative estimate via estimateModelSizeGb.
// installedModels: array of { id, size? } objects (or plain string IDs for backward compat).
// Returns null when nothing qualifies (not installed or RAM too small).
export function pickInstalledOllamaModel(installedModels, ramGb, tier = "strong", opts = {}) {
  // Normalize: accept both string IDs (legacy) and objects with id/size.
  const modelObjects = installedModels.map(m =>
    typeof m === "string" ? { id: m, sizeGb: null } : { id: m.id, sizeGb: m.size ?? m.sizeGb ?? null }
  );
  const installedIds = modelObjects.map(m => m.id);
  const sizeByModel = Object.fromEntries(modelObjects.map(m => [m.id, m.sizeGb]));

  // A tier is eligible when the host has enough total RAM (minRamGb <= ramGb).
  const fittingTiers = OLLAMA_RAM_TIERS.filter(t => ramGb >= (t.minRamGb ?? 0));
  if (fittingTiers.length === 0) return null;

  // Effective budget: min(free RAM, configured max), used for model size fitness.
  const budget = opts.effectiveBudgetGb ?? ramGb;

  // For "strong", prefer larger models (search largest tier first); for "fast", prefer smallest.
  const orderedTiers = tier === "fast" ? fittingTiers : [...fittingTiers].reverse();
  for (const t of orderedTiers) {
    const candidates = tier === "fast" ? t.models : [...t.models].reverse();
    for (const modelId of candidates) {
      if (!installedIds.includes(modelId)) continue;
      // AC5: Verify model fits in the effective RAM budget.
      // Known size: use it directly. Unknown size: use conservative estimate.
      const sizeGb = sizeByModel[modelId];
      const effectiveSize = sizeGb != null ? sizeGb : estimateModelSizeGb(modelId);
      if (effectiveSize > budget) continue;
      return modelId;
    }
  }
  return null;
}

// Versioned CS-62 evidence table: keyed by exact model ID.
// cap: 1=fast/small, 2=medium, 3=strong.  latency: 1=slow, 2=medium, 3=fast.  evidence: 0-2.
// Updated as new evaluation data becomes available (policy version tracked via POLICY_VERSION).
export const MODEL_EVIDENCE_TABLE = {
  "claude-opus-4":          { cap: 3, latency: 1, evidence: 2 },
  "claude-sonnet-4-5":      { cap: 3, latency: 2, evidence: 2 },
  "claude-sonnet-4-6":      { cap: 3, latency: 2, evidence: 2 },
  "claude-haiku-4-5":       { cap: 1, latency: 3, evidence: 1 },
  "claude-haiku-3-5":       { cap: 1, latency: 3, evidence: 1 },
  "gpt-4o":                 { cap: 3, latency: 2, evidence: 1 },
  "gpt-4o-mini":            { cap: 1, latency: 3, evidence: 1 },
  "o3":                     { cap: 3, latency: 1, evidence: 2 },
  "o4-mini":                { cap: 2, latency: 2, evidence: 1 },
  "gemini-2.5-pro":         { cap: 3, latency: 1, evidence: 2 },
  "gemini-2.0-flash":       { cap: 2, latency: 3, evidence: 1 },
  "gemini-2.5-flash":       { cap: 2, latency: 3, evidence: 1 },
  "qwen3":                  { cap: 3, latency: 1, evidence: 1 },
  "gemma4:26b":             { cap: 3, latency: 1, evidence: 0 },
  "llama3.1:70b":           { cap: 3, latency: 1, evidence: 0 },
  "llama3.2":               { cap: 2, latency: 2, evidence: 0 },
  "llama3.1:8b":            { cap: 2, latency: 2, evidence: 0 },
  "gemma2:2b":              { cap: 1, latency: 3, evidence: 0 },
  "llama3.2:1b":            { cap: 1, latency: 3, evidence: 0 },
};

// AC3: Combined candidate score for cross-provider ranking.
// Uses versioned CS-62 evidence table first; falls back to regex heuristics for unknown models.
// Strong score: capability primary, evidence secondary, latency tertiary (highest = most capable).
// Fast score:   latency primary, inverse-cap secondary, evidence tertiary (highest = most latency-optimized).
// This is ordering-independent — depends only on model ID, not inventory position.
function scoreCandidate(modelId, forTier = "strong") {
  const id = (modelId ?? "").toLowerCase();
  const tableEntry = MODEL_EVIDENCE_TABLE[id];

  let cap, latency, evidence;
  if (tableEntry) {
    cap = tableEntry.cap;
    latency = tableEntry.latency;
    evidence = tableEntry.evidence;
  } else {
    // Fallback: regex heuristics for models not in the evidence table.
    cap = 2;
    if (/haiku|mini|flash|nano|:1b|:2b|small/.test(id)) cap = 1;
    else if (/sonnet|opus|o3|pro|gemini-2\.[05]-pro|qwen3|llama3\.1:70b|gemma4:26b/.test(id)) cap = 3;
    latency = 4 - cap; // infer: small cap → high latency (fast), large cap → low latency (slow)
    evidence = 0;
    if (/sonnet-4|opus-4|o3|gemini-2\.[05]-pro/.test(id)) evidence = 2;
    else if (/sonnet-3|haiku-3|gpt-4o|gemini-2\.0-flash|qwen3|llama3\.1/.test(id)) evidence = 1;
  }

  if (forTier === "fast") {
    // Fast roles: latency primary (3=fast model, 1=slow model), then inverse-cap, then evidence.
    return latency * 10000 + (4 - cap) * 1000 + evidence * 100;
  }
  // Strong roles: capability primary, evidence secondary, latency tertiary.
  return cap * 10000 + evidence * 1000 + latency * 100;
}

// Backward-compat alias used in inventoryToProviderDescriptor.
function capabilityScore(modelId) {
  return scoreCandidate(modelId, "strong");
}

// Derives a provider descriptor from an inventory entry for use in preset buildRoles().
// AC5: Uses effectiveBudgetGb for Ollama model size-fitness check.
function inventoryToProviderDescriptor(id, inventoryEntry, ramGb, opts = {}) {
  if (!inventoryEntry) return null;
  const models = inventoryEntry.models || [];
  const isOllama = id === "ollama";
  let strongModel, fastModel;
  if (isOllama) {
    // Only consider runtime_verified, non-retired installed models (excludes advertised/retired).
    const installedModels = models
      .filter(m => !m.retired && m.status === "runtime_verified")
      .map(m => ({ id: m.id, sizeGb: m.size ?? m.sizeGb ?? null }));
    const budget = opts.effectiveBudgetGb ?? ramGb;
    strongModel = pickInstalledOllamaModel(installedModels, ramGb, "strong", { effectiveBudgetGb: budget });
    fastModel = pickInstalledOllamaModel(installedModels, ramGb, "fast", { effectiveBudgetGb: budget });
  } else {
    const eligible = models.filter(m =>
      ["runtime_verified", "account_entitled"].includes(m.status) && !m.retired
    );
    // AC3: Rank by combined capability+evidence score (CS-62 policy, ordering-independent).
    // Deterministic tiebreaker: alphabetical by model ID ascending.
    const ranked = [...eligible].sort((a, b) => {
      const diff = scoreCandidate(b.id, "strong") - scoreCandidate(a.id, "strong");
      if (diff !== 0) return diff;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    strongModel = ranked[0]?.id ?? null;
    // Fast model: ranked by fast score (latency-optimized) with deterministic tiebreak.
    const fastRanked = [...eligible].sort((a, b) => {
      const diff = scoreCandidate(b.id, "fast") - scoreCandidate(a.id, "fast");
      if (diff !== 0) return diff;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    fastModel = fastRanked[0]?.id ?? null;
  }
  return {
    id,
    strongModel,
    fastModel,
    available: inventoryEntry.available !== false,
    accountId: inventoryEntry.accountId ?? null,
  };
}

// Checks whether a role entry in config was explicitly pinned or set manually.
// Pinned = has the "pinned" flag, source === 'manual', or an existing chain without any source
// (legacy explicit config — treat as manual to avoid overwriting user-set routes).
export function isRolePinned(roleConfig) {
  if (!roleConfig) return false;
  if (roleConfig.pinned === true) return true;
  if (roleConfig.source === "manual") return true;
  // Legacy: a chain with no source provenance is treated as a manual explicit choice.
  const chain = roleConfig.chainEntries ?? roleConfig.chain;
  if (chain && Array.isArray(chain) && chain.length > 0 && roleConfig.source == null) return true;
  return false;
}

// Strips undefined fields; requires both provider and model — provider-only routes are dropped.
function cleanChain(chain) {
  return chain
    .filter(e => e && e.provider && e.model != null)
    .map(e => {
      const out = { provider: e.provider, model: e.model };
      if (e.optional != null) out.optional = e.optional;
      if (e.failover != null) out.failover = e.failover;
      return out;
    });
}

// Parses a model ID into { prefix, parts } for robust multi-segment version comparison.
// "claude-sonnet-4-5"   → { prefix: "claude-sonnet", parts: [4, 5] }
// "claude-sonnet-5-5.1" → { prefix: "claude-sonnet", parts: [5, 5, 1] }
// "gpt-4o"              → { prefix: "gpt-4o", parts: [] }  (no trailing numeric suffix)
export function parseModelVersion(modelId) {
  const segments = (modelId ?? "").split(/[-.]/);
  let vStart = segments.length;
  for (let i = segments.length - 1; i >= 0; i--) {
    if (/^\d+$/.test(segments[i])) vStart = i;
    else break;
  }
  return {
    prefix: segments.slice(0, vStart).join("-"),
    parts: segments.slice(vStart).map(Number),
  };
}

// Compares two version part arrays lexicographically. Returns >0 if a > b, <0 if a < b, 0 if equal.
function compareVersionParts(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

// AC2: Detect point-release upgrades for pinned models.
// Returns array of { role, pinnedModel, latestModel, provider } for pinned roles
// where a newer version in the same family exists in the inventory.
// Handles multi-segment versions (e.g. 5.5 → 5.5.1) and same-family minor/patch bumps.
export function detectPointReleaseUpgrades(inventory, config) {
  const upgrades = [];
  const roles = config?.roles ?? {};
  for (const [role, roleConfig] of Object.entries(roles)) {
    if (!isRolePinned(roleConfig)) continue;
    const chain = roleConfig.chainEntries ?? roleConfig.chain ?? [];
    const firstEntry = chain[0];
    if (!firstEntry) continue;
    const provider = typeof firstEntry === "string" ? firstEntry : firstEntry.provider;
    const pinnedModel = typeof firstEntry === "string" ? null : firstEntry.model;
    if (!pinnedModel || !provider) continue;
    const inv = inventory?.[provider];
    if (!inv) continue;
    const models = (inv.models || []).filter(m =>
      ["runtime_verified", "account_entitled"].includes(m.status) && !m.retired
    );
    const { prefix: pinnedPrefix, parts: pinnedParts } = parseModelVersion(pinnedModel);
    if (pinnedParts.length === 0) continue; // no version suffix — cannot compare
    // Find candidates in the same family (same prefix, same or longer version depth) with higher version.
    const newer = models.filter(m => {
      if (m.id === pinnedModel) return false;
      const { prefix, parts } = parseModelVersion(m.id);
      if (prefix !== pinnedPrefix) return false;
      if (parts.length === 0) return false;
      return compareVersionParts(parts, pinnedParts) > 0;
    });
    if (newer.length > 0) {
      newer.sort((a, b) => compareVersionParts(parseModelVersion(b.id).parts, parseModelVersion(a.id).parts));
      upgrades.push({ role, pinnedModel, latestModel: newer[0].id, provider });
    }
  }
  return upgrades;
}

// AC7: Append an entry to the persisted policy-versioned audit log.
// Entries are written as newline-delimited JSON to <stateDir>/recommend-audit.jsonl.
// Non-fatal — log failures are silently swallowed.
export function appendAuditEntry(stateDir, entry) {
  if (!stateDir) return;
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    const auditPath = path.join(stateDir, "recommend-audit.jsonl");
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      policyVersion: POLICY_VERSION,
      ...entry,
    }) + "\n";
    fs.appendFileSync(auditPath, line, "utf8");
  } catch {
    // Non-fatal: audit write failures must not block recommendations.
  }
}

/**
 * Builds role recommendations from an inventory snapshot.
 *
 * @param {Object} inventory  - { [providerId]: { available, models: [{id, status, retired, size?}], accountId? } }
 * @param {Object} config     - Current clawsub config (may have existing roles with pins)
 * @param {{
 *   preset?: string,
 *   ramGb?: number,
 *   totalRamBytes?: number,
 *   freeRamBytes?: number,
 *   maxLocalRamGb?: number,
 *   includeAdvisor?: boolean,
 *   quotaState?: Object,       // { [providerId]: { cooldownUntil?, exhausted? } }
 *   eligibleRoutes?: string[], // if set, only these provider IDs are eligible
 * }} [opts]
 * @returns {{
 *   recommendations: Array<{role, chain, reason, evidence, skipped, pinnedOverride, pinnedChain}>,
 *   preset: string|null,
 *   warning: string|null,
 *   unverifiedRoles: string[],
 *   pointReleaseUpgrades: Array<{role, pinnedModel, latestModel, provider}>,
 * }}
 */
export function recommendRoles(inventory, config, opts = {}) {
  const ramGb = opts.ramGb ?? getHostRamGb({ totalRamBytes: opts.totalRamBytes });
  // AC5: Compute effective local RAM budget for Ollama (min of free mem and configured max).
  // When only totalRamBytes is supplied (common in tests), treat it as the free budget so
  // os.freemem() — which can be near-zero on memory-compressed macOS runners — doesn't
  // incorrectly exclude valid models.
  const effectiveBudgetGb = effectiveLocalRamBudget({
    freeRamBytes: opts.freeRamBytes ?? opts.totalRamBytes,
    maxLocalRamGb: opts.maxLocalRamGb ?? config?.maxLocalRamGb ?? null,
  });
  const existingRoles = config?.roles ?? {};
  const presetId = opts.preset ?? null;

  // Resolve effective pinned worker provider for reviewer-diversity and preset pin-awareness.
  const _pinnedWorkerEntry = isRolePinned(existingRoles.worker)
    ? (existingRoles.worker?.chainEntries?.[0] ?? existingRoles.worker?.chain?.[0] ?? null)
    : null;
  const effectivePinnedWorkerProvider = _pinnedWorkerEntry
    ? (typeof _pinnedWorkerEntry === "string" ? _pinnedWorkerEntry : _pinnedWorkerEntry.provider ?? null)
    : null;

  // AC4: Build the set of eligible provider IDs — filtered by config.eligibleRoutes (if set),
  // by config.paidRoutes exclusions, and by exhausted quota pools from quotaState.
  const configuredEligibleRoutes = opts.eligibleRoutes ?? config?.eligibleRoutes ?? null;
  const configuredPaidRoutesAllowed = config?.paidRoutes !== false; // default: paid routes allowed
  const quotaState = opts.quotaState ?? {};

  const availableProviders = Object.entries(inventory ?? {})
    .filter(([id, v]) => {
      if (!v || v.available === false) return false;
      // AC4: Filter by eligible routes.
      if (configuredEligibleRoutes && !configuredEligibleRoutes.includes(id)) return false;
      // AC4: Filter by paid routes policy (ollama is local/free, others are paid).
      if (!configuredPaidRoutesAllowed && id !== "ollama") return false;
      // AC4: Filter out exhausted quota pools.
      const qs = quotaState[id];
      if (qs?.exhausted === true) return false;
      if (qs?.cooldownUntil && new Date(qs.cooldownUntil) > new Date()) return false;
      return true;
    })
    .map(([id, v]) => inventoryToProviderDescriptor(id, v, ramGb, { effectiveBudgetGb }))
    .filter(Boolean);

  const rolesToRecommend = opts.includeAdvisor ? ALL_ROLES : FUNCTIONAL_ROLES;

  // AC2: Always compute point-release upgrades, included in returned result.
  const pointReleaseUpgrades = detectPointReleaseUpgrades(inventory, config);

  if (availableProviders.length === 0) {
    // AC4: Distinguish between no-route and exhausted-quota states.
    const exhaustedProviders = Object.entries(inventory ?? {})
      .filter(([, v]) => v?.available !== false)
      .filter(([id]) => {
        const qs = quotaState[id];
        return (qs?.exhausted === true) || (qs?.cooldownUntil && new Date(qs.cooldownUntil) > new Date());
      })
      .map(([id]) => id);
    const warningMsg = exhaustedProviders.length > 0
      ? `All available providers have exhausted quota pools (${exhaustedProviders.join(", ")}). Wait for quota reset or add another provider.`
      : "No available providers found in inventory. Run `clawsub doctor --probe` to refresh.";
    return {
      recommendations: [],
      preset: presetId,
      warning: warningMsg,
      unverifiedRoles: rolesToRecommend,
      pointReleaseUpgrades,
    };
  }

  const preset = (presetId && Object.prototype.hasOwnProperty.call(PRESETS, presetId)) ? PRESETS[presetId] : null;
  if (presetId && !preset) {
    return {
      recommendations: [],
      preset: presetId,
      warning: `Unknown preset "${presetId}". Valid presets: ${Object.keys(PRESETS).join(", ")}.`,
      unverifiedRoles: rolesToRecommend,
      pointReleaseUpgrades,
    };
  }
  const recommendations = [];
  const unverifiedRoles = [];
  let warning = null;

  if (availableProviders.length === 1 && !preset) {
    warning = `Only 1 provider available (${availableProviders[0].id}). Consider adding a second provider for quota-pool isolation.`;
  }

  if (preset) {
    // Only count providers that have at least one eligible model.
    const eligibleProviders = availableProviders.filter(p =>
      preset.supportedProviders.includes(p.id) &&
      (p.id === "ollama" ? (p.strongModel != null || p.fastModel != null) : p.strongModel != null)
    );
    if (eligibleProviders.length < preset.minProviders) {
      return {
        recommendations: [],
        preset: presetId,
        warning: `Preset "${presetId}" requires at least ${preset.minProviders} provider(s) with eligible models from [${preset.supportedProviders.join(", ")}]; only ${eligibleProviders.length} available.`,
        unverifiedRoles: rolesToRecommend,
        pointReleaseUpgrades,
      };
    }
    // Run preset-specific validation (e.g. hybrid-local-fallback requires both cloud and local).
    if (preset.validate) {
      const validErr = preset.validate(eligibleProviders);
      if (validErr) {
        return { recommendations: [], preset: presetId, warning: validErr, unverifiedRoles: rolesToRecommend, pointReleaseUpgrades };
      }
    }
    // AC6: Check if multi-sub-failover providers actually have independent account pools.
    // If two providers share the same accountId, the preset's quota independence claim is false.
    let resolvedIndependentPools = preset.independentQuotaPools;
    if (preset.name === "multi-sub-failover" && eligibleProviders.length >= 2) {
      const accountIds = eligibleProviders.map(p => p.accountId).filter(Boolean);
      const uniqueAccountIds = new Set(accountIds);
      if (accountIds.length >= 2 && uniqueAccountIds.size < accountIds.length) {
        resolvedIndependentPools = false;
        warning = "multi-sub-failover: some providers share the same account/subscription pool — quota independence is not guaranteed.";
      }
    }

    // Use the inventory-validated Ollama model (not raw RAM pick) so we only recommend installed models.
    const ollamaDescriptor = eligibleProviders.find(p => p.id === "ollama");
    const ollamaModel = ollamaDescriptor?.strongModel ?? null;
    const presetRoles = preset.buildRoles(eligibleProviders, ollamaModel);
    // AC6/AC7: If worker is pinned to a provider, ensure reviewer is not on the same provider.
    // buildRoles() doesn't know about pins — fix it here post-hoc.
    if (effectivePinnedWorkerProvider && presetRoles.reviewer) {
      const reviewerChain = presetRoles.reviewer.chain ?? [];
      if (reviewerChain[0]?.provider === effectivePinnedWorkerProvider) {
        const alt = eligibleProviders.find(p => p.id !== effectivePinnedWorkerProvider && p.strongModel != null);
        if (alt) {
          presetRoles.reviewer = { chain: [{ provider: alt.id, model: alt.strongModel }] };
        }
      }
    }
    for (const role of rolesToRecommend) {
      const presetRole = presetRoles[role];
      const pinned = isRolePinned(existingRoles[role]);
      if (pinned) {
        recommendations.push({ role, chain: null, reason: "pinned", evidence: "User-pinned config retained.", skipped: false, pinnedOverride: true, pinnedChain: existingRoles[role]?.chain ?? null });
      } else if (!presetRole) {
        unverifiedRoles.push(role);
        recommendations.push({ role, chain: null, reason: "no_route", evidence: `Preset "${presetId}" does not define a route for role "${role}".`, skipped: true, pinnedOverride: false });
      } else {
        const chain = cleanChain(presetRole.chain);
        if (chain.length === 0) {
          unverifiedRoles.push(role);
          recommendations.push({ role, chain: null, reason: "no_eligible_model", evidence: `Preset "${presetId}" route for "${role}" has no eligible model after inventory validation.`, skipped: true, pinnedOverride: false });
        } else {
          const evidenceText = resolvedIndependentPools !== preset.independentQuotaPools
            ? `${preset.description} (Note: providers share account pools — not fully quota-independent.)`
            : preset.description;
          recommendations.push({
            role,
            chain,
            reason: `preset:${presetId}`,
            evidence: evidenceText,
            skipped: false,
            pinnedOverride: false,
          });
        }
      }
    }
    return { recommendations, preset: presetId, warning, unverifiedRoles, pointReleaseUpgrades };
  }

  // Auto-recommendation: assign providers to roles by capability tier.
  // AC3: Providers are ranked by combined capability+evidence score (ordering-independent).
  // Roles needing "strong" get the strongest available; "fast" get the fastest available.
  // AC6: Reviewer is placed on a different provider than worker ONLY when the alternative
  // provider has a different accountId (genuinely independent quota pool).
  const cloudProviders = availableProviders.filter(p => p.id !== "ollama");
  const ollamaProvider = availableProviders.find(p => p.id === "ollama");

  // AC3: Sort cloud providers by combined evidence+capability score (descending = strongest first).
  // Deterministic tiebreaker: alphabetical by provider ID ascending.
  const rankedCloud = [...cloudProviders].sort((a, b) => {
    const sa = scoreCandidate(a.strongModel ?? "", "strong");
    const sb = scoreCandidate(b.strongModel ?? "", "strong");
    if (sa !== sb) return sb - sa;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const pickProvider = (tier, excludeIds = new Set()) => {
    const pool = (rankedCloud.length > 0 ? rankedCloud : availableProviders)
      .filter(p => !excludeIds.has(p.id));
    if (pool.length === 0) return rankedCloud[0] ?? availableProviders[0] ?? null;
    if (tier === "strong") {
      return pool.find(p => p.strongModel != null) ?? pool[0];
    }
    return pool.find(p => p.fastModel != null) ?? pool.find(p => p.strongModel != null) ?? pool[0];
  };

  const workerProvider = pickProvider("strong");
  // Use effectivePinnedWorkerProvider resolved at top; fall back to auto-picked worker.
  const effectiveWorkerProviderId = effectivePinnedWorkerProvider ?? workerProvider?.id;

  // AC6: Assign reviewer to a provider with a genuinely independent quota pool.
  // null accountId means UNKNOWN — not independent. Only known, distinct accountIds qualify.
  // Searches ALL ranked alternatives before falling back to the worker's provider.
  const reviewerProvider = (() => {
    if (cloudProviders.length <= 1) return workerProvider;
    const workerProv = availableProviders.find(p => p.id === effectiveWorkerProviderId) ?? workerProvider;
    const workerAccountId = workerProv?.accountId ?? null;
    for (const p of rankedCloud) {
      if (p.id === effectiveWorkerProviderId) continue;
      if (p.strongModel == null) continue;
      const pid = p.accountId ?? null;
      // AC6: Require BOTH accountIds known and distinct for quota independence.
      if (workerAccountId != null && pid != null && workerAccountId === pid) continue;
      return p;
    }
    return workerProvider;
  })();

  for (const role of rolesToRecommend) {
    const pinned = isRolePinned(existingRoles[role]);
    if (pinned) {
      recommendations.push({ role, chain: null, reason: "pinned", evidence: "User-pinned config retained.", skipped: false, pinnedOverride: true, pinnedChain: existingRoles[role]?.chain ?? null });
      continue;
    }

    const tier = ROLE_TIER[role] ?? "strong";
    let provider;
    let model;
    let evidence;

    if (role === "reviewer" && reviewerProvider) {
      provider = reviewerProvider;
      model = tier === "strong" ? provider.strongModel : provider.fastModel ?? provider.strongModel;
      const sameProvider = provider.id === effectiveWorkerProviderId;
      const reviewerAcct = reviewerProvider.accountId ?? null;
      const workerProv2 = availableProviders.find(p => p.id === effectiveWorkerProviderId);
      const workerAcct2 = workerProv2?.accountId ?? null;
      // Independence requires BOTH accountIds known and distinct.
      const knownIndependent = reviewerAcct != null && workerAcct2 != null && reviewerAcct !== workerAcct2;
      const sharedPool = sameProvider || (!knownIndependent);
      evidence = sharedPool
        ? `Reviewer assigned to ${provider.id} (same account as worker — not quota-independent).`
        : `Reviewer assigned to ${provider.id} to reduce quota contention with worker (independent account pool).`;
    } else if (role === "advisor") {
      // Advisor gets the strongest available model across all providers (by combined score).
      const all = [...availableProviders].sort((a, b) =>
        scoreCandidate(b.strongModel ?? "", "strong") - scoreCandidate(a.strongModel ?? "", "strong")
      );
      provider = all.find(p => p.strongModel) ?? all[0];
      model = provider?.strongModel;
      evidence = `Advisor uses strongest available model (${model ?? "unknown"}) for escalation-only tasks.`;
    } else if (tier === "fast" && ollamaProvider?.fastModel) {
      // For fast roles, prefer local Ollama to save cloud quota.
      provider = ollamaProvider;
      model = ollamaProvider.fastModel;
      const ramLabel = OLLAMA_RAM_TIERS.slice().reverse().find(t => effectiveBudgetGb >= t.minRamGb)?.label ?? "unknown";
      evidence = `Local Ollama model (${model}, RAM budget: ${effectiveBudgetGb.toFixed(1)}GB, tier: ${ramLabel}) used for fast role to conserve cloud quota.`;
    } else {
      provider = tier === "strong" ? (workerProvider ?? availableProviders[0]) : pickProvider("fast");
      model = tier === "strong" ? provider?.strongModel : (provider?.fastModel ?? provider?.strongModel);
      const score = scoreCandidate(model ?? "", tier);
      evidence = `${provider?.id ?? "unknown"} selected by CS-62 evidence score (${score}) for role "${role}" (tier: ${tier}).`;
    }

    if (!provider || !model) {
      unverifiedRoles.push(role);
      recommendations.push({
        role,
        chain: null,
        reason: "no_eligible_model",
        evidence: `No verified model found for role "${role}" (tier: ${tier}). Run \`clawsub models --probe\` to refresh inventory.`,
        skipped: true,
        pinnedOverride: false,
      });
      continue;
    }

    recommendations.push({
      role,
      chain: cleanChain([{ provider: provider.id, model }]),
      reason: `auto:${tier}`,
      evidence,
      skipped: false,
      pinnedOverride: false,
    });
  }

  return { recommendations, preset: null, warning, unverifiedRoles, pointReleaseUpgrades };
}

/**
 * Applies non-pinned recommendations to the config's roles object.
 * Existing pinned roles are never touched. Returns the updated roles object (not mutated in place).
 *
 * @param {Object} config  - Current clawsub config
 * @param {Array}  recommendations - From recommendRoles()
 * @param {{ markAuto?: boolean }} [opts]
 */
export function applyRecommendations(config, recommendations, opts = {}) {
  const markAuto = opts.markAuto !== false;
  const existingRoles = config?.roles ?? {};
  const updatedRoles = Object.create(null);

  // Preserve all existing roles verbatim first.
  for (const [name, v] of Object.entries(existingRoles)) {
    updatedRoles[name] = v;
  }

  for (const rec of recommendations) {
    if (rec.skipped || rec.pinnedOverride || !rec.chain) continue;
    const existing = updatedRoles[rec.role];
    if (isRolePinned(existing)) continue;
    // Preserve non-route settings (systemPrompt, failover, etc.) when updating a role's chain.
    const { chain: _c, chainEntries: _ce, source: _s, ...preservedFields } = existing ?? {};
    updatedRoles[rec.role] = {
      ...preservedFields,
      chain: rec.chain,
      ...(markAuto ? { source: "auto" } : {}),
    };
  }

  return updatedRoles;
}

/**
 * Formats recommendation output for human-readable display.
 * AC2: Includes point-release upgrade hints when present.
 */
export function formatRecommendationsHuman(result, opts = {}) {
  const lines = [];
  if (result.preset) lines.push(`Preset: ${result.preset}`);
  if (result.warning) lines.push(`Warning: ${result.warning}`);
  lines.push("");

  for (const rec of result.recommendations) {
    const status = rec.pinnedOverride ? "[pinned]" : rec.skipped ? "[no route]" : "[recommended]";
    let chainStr;
    if (rec.chain) {
      chainStr = rec.chain.map(e => e.model ? `${e.provider}:${e.model}` : e.provider).join(" -> ");
    } else if (rec.pinnedChain) {
      const raw = rec.pinnedChain.map(e =>
        typeof e === "string" ? e : e.model ? `${e.provider}:${e.model}` : e.provider
      ).join(" -> ");
      chainStr = `${raw} [pinned]`;
    } else {
      chainStr = "(unchanged)";
    }
    lines.push(`  ${rec.role.padEnd(14)} ${status.padEnd(16)} ${chainStr}`);
    if (!opts.brief) lines.push(`                   ${rec.evidence}`);
  }

  // AC2: Surface point-release upgrade hints.
  if (result.pointReleaseUpgrades && result.pointReleaseUpgrades.length > 0) {
    lines.push("");
    lines.push("Point-release upgrades available (pins preserved — use --reset-to-recommended to adopt):");
    for (const u of result.pointReleaseUpgrades) {
      lines.push(`  ${u.role.padEnd(14)} ${u.pinnedModel} -> ${u.latestModel} (${u.provider})`);
    }
  }

  if (result.unverifiedRoles.length > 0) {
    lines.push("");
    lines.push(`Unrouted roles: ${result.unverifiedRoles.join(", ")}`);
    lines.push("Run `clawsub models --probe` to refresh inventory and retry.");
  }

  return lines.join("\n");
}
