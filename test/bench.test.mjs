import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  runBench,
  appendBenchResults,
  loadBenchResults,
  compareBench,
  formatBenchCompareMarkdown,
  SUITE_TASKS,
  TASKS,
} from "../src/bench.mjs";

const BIN_PATH = fileURLToPath(new URL("../bin/clawsub.mjs", import.meta.url));

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-bench-test-"));
}

// ── Triage grader ──────────────────────────────────────────────────────────────

test("triage-json grader — valid JSON passes", () => {
  const output = JSON.stringify({
    error: "Cannot read properties of undefined (reading 'id')",
    file: "src/processor.mjs",
    line: 42,
    type: "TypeError",
  });
  assert.ok(TASKS["triage-json"].grade(output).pass);
});

test("triage-json grader — invalid JSON fails", () => {
  const r = TASKS["triage-json"].grade("not json");
  assert.ok(!r.pass);
  assert.ok(r.reason.includes("invalid JSON"));
});

test("triage-json grader — missing fields fails", () => {
  const r = TASKS["triage-json"].grade(JSON.stringify({ error: "E" }));
  assert.ok(!r.pass);
});

test("triage-json grader — extra fields fails", () => {
  const r = TASKS["triage-json"].grade(JSON.stringify({
    error: "Cannot read properties of undefined (reading 'id')",
    file: "src/processor.mjs",
    line: 42,
    type: "TypeError",
    extra: "should not be here",
  }));
  assert.ok(!r.pass);
  assert.ok(r.reason.includes("wrong schema"));
});

test("triage-json grader — wrong error message fails", () => {
  const r = TASKS["triage-json"].grade(JSON.stringify({
    error: "TypeError",
    file: "src/processor.mjs",
    line: 42,
    type: "TypeError",
  }));
  assert.ok(!r.pass);
  assert.ok(r.reason.includes("wrong error message"));
});

test("triage-json grader — wrong file fails", () => {
  const r = TASKS["triage-json"].grade(JSON.stringify({
    error: "Cannot read properties of undefined (reading 'id')",
    file: "src/index.mjs",
    line: 42,
    type: "TypeError",
  }));
  assert.ok(!r.pass);
  assert.ok(r.reason.includes("wrong file"));
});

// ── Coding grader ──────────────────────────────────────────────────────────────

test("bugfix-patch grader — correct fix passes", () => {
  const fixed = `function sumPositive(arr) {
  return arr.reduce((acc, x) => {
    if (x > 0) acc = acc + x;
    return acc;
  }, 0);
}`;
  assert.ok(TASKS["bugfix-patch"].grade(fixed).pass);
});

test("bugfix-patch grader — still-broken code fails", () => {
  const broken = `function sumPositive(arr) {
  return arr.reduce((acc, x) => {
    if (x > 0) acc + x;
    return acc;
  }, 0);
}`;
  const r = TASKS["bugfix-patch"].grade(broken);
  assert.ok(!r.pass);
  assert.ok(r.reason.includes("expected 8"));
});

test("bugfix-patch grader — constant return 8 fails on empty array", () => {
  const constantFn = `function sumPositive(arr) { return 8; }`;
  const r = TASKS["bugfix-patch"].grade(constantFn);
  assert.ok(!r.pass, "constant return 8 must not pass — empty array should return 0");
});

test("bugfix-patch grader — negative-only array must return 0", () => {
  const wrongFn = `function sumPositive(arr) { return arr.reduce((a, x) => a + x, 0); }`;
  const r = TASKS["bugfix-patch"].grade(wrongFn);
  assert.ok(!r.pass, "summing all including negatives must not pass");
});

// ── Review grader ──────────────────────────────────────────────────────────────

test("blind-review grader — FIX verdict passes", () => {
  const output = JSON.stringify({ verdict: "FIX", reason: "division by zero when b=0" });
  assert.ok(TASKS["blind-review"].grade(output).pass);
});

test("blind-review grader — APPROVE verdict fails", () => {
  const r = TASKS["blind-review"].grade(JSON.stringify({ verdict: "APPROVE", reason: "looks fine" }));
  assert.ok(!r.pass);
  assert.ok(r.reason.toLowerCase().includes("division") || r.reason.toLowerCase().includes("fix"),
    `expected division/fix mention in reason, got: ${r.reason}`);
});

test("blind-review grader — FIX without division reference fails", () => {
  const r = TASKS["blind-review"].grade(JSON.stringify({ verdict: "FIX", reason: "variable naming issue" }));
  assert.ok(!r.pass);
  assert.ok(r.reason.toLowerCase().includes("division") || r.reason.toLowerCase().includes("zero"),
    `expected division/zero mention in reason, got: ${r.reason}`);
});

test("blind-review grader — invalid JSON fails", () => {
  assert.ok(!TASKS["blind-review"].grade("not json").pass);
});

// ── Summary grader ─────────────────────────────────────────────────────────────

test("baton-summary grader — good summary passes", () => {
  const output = "Bench command implemented with JSONL persistence. Remaining: wire cloud providers, add CLI tests.";
  assert.ok(TASKS["baton-summary"].grade(output).pass);
});

test("baton-summary grader — too-long summary fails", () => {
  const r = TASKS["baton-summary"].grade("x".repeat(401));
  assert.ok(!r.pass);
  assert.ok(r.reason.includes("too long"));
});

test("baton-summary grader — exactly 400 chars fails", () => {
  const base = "Completed auth flow. Still need rate limiting and tests.";
  const padded = base + "x".repeat(400 - base.length);
  assert.equal(padded.length, 400);
  const r = TASKS["baton-summary"].grade(padded);
  assert.ok(!r.pass, "400 chars must not pass — prompt requires fewer than 400");
  assert.ok(r.reason.includes("too long"));
});

test("baton-summary grader — missing key terms fails", () => {
  assert.ok(!TASKS["baton-summary"].grade("Something was done.").pass);
});

test("baton-summary grader — only completed terms fails", () => {
  const r = TASKS["baton-summary"].grade("Bench command implemented and completed successfully.");
  assert.ok(!r.pass);
  assert.ok(r.reason.includes("missing remaining"));
});

test("baton-summary grader — unrelated implementation text fails", () => {
  const r = TASKS["baton-summary"].grade("Implemented the benchmark provider tests successfully.");
  assert.ok(!r.pass);
});

// ── runBench ───────────────────────────────────────────────────────────────────

test("runBench — unknown suite throws", async () => {
  await assert.rejects(
    () => runBench({ models: ["m"], suite: "unknown-suite", provider: () => Promise.resolve("") }),
    /Unknown suite/
  );
});

test("runBench — empty models throws", async () => {
  await assert.rejects(
    () => runBench({ models: [], suite: "all", provider: () => Promise.resolve("") }),
    /non-empty array/
  );
});

test("runBench — invalid timeout throws", async () => {
  await assert.rejects(
    () => runBench({ models: ["m"], suite: "all", timeoutMs: -1, provider: () => Promise.resolve("") }),
    /positive number/
  );
});

test("runBench — stub provider, all tasks pass", async () => {
  const home = tmpHome();
  try {
    const provider = (_modelId, prompt) => {
      if (prompt.includes("stack trace"))
        return Promise.resolve(JSON.stringify({
          error: "Cannot read properties of undefined (reading 'id')",
          file: "src/processor.mjs",
          line: 42,
          type: "TypeError",
        }));
      if (prompt.includes("sumPositive"))
        return Promise.resolve("function sumPositive(arr) { return arr.reduce((a, x) => x > 0 ? a + x : a, 0); }");
      if (prompt.includes("divide(a, b)"))
        return Promise.resolve(JSON.stringify({ verdict: "FIX", reason: "division by zero when b is 0" }));
      return Promise.resolve("Bench command and compare table completed. Cloud provider wiring and CLI tests still need to be done.");
    };
    const results = await runBench({ models: ["stub-model"], suite: "all", homeDir: home, provider });
    assert.equal(results.length, 1);
    assert.equal(results[0].model, "stub-model");
    assert.equal(results[0].passCount, 4);
    assert.equal(results[0].passRate, 1);
    assert.equal(results[0].totalTasks, 4);
    assert.ok(typeof results[0].totalLatencyMs === "number");
    assert.ok(results[0].hardware.platform);
    assert.ok(results[0].timestamp);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("runBench — stub provider, all tasks fail", async () => {
  const home = tmpHome();
  try {
    const badProvider = () => Promise.resolve("bad output that won't pass any grader");
    const results = await runBench({ models: ["bad-model"], suite: "all", homeDir: home, provider: badProvider });
    assert.equal(results[0].passCount, 0);
    assert.equal(results[0].passRate, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("runBench — suite filter works (triage only)", async () => {
  const home = tmpHome();
  try {
    const provider = () => Promise.resolve(JSON.stringify({ error: "E", file: "f.mjs", line: 1, type: "T" }));
    const results = await runBench({ models: ["m"], suite: "triage", homeDir: home, provider });
    assert.equal(results[0].totalTasks, 1);
    assert.equal(results[0].tasks[0].taskId, "triage-json");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("runBench — provider field extracted from model id", async () => {
  const home = tmpHome();
  try {
    const provider = () => Promise.resolve("");
    const results = await runBench({ models: ["ollama/llama3.2"], suite: "triage", homeDir: home, provider });
    assert.equal(results[0].provider, "ollama");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("runBench — timer cleared after successful response", async () => {
  const home = tmpHome();
  try {
    const provider = () => Promise.resolve("");
    const start = Date.now();
    await runBench({ models: ["m"], suite: "triage", timeoutMs: 5000, homeDir: home, provider });
    assert.ok(Date.now() - start < 1000, "should not wait for 5s timeout after provider resolves");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── appendBenchResults / loadBenchResults ──────────────────────────────────────

test("appendBenchResults / loadBenchResults — round-trip", async () => {
  const home = tmpHome();
  try {
    const provider = (_m, prompt) => {
      if (prompt.includes("stack trace"))
        return Promise.resolve(JSON.stringify({
          error: "Cannot read properties of undefined (reading 'id')",
          file: "src/processor.mjs",
          line: 42,
          type: "TypeError",
        }));
      if (prompt.includes("sumPositive"))
        return Promise.resolve("function sumPositive(arr) { return arr.reduce((a,x)=>x>0?a+x:a,0); }");
      if (prompt.includes("divide(a, b)"))
        return Promise.resolve(JSON.stringify({ verdict: "FIX", reason: "div zero" }));
      return Promise.resolve("Bench command done with JSONL persist. Still need: wire providers, add tests.");
    };
    const results = await runBench({ models: ["m1"], suite: "all", homeDir: home, provider });
    appendBenchResults(results, home);
    const loaded = loadBenchResults(home);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].model, "m1");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("appendBenchResults — appends multiple runs", async () => {
  const home = tmpHome();
  try {
    const provider = () => Promise.resolve("");
    const r1 = await runBench({ models: ["m1"], suite: "triage", homeDir: home, provider });
    const r2 = await runBench({ models: ["m2"], suite: "triage", homeDir: home, provider });
    appendBenchResults(r1, home);
    appendBenchResults(r2, home);
    const loaded = loadBenchResults(home);
    assert.equal(loaded.length, 2);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("appendBenchResults — creates homeDir if missing", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-bench-parent-"));
  const home = path.join(base, "new-home");
  try {
    appendBenchResults([{ model: "m", provider: "p", suite: "all", passCount: 0, totalTasks: 0, passRate: 0, totalLatencyMs: 0, tasks: [], hardware: {}, timestamp: new Date().toISOString() }], home);
    assert.ok(fs.existsSync(path.join(home, "benchmarks.jsonl")));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ── compareBench ───────────────────────────────────────────────────────────────

test("compareBench — ranks by passRate desc then latency asc", () => {
  const home = tmpHome();
  try {
    const benchFile = path.join(home, "benchmarks.jsonl");
    const r1 = { model: "fast-model", passRate: 0.75, passCount: 3, totalTasks: 4, totalLatencyMs: 1000, hardware: {}, timestamp: "2024-01-01T00:00:00Z" };
    const r2 = { model: "slow-model", passRate: 1.0, passCount: 4, totalTasks: 4, totalLatencyMs: 5000, hardware: {}, timestamp: "2024-01-01T00:00:00Z" };
    fs.writeFileSync(benchFile, [r1, r2].map((r) => JSON.stringify(r)).join("\n") + "\n");
    const rows = compareBench(home);
    assert.equal(rows[0].model, "slow-model");
    assert.equal(rows[1].model, "fast-model");
    assert.equal(rows[0].rank, 1);
    assert.equal(rows[1].rank, 2);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("compareBench — equal passRate uses latency tiebreaker", () => {
  const home = tmpHome();
  try {
    const benchFile = path.join(home, "benchmarks.jsonl");
    const r1 = { model: "fast-model", suite: "all", passRate: 1.0, passCount: 4, totalTasks: 4, totalLatencyMs: 500, hardware: {}, timestamp: "2024-01-01T00:00:00Z" };
    const r2 = { model: "slow-model", suite: "all", passRate: 1.0, passCount: 4, totalTasks: 4, totalLatencyMs: 2000, hardware: {}, timestamp: "2024-01-01T00:00:00Z" };
    fs.writeFileSync(benchFile, [r1, r2].map((r) => JSON.stringify(r)).join("\n") + "\n");
    const rows = compareBench(home);
    assert.equal(rows[0].model, "fast-model", "lower latency wins tiebreaker");
    assert.equal(rows[1].model, "slow-model");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("compareBench — groups by model and suite separately", () => {
  const home = tmpHome();
  try {
    const benchFile = path.join(home, "benchmarks.jsonl");
    const r1 = { model: "m1", suite: "triage", passRate: 1.0, passCount: 1, totalTasks: 1, totalLatencyMs: 100, hardware: {}, timestamp: "2024-01-01T00:00:00Z" };
    const r2 = { model: "m1", suite: "coding", passRate: 0.5, passCount: 1, totalTasks: 2, totalLatencyMs: 200, hardware: {}, timestamp: "2024-01-01T00:00:00Z" };
    fs.writeFileSync(benchFile, [r1, r2].map((r) => JSON.stringify(r)).join("\n") + "\n");
    const rows = compareBench(home);
    assert.equal(rows.length, 2, "different suites must produce separate comparison rows");
    const suites = new Set(rows.map(r => r.suite));
    assert.ok(suites.has("triage") && suites.has("coding"));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("compareBench — empty results returns empty array", () => {
  const home = tmpHome();
  try {
    const rows = compareBench(home);
    assert.deepEqual(rows, []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("compareBench — isLocal flag set for ollama models", () => {
  const home = tmpHome();
  try {
    const benchFile = path.join(home, "benchmarks.jsonl");
    fs.writeFileSync(
      benchFile,
      JSON.stringify({ model: "ollama/llama3", passRate: 0.5, passCount: 2, totalTasks: 4, totalLatencyMs: 2000, hardware: {}, timestamp: "2024-01-01T00:00:00Z" }) + "\n"
    );
    const rows = compareBench(home);
    assert.ok(rows[0].isLocal);
    assert.equal(rows[0].location, "local");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("compareBench — hardwareTier derived from hardware metadata", () => {
  const home = tmpHome();
  try {
    const benchFile = path.join(home, "benchmarks.jsonl");
    const highSpec = { model: "ollama/m", passRate: 1.0, passCount: 1, totalTasks: 1, totalLatencyMs: 100, hardware: { cpus: 20, totalMemMb: 65536 }, timestamp: "2024-01-01T00:00:00Z" };
    fs.writeFileSync(benchFile, JSON.stringify(highSpec) + "\n");
    const rows = compareBench(home);
    assert.equal(rows[0].hardwareTier, "high");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── SUITE_TASKS ────────────────────────────────────────────────────────────────

test("SUITE_TASKS — all suites are defined and non-empty", () => {
  for (const [key, tasks] of Object.entries(SUITE_TASKS)) {
    assert.ok(Array.isArray(tasks), `suite ${key} should be array`);
    assert.ok(tasks.length > 0, `suite ${key} should be non-empty`);
    for (const taskId of tasks) {
      assert.ok(TASKS[taskId], `task ${taskId} in suite ${key} must exist in TASKS`);
    }
  }
});

// ── CLI subprocess tests ───────────────────────────────────────────────────────

test("bench compare --json — parseable JSON output from fixture", () => {
  const home = tmpHome();
  try {
    const benchFile = path.join(home, "benchmarks.jsonl");
    fs.writeFileSync(benchFile, JSON.stringify({
      model: "ollama/llama3",
      provider: "ollama",
      suite: "all",
      passRate: 0.75,
      passCount: 3,
      totalTasks: 4,
      totalLatencyMs: 1200,
      hardware: { cpus: 8, totalMemMb: 16384 },
      timestamp: "2024-01-01T00:00:00Z",
    }) + "\n");

    const result = spawnSync("node", [BIN_PATH, "bench", "compare", "--json"], {
      env: { ...process.env, CLAWSUB_HOME: home },
      encoding: "utf8",
    });

    assert.equal(result.status, 0, `CLI exited ${result.status}: ${result.stderr}`);
    let rows;
    assert.doesNotThrow(() => { rows = JSON.parse(result.stdout); }, "output must be valid JSON");
    assert.ok(Array.isArray(rows), "output must be an array");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].model, "ollama/llama3");
    assert.ok(rows[0].isLocal, "ollama model must be marked local");
    assert.ok(typeof rows[0].hardwareTier === "string", "hardwareTier must be present");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("bench compare --json — empty when no benchmarks file", () => {
  const home = tmpHome();
  try {
    const result = spawnSync("node", [BIN_PATH, "bench", "compare", "--json"], {
      env: { ...process.env, CLAWSUB_HOME: home },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `CLI exited ${result.status}: ${result.stderr}`);
    const rows = JSON.parse(result.stdout);
    assert.deepEqual(rows, []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── CLI bench --json subprocess tests (deterministic stubs) ───────────────────

function makeStubBin(dir, name, exitCode, stdout) {
  if (process.platform === 'win32') {
    const dataFile = path.join(dir, name + '.data.txt');
    fs.writeFileSync(dataFile, stdout, 'utf8');
    const cmdBin = path.join(dir, name + '.cmd');
    fs.writeFileSync(
      cmdBin,
      `@echo off\nnode -e "process.stdout.write(require('fs').readFileSync(process.argv[1],'utf8'));process.exit(${exitCode});" "%~dp0${name}.data.txt"\n`
    );
    return cmdBin;
  }
  const bin = path.join(dir, name);
  fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s' ${JSON.stringify(stdout)}\nexit ${exitCode}\n`);
  fs.chmodSync(bin, 0o755);
  return bin;
}

test("bench --json — stub provider succeeds, persists scores, JSON is valid", { skip: process.platform === "win32" }, () => {
  const home = tmpHome();
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stub-"));
  try {
    fs.mkdirSync(home, { recursive: true });
    // A stub `claude` binary that returns a valid triage-json response
    const triageResp = JSON.stringify({
      error: "Cannot read properties of undefined (reading 'id')",
      file: "src/processor.mjs", line: 42, type: "TypeError",
    });
    makeStubBin(stubDir, "claude", 0, triageResp);
    const result = spawnSync(
      "node",
      [BIN_PATH, "bench", "--models", "claude/stub-model", "--suite", "triage", "--json"],
      {
        env: { ...process.env, CLAWSUB_HOME: home, PATH: `${stubDir}${path.delimiter}${process.env.PATH}` },
        encoding: "utf8",
        timeout: 15000,
      }
    );
    assert.equal(result.status, 0, `CLI exited ${result.status}: ${result.stderr}`);
    let arr;
    assert.doesNotThrow(() => { arr = JSON.parse(result.stdout); }, "stdout must be valid JSON");
    assert.ok(Array.isArray(arr) && arr.length === 1, "output must be array with one entry");
    assert.equal(arr[0].model, "claude/stub-model");
    assert.equal(arr[0].suite, "triage");
    assert.ok(typeof arr[0].passRate === "number", "passRate must be a number");
    assert.ok(Array.isArray(arr[0].tasks), "tasks must be an array");
    // Scores must be persisted
    const persisted = fs.existsSync(path.join(home, "benchmarks.jsonl"));
    assert.ok(persisted, "benchmarks.jsonl must be written after a successful run");
    const lines = fs.readFileSync(path.join(home, "benchmarks.jsonl"), "utf8").trim().split("\n").filter(Boolean);
    assert.equal(lines.length, 1, "one entry should be persisted");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(stubDir, { recursive: true, force: true });
  }
});

test("bench --json — failing stub provider reports error, persists no scores", { skip: process.platform === "win32" }, () => {
  const home = tmpHome();
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stub-"));
  try {
    fs.mkdirSync(home, { recursive: true });
    makeStubBin(stubDir, "claude", 1, "");
    const result = spawnSync(
      "node",
      [BIN_PATH, "bench", "--models", "claude/bad-model", "--suite", "triage", "--json"],
      {
        env: { ...process.env, CLAWSUB_HOME: home, PATH: `${stubDir}${path.delimiter}${process.env.PATH}` },
        encoding: "utf8",
        timeout: 15000,
      }
    );
    assert.notEqual(result.status, 0, "CLI should exit non-zero when provider fails");
    assert.ok(
      result.stderr.includes("unavailable") || result.stderr.includes("Error"),
      `expected provider-error message in stderr, got: ${result.stderr}`
    );
    const benchFile = path.join(home, "benchmarks.jsonl");
    if (fs.existsSync(benchFile)) {
      const lines = fs.readFileSync(benchFile, "utf8").trim().split("\n").filter(Boolean);
      assert.equal(lines.length, 0, "no scores should be persisted when provider fails");
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(stubDir, { recursive: true, force: true });
  }
});

test("bench (human-readable) — stub provider displays task result lines", { skip: process.platform === "win32" }, () => {
  const home = tmpHome();
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stub-"));
  try {
    fs.mkdirSync(home, { recursive: true });
    const triageResp = JSON.stringify({
      error: "Cannot read properties of undefined (reading 'id')",
      file: "src/processor.mjs", line: 42, type: "TypeError",
    });
    makeStubBin(stubDir, "claude", 0, triageResp);
    const result = spawnSync(
      "node",
      [BIN_PATH, "bench", "--models", "claude/stub-model", "--suite", "triage"],
      {
        env: { ...process.env, CLAWSUB_HOME: home, PATH: `${stubDir}${path.delimiter}${process.env.PATH}` },
        encoding: "utf8",
        timeout: 15000,
      }
    );
    assert.equal(result.status, 0, `CLI exited ${result.status}: ${result.stderr}`);
    assert.ok(result.stdout.includes("claude/stub-model"), "output should include model name");
    assert.ok(result.stdout.includes("triage-json"), "output should include task id");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(stubDir, { recursive: true, force: true });
  }
});

test("bench --json — rejects --timeout 0", () => {
  const home = tmpHome();
  try {
    const result = spawnSync("node", [BIN_PATH, "bench", "--models", "ollama/llama3.2", "--timeout", "0", "--json"], {
      env: { ...process.env, CLAWSUB_HOME: home },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(result.status, 1, "should exit 1 for --timeout 0");
    assert.ok(result.stderr.includes("timeout") || result.stderr.includes("Error"),
      `expected error message, got: ${result.stderr}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("bench --json — rejects nonnumeric --timeout", () => {
  const home = tmpHome();
  try {
    const result = spawnSync("node", [BIN_PATH, "bench", "--models", "ollama/llama3.2", "--timeout", "abc", "--json"], {
      env: { ...process.env, CLAWSUB_HOME: home },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(result.status, 1, "should exit 1 for nonnumeric timeout");
    assert.ok(result.stderr.includes("timeout") || result.stderr.includes("Error"),
      `expected error message, got: ${result.stderr}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("bench --json — rejects malformed model identifier with trailing slash", () => {
  const home = tmpHome();
  try {
    const result = spawnSync("node", [BIN_PATH, "bench", "--models", "ollama/", "--json"], {
      env: { ...process.env, CLAWSUB_HOME: home },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(result.status, 1, "should exit 1 for malformed model");
    assert.ok(result.stderr.includes("invalid") || result.stderr.includes("Error"),
      `expected error message, got: ${result.stderr}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("bench compare (human-readable) — suite column present in table header", () => {
  const home = tmpHome();
  const benchFile = path.join(home, "benchmarks.jsonl");
  try {
    fs.mkdirSync(home, { recursive: true });
    const entry = {
      model: "ollama/llama3",
      provider: "ollama",
      suite: "all",
      passCount: 1,
      totalTasks: 2,
      passRate: 0.5,
      totalLatencyMs: 500,
      tasks: [
        { taskId: "triage-json", passed: true, latencyMs: 200 },
        { taskId: "bugfix-patch", passed: false, latencyMs: 300, reason: "wrong output" },
      ],
      hardware: { cpus: 4, totalMemMb: 8192 },
      timestamp: "2024-01-01T00:00:00Z",
    };
    fs.writeFileSync(benchFile, JSON.stringify(entry) + "\n");

    const compareResult = spawnSync("node", [BIN_PATH, "bench", "compare"], {
      env: { ...process.env, CLAWSUB_HOME: home },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(compareResult.status, 0, `exited ${compareResult.status}: ${compareResult.stderr}`);
    assert.ok(compareResult.stdout.includes("ollama/llama3"), "should include model name");
    assert.ok(compareResult.stdout.toLowerCase().includes("suite"), "should include suite header");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});


// ── bench compare --markdown ─────────────────────────────────────────────────

test("formatBenchCompareMarkdown — renders model, provider, tier, pass rate and median", () => {
  const markdown = formatBenchCompareMarkdown([
    {
      rank: 1, suite: "all", model: "ollama/llama3", provider: "ollama",
      location: "local", hardwareTier: "mid", passCount: 3, totalTasks: 4,
      passRate: 0.75, medianLatencyMs: 250,
    },
    {
      rank: 2, suite: "all", model: "claude/sonnet", provider: "claude",
      location: "cloud", hardwareTier: "unknown", passCount: 2, totalTasks: 4,
      passRate: 0.5, medianLatencyMs: null,
    },
  ]);
  const lines = markdown.split("\n");
  assert.equal(lines.length, 4);
  assert.ok(lines[0].includes("| Model | Provider | Location | Hardware tier |"));
  assert.ok(lines[2].includes("| ollama/llama3 | ollama | local | mid | 3/4 (75%) | 250 ms |"));
  assert.ok(lines[3].includes("| claude/sonnet | claude | cloud | unknown | 2/4 (50%) | — |"));
});

test("formatBenchCompareMarkdown — escapes pipes in model names", () => {
  const markdown = formatBenchCompareMarkdown([
    {
      rank: 1, suite: "all", model: "odd|model", provider: "odd",
      location: "cloud", hardwareTier: "unknown", passCount: 1, totalTasks: 1,
      passRate: 1, medianLatencyMs: 10,
    },
  ]);
  assert.ok(markdown.includes("odd\\|model"));
});

test("compareBench — medianLatencyMs comes from per-task latencies", () => {
  const home = tmpHome();
  try {
    const entry = {
      model: "ollama/llama3", provider: "ollama", suite: "all",
      passRate: 0.75, passCount: 3, totalTasks: 4, totalLatencyMs: 1000,
      tasks: [
        { taskId: "a", latencyMs: 400 },
        { taskId: "b", latencyMs: 100 },
        { taskId: "c", latencyMs: 300 },
        { taskId: "d", latencyMs: 200 },
      ],
      hardware: { cpus: 8, totalMemMb: 16384 },
      timestamp: "2024-01-01T00:00:00Z",
    };
    fs.writeFileSync(path.join(home, "benchmarks.jsonl"), JSON.stringify(entry) + "\n");
    assert.equal(compareBench(home)[0].medianLatencyMs, 250);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("bench compare --markdown — Markdown table from fixture", () => {
  const home = tmpHome();
  try {
    const entry = {
      model: "ollama/llama3", provider: "ollama", suite: "all",
      passRate: 0.75, passCount: 3, totalTasks: 4, totalLatencyMs: 1200,
      tasks: [{ taskId: "a", latencyMs: 300 }],
      hardware: { cpus: 8, totalMemMb: 16384 },
      timestamp: "2024-01-01T00:00:00Z",
    };
    fs.writeFileSync(path.join(home, "benchmarks.jsonl"), JSON.stringify(entry) + "\n");
    const result = spawnSync("node", [BIN_PATH, "bench", "compare", "--markdown"], {
      env: { ...process.env, CLAWSUB_HOME: home },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `CLI exited ${result.status}: ${result.stderr}`);
    assert.ok(result.stdout.startsWith("| Rank | Suite | Model |"));
    assert.ok(result.stdout.includes("| ollama/llama3 | ollama | local | mid | 3/4 (75%) | 300 ms |"));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
