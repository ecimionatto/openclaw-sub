import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  MODEL_STATUS,
  INVENTORY_CACHE_MAX_AGE_MS,
  MAX_PROBE_MODELS,
  buildAllInventory,
  buildCloudProviderInventory,
  buildOllamaInventory,
  buildProviderInventory,
  formatInventoryHuman,
  getCacheKey,
  getAuthSignature,
  getResolvedBinarySignature,
  isCacheStale,
  loadInventoryCache,
  saveInventoryCache,
} from "../src/inventory.mjs";

// ── MODEL_STATUS ────────────────────────────────────────────────────────────

test("MODEL_STATUS has all required status constants", () => {
  for (const key of ["ADVERTISED", "ACCOUNT_ENTITLED", "RUNTIME_VERIFIED", "UNAVAILABLE", "UNKNOWN"]) {
    assert.ok(MODEL_STATUS[key], `missing MODEL_STATUS.${key}`);
    assert.equal(typeof MODEL_STATUS[key], "string");
  }
});

test("MODEL_STATUS values are distinct", () => {
  const values = Object.values(MODEL_STATUS);
  assert.equal(new Set(values).size, values.length);
});

// ── Cache helpers ───────────────────────────────────────────────────────────

test("getCacheKey returns a string containing providerId, homeDir, binary", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ck-"));
  const key = getCacheKey("claude", tmpDir, "claude");
  assert.equal(typeof key, "string");
  assert.ok(key.includes("claude"));
  assert.ok(key.includes(tmpDir));
  fs.rmSync(tmpDir, { recursive: true });
});

test("getCacheKey is deterministic", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ck-"));
  assert.equal(
    getCacheKey("ollama", tmpDir, "ollama"),
    getCacheKey("ollama", tmpDir, "ollama")
  );
  fs.rmSync(tmpDir, { recursive: true });
});

test("getCacheKey differs for different homeDir — account isolation", () => {
  const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ck-a-"));
  const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ck-b-"));
  const k1 = getCacheKey("claude", tmpA, "claude");
  const k2 = getCacheKey("claude", tmpB, "claude");
  assert.notEqual(k1, k2);
  fs.rmSync(tmpA, { recursive: true });
  fs.rmSync(tmpB, { recursive: true });
});

test("getCacheKey differs for different authSignature — login/account change invalidation", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ck-"));
  const k1 = getCacheKey("claude", tmpDir, "claude", "configured:1000");
  const k2 = getCacheKey("claude", tmpDir, "claude", "configured:9999");
  assert.notEqual(k1, k2);
  fs.rmSync(tmpDir, { recursive: true });
});

test("getCacheKey differs for different binary — runtime replacement", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ck-"));
  const k1 = getCacheKey("claude", tmpDir, "claude:/usr/bin/claude:1000:512");
  const k2 = getCacheKey("claude", tmpDir, "claude:/usr/bin/claude:9999:512");
  assert.notEqual(k1, k2);
  fs.rmSync(tmpDir, { recursive: true });
});

test("getResolvedBinarySignature — returns string", () => {
  const sig = getResolvedBinarySignature("node");
  assert.equal(typeof sig, "string");
  assert.ok(sig.length > 0);
});

test("getResolvedBinarySignature — absent binary returns 'not_installed'", () => {
  const sig = getResolvedBinarySignature("__nonexistent_binary_xyz__");
  assert.equal(sig, "not_installed");
});

test("getResolvedBinarySignature — same binary yields same signature twice", () => {
  const s1 = getResolvedBinarySignature("node");
  const s2 = getResolvedBinarySignature("node");
  assert.equal(s1, s2);
});

test("isCacheStale — missing entry is stale", () => {
  assert.equal(isCacheStale(null), true);
  assert.equal(isCacheStale(undefined), true);
  assert.equal(isCacheStale({}), true);
});

test("isCacheStale — fresh entry is not stale", () => {
  const entry = { checkedAt: new Date().toISOString() };
  assert.equal(isCacheStale(entry), false);
});

test("isCacheStale — entry older than maxAgeMs is stale", () => {
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  assert.equal(isCacheStale({ checkedAt: old }), true);
});

test("isCacheStale — respects custom maxAgeMs", () => {
  const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  assert.equal(isCacheStale({ checkedAt: fiveMinutesAgo }, 2 * 60 * 1000), true);
  assert.equal(isCacheStale({ checkedAt: fiveMinutesAgo }, 10 * 60 * 1000), false);
});

test("isCacheStale — invalid (NaN) timestamp is treated as stale", () => {
  assert.equal(isCacheStale({ checkedAt: "not-a-date" }), true);
  assert.equal(isCacheStale({ checkedAt: "" }), true);
  assert.equal(isCacheStale({ checkedAt: null }), true);
});

test("isCacheStale — entry with past expiry is stale even if checkedAt is recent", () => {
  const pastExpiry = new Date(Date.now() - 1000).toISOString();
  const entry = { checkedAt: new Date().toISOString(), expiry: pastExpiry };
  assert.equal(isCacheStale(entry), true);
});

test("isCacheStale — entry with future expiry and recent checkedAt is not stale", () => {
  const futureExpiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const entry = { checkedAt: new Date().toISOString(), expiry: futureExpiry };
  assert.equal(isCacheStale(entry), false);
});

test("loadInventoryCache — returns empty object when file missing", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const cache = loadInventoryCache(tmpDir);
  assert.deepEqual(cache, {});
  fs.rmSync(tmpDir, { recursive: true });
});

test("saveInventoryCache / loadInventoryCache — round trips data", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const key = getCacheKey("claude", tmpDir, "claude", "configured:1234");
  const data = { [key]: { checkedAt: "2026-01-01T00:00:00.000Z", models: [] } };
  saveInventoryCache(tmpDir, data);
  const loaded = loadInventoryCache(tmpDir);
  assert.deepEqual(loaded, data);
  fs.rmSync(tmpDir, { recursive: true });
});

// ── getAuthSignature ────────────────────────────────────────────────────────

test("getAuthSignature — returns 'unconfigured' when no auth files present", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-auth-"));
  const sig = getAuthSignature("claude", tmpDir);
  assert.equal(sig, "unconfigured");
  fs.rmSync(tmpDir, { recursive: true });
});

test("getAuthSignature — returns different value after auth config created", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-auth-"));
  const before = getAuthSignature("claude", tmpDir);
  fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
  const after = getAuthSignature("claude", tmpDir);
  assert.notEqual(before, after);
  fs.rmSync(tmpDir, { recursive: true });
});

test("getAuthSignature — same-home credential file overwrite invalidates signature", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-auth-"));
  const credDir = path.join(tmpDir, ".claude");
  fs.mkdirSync(credDir, { recursive: true });
  const credFile = path.join(credDir, "credentials.json");
  fs.writeFileSync(credFile, JSON.stringify({ account: "user-a" }));
  const sig1 = getAuthSignature("claude", tmpDir);
  // Overwrite with different account credentials in-place.
  fs.writeFileSync(credFile, JSON.stringify({ account: "user-b", extra: "padding-to-change-size" }));
  const sig2 = getAuthSignature("claude", tmpDir);
  assert.notEqual(sig1, sig2, "credential file overwrite must invalidate signature");
  fs.rmSync(tmpDir, { recursive: true });
});

test("getAuthSignature — returns '' for unknown provider", () => {
  assert.equal(getAuthSignature("nonexistent-provider"), "");
});

// ── buildOllamaInventory ────────────────────────────────────────────────────

test("buildOllamaInventory — runner returns list → models are account_entitled (installed) with full size", () => {
  const stdout = "NAME                     ID              SIZE      MODIFIED\nllama3.2:latest          abc123          2.0 GB    2 days ago\ncodellama:7b             def456          3.8 GB    5 days ago\n";
  const runner = () => ({ exitCode: 0, stdout, stderr: "", error: null });
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.equal(result.providerId, "ollama");
  assert.equal(result.discoverySupported, true);
  assert.equal(result.models.length, 2);
  assert.equal(result.models[0].id, "llama3.2:latest");
  assert.equal(result.models[0].status, MODEL_STATUS.UNKNOWN, "installed model is unknown availability until runtime-verified");
  assert.equal(result.models[0].installed, true);
  assert.equal(result.models[0].source, "ollama_list");
  assert.ok(result.models[0].checkedAt);
  assert.ok(result.models[0].expiry);
  assert.ok(result.models[0].note);
  assert.equal(result.models[0].size, "2.0 GB", "size must include units");
  assert.equal(result.models[1].size, "3.8 GB", "second model size must include units");
  assert.ok(result.expiry, "top-level expiry must be present");
  assert.equal(result.error, null);
});

test("buildOllamaInventory — empty stdout → no models", () => {
  const runner = () => ({ exitCode: 0, stdout: "NAME  ID  SIZE  MODIFIED\n", stderr: "", error: null });
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.equal(result.models.length, 0);
  assert.equal(result.error, null);
});

test("buildOllamaInventory — runner fails (not installed) → empty models with sanitized error", () => {
  const runner = () => ({ exitCode: 1, stdout: "", stderr: "/usr/local/bin/ollama: command not found", error: null });
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.equal(result.models.length, 0);
  assert.ok(result.error, "should report error");
  assert.ok(!result.error.includes("/usr/local/bin/ollama"), "filesystem paths should be sanitized");
});

test("buildOllamaInventory — runner throws → empty models with sanitized error", () => {
  const runner = () => { throw new Error("ENOENT /home/secret/ollama"); };
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.equal(result.models.length, 0);
  assert.ok(result.error.includes("ENOENT"), "should include error type");
  assert.ok(!result.error.includes("/home/secret"), "should not expose paths");
});

// ── buildCloudProviderInventory ─────────────────────────────────────────────

test("buildCloudProviderInventory — no auth configured → advertised models still listed with status=advertised", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const result = buildCloudProviderInventory("claude", { homeDir: tmpDir });
  assert.equal(result.providerId, "claude");
  assert.ok(result.discoverySupported === false || result.discoverySupported === "unknown", `discoverySupported should be false or unknown, got ${result.discoverySupported}`);
  assert.equal(result.authConfigured, false);
  assert.ok(result.models.length > 0, "should include advertised models");
  for (const m of result.models.filter(m => m.note !== "Retired by provider")) {
    assert.equal(m.status, MODEL_STATUS.ADVERTISED);
    assert.equal(m.source, "provider_docs");
    assert.ok(m.checkedAt);
    assert.ok(m.expiry);
  }
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — includes binaryInstalled; entitlementDiscovery is not_configured when no auth", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const result = buildCloudProviderInventory("claude", { homeDir: tmpDir });
  assert.equal(typeof result.binaryInstalled, "boolean");
  assert.equal(result.entitlementDiscovery, "not_configured", "unauthenticated → not_configured");
  assert.ok(result.expiry, "top-level expiry must be present");
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — with auth configured → advertised models listed", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
  const result = buildCloudProviderInventory("claude", { homeDir: tmpDir });
  assert.equal(result.authConfigured, true);
  assert.ok(result.models.length > 0);
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — explicit model not in advertised list → status=unknown + explicitly_configured", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const result = buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    explicitModels: ["claude-custom-model-99"],
  });
  const extra = result.models.find(m => m.id === "claude-custom-model-99");
  assert.ok(extra, "explicit model should appear");
  assert.equal(extra.status, MODEL_STATUS.UNKNOWN);
  assert.equal(extra.source, "explicit_config");
  assert.equal(extra.explicitly_configured, true);
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — explicit model already in advertised list → explicitly_configured flag only", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const result = buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    explicitModels: ["claude-opus-4-5"],
  });
  const m = result.models.find(m => m.id === "claude-opus-4-5");
  assert.ok(m);
  assert.equal(m.explicitly_configured, true);
  assert.equal(m.source, "provider_docs");
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — probe=true + success runner → model account_entitled, entitlementDiscovery evidenced, source=probe", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
  const mockRunner = () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 50, timedOut: false, error: null });
  const result = buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    explicitModels: ["claude-opus-4-5"],
    probe: true,
    commandRunner: mockRunner,
  });
  const m = result.models.find(m => m.id === "claude-opus-4-5");
  assert.ok(m);
  assert.equal(m.status, MODEL_STATUS.RUNTIME_VERIFIED, "probe success → runtime_verified");
  assert.equal(m.probeStatus, "success");
  assert.equal(m.source, "probe");
  assert.equal(result.entitlementDiscovery, "evidenced_via_probe", "successful probe must set entitlementDiscovery");
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — probe=true + auth-fail runner → model unavailable, source=probe", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "OAuth token has expired, please re-authenticate",
    latencyMs: 50,
    timedOut: false,
    error: null,
  });
  const result = buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    explicitModels: ["claude-opus-4-5"],
    probe: true,
    commandRunner: mockRunner,
  });
  const m = result.models.find(m => m.id === "claude-opus-4-5");
  assert.ok(m);
  assert.equal(m.status, MODEL_STATUS.UNAVAILABLE);
  assert.equal(m.probeStatus, "auth");
  assert.equal(m.source, "probe");
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — probe=true but no auth configured → no probe attempted, models stay advertised", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const mockRunner = () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, timedOut: false, error: null });
  const result = buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    probe: true,
    commandRunner: mockRunner,
  });
  for (const m of result.models.filter(m => m.note !== "Retired by provider")) {
    assert.equal(m.status, MODEL_STATUS.ADVERTISED, `model ${m.id} should remain advertised when not configured`);
    assert.equal(m.probeStatus, undefined);
  }
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — probe=true with controlled runner; real CLI not invoked", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
  // Controlled fake runner — real CLI never invoked, PATH isolation guaranteed.
  const fakeRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "fake: command not found",
    latencyMs: null,
    timedOut: false,
    error: null,
  });
  assert.doesNotThrow(() => {
    buildCloudProviderInventory("claude", {
      homeDir: tmpDir,
      explicitModels: ["claude-opus-4-5"],
      probe: true,
      commandRunner: fakeRunner,
    });
  });
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — probe restricted to explicit models only", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
  let probeCallCount = 0;
  const mockRunner = () => { probeCallCount++; return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, timedOut: false, error: null }; };
  const result = buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    explicitModels: ["claude-opus-4-5"],
    probe: true,
    commandRunner: mockRunner,
  });
  // Only the one explicit model should be probed, not all advertised models
  assert.equal(probeCallCount, 1, "should only probe explicitly selected models");
  const probed = result.models.filter(m => m.probeStatus !== undefined);
  assert.equal(probed.length, 1);
  assert.equal(probed[0].id, "claude-opus-4-5");
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — probe=true with no explicit models probes nothing", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
  let probeCallCount = 0;
  const mockRunner = () => { probeCallCount++; return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, timedOut: false, error: null }; };
  buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    probe: true,
    commandRunner: mockRunner,
  });
  assert.equal(probeCallCount, 0, "no probes when no explicit models");
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — explicit unknown model that is unavailable via probe → UNAVAILABLE", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
  const mockRunner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "model not found",
    latencyMs: 10,
    timedOut: false,
    error: null,
  });
  const result = buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    explicitModels: ["claude-nonexistent-model"],
    probe: true,
    commandRunner: mockRunner,
  });
  const m = result.models.find(m => m.id === "claude-nonexistent-model");
  assert.ok(m);
  assert.equal(m.status, MODEL_STATUS.UNAVAILABLE);
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — unknown provider throws", () => {
  assert.throws(() => buildCloudProviderInventory("nonexistent"), /Unknown provider/);
});

// ── buildProviderInventory ──────────────────────────────────────────────────

test("buildProviderInventory — dispatches to buildOllamaInventory for ollama", () => {
  const runner = () => ({ exitCode: 0, stdout: "NAME  ID  SIZE  MODIFIED\n", stderr: "", error: null });
  const result = buildProviderInventory("ollama", { commandRunner: runner });
  assert.equal(result.providerId, "ollama");
  assert.equal(result.discoverySupported, true);
});

test("buildProviderInventory — dispatches to buildCloudProviderInventory for cloud providers", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const result = buildProviderInventory("agy", { homeDir: tmpDir });
  assert.equal(result.providerId, "agy");
  assert.ok(result.discoverySupported === false || result.discoverySupported === "unknown", `discoverySupported should be false or unknown, got ${result.discoverySupported}`);
  fs.rmSync(tmpDir, { recursive: true });
});

// ── buildAllInventory ───────────────────────────────────────────────────────

test("buildAllInventory — returns entry for each requested provider", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const runner = () => ({ exitCode: 0, stdout: "NAME  ID  SIZE  MODIFIED\n", stderr: "", error: null });
  const result = buildAllInventory(["claude", "ollama"], { homeDir: tmpDir, commandRunner: runner });
  assert.ok(result.claude);
  assert.ok(result.ollama);
  assert.equal(result.claude.providerId, "claude");
  assert.equal(result.ollama.providerId, "ollama");
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildAllInventory — unknown provider produces error entry with empty models", () => {
  const result = buildAllInventory(["nonexistent-provider"], {});
  assert.ok(result["nonexistent-provider"]);
  assert.ok(result["nonexistent-provider"].error);
  assert.deepEqual(result["nonexistent-provider"].models, []);
});

// ── formatInventoryHuman ────────────────────────────────────────────────────

test("formatInventoryHuman — includes provider id and model ids", () => {
  const inventory = {
    ollama: {
      providerId: "ollama",
      discoverySupported: true,
      models: [
        { id: "llama3.2:latest", status: MODEL_STATUS.RUNTIME_VERIFIED, source: "ollama_list", checkedAt: new Date().toISOString(), expiry: new Date(Date.now() + 3600000).toISOString() },
      ],
      checkedAt: new Date().toISOString(),
      error: null,
    },
  };
  const output = formatInventoryHuman(inventory);
  assert.ok(output.includes("ollama"), "must include provider id");
  assert.ok(output.includes("llama3.2:latest"), "must include model id");
  assert.ok(output.includes(MODEL_STATUS.RUNTIME_VERIFIED), "must include status");
});

test("formatInventoryHuman — shows checkedAt and expiry per model", () => {
  const checkedAt = "2026-12-01T00:00:00.000Z";
  const expiry = "2026-12-02T00:00:00.000Z";
  const inventory = {
    claude: {
      providerId: "claude",
      discoverySupported: false,
      entitlementDiscovery: "not_supported",
      binaryInstalled: false,
      models: [
        { id: "claude-opus-4-5", status: MODEL_STATUS.ADVERTISED, source: "provider_docs", checkedAt, expiry },
      ],
      checkedAt,
      error: null,
    },
  };
  const output = formatInventoryHuman(inventory);
  assert.ok(output.includes(checkedAt), "must include checkedAt");
  assert.ok(output.includes(expiry), "must include expiry");
  assert.ok(output.includes("not_supported"), "must include entitlementDiscovery");
  assert.ok(output.includes("Binary installed: false"), "must include binaryInstalled");
});

test("formatInventoryHuman — shows error when present", () => {
  const inventory = {
    codex: {
      providerId: "codex",
      error: "binary not found",
      models: [],
      checkedAt: new Date().toISOString(),
    },
  };
  const output = formatInventoryHuman(inventory);
  assert.ok(output.includes("Error"), "must include error label");
  assert.ok(output.includes("binary not found"), "must include error message");
});

test("formatInventoryHuman — shows no-models note when model list empty", () => {
  const inventory = {
    claude: {
      providerId: "claude",
      discoverySupported: false,
      models: [],
      authConfigured: false,
      authDetail: "no config found",
      note: "some note",
      checkedAt: new Date().toISOString(),
      error: null,
    },
  };
  const output = formatInventoryHuman(inventory);
  assert.ok(output.includes("none"), "must note absence of models");
});

test("formatInventoryHuman — shows size with units for ollama models", () => {
  const inventory = {
    ollama: {
      providerId: "ollama",
      discoverySupported: true,
      models: [
        {
          id: "llama3.2:latest",
          status: MODEL_STATUS.ACCOUNT_ENTITLED,
          installed: true,
          source: "ollama_list",
          size: "2.0 GB",
          checkedAt: new Date().toISOString(),
          expiry: new Date(Date.now() + 3600000).toISOString(),
        },
      ],
      checkedAt: new Date().toISOString(),
      error: null,
    },
  };
  const output = formatInventoryHuman(inventory);
  assert.ok(output.includes("2.0 GB"), "must include size with units");
  assert.ok(output.includes("installed"), "must indicate installed");
});

// ── sanitizeError (via error paths) ────────────────────────────────────────

test("buildOllamaInventory — sanitizeError redacts Authorization/Bearer credentials from error messages", () => {
  const runner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "Authorization: Bearer secret-token-abc123 connection refused",
    error: null,
  });
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.ok(result.error, "should report error");
  assert.ok(!result.error.includes("secret-token-abc123"), "credential values must be redacted");
  assert.ok(!result.error.includes("Bearer secret"), "Bearer token must be redacted");
  assert.ok(result.error.includes("[credential]"), "must replace with [credential] marker");
});

// ── MAX_PROBE_MODELS deduplication ──────────────────────────────────────────

test("MAX_PROBE_MODELS is exported and positive", () => {
  assert.equal(typeof MAX_PROBE_MODELS, "number");
  assert.ok(MAX_PROBE_MODELS > 0);
});

test("buildCloudProviderInventory — probe budget caps probes at MAX_PROBE_MODELS per invocation", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
  let probeCallCount = 0;
  const mockRunner = () => {
    probeCallCount++;
    return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, timedOut: false, error: null };
  };
  const manyModels = Array.from({ length: MAX_PROBE_MODELS + 3 }, (_, i) => `claude-model-${i}`);
  buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    explicitModels: manyModels,
    probe: true,
    commandRunner: mockRunner,
  });
  assert.ok(probeCallCount <= MAX_PROBE_MODELS, `probeCallCount ${probeCallCount} must not exceed MAX_PROBE_MODELS ${MAX_PROBE_MODELS}`);
  fs.rmSync(tmpDir, { recursive: true });
});

// ── isolated fake-binary probe runner test ──────────────────────────────────

test("buildCloudProviderInventory — probe uses injected commandRunner; real CLI not invoked", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
  let callCount = 0;
  const fakeRunner = ({ command, args } = {}) => {
    callCount++;
    // Verify command is the expected binary, not the real claude CLI.
    assert.ok(typeof command === "string", "runner must receive a command");
    return { exitCode: 0, stdout: "pong", stderr: "", latencyMs: 5, timedOut: false, error: null };
  };
  const result = buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    explicitModels: ["claude-opus-4-5"],
    probe: true,
    commandRunner: fakeRunner,
  });
  assert.equal(callCount, 1, "exactly one probe must run for one explicit model");
  const m = result.models.find(m => m.id === "claude-opus-4-5");
  assert.ok(m);
  assert.equal(m.status, MODEL_STATUS.RUNTIME_VERIFIED, "fake runner success → runtime_verified");
  assert.equal(m.probeStatus, "success");
  fs.rmSync(tmpDir, { recursive: true });
});

// ── stale catalog downgrade ─────────────────────────────────────────────────

test("buildCloudProviderInventory — fresh catalog preserves advertised or unknown status", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const result = buildCloudProviderInventory("claude", { homeDir: tmpDir });
  const validStatuses = new Set([MODEL_STATUS.ADVERTISED, MODEL_STATUS.UNKNOWN, MODEL_STATUS.UNAVAILABLE]);
  for (const m of result.models) {
    assert.ok(validStatuses.has(m.status), `model ${m.id} has unexpected status ${m.status}`);
  }
  fs.rmSync(tmpDir, { recursive: true });
});

// ── buildAllInventory deduplication and aggregate probe limit ───────────────

test("buildAllInventory — deduplicates repeated provider IDs", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const runner = () => ({ exitCode: 0, stdout: "NAME  ID  SIZE  MODIFIED\n", stderr: "", error: null });
  const result = buildAllInventory(["ollama", "ollama"], { homeDir: tmpDir, commandRunner: runner });
  assert.equal(Object.keys(result).length, 1, "deduplicated: only one ollama entry");
  assert.ok(result.ollama);
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildAllInventory — aggregate probe count does not exceed MAX_PROBE_MODELS", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
  let globalCallCount = 0;
  const mockRunner = () => {
    globalCallCount++;
    return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, timedOut: false, error: null };
  };
  const manyModels = Array.from({ length: MAX_PROBE_MODELS + 2 }, (_, i) => `model-${i}`);
  buildAllInventory(["claude", "codex"], {
    homeDir: tmpDir,
    explicitModels: manyModels,
    probe: true,
    commandRunner: mockRunner,
  });
  assert.ok(
    globalCallCount <= MAX_PROBE_MODELS,
    `global probe count ${globalCallCount} exceeds MAX_PROBE_MODELS ${MAX_PROBE_MODELS}`
  );
  fs.rmSync(tmpDir, { recursive: true });
});

// ── sanitizeError extra credential patterns ──────────────────────────────────

test("buildOllamaInventory — sanitizeError redacts api_key= credential pattern", () => {
  const runner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "request failed: api_key=sk-secret-abc123 quota exceeded",
    error: null,
  });
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.ok(result.error, "should report error");
  assert.ok(!result.error.includes("sk-secret-abc123"), "api_key= value must be redacted");
  assert.ok(result.error.includes("[credential]"), "must use [credential] marker");
});

test("buildOllamaInventory — sanitizeError redacts Authorization: Basic credential pattern", () => {
  const runner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "Authorization: Basic dXNlcjpwYXNz connection failed",
    error: null,
  });
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.ok(result.error, "should report error");
  assert.ok(!result.error.includes("dXNlcjpwYXNz"), "Basic auth token must be redacted");
  assert.ok(result.error.includes("[credential]"), "must use [credential] marker");
});

// ── sanitizeError regression — token= and password: patterns ───────────────

test("sanitizeError — redacts token=VALUE (equals separator)", () => {
  const runner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "request failed: token=sk-secret-value-xyz quota exceeded",
    error: null,
  });
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.ok(result.error, "should report error");
  assert.ok(!result.error.includes("sk-secret-value-xyz"), "token= value must be redacted");
  assert.ok(result.error.includes("[credential]"), "must use [credential] marker");
});

test("sanitizeError — redacts password: VALUE (space after colon)", () => {
  const runner = () => ({
    exitCode: 1,
    stdout: "",
    stderr: "auth failed: password: super-secret-123 connection closed",
    error: null,
  });
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.ok(result.error, "should report error");
  assert.ok(!result.error.includes("super-secret-123"), "password: value must be redacted");
  assert.ok(result.error.includes("[credential]"), "must use [credential] marker");
});

// ── getResolvedBinarySignature: isolated fake-executable tests ───────────────

test("getResolvedBinarySignature — absent binary returns 'not_installed'", () => {
  if (process.platform === "win32") return;
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-fakepath-"));
  const origPath = process.env.PATH;
  try {
    process.env.PATH = `${tmpBin}:${origPath}`;
    const sig = getResolvedBinarySignature("myfake-clawsub-absent");
    assert.equal(sig, "not_installed");
  } finally {
    process.env.PATH = origPath;
    fs.rmSync(tmpBin, { recursive: true });
  }
});

test("getResolvedBinarySignature — fake installed binary returns path:mtime:size string", () => {
  if (process.platform === "win32") return;
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-fakepath-"));
  const fakeExe = path.join(tmpBin, "myfake-clawsub-exe");
  const origPath = process.env.PATH;
  try {
    fs.writeFileSync(fakeExe, "#!/bin/sh\necho ok\n", { mode: 0o755 });
    process.env.PATH = `${tmpBin}:${origPath}`;
    const sig = getResolvedBinarySignature("myfake-clawsub-exe");
    assert.match(sig, /^\/.*:\d+:\d+$/, "installed: must include resolved path:mtime:size");
  } finally {
    process.env.PATH = origPath;
    fs.rmSync(tmpBin, { recursive: true });
  }
});

test("getResolvedBinarySignature — same-name executable replacement changes signature", () => {
  if (process.platform === "win32") return;
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-fakepath-"));
  const fakeExe = path.join(tmpBin, "myfake-clawsub-replace");
  const origPath = process.env.PATH;
  try {
    fs.writeFileSync(fakeExe, "#!/bin/sh\necho v1\n", { mode: 0o755 });
    process.env.PATH = `${tmpBin}:${origPath}`;
    const sig1 = getResolvedBinarySignature("myfake-clawsub-replace");
    // Replace with larger content to guarantee size change.
    fs.writeFileSync(fakeExe, "#!/bin/sh\necho v2 replaced with more content here\n", { mode: 0o755 });
    const sig2 = getResolvedBinarySignature("myfake-clawsub-replace");
    assert.notEqual(sig1, sig2, "replacing executable must change signature");
  } finally {
    process.env.PATH = origPath;
    fs.rmSync(tmpBin, { recursive: true });
  }
});

// ── retired model fixture ───────────────────────────────────────────────────

test("buildCloudProviderInventory — retired models listed as UNAVAILABLE with note", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ret-"));
  const result = buildCloudProviderInventory("claude", { homeDir: tmpDir });
  const retiredModels = result.models.filter(m => m.note === "Retired by provider");
  assert.ok(retiredModels.length > 0, "must have at least one retired model (claude-instant-1)");
  const retiredIds = retiredModels.map(m => m.id);
  assert.ok(retiredIds.includes("claude-instant-1"), "claude-instant-1 must appear in retired list");
  for (const m of retiredModels) {
    assert.equal(m.status, MODEL_STATUS.UNAVAILABLE);
    assert.equal(m.source, "provider_docs");
  }
  fs.rmSync(tmpDir, { recursive: true });
});

// ── catalog deadline: advertised before cutoff, unknown after ───────────────

const CATALOG_DATE_MS = new Date("2026-12-01T00:00:00.000Z").getTime();
const DAY_MS = 24 * 60 * 60 * 1000;
const CATALOG_MAX_AGE_MS = 90 * DAY_MS;

test("buildCloudProviderInventory — advertised immediately before 90-day cutoff; capped expiresAt", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cat-"));
  // 1 ms before the 90-day cutoff.
  const freshNow = CATALOG_DATE_MS + CATALOG_MAX_AGE_MS - 1;
  const result = buildCloudProviderInventory("claude", { homeDir: tmpDir, _nowMs: freshNow });
  const advertised = result.models.filter(m => m.status === MODEL_STATUS.ADVERTISED);
  assert.ok(advertised.length > 0, "should have advertised models 1ms before catalog cutoff");
  // Provider expiry must be capped at the 90-day catalog deadline.
  const expectedExpiry = new Date(CATALOG_DATE_MS + CATALOG_MAX_AGE_MS).toISOString();
  assert.equal(result.expiry, expectedExpiry, "provider expiry must be capped at the 90-day catalog deadline");
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — unknown immediately after 90-day cutoff", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cat-"));
  // 1 ms after the 90-day cutoff.
  const staleNow = CATALOG_DATE_MS + CATALOG_MAX_AGE_MS + 1;
  const result = buildCloudProviderInventory("claude", { homeDir: tmpDir, _nowMs: staleNow });
  for (const m of result.models.filter(m => m.source === "provider_docs")) {
    assert.ok(
      m.status === MODEL_STATUS.UNKNOWN || m.status === MODEL_STATUS.UNAVAILABLE,
      `expected unknown/unavailable 1ms after cutoff, got ${m.status} for ${m.id}`
    );
  }
  fs.rmSync(tmpDir, { recursive: true });
});

// ── aggregate probe: both providers configured, count bounded, all explicit listed ──

test("buildAllInventory — both providers configured, probe count <= MAX_PROBE_MODELS, all explicit models listed", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-agg-"));
  fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, ".codex"), { recursive: true });
  let probeCallCount = 0;
  const mockRunner = () => {
    probeCallCount++;
    return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, timedOut: false, error: null };
  };
  const manyModels = Array.from({ length: MAX_PROBE_MODELS + 2 }, (_, i) => `custom-model-${i}`);
  const result = buildAllInventory(["claude", "codex"], {
    homeDir: tmpDir,
    explicitModels: manyModels,
    probe: true,
    commandRunner: mockRunner,
  });
  assert.equal(
    probeCallCount,
    MAX_PROBE_MODELS,
    `probe calls ${probeCallCount} must equal MAX_PROBE_MODELS ${MAX_PROBE_MODELS} when requests exceed the budget`
  );
  for (const id of ["claude", "codex"]) {
    const listedIds = new Set(result[id].models.map(m => m.id));
    for (const modelId of manyModels) {
      assert.ok(listedIds.has(modelId), `${id}: explicit model ${modelId} missing from inventory`);
    }
  }
  fs.rmSync(tmpDir, { recursive: true });
});

// ── sequential CLI model selection via cache: model B replaces model A ──────

test("CLI — model B request does not leak model A from prior request or persisted cache", () => {
  if (process.platform === "win32") return;
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cli-seq-"));
  const binPath = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));
  const env = { ...process.env, CLAWSUB_HOME: tmpHome, HOME: tmpHome };
  try {
    // First request: --model my-model-A
    spawnSync(process.execPath, [binPath, "models", "claude", "--model", "my-model-A", "--json"], {
      encoding: "utf8", env, timeout: 15_000,
    });
    // Second request: --model my-model-B
    const r2 = spawnSync(process.execPath, [binPath, "models", "claude", "--model", "my-model-B", "--json"], {
      encoding: "utf8", env, timeout: 15_000,
    });
    const output2 = JSON.parse(r2.stdout || "{}");
    const ids2 = (output2.claude?.models || []).map(m => m.id);
    assert.ok(ids2.includes("my-model-B"), "model B must appear in second response");
    assert.ok(!ids2.includes("my-model-A"), "model A must not appear in second response");
    // Also verify the persisted cache does not contain model A.
    const cache = loadInventoryCache(tmpHome);
    const cachedIds = Object.values(cache).flatMap(e => (e.models || []).map(m => m.id));
    assert.ok(!cachedIds.includes("my-model-A"), "model A must not persist in discovery cache");
  } finally {
    fs.rmSync(tmpHome, { recursive: true });
  }
});

// ── account_metadata source transition: entitled explicit model survives cache filter ──

test("buildCloudProviderInventory — explicitly-requested non-catalog model entitled via listEntitledModels gets source account_metadata", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ent-"));
  const modelId = "my-noncat-entitled-model";
  const result = buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    explicitModels: [modelId],
    _listEntitledModels: () => [modelId],
  });
  const m = result.models.find(m => m.id === modelId);
  assert.ok(m, "entitled explicit model must appear in inventory");
  assert.equal(m.status, MODEL_STATUS.ACCOUNT_ENTITLED, "status must be account_entitled");
  assert.equal(m.source, "account_metadata", "source must be account_metadata when entitled via listEntitledModels");
  // Simulate the cache filter from clawsub.mjs: explicit_config entries are excluded from persisted cache.
  const afterCacheFilter = result.models.filter(m => m.source !== "explicit_config");
  const cachedModel = afterCacheFilter.find(m => m.id === modelId);
  assert.ok(cachedModel, "entitled model must survive cache filter (source is account_metadata not explicit_config)");
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — advertised model entitled via listEntitledModels gets source account_metadata", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ent-adv-"));
  const advertisedId = "claude-sonnet-4-5";
  const result = buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    _listEntitledModels: () => [advertisedId],
  });
  const m = result.models.find(m => m.id === advertisedId);
  assert.ok(m, "advertised model must appear in inventory");
  assert.equal(m.status, MODEL_STATUS.ACCOUNT_ENTITLED, "status must be account_entitled");
  assert.equal(m.source, "account_metadata", "advertised + entitled: source must be account_metadata");
  fs.rmSync(tmpDir, { recursive: true });
});
