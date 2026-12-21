import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PROVIDERS, probeProvider } from "./providers.mjs";

export const MODEL_STATUS = {
  ADVERTISED: "advertised",
  ACCOUNT_ENTITLED: "account_entitled",
  RUNTIME_VERIFIED: "runtime_verified",
  UNAVAILABLE: "unavailable",
  UNKNOWN: "unknown",
};

export const INVENTORY_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// Publicly-known models per provider (source: provider docs).
// Status: advertised — does NOT imply account entitlement.
const ADVERTISED_MODELS = {
  claude: ["claude-opus-4-5", "claude-sonnet-4-5", "claude-haiku-4-5", "claude-sonnet-4", "claude-haiku-3-5"],
  codex: ["codex-mini-latest", "o3", "o4-mini"],
  agy: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
};

export function getCacheKey(providerId, homeDir, binary) {
  return `${providerId}:${homeDir}:${binary}`;
}

export function isCacheStale(entry, maxAgeMs = INVENTORY_CACHE_MAX_AGE_MS) {
  if (!entry || !entry.checkedAt) return true;
  return Date.now() - new Date(entry.checkedAt).getTime() > maxAgeMs;
}

export function loadInventoryCache(stateDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(stateDir, "inventory-cache.json"), "utf8"));
  } catch {
    return {};
  }
}

export function saveInventoryCache(stateDir, cache) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, "inventory-cache.json"), JSON.stringify(cache, null, 2), "utf8");
}

function runOllamaList({ timeoutMs = 10_000 } = {}) {
  const res = spawnSync("ollama", ["list"], {
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    exitCode: res.status ?? 1,
    stdout: (res.stdout || "").trim(),
    stderr: (res.stderr || "").trim(),
    error: res.error?.message ?? null,
  };
}

function parseOllamaList(stdout) {
  const lines = stdout.trim().split("\n");
  if (lines.length <= 1) return [];
  return lines.slice(1).map(l => l.trim().split(/\s+/)[0]).filter(Boolean);
}

export function buildOllamaInventory(opts = {}) {
  const { commandRunner } = opts;
  const checkedAt = new Date().toISOString();
  const expiry = new Date(Date.now() + INVENTORY_CACHE_MAX_AGE_MS).toISOString();
  const runner = commandRunner || runOllamaList;

  let models = [];
  let runnerError = null;

  try {
    const result = runner({ command: "ollama", args: ["list"], timeoutMs: 10_000 });
    if (result.exitCode === 0 && result.stdout) {
      models = parseOllamaList(result.stdout).map(id => ({
        id,
        status: MODEL_STATUS.RUNTIME_VERIFIED,
        source: "ollama_list",
        checkedAt,
        expiry,
        note: "Locally installed; task fitness is not assessed",
      }));
    } else if (result.exitCode !== 0) {
      runnerError = result.stderr || result.error || "ollama list returned non-zero exit";
    }
  } catch (err) {
    runnerError = err.message;
  }

  return { providerId: "ollama", discoverySupported: true, models, checkedAt, error: runnerError };
}

export function buildCloudProviderInventory(providerId, opts = {}) {
  const { homeDir = os.homedir(), explicitModels = [], probe = false, commandRunner, probeTimeoutMs } = opts;
  const checkedAt = new Date().toISOString();
  const expiry = new Date(Date.now() + INVENTORY_CACHE_MAX_AGE_MS).toISOString();
  const provider = PROVIDERS[providerId];
  if (!provider) throw new Error(`Unknown provider: ${providerId}`);

  const auth = provider.checkAuth(homeDir);
  const advertisedIds = ADVERTISED_MODELS[providerId] || [];
  const explicitSet = new Set(explicitModels);

  const models = [];

  for (const modelId of advertisedIds) {
    const entry = {
      id: modelId,
      status: MODEL_STATUS.ADVERTISED,
      source: "provider_docs",
      checkedAt,
      expiry,
      explicitly_configured: explicitSet.has(modelId) ? true : undefined,
    };
    if (entry.explicitly_configured === undefined) delete entry.explicitly_configured;

    if (probe && commandRunner && auth.configured) {
      const probeResult = probeProvider(providerId, { homeDir, model: modelId, commandRunner, timeoutMs: probeTimeoutMs || 10_000 });
      entry.probeStatus = probeResult.status;
      if (probeResult.status === "success") {
        entry.status = MODEL_STATUS.RUNTIME_VERIFIED;
      } else if (probeResult.status === "auth" || probeResult.status === "unavailable") {
        entry.status = MODEL_STATUS.UNAVAILABLE;
        if (probeResult.detail) entry.note = probeResult.detail;
      }
    }
    models.push(entry);
  }

  for (const modelId of explicitSet) {
    if (!advertisedIds.includes(modelId)) {
      const entry = {
        id: modelId,
        status: MODEL_STATUS.UNKNOWN,
        source: "explicit_config",
        checkedAt,
        expiry,
        explicitly_configured: true,
      };
      if (probe && commandRunner && auth.configured) {
        const probeResult = probeProvider(providerId, { homeDir, model: modelId, commandRunner, timeoutMs: probeTimeoutMs || 10_000 });
        entry.probeStatus = probeResult.status;
        if (probeResult.status === "success") {
          entry.status = MODEL_STATUS.RUNTIME_VERIFIED;
        } else if (probeResult.status === "auth") {
          entry.status = MODEL_STATUS.UNAVAILABLE;
          entry.note = "authentication required";
        }
      }
      models.push(entry);
    }
  }

  return {
    providerId,
    discoverySupported: false,
    authConfigured: auth.configured,
    authDetail: auth.detail,
    models,
    checkedAt,
    note: "Provider exposes no entitlement API via CLI; advertised models may not reflect account entitlement. Use --probe to runtime-verify.",
  };
}

export function buildProviderInventory(providerId, opts = {}) {
  if (providerId === "ollama") return buildOllamaInventory(opts);
  return buildCloudProviderInventory(providerId, opts);
}

export function buildAllInventory(providerIds = Object.keys(PROVIDERS), opts = {}) {
  const results = {};
  for (const id of providerIds) {
    try {
      results[id] = buildProviderInventory(id, opts);
    } catch (err) {
      results[id] = { providerId: id, error: err.message, models: [], checkedAt: new Date().toISOString() };
    }
  }
  return results;
}

export function formatInventoryHuman(inventory) {
  const lines = [];
  for (const [id, entry] of Object.entries(inventory)) {
    lines.push(`Provider: ${id}`);
    if (entry.error) {
      lines.push(`  Error: ${entry.error}`);
    } else {
      lines.push(`  Discovery: ${entry.discoverySupported ? "supported" : "not supported"}`);
      if (entry.authDetail) lines.push(`  Auth: ${entry.authDetail}`);
      if (entry.note) lines.push(`  Note: ${entry.note}`);
      if (entry.models.length === 0) {
        lines.push(`  Models: (none discovered)`);
      } else {
        lines.push(`  Models (${entry.models.length}):`);
        for (const m of entry.models) {
          const flags = [];
          if (m.explicitly_configured) flags.push("explicitly-configured");
          if (m.note) flags.push(m.note);
          const flagStr = flags.length ? `  — ${flags.join("; ")}` : "";
          lines.push(`    ${m.id}  [${m.status}]  source=${m.source}${flagStr}`);
        }
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}
