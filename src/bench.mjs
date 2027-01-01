import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
      const tmpDir = mkdtempSync(join(os.tmpdir(), 'clawsub-bench-'));
      try {
        writeFileSync(join(tmpDir, 'model.cjs'),
          `${output}\nmodule.exports={sumPositive:typeof sumPositive==='undefined'?undefined:sumPositive};`);
        const harnessPath = join(tmpDir, 'harness.cjs');
        writeFileSync(harnessPath, [
          `'use strict';`,
          `const _exit=process.exit,_write=process.stdout.write.bind(process.stdout);`,
          `process.exit=()=>{};process.stdout.write=()=>{};`,
          `let fn;try{const m=require(${JSON.stringify(join(tmpDir,'model.cjs'))});fn=m.sumPositive;}`,
          `catch(e){process.stdout.write=_write;process.exit=_exit;_write(JSON.stringify({pass:false,reason:'load: '+e.message.slice(0,100)}));_exit(0);}`,
          `process.stdout.write=_write;process.exit=_exit;`,
          `if(typeof fn!=='function'){_write(JSON.stringify({pass:false,reason:'sumPositive is not a function'}));process.exit(0);}`,
          `const cases=${JSON.stringify(cases)};`,
          `for(const [input,expected] of cases){let got;try{got=fn(input);}catch(e){_write(JSON.stringify({pass:false,reason:'runtime: '+e.message.slice(0,60)}));process.exit(0);}`,
          `if(got!==expected){_write(JSON.stringify({pass:false,reason:'expected '+expected+', got '+got+' for input '+JSON.stringify(input)}));process.exit(0);}}`,
          `_write(JSON.stringify({pass:true,reason:'ok'}));`,
        ].join('\n'));
        const result = spawnSync(process.execPath, ['--max-old-space-size=64', harnessPath], {
          timeout: 5000, encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { PATH: process.env.PATH },
        });
        if (result.error || result.status !== 0) {
          const msg = result.stderr ? result.stderr.slice(0, 200) : (result.error?.message ?? 'execution failed');
          return { pass: false, reason: msg };
        }
        try { return JSON.parse(result.stdout); }
        catch { return { pass: false, reason: `invalid grader output: ${result.stdout.slice(0, 100)}` }; }
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  },

  'blind-review': {
    suite: 'review',
    prompt: `Review the following JavaScript function for bugs. Output ONLY a JSON object: { "verdict": "APPROVE" | "FIX", "reason": "<explanation>" }

function divide(a, b) {
  return a / b;
}`,
    grade(output) {
      let obj;
      try { obj = JSON.parse(output.trim()); } catch { return { pass: false, reason: 'invalid JSON' }; }
      if (obj.verdict !== 'FIX')
        return { pass: false, reason: 'FIX verdict required; must identify the division-by-zero defect' };
      const r = (obj.reason ?? '').toLowerCase();
      const identified =
        r.includes('b === 0') || r.includes('b == 0') || r.includes('/ 0') ||
        r.includes('nan') || r.includes('infinity') ||
        (r.includes('zero') && (r.includes('div') || r.includes('denominator') || r.includes('/0')));
      if (!identified) return { pass: false, reason: 'reason must identify the division-by-zero defect' };
      return { pass: true, reason: 'ok' };
    },
  },

  'baton-summary': {
    suite: 'summary',
    prompt: `You are handed off a developer session for the openclaw-sub project.

Known facts:
- Project: openclaw-sub (clawsub) — CLI that runs OpenClaw on flat-rate AI subscriptions with $0 API bills
- Completed this session: bench command (clawsub bench, clawsub bench compare) with JSONL persistence and hardware-tier ranking
- Remaining: wire cloud provider adapters, add CLI validation tests, finalize compare table

Write a developer handoff summary describing what has been completed and what still needs to be done. Keep it under 400 characters. Output only the summary text, no headers or labels.`,
    grade(output) {
      const text = output.trim();
      if (text.length === 0) return { pass: false, reason: 'empty output' };
      if (text.length >= 400) return { pass: false, reason: `too long (${text.length} chars, limit 399)` };
      if (text.length < 40) return { pass: false, reason: `too short (${text.length} chars, minimum 40)` };
      const lower = text.toLowerCase();
      const hasCompleted =
        (lower.includes('complet') || lower.includes('implement') || lower.includes('added') ||
        lower.includes('built') || lower.includes('done')) &&
        (lower.includes('bench') || lower.includes('persist') || lower.includes('jsonl') ||
        lower.includes('clawsub') || lower.includes('compare') || lower.includes('command'));
      const hasRemaining =
        lower.includes('remain') || lower.includes('todo') || lower.includes('need') ||
        lower.includes('pending') || lower.includes('still') || lower.includes('wire');
      if (!hasCompleted) return { pass: false, reason: 'missing completed bench-related work description' };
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
    let providerUnavailable = false;
    let providerError = null;
    let timedOut = false;

    for (const taskId of taskIds) {
      const task = TASKS[taskId];
      const start = Date.now();
      let output = null;
      let passed = false;
      let error = null;
      let gradeReason = null;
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
        gradeReason = gradeResult.reason;
      } catch (e) {
        error = e.message;
        if (e.message.startsWith('timeout after')) {
          timedOut = true;
        } else if (!providerUnavailable && (
          e.message.includes('unavailable') ||
          e.message.includes('not configured') ||
          e.message.includes('ECONNREFUSED') ||
          e.message.includes('not found') ||
          e.message.includes('not installed')
        )) {
          providerUnavailable = true;
          providerError = e.message;
        }
      } finally {
        clearTimeout(timer);
      }

      const latencyMs = Date.now() - start;
      totalLatencyMs += latencyMs;
      if (passed) passCount++;

      taskResults.push({
        taskId,
        passed,
        latencyMs,
        ...(error != null ? { error } : {}),
        ...(!passed && gradeReason && gradeReason !== 'ok' ? { reason: gradeReason } : {}),
      });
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
      ...(providerUnavailable ? { providerUnavailable: true, providerError } : {}),
      ...(timedOut ? { timedOut: true } : {}),
    });
  }

  return results;
}

export function appendBenchResults(results, homeDir) {
  mkdirSync(homeDir, { recursive: true });
  const file = join(homeDir, 'benchmarks.jsonl');
  for (const r of results) {
    if (r.providerUnavailable || r.timedOut) continue;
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
    const hardwareTier = deriveHardwareTier(entry.hardware);
    const hw = entry.hardware ?? {};
    const hwKey = `${hw.cpus ?? '?'}c-${hw.totalMemMb ?? '?'}mb`;
    const key = `${entry.model}|||${suite}|||${hardwareTier}|||${hwKey}`;
    const existing = groups.get(key);
    if (!existing || entry.timestamp > existing.timestamp) {
      groups.set(key, { ...entry, suite, hardwareTier });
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
        medianLatencyMs: medianLatencyMs(entry.tasks),
        isLocal: local,
        location: local ? 'local' : 'cloud',
        hardwareTier: entry.hardwareTier ?? deriveHardwareTier(entry.hardware),
        hardware: entry.hardware,
        timestamp: entry.timestamp,
      });
    });
  }

  return rows.sort((a, b) => a.suite.localeCompare(b.suite) || a.rank - b.rank);
}


function medianLatencyMs(tasks) {
  if (!Array.isArray(tasks)) return null;
  const latencies = tasks
    .map((task) => task?.latencyMs)
    .filter((value) => typeof value === 'number' && Number.isFinite(value))
    .sort((a, b) => a - b);
  if (latencies.length === 0) return null;
  const middle = Math.floor(latencies.length / 2);
  return latencies.length % 2 === 1
    ? latencies[middle]
    : (latencies[middle - 1] + latencies[middle]) / 2;
}

function markdownCell(value) {
  return String(value ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
}

/**
 * Render compareBench rows as a GitHub-flavoured Markdown table that can be
 * pasted into an issue, discussion or pull request. Values come only from
 * the recorded rows; an unknown median latency is shown as an em dash.
 */
export function formatBenchCompareMarkdown(rows) {
  const lines = [
    '| Rank | Suite | Model | Provider | Location | Hardware tier | Pass rate | Median latency |',
    '| ---: | --- | --- | --- | --- | --- | --- | ---: |',
  ];
  for (const row of rows) {
    const passRate = `${row.passCount}/${row.totalTasks} (${Math.round(row.passRate * 100)}%)`;
    const median = row.medianLatencyMs == null ? '—' : `${row.medianLatencyMs} ms`;
    lines.push(
      `| ${row.rank} | ${markdownCell(row.suite)} | ${markdownCell(row.model)} | ` +
      `${markdownCell(row.provider)} | ${markdownCell(row.location)} | ` +
      `${markdownCell(row.hardwareTier ?? 'unknown')} | ${passRate} | ${median} |`
    );
  }
  return lines.join('\n');
}
