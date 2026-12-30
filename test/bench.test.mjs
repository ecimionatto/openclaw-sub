import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  runBench,
  appendBenchResults,
  loadBenchResults,
  compareBench,
  SUITE_TASKS,
  TASKS,
} from "../src/bench.mjs";

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-bench-test-"));
}

test("triage-json grader — valid JSON passes", () => {
  const output = JSON.stringify({ error: "TypeError", file: "src/index.mjs", line: 42, type: "TypeError" });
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

test("blind-review grader — FIX verdict passes", () => {
  const output = JSON.stringify({ verdict: "FIX", reason: "division by zero when b=0" });
  assert.ok(TASKS["blind-review"].grade(output).pass);
});

test("blind-review grader — APPROVE verdict fails", () => {
  const r = TASKS["blind-review"].grade(JSON.stringify({ verdict: "APPROVE", reason: "looks fine" }));
  assert.ok(!r.pass);
  assert.ok(r.reason.includes("division by zero"));
});

test("blind-review grader — invalid JSON fails", () => {
  assert.ok(!TASKS["blind-review"].grade("not json").pass);
});

test("baton-summary grader — good summary passes", () => {
  const output = "JWT auth done, refresh complete. Remaining: rate limit /login, integration tests.";
  assert.ok(TASKS["baton-summary"].grade(output).pass);
});

test("baton-summary grader — too-long summary fails", () => {
  const r = TASKS["baton-summary"].grade("x".repeat(401));
  assert.ok(!r.pass);
  assert.ok(r.reason.includes("too long"));
});

test("baton-summary grader — missing key terms fails", () => {
  assert.ok(!TASKS["baton-summary"].grade("Something was done.").pass);
});

test("runBench — stub provider, all tasks pass", async () => {
  const home = tmpHome();
  try {
    const provider = (_modelId, prompt) => {
      if (prompt.includes("Parse the following failure log"))
        return Promise.resolve(JSON.stringify({ error: "TypeError", file: "src/processor.mjs", line: 42, type: "TypeError" }));
      if (prompt.includes("Fix the bug"))
        return Promise.resolve(`function sumPositive(arr) {
  return arr.reduce((acc, x) => {
    if (x > 0) acc = acc + x;
    return acc;
  }, 0);
}`);
      if (prompt.includes("Review this code"))
        return Promise.resolve(JSON.stringify({ verdict: "FIX", reason: "division by zero" }));
      return Promise.resolve("JWT auth done, refresh complete. Rate limit /login and add integration tests next.");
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

test("appendBenchResults / loadBenchResults — round-trip", async () => {
  const home = tmpHome();
  try {
    const provider = (_m, prompt) => {
      if (prompt.includes("Parse")) return Promise.resolve(JSON.stringify({ error: "E", file: "f", line: 1, type: "T" }));
      if (prompt.includes("Fix")) return Promise.resolve("function sumPositive(arr){return arr.reduce((a,x)=>x>0?a+x:a,0);}");
      if (prompt.includes("Review")) return Promise.resolve(JSON.stringify({ verdict: "FIX", reason: "div zero" }));
      return Promise.resolve("JWT done, rate limit /login, add tests.");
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
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("SUITE_TASKS — all suites are defined and non-empty", () => {
  for (const [key, tasks] of Object.entries(SUITE_TASKS)) {
    assert.ok(Array.isArray(tasks), `suite ${key} should be array`);
    assert.ok(tasks.length > 0, `suite ${key} should be non-empty`);
    for (const taskId of tasks) {
      assert.ok(TASKS[taskId], `task ${taskId} in suite ${key} must exist in TASKS`);
    }
  }
});
