import os from "node:os";
import fs from "node:fs";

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
export const OLLAMA_RAM_TIERS = [
  { minRamGb: 0,  maxGb: 8,        label: "tiny",         models: ["llama3.2:1b", "gemma2:2b", "qwen2.5:0.5b"] },
  { minRamGb: 8,  maxGb: 16,       label: "medium",       models: ["gemma4:e2b", "gemma4:e4b", "llama3.2"] },
  { minRamGb: 16, maxGb: 24,       label: "medium-large", models: ["gemma4:e4b", "llama3.1:8b", "mistral"] },
  { minRamGb: 48, maxGb: Infinity, label: "large",        models: ["qwen3", "gemma4:26b", "llama3.1:70b"] },
];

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
};

// Reads total system RAM in GB via os.totalmem() (testable override via opts.totalRamBytes).
export function getHostRamGb(opts = {}) {
  const bytes = opts.totalRamBytes != null ? opts.totalRamBytes : os.totalmem();
  return bytes / (1024 ** 3);
}

// Picks the best Ollama model for available RAM and desired tier, never exceeding RAM.
export function pickOllamaModelForRam(ramGb, tier = "strong") {
  const eligibleTier = OLLAMA_RAM_TIERS.find(t => ramGb < t.maxGb);
  if (!eligibleTier) return null;
  const models = eligibleTier.models;
  if (tier === "fast") return models[0] ?? null;
  return models[models.length - 1] ?? null;
}

// From installed Ollama models and RAM, pick the best fitting model for the given tier.
// Searches all tiers whose minRamGb fits the available RAM (not just the highest bucket).
// Returns null when nothing qualifies (not installed or RAM too small).
export function pickInstalledOllamaModel(installedIds, ramGb, tier = "strong") {
  // A tier is eligible when the host has enough RAM to run its models (minRamGb <= ramGb).
  const fittingTiers = OLLAMA_RAM_TIERS.filter(t => ramGb >= (t.minRamGb ?? 0));
  if (fittingTiers.length === 0) return null;
  // For "strong", prefer larger models (search largest tier first); for "fast", prefer smallest.
  const orderedTiers = tier === "fast" ? fittingTiers : [...fittingTiers].reverse();
  for (const t of orderedTiers) {
    const candidates = tier === "fast" ? t.models : [...t.models].reverse();
    const found = candidates.find(m => installedIds.includes(m));
    if (found) return found;
  }
  return null;
}

// Scores a model ID by capability tier — ordering-independent (CS-62 policy).
// Higher = stronger/slower; lower = faster/smaller.
function capabilityScore(modelId) {
  const id = (modelId ?? "").toLowerCase();
  if (/haiku|mini|flash|nano|:1b|:2b|small/.test(id)) return 1;
  if (/sonnet|opus|o3|pro|gemini-2\.[05]-pro|qwen3|llama3\.1:70b|gemma4:26b/.test(id)) return 3;
  return 2;
}

// Derives a provider descriptor from an inventory entry for use in preset buildRoles().
function inventoryToProviderDescriptor(id, inventoryEntry, ramGb) {
  if (!inventoryEntry) return null;
  const models = inventoryEntry.models || [];
  const isOllama = id === "ollama";
  let strongModel, fastModel;
  if (isOllama) {
    // Only consider runtime_verified, non-retired installed models (excludes advertised/retired).
    const installedIds = models
      .filter(m => !m.retired && m.status === "runtime_verified")
      .map(m => m.id);
    strongModel = pickInstalledOllamaModel(installedIds, ramGb, "strong");
    fastModel = pickInstalledOllamaModel(installedIds, ramGb, "fast");
  } else {
    const eligible = models.filter(m =>
      ["runtime_verified", "account_entitled"].includes(m.status) && !m.retired
    );
    // Rank by capability tier rather than inventory position (CS-62 policy, ordering-independent).
    const ranked = [...eligible].sort((a, b) => capabilityScore(b.id) - capabilityScore(a.id));
    strongModel = ranked[0]?.id ?? null;
    fastModel = ranked[ranked.length - 1]?.id ?? null;
  }
  return { id, strongModel, fastModel, available: inventoryEntry.available !== false };
}

// Checks whether a role entry in config was explicitly pinned or set manually.
// Pinned = has the "pinned" flag, source === 'manual', or an existing chain without any source
// (legacy explicit config — treat as manual to avoid overwriting user-set routes).
function isRolePinned(roleConfig) {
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

/**
 * Builds role recommendations from an inventory snapshot.
 *
 * @param {Object} inventory  - { [providerId]: { available, models: [{id, status, retired}] } }
 * @param {Object} config     - Current clawsub config (may have existing roles with pins)
 * @param {{
 *   preset?: string,
 *   ramGb?: number,
 *   totalRamBytes?: number,
 *   includeAdvisor?: boolean,
 * }} [opts]
 * @returns {{
 *   recommendations: Array<{role, chain, reason, evidence, skipped, pinnedOverride, pinnedChain}>,
 *   preset: string|null,
 *   warning: string|null,
 *   unverifiedRoles: string[],
 * }}
 */
export function recommendRoles(inventory, config, opts = {}) {
  const ramGb = opts.ramGb ?? getHostRamGb({ totalRamBytes: opts.totalRamBytes });
  const existingRoles = config?.roles ?? {};
  const presetId = opts.preset ?? null;

  const availableProviders = Object.entries(inventory ?? {})
    .filter(([, v]) => v && v.available !== false)
    .map(([id, v]) => inventoryToProviderDescriptor(id, v, ramGb))
    .filter(Boolean);

  const rolesToRecommend = opts.includeAdvisor ? ALL_ROLES : FUNCTIONAL_ROLES;

  if (availableProviders.length === 0) {
    return {
      recommendations: [],
      preset: presetId,
      warning: "No available providers found in inventory. Run `clawsub doctor --probe` to refresh.",
      unverifiedRoles: rolesToRecommend,
    };
  }

  const preset = (presetId && Object.prototype.hasOwnProperty.call(PRESETS, presetId)) ? PRESETS[presetId] : null;
  if (presetId && !preset) {
    return {
      recommendations: [],
      preset: presetId,
      warning: `Unknown preset "${presetId}". Valid presets: ${Object.keys(PRESETS).join(", ")}.`,
      unverifiedRoles: rolesToRecommend,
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
      };
    }
    // Run preset-specific validation (e.g. hybrid-local-fallback requires both cloud and local).
    if (preset.validate) {
      const validErr = preset.validate(eligibleProviders);
      if (validErr) {
        return { recommendations: [], preset: presetId, warning: validErr, unverifiedRoles: rolesToRecommend };
      }
    }
    // Use the inventory-validated Ollama model (not raw RAM pick) so we only recommend installed models.
    const ollamaDescriptor = eligibleProviders.find(p => p.id === "ollama");
    const ollamaModel = ollamaDescriptor?.strongModel ?? null;
    const presetRoles = preset.buildRoles(eligibleProviders, ollamaModel);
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
          recommendations.push({
            role,
            chain,
            reason: `preset:${presetId}`,
            evidence: preset.description,
            skipped: false,
            pinnedOverride: false,
          });
        }
      }
    }
    return { recommendations, preset: presetId, warning, unverifiedRoles };
  }

  // Auto-recommendation: assign providers to roles by capability tier.
  // Roles needing "strong" get the strongest available; "fast" get the fastest available.
  // Reviewer is intentionally placed on a different provider than worker when possible
  // — but this is NOT advertised as quota independence since they may share an account.
  const cloudProviders = availableProviders.filter(p => p.id !== "ollama");
  const ollamaProvider = availableProviders.find(p => p.id === "ollama");

  const pickProvider = (tier, excludeIds = new Set()) => {
    const pool = (cloudProviders.length > 0 ? cloudProviders : availableProviders)
      .filter(p => !excludeIds.has(p.id));
    if (pool.length === 0) return cloudProviders[0] ?? availableProviders[0] ?? null;
    if (tier === "strong") {
      return pool.find(p => p.strongModel != null) ?? pool[0];
    }
    return pool.find(p => p.fastModel != null) ?? pool.find(p => p.strongModel != null) ?? pool[0];
  };

  const workerProvider = pickProvider("strong");
  // Determine effective worker provider ID — if worker is pinned, use its actual provider
  // so reviewer diversity is based on real routing, not hypothetical assignment.
  const pinnedWorkerEntry = isRolePinned(existingRoles.worker)
    ? (existingRoles.worker?.chainEntries?.[0] ?? null)
    : null;
  const pinnedWorkerProviderId = pinnedWorkerEntry
    ? pinnedWorkerEntry.provider
    : (typeof existingRoles.worker?.chain?.[0] === "string"
      ? existingRoles.worker?.chain?.[0]
      : existingRoles.worker?.chain?.[0]?.provider ?? null);
  const effectiveWorkerProviderId = isRolePinned(existingRoles.worker)
    ? (pinnedWorkerProviderId ?? workerProvider?.id)
    : workerProvider?.id;
  const reviewerProvider = (() => {
    if (cloudProviders.length <= 1) return workerProvider;
    const alternative = pickProvider("strong", new Set([effectiveWorkerProviderId].filter(Boolean)));
    return (alternative && alternative.strongModel != null) ? alternative : workerProvider;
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
      const sameAccount = provider.id === effectiveWorkerProviderId;
      evidence = sameAccount
        ? `Reviewer assigned to ${provider.id} (same account as worker — not quota-independent).`
        : `Reviewer assigned to ${provider.id} to reduce quota contention with worker.`;
    } else if (role === "advisor") {
      // Advisor gets the strongest available model across all providers.
      const all = [...availableProviders];
      provider = all.find(p => p.strongModel) ?? all[0];
      model = provider?.strongModel;
      evidence = `Advisor uses strongest available model (${model ?? "unknown"}) for escalation-only tasks.`;
    } else if (tier === "fast" && ollamaProvider?.fastModel) {
      // For fast roles, prefer local Ollama to save cloud quota.
      provider = ollamaProvider;
      model = ollamaProvider.fastModel;
      evidence = `Local Ollama model (${model}, RAM tier: ${OLLAMA_RAM_TIERS.find(t => ramGb < t.maxGb)?.label ?? "large"}) used for fast role to conserve cloud quota.`;
    } else {
      provider = tier === "strong" ? (workerProvider ?? availableProviders[0]) : pickProvider("fast");
      model = tier === "strong" ? provider?.strongModel : (provider?.fastModel ?? provider?.strongModel);
      evidence = `${provider?.id ?? "unknown"} selected by capability tier (${tier}) for role "${role}".`;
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

  return { recommendations, preset: null, warning, unverifiedRoles };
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

  if (result.unverifiedRoles.length > 0) {
    lines.push("");
    lines.push(`Unrouted roles: ${result.unverifiedRoles.join(", ")}`);
    lines.push("Run `clawsub models --probe` to refresh inventory and retry.");
  }

  return lines.join("\n");
}
