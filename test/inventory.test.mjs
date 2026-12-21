import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  MODEL_STATUS,
  INVENTORY_CACHE_MAX_AGE_MS,
  buildAllInventory,
  buildCloudProviderInventory,
  buildOllamaInventory,
  buildProviderInventory,
  formatInventoryHuman,
  getCacheKey,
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
  const key = getCacheKey("claude", "/home/user", "claude");
  assert.equal(typeof key, "string");
  assert.ok(key.includes("claude"));
  assert.ok(key.includes("/home/user"));
});

test("getCacheKey is deterministic", () => {
  assert.equal(
    getCacheKey("ollama", "/home/x", "ollama"),
    getCacheKey("ollama", "/home/x", "ollama")
  );
});

test("getCacheKey differs for different homeDir — account isolation", () => {
  const k1 = getCacheKey("claude", "/home/alice", "claude");
  const k2 = getCacheKey("claude", "/home/bob", "claude");
  assert.notEqual(k1, k2);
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

test("loadInventoryCache — returns empty object when file missing", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const cache = loadInventoryCache(tmpDir);
  assert.deepEqual(cache, {});
  fs.rmSync(tmpDir, { recursive: true });
});

test("saveInventoryCache / loadInventoryCache — round trips data", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const data = { "claude:/home/u:claude": { checkedAt: "2026-01-01T00:00:00.000Z", models: [] } };
  saveInventoryCache(tmpDir, data);
  const loaded = loadInventoryCache(tmpDir);
  assert.deepEqual(loaded, data);
  fs.rmSync(tmpDir, { recursive: true });
});

// ── buildOllamaInventory ────────────────────────────────────────────────────

test("buildOllamaInventory — runner returns list → models are runtime_verified", () => {
  const stdout = "NAME                     ID              SIZE      MODIFIED\nllama3.2:latest          abc123          2.0 GB    2 days ago\ncodellama:7b             def456          3.8 GB    5 days ago\n";
  const runner = () => ({ exitCode: 0, stdout, stderr: "", error: null });
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.equal(result.providerId, "ollama");
  assert.equal(result.discoverySupported, true);
  assert.equal(result.models.length, 2);
  assert.equal(result.models[0].id, "llama3.2:latest");
  assert.equal(result.models[0].status, MODEL_STATUS.RUNTIME_VERIFIED);
  assert.equal(result.models[0].source, "ollama_list");
  assert.ok(result.models[0].checkedAt);
  assert.ok(result.models[0].expiry);
  assert.ok(result.models[0].note);
  assert.equal(result.error, null);
});

test("buildOllamaInventory — empty stdout → no models", () => {
  const runner = () => ({ exitCode: 0, stdout: "NAME  ID  SIZE  MODIFIED\n", stderr: "", error: null });
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.equal(result.models.length, 0);
  assert.equal(result.error, null);
});

test("buildOllamaInventory — runner fails (not installed) → empty models with error", () => {
  const runner = () => ({ exitCode: 1, stdout: "", stderr: "ollama: command not found", error: null });
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.equal(result.models.length, 0);
  assert.ok(result.error, "should report error");
});

test("buildOllamaInventory — runner throws → empty models with error", () => {
  const runner = () => { throw new Error("ENOENT"); };
  const result = buildOllamaInventory({ commandRunner: runner });
  assert.equal(result.models.length, 0);
  assert.ok(result.error.includes("ENOENT"));
});

// ── buildCloudProviderInventory ─────────────────────────────────────────────

test("buildCloudProviderInventory — no auth configured → advertised models still listed with status=advertised", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const result = buildCloudProviderInventory("claude", { homeDir: tmpDir });
  assert.equal(result.providerId, "claude");
  assert.equal(result.discoverySupported, false);
  assert.equal(result.authConfigured, false);
  assert.ok(result.models.length > 0, "should include advertised models");
  for (const m of result.models) {
    assert.equal(m.status, MODEL_STATUS.ADVERTISED);
    assert.equal(m.source, "provider_docs");
    assert.ok(m.checkedAt);
    assert.ok(m.expiry);
  }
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

test("buildCloudProviderInventory — probe=true + success runner → model runtime_verified", () => {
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
  assert.equal(m.status, MODEL_STATUS.RUNTIME_VERIFIED);
  assert.equal(m.probeStatus, "success");
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — probe=true + auth-fail runner → model unavailable", () => {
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
  fs.rmSync(tmpDir, { recursive: true });
});

test("buildCloudProviderInventory — probe=true but not configured → no probe attempted, models stay advertised", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-inv-"));
  const mockRunner = () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 10, timedOut: false, error: null });
  const result = buildCloudProviderInventory("claude", {
    homeDir: tmpDir,
    probe: true,
    commandRunner: mockRunner,
  });
  for (const m of result.models) {
    assert.equal(m.status, MODEL_STATUS.ADVERTISED, `model ${m.id} should remain advertised when not configured`);
    assert.equal(m.probeStatus, undefined);
  }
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
  assert.equal(result.discoverySupported, false);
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
        { id: "llama3.2:latest", status: MODEL_STATUS.RUNTIME_VERIFIED, source: "ollama_list" },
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
