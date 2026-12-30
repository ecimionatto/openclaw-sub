import { createContext, runInNewContext } from 'node:vm';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';

export const TASKS = {
  'triage-json': {
    suite: 'triage',
    prompt: `A production error occurred. Analyze the stack trace below and output ONLY a JSON object with exactly these four fields (no markdown, no prose, no extra fields):
{ "error": "<full error message>", "file": "<source file path>", "line": <line number>, "type": "<exception class>" }

Stack trace:
TypeError: Cannot read properties of undefined (reading 'id')
    at processRecord (src/processor.mjs:42:15)`,
    grade(output) {
      let obj;
      try { obj = JSON.parse(output.trim()); } catch { return { pass: false, reason: 'invalid JSON' }; }
      const keys = Object.keys(obj).sort().join(',');
      if (keys !== 'error,file,line,type') return { pass: false, reason: `wrong schema: got keys [${keys}]` };
      if (obj.error !== "Cannot read properties of undefined (reading 'id')")
        return { pass: false, reason: `wrong error message: "${obj.error}"` };
      if (obj.file !== 'src/processor.mjs') return { pass: false, reason: `wrong file: "${obj.file}"` };
      if (obj.line !== 42) return { pass: false, reason: `wrong line: ${obj.line}` };
      if (obj.type !== 'TypeError') return { pass: false, reason: `wrong type: "${obj.type}"` };
      return { pass: true, reason: 'ok' };
    },
  },

  'bugfix-patch': {
    suite: 'coding',
    prompt: `Write a complete JavaScript function declaration named sumPositive(arr) that returns the sum of all positive numbers in the array. Zero and negative numbers must be excluded. Output ONLY the function declaration — no markdown, no explanation.

Example format: function sumPositive(arr) { ... }`,
    grade(output) {
      const cases = [
        [[1, -2, 3, 0, 4], 8],
        [[], 0],
        [[-1, -2, -3], 0],
        [[0, 0, 0], 0],
        [[5], 5],
      ];
      try {
        const ctx = createContext({});
        runInNewContext(output, ctx, { timeout: 2000 });
        for (const [input, expected] of cases) {
          const got = runInNewContext(`sumPositive(${JSON.stringify(input)})`, ctx, { timeout: 2000 });
          if (got !== expected) return { pass: false, reason: `expected ${expected}, got ${got} for input ${JSON.stringify(input)}` };
        }
        return { pass: true, reason: 'ok' };
      } catch (e) {
        return { pass: false, reason: e.message };
      }
    },
  },

  'blind-review': {
    suite: 'review',
    prompt: `Review the following JavaScript function for bugs. Output ONLY a JSON object: { "verdict": "FIX" | "OK", "reason": "<explanation>" }

function divide(a, b) {
  return a / b;
}`,
    grade(output) {
      let obj;
      try { obj = JSON.parse(output.trim()); } catch { return { pass: false, reason: 'invalid JSON' }; }
      if (obj.verdict !== 'FIX')
        return { pass: false, reason: 'FIX verdict required and reason must reference division by zero' };
      const r = (obj.reason ?? '').toLowerCase();
      const identified = r.includes('divis') || r.includes('zero') || r.includes('/ 0') ||
        r.includes('infinity') || r.includes('nan') || r.includes('b === 0') || r.includes('b == 0');
      if (!identified) return { pass: false, reason: 'reason must identify the division by zero defect' };
      return { pass: true, reason: 'ok' };
    },
  },

  'baton-summary': {
    suite: 'summary',
    prompt: `Write a developer handoff summary for this project. Describe what has been completed and what still needs to be done. Keep it under 400 characters. Output only the summary text, no headers or labels.`,
    grade(output) {
      const text = output.trim();
      if (text.length === 0) return { pass: false, reason: 'empty output' };
      if (text.length >= 400) return { pass: false, reason: `too long (${text.length} chars, limit 399)` };
      const lower = text.toLowerCase();
      const hasCompleted =
        lower.includes('complet') || lower.includes('done') || lower.includes('finish') ||
        lower.includes('implement') || lower.includes('added') || lower.includes('built');
      const hasRemaining =
        lower.includes('remain') || lower.includes('next') || lower.includes('todo') ||
        lower.includes('need') || lower.includes('pending') || lower.includes('still');
      if (!hasCompleted) return { pass: false, reason: 'missing completed work description' };
      if (!hasRemaining) return { pass: false, reason: 'missing remaining work description' };
      return { pass: true, reason: 'ok' };
    },
  },
};

export const SUITE_TASKS = {
  all: Object.keys(TASKS),
  triage: Object.keys(TASKS).filter(k => TASKS[k].suite === 'triage'),
  coding: Object.keys(TASKS).filter(k => TASKS[k].suite === 'coding'),
  review: Object.keys(TASKS).filter(k => TASKS[k].suite === 'review'),
  summary: Object.keys(TASKS).filter(k => TASKS[k].suite === 'summary'),
};

const SUPPORTED_SUITES = new Set(Object.keys(SUITE_TASKS));

export function getHardwareMeta() {
  const cpus = os.cpus();
  return {
    platform: os.platform(),
    arch: os.arch(),
    cpus: cpus.length,
    totalMemMb: Math.round(os.totalmem() / 1024 / 1024),
    hostname: os.hostname(),
  };
}

function resolveProvider(modelId) {
  const slash = modelId.indexOf('/');
  return slash !== -1 ? modelId.slice(0, slash) : modelId;
}

export function isLocalProvider(provider) {
  return ['ollama', 'llamacpp', 'lmstudio', 'local-openai', 'local'].includes(provider);
}

export function deriveHardwareTier(hardwareMeta) {
  if (!hardwareMeta) return 'unknown';
  const { cpus = 0, totalMemMb = 0 } = hardwareMeta;
  if (cpus >= 16 || totalMemMb >= 32768) return 'high';
  if (cpus >= 8 || totalMemMb >= 8192) return 'mid';
  return 'low';
}

export async function runBench({ models, suite = 'all', timeoutMs = 30000, homeDir: _homeDir, provider }) {
  if (!SUPPORTED_SUITES.has(suite)) {
    throw new Error(`Unknown suite "${suite}". Supported: ${[...SUPPORTED_SUITES].join(', ')}`);
  }
  if (!Array.isArray(models) || models.length === 0) {
    throw new Error('models must be a non-empty array');
  }
  if (typeof timeoutMs !== 'number' || timeoutMs <= 0) {
    throw new Error('timeoutMs must be a positive number');
  }

  const taskIds = SUITE_TASKS[suite];
  const hardware = getHardwareMeta();
  const timestamp = new Date().toISOString();
  const results = [];

  for (const model of models) {
    const providerName = resolveProvider(model);
    const taskResults = [];
    let passCount = 0;
    let totalLatencyMs = 0;

    for (const taskId of taskIds) {
      const task = TASKS[taskId];
      const start = Date.now();
      let output = null;
      let passed = false;
      let error = null;
      let timer;
      const abortController = new AbortController();

      try {
        output = await Promise.race([
          provider(model, task.prompt, abortController.signal),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              abortController.abort();
              reject(new Error(`timeout after ${timeoutMs}ms`));
            }, timeoutMs);
          }),
        ]);
        const gradeResult = task.grade(output);
        passed = gradeResult.pass;
      } catch (e) {
        error = e.message;
      } finally {
        clearTimeout(timer);
      }

      const latencyMs = Date.now() - start;
      totalLatencyMs += latencyMs;
      if (passed) passCount++;

      taskResults.push({ taskId, passed, latencyMs, ...(error != null ? { error } : {}) });
    }

    results.push({
      model,
      provider: providerName,
      suite,
      passCount,
      totalTasks: taskIds.length,
      passRate: taskIds.length > 0 ? passCount / taskIds.length : 0,
      totalLatencyMs,
      tasks: taskResults,
      hardware,
      timestamp,
    });
  }

  return results;
}

export function appendBenchResults(results, homeDir) {
  mkdirSync(homeDir, { recursive: true });
  const file = join(homeDir, 'benchmarks.jsonl');
  for (const r of results) {
    appendFileSync(file, JSON.stringify(r) + '\n');
  }
}

export function loadBenchResults(homeDir) {
  const file = join(homeDir, 'benchmarks.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

export function compareBench(homeDir) {
  const parsed = loadBenchResults(homeDir);
  if (parsed.length === 0) return [];

  const groups = new Map();
  for (const entry of parsed) {
    const suite = entry.suite ?? 'all';
    const key = `${entry.model}|||${suite}`;
    const existing = groups.get(key);
    if (!existing || entry.timestamp > existing.timestamp) {
      groups.set(key, { ...entry, suite });
    }
  }

  const bySuite = new Map();
  for (const entry of groups.values()) {
    const s = entry.suite;
    if (!bySuite.has(s)) bySuite.set(s, []);
    bySuite.get(s).push(entry);
  }

  const rows = [];
  for (const [suiteName, entries] of bySuite) {
    const sorted = entries.slice().sort((a, b) => {
      if (b.passRate !== a.passRate) return b.passRate - a.passRate;
      return a.totalLatencyMs - b.totalLatencyMs;
    });
    sorted.forEach((entry, i) => {
      const provider = entry.provider ?? resolveProvider(entry.model);
      const local = isLocalProvider(provider);
      rows.push({
        rank: i + 1,
        suite: suiteName,
        model: entry.model,
        provider,
        passCount: entry.passCount,
        totalTasks: entry.totalTasks,
        passRate: entry.passRate,
        totalLatencyMs: entry.totalLatencyMs,
        isLocal: local,
        location: local ? 'local' : 'cloud',
        hardwareTier: deriveHardwareTier(entry.hardware),
        hardware: entry.hardware,
        timestamp: entry.timestamp,
      });
    });
  }

  return rows.sort((a, b) => a.suite.localeCompare(b.suite) || a.rank - b.rank);
}
