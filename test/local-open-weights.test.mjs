import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test, { after, before, describe } from "node:test";

import { LOCAL_OPENWEIGHTS_RAM_TIERS, PRESETS, resolveOllamaModelAuto } from "../src/recommend.mjs";
import { PROVIDERS, isPrivateOrLoopbackUrl } from "../src/providers.mjs";
import { KNOWN_PROVIDERS, normalizeChain } from "../src/state.mjs";
import { routePrompt } from "../src/router.mjs";

// ── Isolated HOME ────────────────────────────────────────────────────────────

let _tmpHome, _origHome, _origClawsubHome, _origLocalUrl, _origAllowRemote;
before(() => {
  _tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-lowt-"));
  _origHome = process.env.HOME;
  _origClawsubHome = process.env.CLAWSUB_HOME;
  _origLocalUrl = process.env.CLAWSUB_LOCAL_OPENAI_URL;
  _origAllowRemote = process.env.CLAWSUB_LOCAL_OPENAI_ALLOW_REMOTE;
  process.env.HOME = _tmpHome;
  process.env.CLAWSUB_HOME = _tmpHome;
  delete process.env.CLAWSUB_LOCAL_OPENAI_URL;
  delete process.env.CLAWSUB_LOCAL_OPENAI_ALLOW_REMOTE;
});
after(() => {
  if (_origHome !== undefined) process.env.HOME = _origHome; else delete process.env.HOME;
  if (_origClawsubHome !== undefined) process.env.CLAWSUB_HOME = _origClawsubHome; else delete process.env.CLAWSUB_HOME;
  if (_origLocalUrl !== undefined) process.env.CLAWSUB_LOCAL_OPENAI_URL = _origLocalUrl; else delete process.env.CLAWSUB_LOCAL_OPENAI_URL;
  if (_origAllowRemote !== undefined) process.env.CLAWSUB_LOCAL_OPENAI_ALLOW_REMOTE = _origAllowRemote; else delete process.env.CLAWSUB_LOCAL_OPENAI_ALLOW_REMOTE;
  fs.rmSync(_tmpHome, { recursive: true, force: true });
});

// ── LOCAL_OPENWEIGHTS_RAM_TIERS ──────────────────────────────────────────────

describe("LOCAL_OPENWEIGHTS_RAM_TIERS structure", () => {
  test("exported as an array with at least 4 tiers", () => {
    assert.ok(Array.isArray(LOCAL_OPENWEIGHTS_RAM_TIERS));
    assert.ok(LOCAL_OPENWEIGHTS_RAM_TIERS.length >= 4);
  });

  test("each tier has maxGb and models array", () => {
    for (const t of LOCAL_OPENWEIGHTS_RAM_TIERS) {
      assert.ok(typeof t.maxGb === "number", "maxGb must be a number");
      assert.ok(Array.isArray(t.models) && t.models.length > 0, "models must be non-empty array");
    }
  });

  test("tiers are sorted ascending by maxGb", () => {
    for (let i = 1; i < LOCAL_OPENWEIGHTS_RAM_TIERS.length; i++) {
      assert.ok(LOCAL_OPENWEIGHTS_RAM_TIERS[i].maxGb > LOCAL_OPENWEIGHTS_RAM_TIERS[i - 1].maxGb);
    }
  });

  test("tiny tier (<8GB) has smollm2:135m as first model", () => {
    const tiny = LOCAL_OPENWEIGHTS_RAM_TIERS.find((t) => t.maxGb <= 8);
    assert.ok(tiny, "tiny tier must exist");
    assert.equal(tiny.models[0], "smollm2:135m");
  });

  test("last tier has qwen2.5-coder:32b (64GB+)", () => {
    const last = LOCAL_OPENWEIGHTS_RAM_TIERS[LOCAL_OPENWEIGHTS_RAM_TIERS.length - 1];
    assert.ok(last.models.includes("qwen2.5-coder:32b"));
  });
});

// ── resolveOllamaModelAuto ───────────────────────────────────────────────────

describe("resolveOllamaModelAuto RAM-tier selection", () => {
  test("4 GB → smollm2:135m (tiny tier)", () => {
    assert.equal(resolveOllamaModelAuto(4), "smollm2:135m");
  });

  test("7 GB → smollm2:135m (still tiny tier)", () => {
    assert.equal(resolveOllamaModelAuto(7), "smollm2:135m");
  });

  test("16 GB → qwen2.5-coder:7b or gemma4:e4b (8–24 GB tier)", () => {
    const model = resolveOllamaModelAuto(16);
    assert.ok(["qwen2.5-coder:7b", "gemma4:e4b"].includes(model), `unexpected: ${model}`);
  });

  test("32 GB → qwen2.5-coder:14b or gemma4:26b (24–64 GB tier)", () => {
    const model = resolveOllamaModelAuto(32);
    assert.ok(["qwen2.5-coder:14b", "gemma4:26b"].includes(model), `unexpected: ${model}`);
  });

  test("64 GB → qwen2.5-coder:32b (64GB+ tier)", () => {
    assert.equal(resolveOllamaModelAuto(64), "qwen2.5-coder:32b");
  });

  test("128 GB → qwen2.5-coder:32b (64GB+ tier)", () => {
    assert.equal(resolveOllamaModelAuto(128), "qwen2.5-coder:32b");
  });

  test("0 GB → smollm2:135m (CI smoke fallback)", () => {
    assert.equal(resolveOllamaModelAuto(0), "smollm2:135m");
  });
});

// ── CLAWSUB_OLLAMA_MODEL=auto ────────────────────────────────────────────────

test("resolveOllamaModelAuto is a pure function returning a non-empty string", () => {
  const result = resolveOllamaModelAuto(8);
  assert.equal(typeof result, "string");
  assert.ok(result.length > 0);
});

// ── local-open-weights PRESET ────────────────────────────────────────────────

describe("local-open-weights preset", () => {
  test("PRESETS includes local-open-weights", () => {
    assert.ok(PRESETS["local-open-weights"]);
  });

  test("preset has required metadata fields", () => {
    const p = PRESETS["local-open-weights"];
    assert.equal(p.name, "local-open-weights");
    assert.equal(typeof p.description, "string");
    assert.ok(Array.isArray(p.supportedProviders));
    assert.ok(p.supportedProviders.includes("ollama") || p.supportedProviders.includes("local-openai"));
    assert.equal(typeof p.minProviders, "number");
    assert.equal(typeof p.independentQuotaPools, "boolean");
    assert.equal(typeof p.localFallback, "boolean");
    assert.ok(typeof p.buildRoles === "function");
  });

  test("preset localFallback is true (zero-login starter)", () => {
    assert.equal(PRESETS["local-open-weights"].localFallback, true);
  });

  test("buildRoles returns worker role chain", () => {
    const p = PRESETS["local-open-weights"];
    const provider = { id: "ollama", strongModel: "smollm2:135m", fastModel: "smollm2:135m", available: true };
    const roles = p.buildRoles([provider]);
    assert.ok(roles.worker);
    assert.ok(Array.isArray(roles.worker.chain) && roles.worker.chain.length > 0);
  });
});

// ── local-openai in KNOWN_PROVIDERS ─────────────────────────────────────────

test("KNOWN_PROVIDERS includes local-openai", () => {
  assert.ok(KNOWN_PROVIDERS.includes("local-openai"));
});

test("normalizeChain accepts local-openai as provider", () => {
  const result = normalizeChain({ chain: ["local-openai"], failover: true });
  assert.equal(result.chain[0].provider, "local-openai");
});

// ── PROVIDERS["local-openai"] definition ────────────────────────────────────

describe("PROVIDERS[local-openai] definition", () => {
  test("exists in PROVIDERS", () => {
    assert.ok(PROVIDERS["local-openai"]);
  });

  test("has required provider fields", () => {
    const p = PROVIDERS["local-openai"];
    assert.equal(p.id, "local-openai");
    assert.equal(typeof p.name, "string");
    assert.equal(typeof p.buildCommand, "function");
    assert.equal(typeof p.checkAuth, "function");
    assert.equal(typeof p.checkHeadlessSafety, "function");
  });

  test("checkAuth returns configured:true (no login required)", () => {
    assert.equal(PROVIDERS["local-openai"].checkAuth().configured, true);
  });

  test("checkHeadlessSafety returns safe:true", () => {
    assert.equal(PROVIDERS["local-openai"].checkHeadlessSafety().safe, true);
  });

  test("buildCommand returns node -e for a chat prompt", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("hello world", { url: "http://127.0.0.1:8080/v1", model: "qwen2.5-coder:7b" });
    assert.equal(cmd.command, "node");
    assert.ok(cmd.args.includes("-e"));
    assert.equal(cmd.input, "hello world");
  });

  test("buildCommand chat script embeds URL and model", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("hi", { url: "http://127.0.0.1:1234/v1", model: "my-model" });
    const script = cmd.args[cmd.args.indexOf("-e") + 1];
    assert.ok(script.includes("1234"), "script must embed port");
    assert.ok(script.includes("chat/completions"), "script must target chat endpoint");
    assert.ok(script.includes("my-model"), "script must embed model name");
  });

  test("buildCommand probe mode (echo ok) returns /v1/models probe script", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("echo ok", { url: "http://127.0.0.1:8080/v1" });
    assert.equal(cmd.command, "node");
    const script = cmd.args[cmd.args.indexOf("-e") + 1];
    assert.ok(script && script.includes("models"), "probe script must reference /v1/models");
  });

  test("buildCommand probe mode uses no stdin input", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("echo ok", { url: "http://127.0.0.1:8080/v1" });
    assert.ok(cmd.input === undefined || cmd.input === null);
  });
});

// ── isPrivateOrLoopbackUrl ───────────────────────────────────────────────────

describe("isPrivateOrLoopbackUrl safety guard", () => {
  test("localhost is private", () => assert.equal(isPrivateOrLoopbackUrl("http://localhost:8080/v1"), true));
  test("127.0.0.1 is private (loopback)", () => assert.equal(isPrivateOrLoopbackUrl("http://127.0.0.1:8080/v1"), true));
  test("10.0.0.1 is private (RFC1918)", () => assert.equal(isPrivateOrLoopbackUrl("http://10.0.0.1:8080/v1"), true));
  test("192.168.1.5 is private (RFC1918)", () => assert.equal(isPrivateOrLoopbackUrl("http://192.168.1.5:8080/v1"), true));
  test("172.16.0.1 is private (RFC1918)", () => assert.equal(isPrivateOrLoopbackUrl("http://172.16.0.1:8080/v1"), true));
  test("100.64.0.1 is private (Tailscale CGNAT)", () => assert.equal(isPrivateOrLoopbackUrl("http://100.64.0.1:8080/v1"), true));
  test("1.2.3.4 is NOT private", () => assert.equal(isPrivateOrLoopbackUrl("http://1.2.3.4:8080/v1"), false));
  test("api.example.com is NOT private", () => assert.equal(isPrivateOrLoopbackUrl("https://api.example.com/v1"), false));
});

// ── URL rejection guard in buildCommand ─────────────────────────────────────

describe("local-openai buildCommand URL rejection", () => {
  test("throws for public URL without allowRemote", () => {
    assert.throws(
      () => PROVIDERS["local-openai"].buildCommand("hello", { url: "https://api.openai.com/v1" }),
      /allowRemote|private|loopback/i
    );
  });

  test("accepts public URL when allowRemote:true", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("hello", { url: "https://api.openai.com/v1", allowRemote: true });
    assert.equal(cmd.command, "node");
  });

  test("accepts private LAN URL without allowRemote", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("hello", { url: "http://192.168.1.5:8080/v1" });
    assert.equal(cmd.command, "node");
  });
});

// ── local-openai run via mock runner (avoids spawnSync+HTTP server deadlock) ─

describe("local-openai run via mock runner", () => {
  const mockRunner = (spec) => {
    // Verify local-openai produces a node -e command
    assert.equal(spec.command, "node");
    assert.ok(spec.args.includes("-e"));
    return { exitCode: 0, stdout: "pong from mock", stderr: "", latencyMs: 5, timedOut: false, error: null };
  };

  test("routePrompt with local-openai calls node -e and returns runner output", () => {
    const url = "http://127.0.0.1:11434/v1";
    const config = {
      chainEntries: [
        { key: "local-openai", provider: "local-openai", model: "test-model", optional: false, failover: false, args: undefined, url },
      ],
      workspace: _tmpHome,
      quietWindows: [],
      quotaReservationWindows: [],
      enableSessionBaton: false,
    };
    const result = routePrompt("test prompt", { stateDir: _tmpHome, config, runner: mockRunner });
    assert.ok(result.ok, `routePrompt failed: ${JSON.stringify(result)}`);
    assert.equal(result.output, "pong from mock");
    assert.equal(result.provider, "local-openai");
  });

  test("routePrompt passes entry.url to buildCommand (not default port)", () => {
    const capturedSpecs = [];
    const capturingRunner = (spec) => {
      capturedSpecs.push(spec);
      return { exitCode: 0, stdout: "ok", stderr: "", latencyMs: 5, timedOut: false, error: null };
    };
    const url = "http://127.0.0.1:19999/v1";
    const config = {
      chainEntries: [
        { key: "local-openai", provider: "local-openai", model: "my-model", optional: false, failover: false, args: undefined, url },
      ],
      workspace: _tmpHome,
      quietWindows: [],
      quotaReservationWindows: [],
      enableSessionBaton: false,
    };
    routePrompt("hi", { stateDir: _tmpHome, config, runner: capturingRunner });
    assert.ok(capturedSpecs.length > 0, "runner must be called");
    const script = capturedSpecs[0].args[capturedSpecs[0].args.indexOf("-e") + 1];
    assert.ok(script.includes("19999"), "script must embed the entry-level port, not default 8080");
    assert.ok(script.includes("my-model"), "script must embed the model");
  });

  test("failover from cloud-like entry to local-openai succeeds (mock runner)", () => {
    const capturedProviders = [];
    const failoverRunner = (spec) => {
      if (spec.command !== "node") {
        return { exitCode: 1, stdout: "", stderr: "unavailable", latencyMs: 5, timedOut: false, error: null };
      }
      capturedProviders.push("local-openai");
      return { exitCode: 0, stdout: "pong from local", stderr: "", latencyMs: 5, timedOut: false, error: null };
    };
    const url = "http://127.0.0.1:11434/v1";
    const config = {
      chainEntries: [
        { key: "ollama", provider: "ollama", model: "smollm2:135m", optional: false, failover: true, args: undefined },
        { key: "local-openai", provider: "local-openai", model: "test-model", optional: false, failover: false, args: undefined, url },
      ],
      workspace: _tmpHome,
      quietWindows: [],
      quotaReservationWindows: [],
      enableSessionBaton: false,
    };
    const result = routePrompt("test prompt", { stateDir: _tmpHome, config, runner: failoverRunner });
    assert.ok(result.ok, `failover routePrompt failed: ${JSON.stringify(result)}`);
    assert.equal(result.provider, "local-openai");
  });
});

// ── Inline HTTP script syntax check (parse-only, no network) ────────────────

function syntaxCheck(script) {
  const tmp = path.join(os.tmpdir(), `cs102-syntax-${process.pid}.js`);
  try {
    fs.writeFileSync(tmp, script, "utf8");
    return spawnSync("node", ["--check", tmp], { encoding: "utf8", timeout: 3000 });
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

describe("local-openai inline script syntax validation", () => {
  test("chat completion script is valid Node.js syntax", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("hi", { url: "http://127.0.0.1:8080/v1", model: "test" });
    const script = cmd.args[cmd.args.indexOf("-e") + 1];
    const res = syntaxCheck(script);
    assert.equal(res.status, 0, `syntax error in chat script: ${res.stderr}`);
  });

  test("probe script is valid Node.js syntax", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("echo ok", { url: "http://127.0.0.1:8080/v1" });
    const script = cmd.args[cmd.args.indexOf("-e") + 1];
    const res = syntaxCheck(script);
    assert.equal(res.status, 0, `syntax error in probe script: ${res.stderr}`);
  });
});
