import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { probeProvider } from "../src/providers.mjs";
import { routePrompt } from "../src/router.mjs";
import { normalizeChain } from "../src/state.mjs";

let _tmpHome;
let _origHome;
let _origClawsubHome;
test.before(() => {
  _tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ollama-test-"));
  _origHome = process.env.HOME;
  _origClawsubHome = process.env.CLAWSUB_HOME;
  process.env.HOME = _tmpHome;
  process.env.CLAWSUB_HOME = _tmpHome;
});
test.after(() => {
  if (_origHome !== undefined) process.env.HOME = _origHome;
  else delete process.env.HOME;
  if (_origClawsubHome !== undefined) process.env.CLAWSUB_HOME = _origClawsubHome;
  else delete process.env.CLAWSUB_HOME;
  fs.rmSync(_tmpHome, { recursive: true, force: true });
});

const baseConfig = (chain, extra = {}) => ({
  chain,
  workspace: "/tmp",
  quietWindows: [],
  quotaReservationWindows: [],
  enableSessionBaton: false,
  ...extra,
});

const okRunner = () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 5, error: null });
const quotaErrRunner = () => ({
  exitCode: 1,
  stdout: "",
  stderr: "You've hit your 5-hour limit · resets 3:20pm (America/New_York)",
  latencyMs: 5,
  error: null,
});

test("normalizeChain: ollama single-provider yields correct entry", () => {
  const result = normalizeChain({ chain: ["ollama"], failover: true });
  assert.equal(result.chain.length, 1);
  const entry = result.chain[0];
  assert.equal(entry.provider, "ollama");
  assert.equal(entry.key, "ollama");
  assert.equal(entry.model, undefined);
  assert.equal(entry.optional, false);
});

test("normalizeChain: ollama:smollm2:135m syntax yields provider=ollama model=smollm2:135m", () => {
  const result = normalizeChain({ chain: ["ollama:smollm2:135m"], failover: true });
  assert.equal(result.chain.length, 1);
  const entry = result.chain[0];
  assert.equal(entry.provider, "ollama");
  assert.equal(entry.model, "smollm2:135m");
  assert.equal(entry.key, "ollama:smollm2:135m");
});

test("normalizeChain: object form {provider:'ollama', model:'smollm2:135m'} yields correct entry", () => {
  const result = normalizeChain({
    chain: [{ provider: "ollama", model: "smollm2:135m", optional: true }],
    failover: true,
  });
  const entry = result.chain[0];
  assert.equal(entry.provider, "ollama");
  assert.equal(entry.model, "smollm2:135m");
  assert.equal(entry.optional, true);
  assert.equal(entry.key, "ollama:smollm2:135m");
});

test("routePrompt: ollama single-provider config invokes ollama binary with model", () => {
  const captured = [];
  const capturingRunner = (spec) => {
    captured.push(spec);
    return okRunner();
  };

  const result = routePrompt("hello", {
    config: baseConfig([{ provider: "ollama", model: "smollm2:135m", optional: false }]),
    state: { providers: {} },
    batonStore: {},
    runner: capturingRunner,
    detectBinary: () => ({ installed: true, binary: "ollama" }),
  });

  assert.equal(captured.length, 1, "exactly one provider invoked");
  assert.equal(captured[0].command, "ollama");
  assert.ok(captured[0].args.includes("run"), "args include 'run'");
  assert.ok(captured[0].args.includes("smollm2:135m"), "args include model tag");
  assert.ok(result.ok === true, `expected ok:true, got ${JSON.stringify(result)}`);
  assert.equal(result.provider, "ollama");
});

test("routePrompt: cloud (claude) quota error triggers failover to ollama", () => {
  const capturedProviders = [];
  const selectiveRunner = (spec) => {
    capturedProviders.push(spec.command);
    if (spec.command === "claude") return quotaErrRunner();
    return okRunner();
  };

  const result = routePrompt("hello", {
    config: baseConfig(["claude", "ollama"]),
    state: { providers: {} },
    batonStore: {},
    runner: selectiveRunner,
    detectBinary: (bin) => ({ installed: true, binary: bin }),
  });

  assert.ok(capturedProviders.includes("claude"), "claude was tried");
  assert.ok(capturedProviders.includes("ollama"), "ollama was used as fallback");
  assert.ok(result.ok === true, `expected ok:true after failover, got ${JSON.stringify(result)}`);
  assert.equal(result.provider, "ollama", "final provider should be ollama");
});

test("routePrompt: claude quota error triggers ollama fallback and baton handoff attempt", () => {
  const capturedCommands = [];
  const selectiveRunner = (spec) => {
    capturedCommands.push(spec.command);
    if (spec.command === "claude") return quotaErrRunner();
    return okRunner();
  };

  const result = routePrompt("hello", {
    config: baseConfig(["claude", "ollama"]),
    state: { providers: {} },
    batonStore: {},
    runner: selectiveRunner,
    detectBinary: (bin) => ({ installed: true, binary: bin }),
  });

  assert.ok(capturedCommands.includes("claude"), "claude was attempted");
  assert.ok(capturedCommands.includes("ollama"), "ollama was the failover");
  assert.ok(result.ok === true, `expected ok:true, got ${JSON.stringify(result)}`);
  const ollamaAttempt = result.attempts?.find((a) => a.provider === "ollama");
  assert.ok(ollamaAttempt, "ollama appears in attempts");
  assert.equal(ollamaAttempt.status, "ok", "ollama attempt status is ok");
});

test("routePrompt: ollama with numPredict in providerOptions uses node -e API script", () => {
  const captured = [];
  const capturingRunner = (spec) => {
    captured.push(spec);
    return { exitCode: 0, stdout: "pong", stderr: "", latencyMs: 5, error: null };
  };

  const result = routePrompt("hello", {
    config: {
      ...baseConfig([{ provider: "ollama", model: "smollm2:135m", optional: false }]),
      providerOptions: { ollama: { numPredict: 50 } },
    },
    state: { providers: {} },
    batonStore: {},
    runner: capturingRunner,
    detectBinary: () => ({ installed: true, binary: "ollama" }),
  });

  assert.equal(captured.length, 1, "exactly one provider invoked");
  assert.equal(captured[0].command, "node", "numPredict path uses node -e");
  assert.ok(captured[0].args[0] === "-e", "first arg is -e");
  assert.ok(captured[0].args[1].includes("num_predict"), "script includes num_predict");
  assert.ok(captured[0].args[1].includes("smollm2"), "script includes model name");
  assert.ok(result.ok === true, `expected ok:true, got ${JSON.stringify(result)}`);
  assert.equal(result.provider, "ollama");
});

test("probeProvider: ollama with fake runner returns success", () => {
  const fakeRunner = () => ({ exitCode: 0, stdout: "ok", stderr: "", latencyMs: 5, error: null });
  const result = probeProvider("ollama", {
    model: "smollm2:135m",
    commandRunner: fakeRunner,
    workspace: "/tmp",
  });
  assert.equal(result.providerId, "ollama");
  assert.equal(result.status, "success");
  assert.equal(result.model, "smollm2:135m");
});

test("probeProvider: ollama with timeout runner returns timeout", () => {
  const timeoutRunner = () => ({ exitCode: 1, stdout: "", stderr: "", error: "ETIMEDOUT", latencyMs: 10001 });
  const result = probeProvider("ollama", {
    commandRunner: timeoutRunner,
    workspace: "/tmp",
  });
  assert.equal(result.providerId, "ollama");
  assert.equal(result.status, "timeout");
});

test("probeProvider: ollama with non-zero exit returns auth or unavailable", () => {
  const authErrRunner = () => ({ exitCode: 1, stdout: "", stderr: "connection refused", latencyMs: 5, error: null });
  const result = probeProvider("ollama", {
    commandRunner: authErrRunner,
    workspace: "/tmp",
  });
  assert.equal(result.providerId, "ollama");
  assert.ok(["auth", "quota", "unavailable"].includes(result.status), `unexpected status: ${result.status}`);
});

test("CI workflow references test-ollama-live.sh script", () => {
  const ciYaml = fs.readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.ok(ciYaml.includes("test-ollama-live.sh"), "ci.yml must call scripts/test-ollama-live.sh");
});

test("CD workflow references test-ollama-live.sh script", () => {
  const cdYaml = fs.readFileSync(new URL("../.github/workflows/cd.yml", import.meta.url), "utf8");
  assert.ok(cdYaml.includes("test-ollama-live.sh"), "cd.yml must call scripts/test-ollama-live.sh");
});

test("CD workflow release job depends on local-model-ollama-qa", () => {
  const cdYaml = fs.readFileSync(new URL("../.github/workflows/cd.yml", import.meta.url), "utf8");
  const releaseSection = cdYaml.slice(cdYaml.indexOf("name: Tag & Release"));
  assert.ok(releaseSection.includes("local-model-ollama-qa"), "release needs local-model-ollama-qa");
});
