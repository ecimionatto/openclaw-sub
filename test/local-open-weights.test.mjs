import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, spawn } from "node:child_process";
import test, { after, before, describe } from "node:test";

import { LOCAL_OPENWEIGHTS_RAM_TIERS, PRESETS, resolveOllamaModelAuto } from "../src/recommend.mjs";
import { PROVIDERS, isPrivateOrLoopbackUrl } from "../src/providers.mjs";
import { KNOWN_PROVIDERS, normalizeChain } from "../src/state.mjs";
import { routePrompt } from "../src/router.mjs";
import { runWizard } from "../src/onboarding.mjs";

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

test("CLAWSUB_OLLAMA_MODEL=auto env resolves to a RAM-appropriate model in local-open-weights buildRoles", () => {
  const prev = process.env.CLAWSUB_OLLAMA_MODEL;
  process.env.CLAWSUB_OLLAMA_MODEL = "auto";
  try {
    const p = PRESETS["local-open-weights"];
    const provider = { id: "ollama", strongModel: null, fastModel: null, available: true };
    // Verify resolveOllamaModelAuto is a pure function with deterministic outputs
    assert.equal(resolveOllamaModelAuto(4), "smollm2:135m", "4GB must select smollm2:135m");
    assert.equal(resolveOllamaModelAuto(16), "qwen2.5-coder:7b", "16GB must select qwen2.5-coder:7b");
    assert.equal(resolveOllamaModelAuto(32), "qwen2.5-coder:14b", "32GB must select qwen2.5-coder:14b");
    // Supply deterministic freeRamBytes so the auto-resolved model is predictable regardless of host RAM.
    const roles4gb = p.buildRoles([provider], undefined, { freeRamBytes: 4 * 1024 ** 3 });
    assert.ok(roles4gb.worker, "worker role must exist");
    assert.equal(roles4gb.worker.chain[0].model, "smollm2:135m", "4GB host must write smollm2:135m");
    const roles16gb = p.buildRoles([provider], undefined, { freeRamBytes: 16 * 1024 ** 3 });
    assert.equal(roles16gb.worker.chain[0].model, "qwen2.5-coder:7b", "16GB host must write qwen2.5-coder:7b");
    // When env=auto, ollamaModel arg must NOT override the auto-resolved model
    const rolesWithArg = p.buildRoles([provider], "override-model", { freeRamBytes: 4 * 1024 ** 3 });
    assert.notEqual(rolesWithArg.worker.chain[0].model, "override-model",
      "explicit auto env must not be masked by ollamaModel arg");
    assert.equal(rolesWithArg.worker.chain[0].model, "smollm2:135m",
      "explicit auto with 4GB must resolve to smollm2:135m regardless of ollamaModel arg");
  } finally {
    if (prev === undefined) delete process.env.CLAWSUB_OLLAMA_MODEL;
    else process.env.CLAWSUB_OLLAMA_MODEL = prev;
  }
});

test("local-open-weights preset persists RAM-appropriate model to clawsub.json via runWizard", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-lowt-onboard-"));
  try {
    const probeResults = [{ ok: true, id: "ollama", model: undefined, verifiedModels: null }];
    const result = runWizard({
      homeDir: tmpDir,
      workspaceDir: tmpDir,
      stateDir: tmpDir,
      dryRun: false,
      probeResults,
      preset: "local-open-weights",
      presetOpts: { freeRamBytes: 4 * 1024 ** 3 },
    });
    assert.ok(result.ok, `runWizard failed: ${result.error}`);
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, "clawsub.json"), "utf8"));
    assert.ok(cfg.roles, "clawsub.json must have roles");
    assert.ok(cfg.roles.worker, "clawsub.json must have worker role");
    const model = cfg.roles.worker.chain[0].model;
    assert.equal(model, "smollm2:135m", `4GB RAM must persist smollm2:135m but got ${model}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("local-open-weights preset with CLAWSUB_OLLAMA_MODEL=auto persists 16GB RAM model (qwen2.5-coder:7b)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-lowt-auto-"));
  const prev = process.env.CLAWSUB_OLLAMA_MODEL;
  process.env.CLAWSUB_OLLAMA_MODEL = "auto";
  try {
    const probeResults = [{ ok: true, id: "ollama", model: undefined, verifiedModels: null }];
    const result = runWizard({
      homeDir: tmpDir,
      workspaceDir: tmpDir,
      stateDir: tmpDir,
      dryRun: false,
      probeResults,
      preset: "local-open-weights",
      presetOpts: { freeRamBytes: 16 * 1024 ** 3 },
    });
    assert.ok(result.ok, `runWizard failed: ${result.error}`);
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, "clawsub.json"), "utf8"));
    assert.ok(cfg.roles?.worker, "clawsub.json must have worker role");
    const model = cfg.roles.worker.chain[0].model;
    assert.equal(model, "qwen2.5-coder:7b", `16GB RAM with auto must persist qwen2.5-coder:7b but got ${model}`);
  } finally {
    if (prev === undefined) delete process.env.CLAWSUB_OLLAMA_MODEL;
    else process.env.CLAWSUB_OLLAMA_MODEL = prev;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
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

  test("buildCommand probe mode returns /v1/models probe script", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("", { url: "http://127.0.0.1:8080/v1", probe: true });
    assert.equal(cmd.command, "node");
    const script = cmd.args[cmd.args.indexOf("-e") + 1];
    assert.ok(script && script.includes("models"), "probe script must reference /v1/models");
  });

  test("buildCommand probe mode uses no stdin input", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("", { url: "http://127.0.0.1:8080/v1", probe: true });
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
  test("127.example.com is NOT private (DNS name, not IP)", () => assert.equal(isPrivateOrLoopbackUrl("http://127.example.com:8080/v1"), false));
  test("10.example.com is NOT private (DNS name, not IP)", () => assert.equal(isPrivateOrLoopbackUrl("http://10.example.com:8080/v1"), false));
  test("fcloud.example.com is NOT private (not IPv6 ULA)", () => assert.equal(isPrivateOrLoopbackUrl("http://fcloud.example.com:8080/v1"), false));
  test("[::1] bracketed IPv6 loopback is private", () => assert.equal(isPrivateOrLoopbackUrl("http://[::1]:8080/v1"), true));
  test("[fc00::1] ULA IPv6 is private", () => assert.equal(isPrivateOrLoopbackUrl("http://[fc00::1]:8080/v1"), true));
  test("[fd12::1] ULA IPv6 is private", () => assert.equal(isPrivateOrLoopbackUrl("http://[fd12::1]:8080/v1"), true));
  test("[fc::1] is NOT valid ULA (missing two hex digits after fc)", () => assert.equal(isPrivateOrLoopbackUrl("http://[fc::1]:8080/v1"), false));
  test("[fd::1] is NOT valid ULA (missing two hex digits after fd)", () => assert.equal(isPrivateOrLoopbackUrl("http://[fd::1]:8080/v1"), false));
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

  test("failover from failing cloud entry to local-openai succeeds with baton enabled (mock runner)", () => {
    const capturedSpecs = [];
    const failoverRunner = (spec) => {
      capturedSpecs.push(spec);
      if (spec.command !== "node") {
        return { exitCode: 1, stdout: "", stderr: "cloud quota exhausted", latencyMs: 5, timedOut: false, error: null };
      }
      return { exitCode: 0, stdout: "pong from local", stderr: "", latencyMs: 5, timedOut: false, error: null };
    };
    const url = "http://127.0.0.1:11434/v1";
    const config = {
      chainEntries: [
        { key: "claude", provider: "claude", model: "claude-3-5-haiku-latest", optional: false, failover: true, args: undefined },
        { key: "local-openai", provider: "local-openai", model: "test-model", optional: false, failover: false, args: undefined, url },
      ],
      workspace: _tmpHome,
      quietWindows: [],
      quotaReservationWindows: [],
      enableSessionBaton: true,
    };
    const result = routePrompt("cloud-failover-test-prompt CLAWSUB-BATON-TEST-MARKER-CS102", { stateDir: _tmpHome, config, runner: failoverRunner });
    assert.ok(result.ok, `failover routePrompt failed: ${JSON.stringify(result)}`);
    assert.equal(result.provider, "local-openai");
    // Verify cloud provider was attempted first (non-node command)
    assert.ok(capturedSpecs.length >= 2, "both providers must be attempted");
    const cloudSpec = capturedSpecs[0];
    assert.notEqual(cloudSpec.command, "node", "cloud provider must be attempted before local");
    // Verify local-openai (node) was called after cloud failure
    const localSpec = capturedSpecs.find((s) => s.command === "node");
    assert.ok(localSpec, "local-openai (node) must be called after cloud fails");
    // Verify the baton marker seeded in the prompt is forwarded to the failover provider.
    const localInput = localSpec.input ?? "";
    assert.ok(
      localInput.includes("CLAWSUB-BATON-TEST-MARKER-CS102"),
      `local call must carry the baton marker; got: ${localInput.slice(0, 200)}`
    );
    // Verify local spec embeds the configured model
    const scriptIdx = localSpec.args.indexOf("-e");
    const localScript = scriptIdx >= 0 ? localSpec.args[scriptIdx + 1] : "";
    assert.ok(
      localScript.includes("test-model") || localSpec.args.some((a) => a.includes("test-model")),
      "local call must reference the configured model"
    );
  });
});

// ── local-openai HTTP client (subprocess mock server avoids spawnSync deadlock) ─

describe("local-openai HTTP client against real mock server", () => {
  let _serverProcess, _port;
  before(async () => {
    const serverScript =
      `const http=require('http');const s=http.createServer((req,res)=>{` +
      `let b='';req.on('data',d=>b+=d);req.on('end',()=>{` +
      `if(req.url==='/v1/chat/completions'){res.writeHead(200,{'Content-Type':'application/json'});` +
      `res.end(JSON.stringify({choices:[{message:{content:'pong from mock'}}]}));}` +
      `else if(req.url==='/v1/models'){res.writeHead(200,{'Content-Type':'application/json'});` +
      `res.end(JSON.stringify({data:[{id:'mock-model'}]}));}` +
      `else{res.writeHead(404);res.end();}});});` +
      `s.listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port)+'\\n');});`;
    await new Promise((resolve, reject) => {
      _serverProcess = spawn("node", ["-e", serverScript]);
      let buf = "";
      _serverProcess.stdout.on("data", (d) => {
        buf += d;
        const p = parseInt(buf.trim(), 10);
        if (!isNaN(p) && p > 0) { _port = p; resolve(); }
      });
      _serverProcess.on("error", reject);
      setTimeout(() => reject(new Error("server startup timeout")), 3000);
    });
  });
  after(() => { if (_serverProcess) _serverProcess.kill(); });

  test("chat completion script sends request and returns model content", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("hello", {
      url: `http://127.0.0.1:${_port}/v1`,
      model: "mock-model",
    });
    const script = cmd.args[cmd.args.indexOf("-e") + 1];
    const res = spawnSync("node", ["-e", script], { input: "hello", encoding: "utf8", timeout: 5000 });
    assert.equal(res.status, 0, `chat script failed: ${res.stderr}`);
    assert.equal(res.stdout, "pong from mock");
  });

  test("probe script exits 0 for valid /v1/models response", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("", {
      url: `http://127.0.0.1:${_port}/v1`,
      probe: true,
    });
    const script = cmd.args[cmd.args.indexOf("-e") + 1];
    const res = spawnSync("node", ["-e", script], { encoding: "utf8", timeout: 5000 });
    assert.equal(res.status, 0, `probe failed: ${res.stderr}`);
  });

  test("probe script exits 1 for HTTP 404", () => {
    const cmd = PROVIDERS["local-openai"].buildCommand("", {
      url: `http://127.0.0.1:${_port}/v1/nonexistent`,
      probe: true,
    });
    const script = cmd.args[cmd.args.indexOf("-e") + 1];
    const res = spawnSync("node", ["-e", script], { encoding: "utf8", timeout: 5000 });
    assert.notEqual(res.status, 0, "probe against 404 must fail");
  });

  test("doctor --probe via CLI discovers models from entry-specific mock endpoint", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-probe-cli-"));
    try {
      const cfg = {
        chain: [
          { provider: "local-openai", model: "mock-model", optional: false, url: `http://127.0.0.1:${_port}/v1`, allowRemote: false },
        ],
      };
      fs.writeFileSync(path.join(tmpDir, "clawsub.json"), JSON.stringify(cfg), "utf8");
      const res = spawnSync(
        "node",
        [fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url)), "models", "local-openai", "--probe", "--json"],
        {
          encoding: "utf8",
          timeout: 10000,
          env: { ...process.env, CLAWSUB_HOME: tmpDir },
        }
      );
      assert.equal(res.status, 0, `clawsub models --probe failed: ${res.stderr}`);
      const out = JSON.parse(res.stdout);
      const modelIds = (out["local-openai"]?.models ?? []).map(m => m.id);
      assert.ok(modelIds.includes("mock-model"), `expected mock-model in discovered models; got: ${JSON.stringify(modelIds)}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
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
    const cmd = PROVIDERS["local-openai"].buildCommand("", { url: "http://127.0.0.1:8080/v1", probe: true });
    const script = cmd.args[cmd.args.indexOf("-e") + 1];
    const res = syntaxCheck(script);
    assert.equal(res.status, 0, `syntax error in probe script: ${res.stderr}`);
  });
});
