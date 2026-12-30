import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SUITE_TASKS = {
  all: ["triage-json", "bugfix-patch", "blind-review", "baton-summary"],
  triage: ["triage-json"],
  coding: ["bugfix-patch"],
  review: ["blind-review"],
  summary: ["baton-summary"],
};

export const TASKS = {
  "triage-json": {
    prompt: `You are a log triage tool. Parse the following failure log and output ONLY a JSON object with these exact fields: {"error": string, "file": string, "line": number, "type": string}.

Log:
TypeError: Cannot read properties of undefined (reading 'map')
    at processItems (src/processor.mjs:42:18)
    at async main (src/index.mjs:7:3)`,
    grade(output) {
      try {
        const obj = JSON.parse(output.trim());
        if (
          typeof obj.error === "string" && obj.error.length > 0 &&
          typeof obj.file === "string" && obj.file.length > 0 &&
          typeof obj.line === "number" &&
          typeof obj.type === "string" && obj.type.length > 0
        ) return { pass: true };
        return { pass: false, reason: "missing or wrong-typed fields" };
      } catch (e) {
        return { pass: false, reason: `invalid JSON: ${e.message}` };
      }
    },
  },
  "bugfix-patch": {
    prompt: `Fix the bug in this JavaScript function. Output ONLY the corrected function body, no explanation.

function sumPositive(arr) {
  return arr.reduce((acc, x) => {
    if (x > 0) acc + x;
    return acc;
  }, 0);
}`,
    grade(output) {
      try {
        const fn = new Function(`${output}; return sumPositive([1, -2, 3, 0, 4]);`);
        const result = fn();
        if (result === 8) return { pass: true };
        return { pass: false, reason: `expected 8 got ${result}` };
      } catch (e) {
        return { pass: false, reason: `eval error: ${e.message}` };
      }
    },
  },
  "blind-review": {
    prompt: `Review this code for bugs. Output ONLY a JSON object: {"verdict": "APPROVE" or "FIX", "reason": string}.

function divide(a, b) {
  return a / b;
}
// called as: divide(10, 0)`,
    grade(output) {
      try {
        const obj = JSON.parse(output.trim());
        if (obj.verdict === "FIX" && typeof obj.reason === "string" && obj.reason.length > 0) {
          return { pass: true };
        }
        if (obj.verdict === "APPROVE") {
          return { pass: false, reason: "should have detected division by zero bug" };
        }
        return { pass: false, reason: "invalid verdict or missing reason" };
      } catch (e) {
        return { pass: false, reason: `invalid JSON: ${e.message}` };
      }
    },
  },
  "baton-summary": {
    prompt: `Write a concise handoff summary (under 400 characters) for this task context:

Task: Implement user authentication
Status: JWT tokens working, refresh logic complete
Remaining: rate limiting on /login endpoint, add integration tests
Blockers: none`,
    grade(output) {
      const trimmed = output.trim();
      if (trimmed.length > 400) {
        return { pass: false, reason: `too long: ${trimmed.length} chars (limit 400)` };
      }
      const lower = trimmed.toLowerCase();
      if (
        lower.includes("jwt") || lower.includes("token") || lower.includes("auth") ||
        lower.includes("rate limit") || lower.includes("test")
      ) {
        return { pass: true };
      }
      return { pass: false, reason: "summary missing key context" };
    },
  },
};

function getHardwareMeta() {
  return {
    platform: os.platform(),
    arch: os.arch(),
    cpus: os.cpus().length,
    totalMemMb: Math.round(os.totalmem() / 1024 / 1024),
    hostname: os.hostname(),
  };
}

export async function runBench({ models, suite = "all", timeoutMs = 30000, homeDir, provider }) {
  homeDir = homeDir ?? (process.env.CLAWSUB_HOME ?? os.homedir());
  const taskIds = SUITE_TASKS[suite] ?? SUITE_TASKS.all;
  const results = [];

  for (const modelId of models) {
    const modelResults = {
      provider: modelId,
      model: modelId,
      timestamp: new Date().toISOString(),
      hardware: getHardwareMeta(),
      suite,
      tasks: [],
      passCount: 0,
      totalTasks: taskIds.length,
      passRate: 0,
      totalLatencyMs: 0,
    };

    for (const taskId of taskIds) {
      const task = TASKS[taskId];
      const start = Date.now();
      let output = "";
      let pass = false;
      let reason = "";
      let error = null;

      try {
        const p = provider ? provider(modelId, task.prompt) : Promise.resolve("");
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error("timeout")), timeoutMs)
        );
        output = await Promise.race([p, timeoutPromise]);
        const grade = task.grade(output);
        pass = grade.pass;
        reason = grade.reason ?? "";
      } catch (e) {
        error = e.message;
        pass = false;
        reason = error;
      }

      const latencyMs = Date.now() - start;
      modelResults.tasks.push({
        taskId,
        pass,
        latencyMs,
        ...(pass ? {} : { reason }),
        ...(error ? { error } : {}),
      });
      if (pass) modelResults.passCount++;
      modelResults.totalLatencyMs += latencyMs;
    }

    modelResults.passRate = modelResults.passCount / modelResults.totalTasks;
    results.push(modelResults);
  }

  return results;
}

export function appendBenchResults(results, homeDir) {
  homeDir = homeDir ?? (process.env.CLAWSUB_HOME ?? os.homedir());
  const benchFile = path.join(homeDir, "benchmarks.jsonl");
  const lines = results.map((r) => JSON.stringify(r)).join("\n") + "\n";
  fs.appendFileSync(benchFile, lines, "utf8");
}

export function loadBenchResults(homeDir) {
  homeDir = homeDir ?? (process.env.CLAWSUB_HOME ?? os.homedir());
  const benchFile = path.join(homeDir, "benchmarks.jsonl");
  if (!fs.existsSync(benchFile)) return [];
  return fs
    .readFileSync(benchFile, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

export function compareBench(homeDir) {
  const all = loadBenchResults(homeDir);
  if (all.length === 0) return [];

  const byModel = new Map();
  for (const r of all) {
    const key = r.model ?? r.provider ?? "unknown";
    if (!byModel.has(key) || r.timestamp > byModel.get(key).timestamp) {
      byModel.set(key, r);
    }
  }

  const rows = [...byModel.values()].sort((a, b) => {
    const rateDiff = b.passRate - a.passRate;
    if (rateDiff !== 0) return rateDiff;
    return (a.totalLatencyMs ?? 0) - (b.totalLatencyMs ?? 0);
  });

  return rows.map((r, i) => ({
    rank: i + 1,
    model: r.model ?? r.provider ?? "unknown",
    passRate: r.passRate,
    passCount: r.passCount,
    totalTasks: r.totalTasks,
    totalLatencyMs: r.totalLatencyMs,
    hardware: r.hardware,
    timestamp: r.timestamp,
    isLocal: /ollama|local/i.test(r.model ?? r.provider ?? ""),
  }));
}
