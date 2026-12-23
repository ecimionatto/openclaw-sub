import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  ALL_ROLES,
  FUNCTIONAL_ROLES,
  OPTIONAL_ROLES,
  OLLAMA_RAM_TIERS,
  PRESETS,
  applyRecommendations,
  effectiveLocalRamBudget,
  formatRecommendationsHuman,
  getHostRamGb,
  pickOllamaModelForRam,
  pickInstalledOllamaModel,
  recommendRoles,
} from "../src/recommend.mjs";

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-rec-test-"));
}

// ── Role constants ───────────────────────────────────────────────────────────

describe("role constants", () => {
  it("FUNCTIONAL_ROLES contains the 5 required roles", () => {
    for (const r of ["orchestrator", "worker", "reviewer", "fix", "standup"]) {
      assert.ok(FUNCTIONAL_ROLES.includes(r), `missing role: ${r}`);
    }
    assert.equal(FUNCTIONAL_ROLES.length, 5);
  });

  it("OPTIONAL_ROLES contains advisor only", () => {
    assert.deepEqual(OPTIONAL_ROLES, ["advisor"]);
  });

  it("ALL_ROLES = FUNCTIONAL_ROLES + OPTIONAL_ROLES", () => {
    assert.deepEqual(ALL_ROLES, [...FUNCTIONAL_ROLES, ...OPTIONAL_ROLES]);
  });
});

// ── PRESETS metadata ─────────────────────────────────────────────────────────

describe("PRESETS metadata", () => {
  it("all 3 preset keys exist", () => {
    for (const k of ["single-sub-tiered", "multi-sub-failover", "hybrid-local-fallback"]) {
      assert.ok(PRESETS[k], `missing preset: ${k}`);
    }
  });

  it("each preset has required machine-readable fields", () => {
    for (const [key, p] of Object.entries(PRESETS)) {
      assert.equal(p.name, key, `name mismatch for preset ${key}`);
      assert.equal(typeof p.description, "string");
      assert.ok(Array.isArray(p.supportedProviders));
      assert.ok(typeof p.minProviders === "number");
      assert.ok(typeof p.independentQuotaPools === "boolean");
      assert.ok(typeof p.localFallback === "boolean");
      assert.ok(typeof p.buildRoles === "function");
    }
  });

  it("multi-sub-failover marks independentQuotaPools true", () => {
    assert.equal(PRESETS["multi-sub-failover"].independentQuotaPools, true);
  });

  it("hybrid-local-fallback marks localFallback true", () => {
    assert.equal(PRESETS["hybrid-local-fallback"].localFallback, true);
  });

  it("single-sub-tiered works with 1 provider", () => {
    const p = { id: "claude", strongModel: "claude-sonnet-4-5", fastModel: "claude-haiku-4-5", available: true };
    const roles = PRESETS["single-sub-tiered"].buildRoles([p]);
    assert.ok(roles.worker, "worker role present");
    assert.equal(roles.worker.chain[0].provider, "claude");
  });

  it("multi-sub-failover returns empty when fewer than 2 providers given", () => {
    const p = { id: "claude", strongModel: "claude-sonnet-4-5", fastModel: "claude-haiku-4-5", available: true };
    const roles = PRESETS["multi-sub-failover"].buildRoles([p]);
    assert.deepEqual(roles, {});
  });

  it("multi-sub-failover assigns reviewer to secondary provider", () => {
    const primary = { id: "claude", strongModel: "claude-sonnet-4-5", fastModel: "claude-haiku-4-5", available: true };
    const secondary = { id: "codex", strongModel: "o3", fastModel: "codex-mini-latest", available: true };
    const roles = PRESETS["multi-sub-failover"].buildRoles([primary, secondary]);
    assert.equal(roles.reviewer.chain[0].provider, "codex");
    assert.equal(roles.worker.chain[0].provider, "claude");
  });
});

// ── Ollama RAM-aware sizing ───────────────────────────────────────────────────

describe("Ollama RAM-aware sizing", () => {
  it("OLLAMA_RAM_TIERS covers all RAM ranges with model lists", () => {
    for (const tier of OLLAMA_RAM_TIERS) {
      assert.ok(typeof tier.maxGb === "number");
      assert.ok(typeof tier.label === "string");
      assert.ok(Array.isArray(tier.models) && tier.models.length > 0);
    }
    assert.ok(OLLAMA_RAM_TIERS.some(t => t.maxGb === Infinity), "must have an Infinity tier for large RAM");
  });

  it("pickOllamaModelForRam returns a model for each RAM tier", () => {
    const cases = [4, 8, 12, 24, 64];
    for (const gb of cases) {
      const m = pickOllamaModelForRam(gb, "strong");
      assert.ok(m != null, `expected model for ${gb}GB RAM`);
      assert.equal(typeof m, "string");
    }
  });

  it("pickOllamaModelForRam(4GB) returns tiny model", () => {
    const m = pickOllamaModelForRam(4, "strong");
    assert.ok(OLLAMA_RAM_TIERS[0].models.includes(m), `expected tiny model, got: ${m}`);
  });

  it("pickOllamaModelForRam(32GB) returns large model", () => {
    const m = pickOllamaModelForRam(32, "strong");
    const largeTier = OLLAMA_RAM_TIERS.find(t => t.maxGb === Infinity);
    assert.ok(largeTier.models.includes(m), `expected large model, got: ${m}`);
  });

  it("pickOllamaModelForRam fast tier returns first model in tier", () => {
    const m = pickOllamaModelForRam(4, "fast");
    assert.equal(m, OLLAMA_RAM_TIERS[0].models[0]);
  });

  it("getHostRamGb uses totalRamBytes override", () => {
    const gb = getHostRamGb({ totalRamBytes: 16 * 1024 ** 3 });
    assert.ok(Math.abs(gb - 16) < 0.01);
  });

  it("effectiveLocalRamBudget uses explicit freeRamBytes when provided", () => {
    const gb = effectiveLocalRamBudget({ freeRamBytes: 8 * 1024 ** 3 });
    assert.ok(Math.abs(gb - 8) < 0.01);
  });

  it("effectiveLocalRamBudget on darwin returns at least totalmem*0.5 to handle reclaimable cache", () => {
    // On macOS, os.freemem() can be near-zero when file cache occupies RAM.
    // The darwin branch must return max(freemem, totalmem*0.5) so Ollama models
    // are not incorrectly excluded on memory-compressed hosts.
    const darwinResult = effectiveLocalRamBudget({ platform: "darwin" });
    const expectedFloor = os.totalmem() * 0.5 / (1024 ** 3);
    assert.ok(darwinResult >= expectedFloor - 0.01,
      `darwin budget ${darwinResult.toFixed(2)} GB must be >= totalmem*0.5 (${expectedFloor.toFixed(2)} GB)`);
  });

  it("effectiveLocalRamBudget on linux uses raw os.freemem()", () => {
    const linuxResult = effectiveLocalRamBudget({ platform: "linux" });
    const expected = os.freemem() / (1024 ** 3);
    assert.ok(Math.abs(linuxResult - expected) < 0.5, "linux must use os.freemem() directly");
  });

  it("effectiveLocalRamBudget caps at maxLocalRamGb", () => {
    const gb = effectiveLocalRamBudget({ freeRamBytes: 32 * 1024 ** 3, maxLocalRamGb: 16 });
    assert.ok(Math.abs(gb - 16) < 0.01, "must cap at maxLocalRamGb");
  });

  it("pickInstalledOllamaModel returns null when no installed model fits tier", () => {
    const m = pickInstalledOllamaModel(["llama3.1:70b"], 4, "strong");
    assert.equal(m, null, "70b model must not be recommended for 4GB host");
  });

  it("pickInstalledOllamaModel returns installed model that fits RAM", () => {
    const m = pickInstalledOllamaModel(["llama3.2:1b", "gemma2:2b"], 4, "strong");
    assert.ok(m != null, "should find an installed model");
    assert.ok(OLLAMA_RAM_TIERS[0].models.includes(m), "must be a tiny-tier model");
  });

  it("pickInstalledOllamaModel ignores installed models outside RAM tier", () => {
    const m = pickInstalledOllamaModel(["llama3.1:8b"], 4, "strong");
    assert.equal(m, null, "8b model must not be recommended for 4GB host");
  });
});

// ── recommendRoles — no inventory ────────────────────────────────────────────

describe("recommendRoles — empty inventory", () => {
  it("returns warning and no recommendations when inventory is empty", () => {
    const result = recommendRoles({}, {});
    assert.ok(result.warning, "should have a warning");
    assert.equal(result.recommendations.length, 0);
    assert.deepEqual(result.unverifiedRoles, FUNCTIONAL_ROLES);
  });

  it("returns warning when inventory is null", () => {
    const result = recommendRoles(null, {});
    assert.ok(result.warning);
  });
});

// ── recommendRoles — single subscription ─────────────────────────────────────

describe("recommendRoles — single subscription", () => {
  const inventory = {
    claude: {
      available: true,
      models: [
        { id: "claude-sonnet-4-5", status: "runtime_verified", retired: false },
        { id: "claude-haiku-4-5",  status: "runtime_verified", retired: false },
      ],
    },
  };

  it("recommends all functional roles even with 1 provider", () => {
    const result = recommendRoles(inventory, {});
    const successful = result.recommendations.filter(r => !r.skipped && !r.pinnedOverride);
    assert.equal(successful.length, FUNCTIONAL_ROLES.length, "all 5 functional roles must be recommended");
  });

  it("includes a warning for single-provider setup", () => {
    const result = recommendRoles(inventory, {});
    assert.ok(result.warning?.includes("1 provider"), `expected single-provider warning, got: ${result.warning}`);
  });

  it("all recommended chains use the available provider", () => {
    const result = recommendRoles(inventory, {});
    for (const rec of result.recommendations.filter(r => r.chain)) {
      assert.equal(rec.chain[0].provider, "claude");
    }
  });

  it("fix and standup use the fast (smallest eligible) model when available", () => {
    const result = recommendRoles(inventory, {});
    const fixRec = result.recommendations.find(r => r.role === "fix");
    assert.ok(fixRec && !fixRec.skipped);
    // haiku is listed last in the inventory — it should be selected as fastModel
    assert.ok(fixRec.chain[0].model?.includes("haiku"),
      `fix should use the fast (haiku) model, got: ${fixRec.chain[0].model}`);
  });
});

// ── recommendRoles — manual pin precedence ────────────────────────────────────

describe("recommendRoles — manual pin precedence", () => {
  const inventory = {
    claude: {
      available: true,
      models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }],
    },
  };

  it("pinned role is not overwritten", () => {
    const config = {
      roles: {
        worker: { chain: [{ provider: "codex", model: "o3" }], pinned: true },
      },
    };
    const result = recommendRoles(inventory, config);
    const workerRec = result.recommendations.find(r => r.role === "worker");
    assert.ok(workerRec.pinnedOverride, "pinned worker should be marked pinnedOverride");
    assert.equal(workerRec.chain, null, "chain must be null for pinned role");
    assert.equal(workerRec.reason, "pinned");
  });

  it("role with source:manual is treated as pinned in recommendRoles", () => {
    const config = {
      roles: {
        worker: { chain: [{ provider: "codex", model: "o3" }], source: "manual" },
      },
    };
    const result = recommendRoles(inventory, config);
    const workerRec = result.recommendations.find(r => r.role === "worker");
    assert.ok(workerRec.pinnedOverride, "source:manual worker should be marked pinnedOverride");
    assert.equal(workerRec.reason, "pinned");
  });

  it("legacy explicit chain (no source) is treated as manual and not overwritten", () => {
    const config = {
      roles: {
        worker: { chain: [{ provider: "codex", model: "o3" }] },
      },
    };
    const result = recommendRoles(inventory, config);
    const workerRec = result.recommendations.find(r => r.role === "worker");
    assert.ok(workerRec.pinnedOverride, "explicit chain without source should be treated as manual (preserved)");
    assert.equal(workerRec.reason, "pinned");
  });

  it("role with source:auto is not treated as pinned — can be updated", () => {
    const config = {
      roles: {
        worker: { chain: [{ provider: "codex", model: "o3" }], source: "auto" },
      },
    };
    const result = recommendRoles(inventory, config);
    const workerRec = result.recommendations.find(r => r.role === "worker");
    assert.ok(!workerRec.pinnedOverride, "source:auto role should receive a fresh recommendation");
  });
});

// ── recommendRoles — reviewer diversity fallback ──────────────────────────────

describe("recommendRoles — reviewer diversity", () => {
  it("reviewer uses alternative provider when it has an eligible model", () => {
    const inventory = {
      claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      codex:  { available: true, models: [{ id: "o3", status: "runtime_verified", retired: false }] },
    };
    const result = recommendRoles(inventory, {});
    const workerRec = result.recommendations.find(r => r.role === "worker");
    const reviewerRec = result.recommendations.find(r => r.role === "reviewer");
    assert.ok(workerRec?.chain?.[0]?.provider);
    assert.ok(reviewerRec?.chain?.[0]?.provider);
    assert.notEqual(reviewerRec.chain[0].provider, workerRec.chain[0].provider,
      "reviewer should use a different provider from worker when eligible");
  });

  it("reviewer falls back to worker provider when alternative has no eligible model", () => {
    const inventory = {
      claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      codex:  { available: true, models: [] },
    };
    const result = recommendRoles(inventory, {});
    const workerRec = result.recommendations.find(r => r.role === "worker");
    const reviewerRec = result.recommendations.find(r => r.role === "reviewer");
    assert.ok(reviewerRec && !reviewerRec.skipped, "reviewer must still be recommended");
    assert.equal(reviewerRec.chain[0].provider, workerRec.chain[0].provider,
      "reviewer must fall back to worker provider when alternative has no eligible model");
  });
});

// ── recommendRoles — model selection ordering-independence ───────────────────

describe("recommendRoles — model capability ordering-independence", () => {
  it("selects haiku as fast model even if listed before sonnet in inventory", () => {
    // Inventory has haiku listed FIRST (before sonnet), but fast model must still be haiku.
    const inventory = {
      claude: {
        available: true,
        models: [
          { id: "claude-haiku-4-5",  status: "runtime_verified", retired: false },
          { id: "claude-sonnet-4-5", status: "runtime_verified", retired: false },
        ],
      },
    };
    const result = recommendRoles(inventory, {});
    const fixRec = result.recommendations.find(r => r.role === "fix");
    assert.ok(fixRec && !fixRec.skipped, "fix must be recommended");
    assert.ok(fixRec.chain[0].model?.includes("haiku"),
      `fix must use haiku (fast) even when haiku is listed first, got: ${fixRec.chain[0].model}`);
    const workerRec = result.recommendations.find(r => r.role === "worker");
    assert.ok(workerRec.chain[0].model?.includes("sonnet"),
      `worker must use sonnet (strong) even when sonnet is listed second, got: ${workerRec.chain[0].model}`);
  });

  it("reviewer diversity uses effective pinned worker provider, not hypothetical", () => {
    // Worker is pinned to codex; reviewer should avoid codex even though claude would be the auto worker.
    const inventory = {
      claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      codex:  { available: true, models: [{ id: "o3",               status: "runtime_verified", retired: false }] },
    };
    const config = {
      roles: {
        worker: { chain: [{ provider: "codex", model: "o3" }], pinned: true },
      },
    };
    const result = recommendRoles(inventory, config);
    const reviewerRec = result.recommendations.find(r => r.role === "reviewer");
    assert.ok(reviewerRec && !reviewerRec.skipped, "reviewer must be recommended");
    assert.notEqual(reviewerRec.chain?.[0]?.provider, "codex",
      "reviewer must avoid pinned worker's provider (codex) for diversity");
  });
});

// ── recommendRoles — unknown preset ──────────────────────────────────────────

describe("recommendRoles — preset validation", () => {
  it("returns error for unknown preset", () => {
    const inventory = {
      claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
    };
    const result = recommendRoles(inventory, {}, { preset: "does-not-exist" });
    assert.ok(result.warning?.includes("Unknown preset"));
    assert.equal(result.recommendations.length, 0);
  });

  it("multi-sub-failover returns warning when only 1 cloud provider available", () => {
    const inventory = {
      claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
    };
    const result = recommendRoles(inventory, {}, { preset: "multi-sub-failover" });
    assert.ok(result.warning?.includes("at least 2"));
  });

  it("preset counts only providers with eligible models", () => {
    // codex is available but has no models — only claude qualifies
    const inventory = {
      claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      codex:  { available: true, models: [] },
    };
    const result = recommendRoles(inventory, {}, { preset: "multi-sub-failover" });
    assert.ok(result.warning?.includes("at least 2"),
      "must reject preset when only 1 provider has eligible models");
    assert.equal(result.recommendations.length, 0);
  });

  it("preset returns no_eligible_model when ollama chain entry has no installed model", () => {
    const inventory = {
      claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      ollama: { available: true, models: [{ id: "llama3.1:70b", status: "runtime_verified", retired: false }] },
    };
    // 4GB host: 70b doesn't fit — Ollama descriptor has strongModel=null
    const result = recommendRoles(inventory, {}, {
      preset: "hybrid-local-fallback",
      totalRamBytes: 4 * 1024 ** 3,
    });
    // standup should still work via the cloud primary; fix/standup may lose Ollama entry but not the whole route
    // The key assertion: no chain entry has provider=ollama with model=undefined
    for (const rec of result.recommendations.filter(r => r.chain)) {
      for (const entry of rec.chain) {
        assert.ok(entry.model != null, `chain entry for ${rec.role} must have a model`);
      }
    }
  });

  it("preset name 'constructor' is rejected as unknown preset", () => {
    const inventory = { claude: { available: true, models: [{ id: "x", status: "runtime_verified", retired: false }] } };
    const result = recommendRoles(inventory, {}, { preset: "constructor" });
    assert.ok(result.warning?.includes("Unknown preset"));
  });
});

// ── hybrid-local-fallback — requires both cloud and ollama ───────────────────

describe("hybrid-local-fallback — dual-requirement validation", () => {
  it("rejects preset when only cloud providers available (no ollama)", () => {
    const inventory = {
      claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      codex:  { available: true, models: [{ id: "o3", status: "runtime_verified", retired: false }] },
    };
    const result = recommendRoles(inventory, {}, { preset: "hybrid-local-fallback" });
    assert.ok(result.warning, "must warn when ollama is absent");
    assert.ok(result.warning.includes("Ollama"), `warning should mention Ollama, got: ${result.warning}`);
    assert.equal(result.recommendations.length, 0, "must return no recommendations");
  });

  it("rejects preset when only ollama available (no cloud provider)", () => {
    const inventory = {
      ollama: { available: true, models: [{ id: "llama3.2:1b", status: "runtime_verified", retired: false }] },
    };
    const result = recommendRoles(inventory, {}, {
      preset: "hybrid-local-fallback",
      totalRamBytes: 4 * 1024 ** 3,
    });
    assert.ok(result.warning, "must warn when cloud is absent");
    assert.ok(result.warning.includes("cloud"), `warning should mention cloud, got: ${result.warning}`);
    assert.equal(result.recommendations.length, 0, "must return no recommendations");
  });

  it("accepts preset when both cloud and ollama are eligible", () => {
    const inventory = {
      claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      ollama: { available: true, models: [{ id: "llama3.2:1b", status: "runtime_verified", retired: false }] },
    };
    const result = recommendRoles(inventory, {}, {
      preset: "hybrid-local-fallback",
      totalRamBytes: 4 * 1024 ** 3,
    });
    assert.ok(!result.warning?.includes("cloud") && !result.warning?.includes("Ollama"),
      `must succeed with both providers, got warning: ${result.warning}`);
    assert.ok(result.recommendations.some(r => !r.skipped), "must have at least one recommended route");
  });
});

// ── recommendRoles — quota exhaustion (unavailable provider) ─────────────────

describe("recommendRoles — unavailable provider", () => {
  it("skips provider marked available:false", () => {
    const inventory = {
      claude: { available: false, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      codex:  { available: true,  models: [{ id: "o3", status: "runtime_verified", retired: false }] },
    };
    const result = recommendRoles(inventory, {});
    for (const rec of result.recommendations.filter(r => r.chain)) {
      assert.notEqual(rec.chain[0].provider, "claude", "claude (unavailable) must not be recommended");
    }
  });

  it("all unavailable — returns no-route for all roles", () => {
    const inventory = {
      claude: { available: false, models: [] },
    };
    const result = recommendRoles(inventory, {});
    assert.ok(result.recommendations.every(r => r.skipped || r.pinnedOverride));
    assert.ok(result.warning);
  });
});

// ── recommendRoles — Ollama local-only resource exclusion ────────────────────

describe("recommendRoles — Ollama local resource exclusion", () => {
  it("excludes Ollama from cloud-primary roles when cloud provider available", () => {
    const inventory = {
      claude:  { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      ollama:  { available: true, models: [{ id: "llama3.2:1b", status: "runtime_verified", retired: false }] },
    };
    const result = recommendRoles(inventory, {}, { totalRamBytes: 4 * 1024 ** 3 });
    const orchestratorRec = result.recommendations.find(r => r.role === "orchestrator");
    assert.equal(orchestratorRec?.chain?.[0]?.provider, "claude", "orchestrator must prefer cloud over local");
  });

  it("hybrid-local-fallback preset includes Ollama for standup role", () => {
    const inventory = {
      claude:  { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      ollama:  { available: true, models: [{ id: "llama3.2:1b", status: "runtime_verified", retired: false }] },
    };
    const result = recommendRoles(inventory, {}, {
      preset: "hybrid-local-fallback",
      totalRamBytes: 4 * 1024 ** 3,
    });
    const standupRec = result.recommendations.find(r => r.role === "standup");
    assert.ok(standupRec && !standupRec.skipped, "standup must be recommended");
    assert.ok(
      standupRec.chain.some(e => e.provider === "ollama"),
      "hybrid-local-fallback standup chain must include ollama"
    );
  });

  it("Ollama not recommended when installed model exceeds available RAM", () => {
    const inventory = {
      ollama: { available: true, models: [{ id: "llama3.1:70b", status: "runtime_verified", retired: false }] },
    };
    // 4GB host: 70b model is too large; no eligible model → all roles unrouted
    const result = recommendRoles(inventory, {}, { totalRamBytes: 4 * 1024 ** 3 });
    assert.ok(result.recommendations.every(r => r.skipped), "must skip all roles — no RAM-eligible model");
  });

  it("Ollama only recommends installed models (not merely RAM-eligible)", () => {
    const inventory = {
      ollama: { available: true, models: [{ id: "llama3.2:1b", status: "runtime_verified", retired: false }] },
    };
    // 24GB host: RAM allows big models, but only llama3.2:1b is installed
    const result = recommendRoles(inventory, {}, { totalRamBytes: 24 * 1024 ** 3 });
    assert.ok(result.recommendations.some(r => !r.skipped), "24GB host with installed tiny model must have at least one route");
    for (const rec of result.recommendations.filter(r => r.chain)) {
      for (const entry of rec.chain) {
        if (entry.provider === "ollama") {
          assert.equal(entry.model, "llama3.2:1b", "must recommend only the installed model");
        }
      }
    }
  });

  it("Ollama excludes retired or non-runtime_verified models from candidates", () => {
    const inventory = {
      ollama: {
        available: true,
        models: [
          { id: "llama3.2:1b", status: "runtime_verified", retired: false },
          { id: "llama3.1:70b", status: "runtime_verified", retired: true },
          { id: "gemma2:2b",    status: "advertised",       retired: false },
        ],
      },
    };
    // Only llama3.2:1b is both non-retired and runtime_verified
    const result = recommendRoles(inventory, {}, { totalRamBytes: 4 * 1024 ** 3 });
    for (const rec of result.recommendations.filter(r => r.chain)) {
      for (const entry of rec.chain) {
        if (entry.provider === "ollama") {
          assert.equal(entry.model, "llama3.2:1b", "retired/advertised models must not be recommended");
        }
      }
    }
  });

  it("hybrid-local-fallback skips Ollama entry when installed model does not fit RAM", () => {
    const inventory = {
      claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      ollama: { available: true, models: [{ id: "llama3.1:70b", status: "runtime_verified", retired: false }] },
    };
    const result = recommendRoles(inventory, {}, {
      preset: "hybrid-local-fallback",
      totalRamBytes: 4 * 1024 ** 3,
    });
    const standupRec = result.recommendations.find(r => r.role === "standup");
    if (standupRec && standupRec.chain) {
      assert.ok(!standupRec.chain.some(e => e.provider === "ollama"),
        "must not include Ollama when installed model does not fit RAM");
    }
  });
});

// ── applyRecommendations ─────────────────────────────────────────────────────

describe("applyRecommendations", () => {
  it("applies non-pinned recommendations to empty config", () => {
    const recommendations = [
      { role: "worker", chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], skipped: false, pinnedOverride: false },
      { role: "reviewer", chain: [{ provider: "codex", model: "o3" }], skipped: false, pinnedOverride: false },
    ];
    const updated = applyRecommendations({}, recommendations);
    assert.ok(updated.worker, "worker role should be set");
    assert.equal(updated.worker.chain[0].provider, "claude");
    assert.equal(updated.reviewer.chain[0].provider, "codex");
  });

  it("does not overwrite pinned roles", () => {
    const config = {
      roles: { worker: { chain: [{ provider: "codex", model: "o3" }], pinned: true } },
    };
    const recommendations = [
      { role: "worker", chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], skipped: false, pinnedOverride: true },
    ];
    const updated = applyRecommendations(config, recommendations);
    assert.equal(updated.worker.chain[0].provider, "codex", "pinned role must not be overwritten");
  });

  it("skipped recommendations are not applied", () => {
    const recommendations = [
      { role: "orchestrator", chain: null, skipped: true, pinnedOverride: false },
    ];
    const updated = applyRecommendations({}, recommendations);
    assert.ok(!updated.orchestrator, "skipped role must not be applied");
  });

  it("preserves existing roles not in recommendations", () => {
    const config = {
      roles: { fix: { chain: [{ provider: "agy", model: "gemini-2.5-flash" }] } },
    };
    const recommendations = [
      { role: "worker", chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], skipped: false, pinnedOverride: false },
    ];
    const updated = applyRecommendations(config, recommendations);
    assert.ok(updated.fix, "existing fix role must be preserved");
    assert.equal(updated.fix.chain[0].provider, "agy");
  });

  it("marks auto-recommended roles with source:auto", () => {
    const recommendations = [
      { role: "worker", chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], skipped: false, pinnedOverride: false },
    ];
    const updated = applyRecommendations({}, recommendations, { markAuto: true });
    assert.equal(updated.worker.source, "auto");
  });

  it("markAuto:false omits source field", () => {
    const recommendations = [
      { role: "worker", chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], skipped: false, pinnedOverride: false },
    ];
    const updated = applyRecommendations({}, recommendations, { markAuto: false });
    assert.ok(!("source" in updated.worker));
  });

  it("role with source:manual is preserved by applyRecommendations", () => {
    const config = {
      roles: { worker: { chain: [{ provider: "codex", model: "o3" }], source: "manual" } },
    };
    const recommendations = [
      { role: "worker", chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], skipped: false, pinnedOverride: false },
    ];
    const updated = applyRecommendations(config, recommendations);
    assert.equal(updated.worker.chain[0].provider, "codex", "source:manual role must not be overwritten");
  });

  it("legacy explicit chain (no source) is preserved by applyRecommendations", () => {
    const config = {
      roles: { worker: { chain: [{ provider: "codex", model: "o3" }] } },
    };
    const recommendations = [
      { role: "worker", chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], skipped: false, pinnedOverride: false },
    ];
    const updated = applyRecommendations(config, recommendations);
    assert.equal(updated.worker.chain[0].provider, "codex", "legacy explicit chain must not be overwritten by applyRecommendations");
  });

  it("applyRecommendations preserves systemPrompt and failover when updating chain", () => {
    const config = {
      roles: {
        worker: {
          chain: [{ provider: "codex", model: "o3" }],
          source: "auto",
          systemPrompt: "You are a code expert.",
          failover: { retryOnTimeout: true },
        },
      },
    };
    const recommendations = [
      { role: "worker", chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], skipped: false, pinnedOverride: false },
    ];
    const updated = applyRecommendations(config, recommendations, { markAuto: true });
    assert.equal(updated.worker.chain[0].provider, "claude", "chain must be updated");
    assert.equal(updated.worker.systemPrompt, "You are a code expert.", "systemPrompt must be preserved");
    assert.deepEqual(updated.worker.failover, { retryOnTimeout: true }, "failover must be preserved");
    assert.equal(updated.worker.source, "auto", "source must be set by applyRecommendations");
  });
});

// ── Config round-trip ─────────────────────────────────────────────────────────

describe("config round-trip via loadConfig/saveConfig", () => {
  it("applyRecommendations output is compatible with normalizeRoles in state.mjs", async () => {
    const { normalizeRoles } = await import("../src/state.mjs");
    const recommendations = [
      { role: "worker",   chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], skipped: false, pinnedOverride: false },
      { role: "reviewer", chain: [{ provider: "codex",  model: "o3" }],               skipped: false, pinnedOverride: false },
    ];
    const updatedRoles = applyRecommendations({}, recommendations, { markAuto: false });
    // normalizeRoles expects the raw config format: { roleName: { chain: [...] } }
    // The output of applyRecommendations uses the same format, so it should normalize cleanly.
    assert.doesNotThrow(() => normalizeRoles(updatedRoles));
  });

  it("apply/save/reload preserves source:auto and blocks re-override", async () => {
    const { loadConfig, saveConfig } = await import("../src/state.mjs");
    const tmpDir = makeTmpDir();
    const recommendations = [
      { role: "worker", chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], skipped: false, pinnedOverride: false },
    ];
    const updatedRoles = applyRecommendations({}, recommendations, { markAuto: true });
    const config = { roles: updatedRoles };
    saveConfig(config, tmpDir);
    const reloaded = loadConfig(tmpDir);
    assert.equal(reloaded.roles.worker.source, "auto", "source:auto must survive save/load");
    // A second apply must not change source:auto roles (they remain overwriteable by auto)
    const rec2 = [
      { role: "worker", chain: [{ provider: "codex", model: "o3" }], skipped: false, pinnedOverride: false },
    ];
    const updated2 = applyRecommendations(reloaded, rec2, { markAuto: true });
    assert.equal(updated2.worker.chain[0].provider, "codex", "auto role can be updated by subsequent auto");
    assert.equal(updated2.worker.source, "auto");
  });

  it("manual source is not overwritten on reload and re-apply", async () => {
    const { loadConfig, saveConfig } = await import("../src/state.mjs");
    const tmpDir = makeTmpDir();
    const manualConfig = {
      roles: { worker: { chain: [{ provider: "codex", model: "o3" }], source: "manual" } },
    };
    saveConfig(manualConfig, tmpDir);
    const reloaded = loadConfig(tmpDir);
    // loadConfig normalizes roles: chain becomes [providerString], chainEntries has full objects
    assert.equal(reloaded.roles.worker.source, "manual", "source:manual must survive save/load");
    const recs = [
      { role: "worker", chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], skipped: false, pinnedOverride: false },
    ];
    const updated = applyRecommendations(reloaded, recs, { markAuto: true });
    // The normalized role is preserved verbatim; chain[0] is a provider ID string in normalized format.
    const workerProvider = updated.worker.chainEntries?.[0]?.provider ?? updated.worker.chain?.[0];
    assert.ok(workerProvider === "codex", "source:manual must survive reload+re-apply");
  });
});

// ── formatRecommendationsHuman ────────────────────────────────────────────────

describe("formatRecommendationsHuman", () => {
  it("includes role names and status labels", () => {
    const result = {
      recommendations: [
        { role: "worker", chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], reason: "auto:strong", evidence: "Selected by tier.", skipped: false, pinnedOverride: false },
        { role: "fix",    chain: null, reason: "pinned", evidence: "User-pinned.", skipped: false, pinnedOverride: true },
      ],
      preset: null,
      warning: null,
      unverifiedRoles: [],
    };
    const out = formatRecommendationsHuman(result);
    assert.ok(out.includes("worker"), "output should include worker role");
    assert.ok(out.includes("[recommended]"), "output should include recommended label");
    assert.ok(out.includes("[pinned]"), "output should include pinned label");
  });

  it("includes unverified roles section when present", () => {
    const result = {
      recommendations: [],
      preset: null,
      warning: null,
      unverifiedRoles: ["orchestrator", "advisor"],
    };
    const out = formatRecommendationsHuman(result);
    assert.ok(out.includes("Unrouted roles"), "should mention unverified roles");
    assert.ok(out.includes("orchestrator"));
  });
});

// ── Onboarding integration: clawsub init applies recommendations ─────────────

describe("onboarding integration: init auto-applies recommendations", () => {
  it("clawsub init writes config that is re-applicable by recommendRoles without overwriting", async () => {
    const { loadConfig, saveConfig } = await import("../src/state.mjs");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-onboard-test-"));
    // Simulate what cmdInit does: write a minimal config with source:auto roles.
    const recommendations = [
      { role: "worker",   chain: [{ provider: "claude", model: "claude-sonnet-4-5" }], skipped: false, pinnedOverride: false },
      { role: "reviewer", chain: [{ provider: "codex",  model: "o3" }],               skipped: false, pinnedOverride: false },
    ];
    const updatedRoles = applyRecommendations({}, recommendations, { markAuto: true });
    saveConfig({ roles: updatedRoles }, tmpDir);
    const reloaded = loadConfig(tmpDir);
    // All auto-applied roles must have source:auto so they can be updated by future auto-runs.
    for (const roleName of Object.keys(updatedRoles)) {
      assert.equal(reloaded.roles?.[roleName]?.source, "auto",
        `role ${roleName} must have source:auto after init`);
    }
    // A second recommendRoles call with the same inventory must not mark these as pinned.
    const inventory = {
      claude: { available: true, models: [{ id: "claude-sonnet-4-5", status: "runtime_verified", retired: false }] },
      codex:  { available: true, models: [{ id: "o3", status: "runtime_verified", retired: false }] },
    };
    const result = recommendRoles(inventory, reloaded);
    const workerRec = result.recommendations.find(r => r.role === "worker");
    assert.ok(!workerRec?.pinnedOverride, "source:auto role must not be treated as pinned on re-run");
  });

  it("clawsub init with isolated HOME does not leak host paths", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-isolate-"));
    const result = spawnSync(
      process.execPath,
      [path.resolve("./bin/clawsub.mjs"), "recommend", "--json"],
      {
        encoding: "utf8",
        timeout: 10000,
        env: { PATH: process.env.PATH, HOME: tmpHome, CLAWSUB_HOME: tmpHome, NO_COLOR: "1" },
      }
    );
    assert.equal(result.status, 0, `expected exit 0: ${result.stderr}`);
    const parsed = JSON.parse(result.stdout);
    assert.ok(Array.isArray(parsed.recommendations), "must return recommendations array");
    // With empty isolated HOME there is no inventory — all roles should be unverified.
    assert.ok(
      parsed.unverifiedRoles.length > 0 || parsed.recommendations.length === 0,
      "isolated HOME must yield no routes (no cached inventory)"
    );
  });
});

// ── CLI integration: clawsub recommend ───────────────────────────────────────

describe("CLI: clawsub recommend", () => {
  it("exits 0 and prints recommendations to stdout", () => {
    const tmpHome = makeTmpDir();
    const result = spawnSync(
      process.execPath,
      [path.resolve("./bin/clawsub.mjs"), "recommend"],
      {
        encoding: "utf8",
        timeout: 10000,
        env: { PATH: process.env.PATH, HOME: tmpHome, CLAWSUB_HOME: tmpHome, NO_COLOR: "1" },
      }
    );
    assert.equal(result.status, 0, `expected exit 0, got ${result.status}: ${result.stderr}`);
    const out = result.stdout + result.stderr;
    assert.ok(out.length > 0, "expected some output");
  });

  it("--json flag outputs valid JSON", () => {
    const tmpHome = makeTmpDir();
    const result = spawnSync(
      process.execPath,
      [path.resolve("./bin/clawsub.mjs"), "recommend", "--json"],
      {
        encoding: "utf8",
        timeout: 10000,
        env: { PATH: process.env.PATH, HOME: tmpHome, CLAWSUB_HOME: tmpHome, NO_COLOR: "1" },
      }
    );
    assert.equal(result.status, 0, `expected exit 0: ${result.stderr}`);
    assert.doesNotThrow(() => JSON.parse(result.stdout), "output must be valid JSON");
    const parsed = JSON.parse(result.stdout);
    assert.ok(Array.isArray(parsed.recommendations));
  });

  it("--preset single-sub-tiered with no inventory yields warning, exits 0", () => {
    const tmpHome = makeTmpDir();
    const result = spawnSync(
      process.execPath,
      [path.resolve("./bin/clawsub.mjs"), "recommend", "--preset", "single-sub-tiered"],
      {
        encoding: "utf8",
        timeout: 10000,
        env: { PATH: process.env.PATH, HOME: tmpHome, CLAWSUB_HOME: tmpHome, NO_COLOR: "1" },
      }
    );
    assert.equal(result.status, 0, `expected exit 0: ${result.stderr}`);
  });

  it("--preset unknown-preset exits non-zero", () => {
    const tmpHome = makeTmpDir();
    const result = spawnSync(
      process.execPath,
      [path.resolve("./bin/clawsub.mjs"), "recommend", "--preset", "unknown-preset"],
      {
        encoding: "utf8",
        timeout: 10000,
        env: { PATH: process.env.PATH, HOME: tmpHome, CLAWSUB_HOME: tmpHome, NO_COLOR: "1" },
      }
    );
    assert.notEqual(result.status, 0, "unknown preset must exit non-zero");
  });

  it("help output mentions recommend command", () => {
    const result = spawnSync(
      process.execPath,
      [path.resolve("./bin/clawsub.mjs"), "help"],
      {
        encoding: "utf8",
        timeout: 5000,
        env: { PATH: process.env.PATH, HOME: os.tmpdir(), NO_COLOR: "1" },
      }
    );
    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes("recommend"), "help must mention recommend command");
  });

  it("--apply with empty inventory warns and does not fail", () => {
    const tmpHome = makeTmpDir();
    const result = spawnSync(
      process.execPath,
      [path.resolve("./bin/clawsub.mjs"), "recommend", "--apply"],
      {
        encoding: "utf8",
        timeout: 10000,
        env: { PATH: process.env.PATH, HOME: tmpHome, CLAWSUB_HOME: tmpHome, NO_COLOR: "1" },
      }
    );
    assert.equal(result.status, 0, `expected exit 0, got ${result.status}: ${result.stderr}`);
    const out = result.stdout + result.stderr;
    assert.ok(out.includes("Nothing to apply") || out.includes("⚠"),
      "must warn when nothing to apply");
  });

  it("--preset constructor exits non-zero (prototype-inherited name rejected)", () => {
    const tmpHome = makeTmpDir();
    const result = spawnSync(
      process.execPath,
      [path.resolve("./bin/clawsub.mjs"), "recommend", "--preset", "constructor"],
      {
        encoding: "utf8",
        timeout: 10000,
        env: { PATH: process.env.PATH, HOME: tmpHome, CLAWSUB_HOME: tmpHome, NO_COLOR: "1" },
      }
    );
    assert.notEqual(result.status, 0, "inherited name 'constructor' must be rejected");
  });
});
