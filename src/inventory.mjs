import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PROVIDERS, probeProvider, isPrivateOrLoopbackUrl } from "./providers.mjs";

export const MODEL_STATUS = {
  ADVERTISED: "advertised",
  ACCOUNT_ENTITLED: "account_entitled",
  RUNTIME_VERIFIED: "runtime_verified",
  UNAVAILABLE: "unavailable",
  UNKNOWN: "unknown",
};

export const INVENTORY_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CATALOG_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

// Static catalog last reviewed: 2026-12.
// Status: advertised — does NOT imply account entitlement.
const CATALOG_DATE = "2026-12-01T00:00:00.000Z";
const ADVERTISED_MODELS = {
  claude: ["claude-opus-4-5", "claude-sonnet-4-5", "claude-haiku-4-5", "claude-sonnet-4", "claude-haiku-3-5"],
  codex: ["codex-mini-latest", "o3", "o4-mini"],
  agy: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
};
// Models confirmed retired/removed by provider.
const RETIRED_MODELS = {
  claude: ["claude-instant-1"],
  codex: [],
  agy: [],
};

export const MAX_PROBE_MODELS = 5;

export function getCacheKey(providerId, homeDir, binary, authSignature = "") {
  return `${providerId}:${homeDir}:${binary}:${authSignature}`;
}

export function isCacheStale(entry, maxAgeMs = INVENTORY_CACHE_MAX_AGE_MS) {
  if (!entry || !entry.checkedAt) return true;
  const checkedTime = new Date(entry.checkedAt).getTime();
  if (Number.isNaN(checkedTime)) return true;
  // Reject entries with malformed expiry.
  if (entry.expiry !== undefined) {
    const expiryTime = new Date(entry.expiry).getTime();
    if (Number.isNaN(expiryTime)) return true;
    if (Date.now() > expiryTime) return true;
  }
  return Date.now() - checkedTime > maxAgeMs;
}

// Returns a resolved-binary signature (path + mtime + size) for cache-key use.
export function getResolvedBinarySignature(binary) {
  try {
    const whichCmd = process.platform === "win32" ? "where" : "which";
    const res = spawnSync(whichCmd, [binary], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "pipe"] });
    if (res.status !== 0) return "not_installed";
    // `where` on Windows may return multiple lines; take the first.
    const resolved = (res.stdout || "").split(/\r?\n/)[0].trim();
    if (!resolved) return "not_installed";
    const stat = fs.statSync(resolved);
    return `${resolved}:${Math.floor(stat.mtimeMs)}:${stat.size}`;
  } catch {
    return "unknown";
  }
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

// Returns a non-secret string that changes when the user logs in/out or switches accounts.
// Uses file mtime + size (not directory mtime) so in-place credential overwrites invalidate cache.
export function getAuthSignature(providerId, homeDir = os.homedir()) {
  const provider = PROVIDERS[providerId];
  if (!provider) return "";
  const auth = provider.checkAuth(homeDir);
  if (!auth.configured) return "unconfigured";
  const fileCandidates = [
    path.join(homeDir, `.${providerId}.json`),
    path.join(homeDir, `.${providerId}`, "credentials.json"),
    path.join(homeDir, `.${providerId}`, "config.json"),
    path.join(homeDir, `.${providerId}`, ".credentials.json"),
    path.join(homeDir, `.${providerId}`, "auth.json"),
  ];
  const parts = [];
  for (const p of fileCandidates) {
    try {
      const stat = fs.statSync(p);
      if (stat.isFile()) parts.push(`${path.basename(p)}:${Math.floor(stat.mtimeMs)}:${stat.size}`);
    } catch {}
  }
  if (parts.length > 0) return `configured:${parts.join(",")}`;
  // Fallback: directory listing size as a lightweight proxy.
  const dirPath = path.join(homeDir, `.${providerId}`);
  try {
    const stat = fs.statSync(dirPath);
    if (stat.isDirectory()) {
      const count = fs.readdirSync(dirPath).length;
      return `configured:dir:${Math.floor(stat.mtimeMs)}:${count}`;
    }
  } catch {}
  return "configured";
}

function sanitizeError(msg) {
  if (!msg || typeof msg !== "string") return "unknown error";
  return msg
    .replace(/\bauthorization[:\s]+bearer\s+\S+/gi, "[credential]")
    .replace(/\bauthorization[:\s]+basic\s+\S+/gi, "[credential]")
    .replace(/\bauthorization[:\s]+\S+/gi, "[credential]")
    .replace(/\b(?:bearer|token|api[_-]?key)\s*[=:\s]\s*\S+/gi, "[credential]")
    .replace(/\b(?:api[_-]?key|secret|token|password|passwd)s?\s*[=:]\s*\S+/gi, "[credential]")
    .replace(/(?:\/[^\s,:'"]+)+/g, "[path]")
    .slice(0, 200);
}

function isBinaryInstalled(binary) {
  try {
    const res = spawnSync("which", [binary], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

function defaultProbeRunner({ command, args, input, timeoutMs = 10_000 } = {}) {
  const res = spawnSync(command, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    input,
    stdio: ["pipe", "pipe", "pipe"],
  });
  return {
    exitCode: res.status ?? 1,
    stdout: (res.stdout || "").trim(),
    stderr: (res.stderr || "").trim(),
    latencyMs: null,
    timedOut: res.signal === "SIGTERM",
    error: res.error?.message ?? null,
  };
}

function getSystemResources() {
  try {
    return { freeMemoryBytes: os.freemem(), totalMemoryBytes: os.totalmem() };
  } catch {
    return null;
  }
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
  return lines.slice(1).map(l => {
    const parts = l.trim().split(/\s+/);
    if (!parts[0]) return null;
    // Preserve units: "2.0 GB" is two columns.
    const size = parts[2] && parts[3] && /^[A-Za-z]+$/.test(parts[3])
      ? `${parts[2]} ${parts[3]}`
      : (parts[2] || null);
    return { id: parts[0], size };
  }).filter(Boolean);
}

export function buildOllamaInventory(opts = {}) {
  const { commandRunner, explicitModels = [] } = opts;
  const checkedAt = new Date().toISOString();
  const expiry = new Date(Date.now() + INVENTORY_CACHE_MAX_AGE_MS).toISOString();
  const runner = commandRunner || runOllamaList;

  let models = [];
  let runnerError = null;

  try {
    const result = runner({ command: "ollama", args: ["list"], timeoutMs: 10_000 });
    if (result.exitCode === 0 && result.stdout) {
      models = parseOllamaList(result.stdout).map(({ id, size }) => {
        const entry = {
          id,
          status: MODEL_STATUS.UNKNOWN,
          installed: true,
          source: "ollama_list",
          checkedAt,
          expiry,
          note: "Locally installed; execution not verified",
        };
        if (size) entry.size = size;
        return entry;
      });
    } else if (result.exitCode !== 0) {
      runnerError = sanitizeError(result.stderr || result.error || "ollama list returned non-zero exit");
    }
  } catch (err) {
    runnerError = sanitizeError(err.message);
  }

  // Apply explicit model selection identically to cloud provider path.
  const explicitSet = new Set(explicitModels);
  if (explicitSet.size > 0) {
    const knownIds = new Set(models.map(m => m.id));
    models = models.map(m => explicitSet.has(m.id) ? { ...m, explicitly_configured: true } : m);
    for (const modelId of explicitSet) {
      if (!knownIds.has(modelId)) {
        models.push({ id: modelId, status: MODEL_STATUS.UNKNOWN, source: "explicit_config", checkedAt, expiry, explicitly_configured: true });
      }
    }
  }

  const systemResources = getSystemResources();
  return { providerId: "ollama", discoverySupported: true, models, checkedAt, expiry, error: runnerError, ...(systemResources ? { systemResources } : {}) };
}

export function buildCloudProviderInventory(providerId, opts = {}) {
  const { homeDir = os.homedir(), explicitModels = [], probe = false, commandRunner, probeTimeoutMs, maxProbeTargets, _nowMs, _listEntitledModels } = opts;
  const nowMs = _nowMs ?? Date.now();
  const checkedAt = new Date().toISOString();
  const expiry = new Date(nowMs + INVENTORY_CACHE_MAX_AGE_MS).toISOString();
  const provider = PROVIDERS[providerId];
  if (!provider) throw new Error(`Unknown provider: ${providerId}`);

  const binary = provider.binary ?? providerId;
  const binaryInstalled = isBinaryInstalled(binary);
  const auth = provider.checkAuth(homeDir);
  const advertisedIds = (ADVERTISED_MODELS[providerId] || []).filter(
    id => !(RETIRED_MODELS[providerId] || []).includes(id)
  );
  const retiredIds = new Set(RETIRED_MODELS[providerId] || []);
  const explicitSet = new Set(explicitModels);
  const runner = commandRunner || defaultProbeRunner;
  const catalogAge = nowMs - new Date(CATALOG_DATE).getTime();
  const catalogStale = catalogAge > CATALOG_MAX_AGE_MS;
  const advertisedExpiry = catalogStale
    ? expiry
    : new Date(Math.min(nowMs + INVENTORY_CACHE_MAX_AGE_MS, new Date(CATALOG_DATE).getTime() + CATALOG_MAX_AGE_MS)).toISOString();

  let accountEntitledIds = new Set();
  const resolvedEntitlementFn = _listEntitledModels || (auth.configured && typeof provider.listEntitledModels === "function" ? provider.listEntitledModels : null);
  if (resolvedEntitlementFn) {
    try {
      const entitled = resolvedEntitlementFn({ homeDir, commandRunner: runner });
      if (Array.isArray(entitled)) accountEntitledIds = new Set(entitled);
    } catch {}
  }

  // Only probe explicitly selected models (up to bound) to avoid exhaustive inference.
  const probeTargets = probe && auth.configured
    ? new Set(explicitModels.slice(0, maxProbeTargets ?? MAX_PROBE_MODELS))
    : new Set();

  let probeSucceeded = false;
  const models = [];

  for (const modelId of advertisedIds) {
    const entry = {
      id: modelId,
      status: MODEL_STATUS.ADVERTISED,
      source: "provider_docs",
      catalogDate: CATALOG_DATE,
      checkedAt,
      expiry: advertisedExpiry,
      explicitly_configured: explicitSet.has(modelId) ? true : undefined,
    };
    if (catalogStale) {
      entry.status = MODEL_STATUS.UNKNOWN;
      entry.catalogNote = "Static catalog may be stale; verify with --probe";
    }
    if (accountEntitledIds.has(modelId)) {
      entry.status = MODEL_STATUS.ACCOUNT_ENTITLED;
      entry.source = "account_metadata";
    }
    if (entry.explicitly_configured === undefined) delete entry.explicitly_configured;

    if (probeTargets.has(modelId)) {
      const probeResult = probeProvider(providerId, { homeDir, model: modelId, commandRunner: runner, timeoutMs: probeTimeoutMs || 10_000 });
      entry.probeStatus = probeResult.status;
      entry.source = "probe";
      if (probeResult.status === "success") {
        entry.status = MODEL_STATUS.RUNTIME_VERIFIED;
        probeSucceeded = true;
      } else if (probeResult.status === "auth" || probeResult.status === "unavailable") {
        entry.status = MODEL_STATUS.UNAVAILABLE;
        if (probeResult.detail) entry.note = probeResult.detail;
      }
    }
    models.push(entry);
  }

  for (const modelId of retiredIds) {
    models.push({
      id: modelId,
      status: MODEL_STATUS.UNAVAILABLE,
      source: "provider_docs",
      catalogDate: CATALOG_DATE,
      checkedAt,
      expiry,
      note: "Retired by provider",
    });
  }

  for (const modelId of explicitSet) {
    if (!advertisedIds.includes(modelId) && !retiredIds.has(modelId)) {
      const entry = {
        id: modelId,
        status: MODEL_STATUS.UNKNOWN,
        source: "explicit_config",
        checkedAt,
        expiry,
        explicitly_configured: true,
      };
      if (accountEntitledIds.has(modelId)) {
        entry.status = MODEL_STATUS.ACCOUNT_ENTITLED;
        entry.source = "account_metadata";
      }
      if (probeTargets.has(modelId)) {
        const probeResult = probeProvider(providerId, { homeDir, model: modelId, commandRunner: runner, timeoutMs: probeTimeoutMs || 10_000 });
        entry.probeStatus = probeResult.status;
        entry.source = "probe";
        if (probeResult.status === "success") {
          entry.status = MODEL_STATUS.RUNTIME_VERIFIED;
          probeSucceeded = true;
        } else if (probeResult.status === "auth" || probeResult.status === "unavailable") {
          entry.status = MODEL_STATUS.UNAVAILABLE;
          entry.note = probeResult.detail || "authentication required";
        }
      }
      models.push(entry);
    }
  }

  // Include all non-retired account-entitled IDs not already in advertised or explicit lists.
  for (const modelId of accountEntitledIds) {
    if (!advertisedIds.includes(modelId) && !retiredIds.has(modelId) && !explicitSet.has(modelId)) {
      models.push({
        id: modelId,
        status: MODEL_STATUS.ACCOUNT_ENTITLED,
        source: "account_metadata",
        checkedAt,
        expiry,
      });
    }
  }

  const entitlementDiscovery = !auth.configured
    ? "not_configured"
    : accountEntitledIds.size > 0
    ? "account_entitled"
    : probeSucceeded
    ? "evidenced_via_probe"
    : "unknown";

  return {
    providerId,
    discoverySupported: provider.discoverySupported ?? "unknown",
    entitlementDiscovery,
    binaryInstalled,
    authConfigured: auth.configured,
    authDetail: auth.detail,
    models,
    checkedAt,
    expiry: advertisedExpiry,
    note: "Provider exposes no entitlement API via CLI; advertised models may not reflect account entitlement. Use --probe to runtime-verify.",
  };
}

export function buildLocalOpenAIInventory(opts = {}) {
  const { probe = false, explicitModels = [], url: optsUrl, allowRemote: optsAllowRemote } = opts;
  const allowRemote = optsAllowRemote === true || (optsAllowRemote !== false && process.env.CLAWSUB_LOCAL_OPENAI_ALLOW_REMOTE === "1");
  const checkedAt = new Date().toISOString();
  const expiry = new Date(Date.now() + 3600000).toISOString();
  const provider = PROVIDERS["local-openai"];
  const auth = provider.checkAuth();
  let models = [];
  let runnerError = null;

  if (probe) {
    const baseUrl = (optsUrl || process.env.CLAWSUB_LOCAL_OPENAI_URL || "http://127.0.0.1:8080/v1").replace(/\/$/, "");
    let parsedUrl;
    try { parsedUrl = new URL(baseUrl); } catch { parsedUrl = null; }
    if (!parsedUrl || (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:")) {
      runnerError = `local-openai: invalid URL "${baseUrl}" — must use http or https`;
    } else if (!isPrivateOrLoopbackUrl(baseUrl) && !allowRemote) {
      runnerError = `local-openai: URL "${baseUrl}" is not a loopback/private address. Set allowRemote:true to permit remote endpoints.`;
    }
    if (runnerError) {
      return { providerId: "local-openai", discoverySupported: true, authConfigured: auth.configured, authDetail: auth.detail, models, checkedAt, expiry, error: runnerError };
    }
    const listScript =
      `(async()=>{try{const r=await fetch(${JSON.stringify(baseUrl + "/models")},{redirect:"error"});` +
      `if(!r.ok)throw new Error("HTTP "+r.status);` +
      `const j=await r.json();` +
      `const ids=(j&&Array.isArray(j.data)?j.data:[]).map(m=>m.id??m).filter(Boolean);` +
      `process.stdout.write(JSON.stringify(ids));process.exit(0);}` +
      `catch(e){process.stderr.write(e.message);process.exit(1);}})();`;
    try {
      const res = spawnSync("node", ["-e", listScript], { encoding: "utf8", timeout: 8000 });
      if (res.status === 0 && res.stdout) {
        const ids = JSON.parse(res.stdout);
        models = ids.map((id) => ({
          id,
          status: MODEL_STATUS.RUNTIME_VERIFIED,
          source: "probe",
          checkedAt,
          expiry,
        }));
      } else {
        runnerError = res.stderr || "listModels probe returned non-zero exit";
      }
    } catch (err) {
      runnerError = err.message;
    }
  }

  const explicitSet = new Set(explicitModels);
  if (explicitSet.size > 0) {
    const knownIds = new Set(models.map((m) => m.id));
    for (const modelId of explicitSet) {
      if (!knownIds.has(modelId)) {
        models.push({ id: modelId, status: MODEL_STATUS.UNKNOWN, source: "explicit_config", checkedAt, expiry, explicitly_configured: true });
      }
    }
  }

  return {
    providerId: "local-openai",
    discoverySupported: true,
    authConfigured: auth.configured,
    authDetail: auth.detail,
    models,
    checkedAt,
    expiry,
    ...(runnerError ? { error: runnerError } : {}),
  };
}

export function buildProviderInventory(providerId, opts = {}) {
  if (providerId === "ollama") return buildOllamaInventory(opts);
  if (providerId === "local-openai") return buildLocalOpenAIInventory(opts);
  return buildCloudProviderInventory(providerId, opts);
}

export function buildAllInventory(providerIds = Object.keys(PROVIDERS), opts = {}) {
  const uniqueIds = [...new Set(providerIds)];
  const results = {};
  let globalProbeCount = 0;
  for (const id of uniqueIds) {
    try {
      const remaining = MAX_PROBE_MODELS - globalProbeCount;
      const providerOpts = opts.probe && opts.explicitModels && remaining < opts.explicitModels.length
        ? { ...opts, maxProbeTargets: Math.max(0, remaining) }
        : opts;
      results[id] = buildProviderInventory(id, providerOpts);
      if (opts.probe) {
        globalProbeCount += (results[id].models || []).filter(m => m.probeStatus !== undefined).length;
      }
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
      const discStr = entry.discoverySupported === true ? "supported" : entry.discoverySupported === false ? "not supported" : "unknown";
      lines.push(`  Discovery: ${discStr}`);
      if (entry.entitlementDiscovery) lines.push(`  Entitlement: ${entry.entitlementDiscovery}`);
      if (entry.binaryInstalled !== undefined) lines.push(`  Binary installed: ${entry.binaryInstalled}`);
      if (entry.authDetail) lines.push(`  Auth: ${entry.authDetail}`);
      if (entry.note) lines.push(`  Note: ${entry.note}`);
      if (entry.systemResources) {
        const { freeMemoryBytes, totalMemoryBytes } = entry.systemResources;
        lines.push(`  System memory: ${Math.round(freeMemoryBytes / 1024 / 1024)} MB free / ${Math.round(totalMemoryBytes / 1024 / 1024)} MB total`);
      }
      if (entry.checkedAt) lines.push(`  Checked: ${entry.checkedAt}`);
      if (entry.models.length === 0) {
        lines.push(`  Models: (none discovered)`);
      } else {
        lines.push(`  Models (${entry.models.length}):`);
        for (const m of entry.models) {
          const flags = [];
          if (m.explicitly_configured) flags.push("explicitly-configured");
          if (m.installed) flags.push("installed");
          if (m.size) flags.push(`size=${m.size}`);
          if (m.note) flags.push(m.note);
          const flagStr = flags.length ? `  — ${flags.join("; ")}` : "";
          const timing = m.checkedAt ? ` checkedAt=${m.checkedAt}` : "";
          const exp = m.expiry ? ` expiry=${m.expiry}` : "";
          lines.push(`    ${m.id}  [${m.status}]  source=${m.source}${flagStr}${timing}${exp}`);
        }
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}
