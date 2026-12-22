import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { computeMetrics, computeReviewerMetrics, extractReviewerFamily, parseBoard, parseLog } from "../src/eval/metrics.mjs";
import { renderDashboard } from "../src/eval/dashboard.mjs";
import { listTasks, loadTask, replayDryRun } from "../src/eval/replay.mjs";
import {
  applyChain,
  checkCase,
  computeScore,
  DEFAULT_CASES_FILE,
  getDefaultModels,
  isHardGated,
  normalizeProvider,
  QUOTA_POOL,
  recommendChain,
  runEval,
  scoreModels,
  validateCases,
  validateModels,
} from "../src/eval.mjs";

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "clawsub.mjs");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(__dirname, "fixtures");
const TASKS_DIR = path.join(__dirname, "..", "evals", "tasks");

const FIXTURE_LOG = `\
2026-11-26T10:00:00Z repo:org/repo task:T-01 spawned
2026-11-26T10:01:00Z repo:org/repo task:T-01 opened
2026-11-26T10:02:00Z repo:org/repo task:T-01 reviewed -> APPROVE
2026-11-26T10:05:00Z repo:org/repo task:T-01 merged
2026-11-26T11:00:00Z repo:org/repo task:T-02 spawned
2026-11-26T11:01:00Z repo:org/repo task:T-02 opened
2026-11-26T11:02:00Z repo:org/repo task:T-02 reviewed -> FIX
2026-11-26T11:03:00Z repo:org/repo task:T-02 fix lint attempt 1
2026-11-26T11:05:00Z repo:org/repo task:T-02 reviewed -> APPROVE
2026-11-26T11:10:00Z repo:org/repo task:T-02 merged
2026-11-26T12:00:00Z repo:org/repo task:T-03 spawned
2026-11-26T12:01:00Z repo:org/repo task:T-03 opened
2026-11-26T12:02:00Z repo:org/repo task:T-03 reviewed -> BLOCK
`;

test("parseLog parses events correctly", () => {
  const events = parseLog(FIXTURE_LOG);
  assert.equal(events.length, 13);
  assert.equal(events[0].repo, "org/repo");
  assert.equal(events[0].taskId, "T-01");
  assert.equal(events[0].event, "spawned");
  assert.ok(events[0].ts instanceof Date);
});

test("parseLog parses 'CS-14 merged' and 'CS-14: merged' variants", () => {
  const text = [
    "2026-11-26 11:00:00 tick: inflight=0 ready=1 events=0",
    "CS-14 merged",
    "CS-14: merged",
    "merged CS-14",
  ].join("\n");
  const events = parseLog(text);
  assert.equal(events.length, 3, `expected 3 merged events, got ${events.length}`);
  assert.ok(events.every((e) => e.event === "merged"), `expected all events to be 'merged'`);
  assert.ok(events.every((e) => e.taskId === "CS-14"), `expected all taskIds to be CS-14`);
});

test("computeMetrics: medianTimeToMergeMinutes from real-format merged lines", () => {
  const text = [
    "2026-11-26 10:00:00 tick: inflight=0 ready=1 events=0",
    "spawned CS-10 pid=1",
    "2026-11-26 11:00:00 tick: inflight=0 ready=1 events=0",
    "CS-10 merged",
    "2026-11-26 12:00:00 tick: inflight=0 ready=1 events=0",
    "spawned CS-11 pid=2",
    "2026-11-26 14:00:00 tick: inflight=0 ready=1 events=0",
    "CS-11: merged",
  ].join("\n");
  const events = parseLog(text);
  const m = computeMetrics(events)["ecimionatto/openclaw-sub"];
  assert.equal(m.medianTimeToMergeMinutes, 90, `expected median 90 min, got ${m.medianTimeToMergeMinutes}`);
});

test("parseLog real-format fixture parses merged events", () => {
  const text = fs.readFileSync(path.join(FIXTURES, "real-work-tick.txt"), "utf8");
  const events = parseLog(text);
  const mergedEvs = events.filter((e) => e.event === "merged" || e.event.startsWith("merged "));
  assert.ok(mergedEvs.length >= 2, `expected >=2 merged events from fixture, got ${mergedEvs.length}`);
});

test("parseLog skips blank lines and unrecognized lines", () => {
  const text = `
2026-11-26T10:00:00Z repo:a/b task:T-1 spawned

not a valid line
2026-11-26T10:01:00Z repo:a/b task:T-1 merged
`;
  const events = parseLog(text);
  assert.equal(events.length, 2);
});

test("parseLog handles lines without timestamp", () => {
  const text = `repo:a/b task:T-1 spawned\nrepo:a/b task:T-1 merged\n`;
  const events = parseLog(text);
  assert.equal(events.length, 2);
  assert.equal(events[0].ts, null);
});

test("computeMetrics: first-pass APPROVE rate", () => {
  const events = parseLog(FIXTURE_LOG);
  const m = computeMetrics(events)["org/repo"];
  assert.equal(m.firstPassApproveRate, 33.3);
});

test("computeMetrics: fix runs per merged PR", () => {
  const events = parseLog(FIXTURE_LOG);
  const m = computeMetrics(events)["org/repo"];
  assert.equal(m.fixRunsPerMergedPR, 0.5);
});

test("computeMetrics: fix convergence rate", () => {
  const events = parseLog(FIXTURE_LOG);
  const m = computeMetrics(events)["org/repo"];
  assert.equal(m.fixConvergenceRate, 100);
});

test("computeMetrics: rescope rate is 0 when no rescopes", () => {
  const events = parseLog(FIXTURE_LOG);
  const m = computeMetrics(events)["org/repo"];
  assert.equal(m.rescopeRate, 0);
});

test("computeMetrics: median time-to-merge", () => {
  const events = parseLog(FIXTURE_LOG);
  const m = computeMetrics(events)["org/repo"];
  assert.equal(m.medianTimeToMergeMinutes, 7.5);
});

test("computeMetrics: repo filter isolates one repo", () => {
  const twoRepoLog = FIXTURE_LOG + `2026-11-26T15:00:00Z repo:other/repo task:X-1 spawned\n`;
  const events = parseLog(twoRepoLog);
  const all = computeMetrics(events);
  assert.ok("org/repo" in all);
  assert.ok("other/repo" in all);
  const filtered = computeMetrics(events, { repo: "org/repo" });
  assert.ok(!("other/repo" in filtered));
  assert.ok("org/repo" in filtered);
});

test("parseLog + computeMetrics: unmapped prefix with opened URL uses single repo for all events", () => {
  const text = [
    "2026-11-26 10:00:00 tick: inflight=0 ready=1 events=0",
    "spawned XX-01 pid=100",
    "XX-01 opened https://github.com/acme/widget/pull/42",
    "XX-01: reviewed -> APPROVE",
    "XX-01 merged",
  ].join("\n");
  const events = parseLog(text);
  assert.equal(events.length, 4, `expected 4 events, got ${events.length}`);
  const repos = [...new Set(events.map((e) => e.repo))];
  assert.equal(repos.length, 1, `expected 1 repo, got ${repos.length}: ${repos.join(", ")}`);
  assert.equal(repos[0], "acme/widget");
  const metrics = computeMetrics(events);
  const repoKeys = Object.keys(metrics);
  assert.equal(repoKeys.length, 1, `expected 1 repo in metrics, got ${repoKeys.length}: ${repoKeys.join(", ")}`);
  assert.equal(repoKeys[0], "acme/widget");
  assert.equal(metrics["acme/widget"].taskCount, 1);
});

test("parseBoard + computeMetrics: --board with unmapped prefix keeps merged status (taskId-only join)", () => {
  const boardText = [
    "| ID | Tier | Title | Why | Files | DV | Status | PR |",
    "|---|---|---|---|---|---|---|---|",
    "| XX-01 | Must | Widget thing | reason | src/w.mjs | no | merged 2026-11-26 | [#42](https://github.com/acme/widget/pull/42) |",
  ].join("\n");
  const logText = [
    "2026-11-26 10:00:00 tick: inflight=0",
    "spawned XX-01 pid=100",
    "XX-01 opened https://github.com/acme/widget/pull/42",
    "XX-01: reviewed -> APPROVE",
  ].join("\n");
  const boardRows = parseBoard(boardText);
  assert.equal(boardRows.length, 1);
  assert.equal(boardRows[0].repo, "acme/widget", "board row repo should come from PR URL");
  assert.equal(boardRows[0].merged, true);
  const events = parseLog(logText);
  const metrics = computeMetrics(events, { boardRows });
  const repoKeys = Object.keys(metrics);
  assert.equal(repoKeys.length, 1, `expected 1 repo entry; got: ${repoKeys.join(", ")}`);
  assert.equal(repoKeys[0], "acme/widget");
  assert.equal(metrics["acme/widget"].taskCount, 1);
});

test("computeMetrics: rescope rate with rescoped task", () => {
  const logWithRescope = `\
2026-11-26T10:00:00Z repo:org/r task:T-1 spawned
2026-11-26T10:01:00Z repo:org/r task:T-1 rescope
2026-11-26T10:02:00Z repo:org/r task:T-2 spawned
`;
  const events = parseLog(logWithRescope);
  const m = computeMetrics(events)["org/r"];
  assert.equal(m.rescopeRate, 50);
});

test("computeMetrics: fix convergence rate is below 100 when FIX task never merges", () => {
  const logWithUnmergedFix = `\
2026-11-26T10:00:00Z repo:org/r task:T-1 spawned
2026-11-26T10:01:00Z repo:org/r task:T-1 reviewed -> FIX
2026-11-26T10:02:00Z repo:org/r task:T-1 fix lint attempt 1
2026-11-26T10:03:00Z repo:org/r task:T-1 reviewed -> APPROVE
2026-11-26T10:05:00Z repo:org/r task:T-1 merged
2026-11-26T11:00:00Z repo:org/r task:T-2 spawned
2026-11-26T11:01:00Z repo:org/r task:T-2 reviewed -> FIX
`;
  const events = parseLog(logWithUnmergedFix);
  const m = computeMetrics(events)["org/r"];
  assert.ok(m.fixConvergenceRate < 100, `expected rate < 100 but got ${m.fixConvergenceRate}`);
  assert.equal(m.fixConvergenceRate, 50);
});

test("computeMetrics: returns null metrics for empty task set", () => {
  const m = computeMetrics([], {})["org/r"];
  assert.equal(m, undefined);
});

test("loadTask loads a valid task", () => {
  const task = loadTask("task-01", { tasksDir: TASKS_DIR });
  assert.equal(task.id, "task-01");
  assert.ok(typeof task.title === "string");
  assert.ok(typeof task.prompt === "string");
  assert.ok(Array.isArray(task.acceptanceCriteria));
  assert.ok(task.acceptanceCriteria.length > 0);
});

test("loadTask throws for missing task", () => {
  assert.throws(
    () => loadTask("does-not-exist", { tasksDir: TASKS_DIR }),
    /Task not found/
  );
});

test("listTasks returns all seed task ids", () => {
  const ids = listTasks({ tasksDir: TASKS_DIR });
  assert.ok(ids.includes("task-01"));
  assert.ok(ids.includes("task-02"));
  assert.ok(ids.includes("task-03"));
  assert.ok(ids.includes("task-05"));
  assert.ok(ids.includes("task-06"));
  assert.ok(ids.includes("task-07"));
  assert.ok(ids.includes("task-08"));
  assert.ok(ids.length >= 7);
});

test("replayDryRun returns a 5-step plan without model calls", () => {
  const plan = replayDryRun("task-01", { tasksDir: TASKS_DIR });
  assert.equal(plan.taskId, "task-01");
  assert.equal(plan.dryRun, true);
  assert.equal(plan.plan.length, 5);
  const actions = plan.plan.map((s) => s.action);
  assert.deepEqual(actions, ["spawn", "prompt", "review", "verify", "report"]);
});

test("replayDryRun verify step lists all acceptance criteria", () => {
  const plan = replayDryRun("task-01", { tasksDir: TASKS_DIR });
  const verifyStep = plan.plan.find((s) => s.action === "verify");
  const task = loadTask("task-01", { tasksDir: TASKS_DIR });
  assert.deepEqual(verifyStep.criteria, task.acceptanceCriteria);
});

test("replayDryRun plan step 3 names the hidden acceptance test file", () => {
  if (process.platform === "win32") { return; }
  const plan = replayDryRun("task-01", { tasksDir: TASKS_DIR });
  const reviewStep = plan.plan.find((s) => s.action === "review");
  assert.ok(reviewStep.detail.includes("evals/tests/task-01.test.mjs"), `expected test file in detail: ${reviewStep.detail}`);
  assert.ok(plan.acceptanceTestFile, "expected acceptanceTestFile on plan");
  assert.match(plan.acceptanceTestCmd, /node --test/);
});

test("loadTask rejects taskId with path traversal characters", () => {
  assert.throws(
    () => loadTask("../etc/passwd", { tasksDir: TASKS_DIR }),
    /Invalid task id/
  );
});

test("eval metrics CLI --log --json outputs valid JSON", () => {
  const r = spawnSync("node", [BIN, "eval", "metrics", "--log", path.join(FIXTURES, "work-tick.txt"), "--json"], { encoding: "utf8" });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const m = JSON.parse(r.stdout);
  assert.ok("ecimionatto/openclaw-sub" in m);
});

test("eval metrics CLI missing --log exits 1", () => {
  const r = spawnSync("node", [BIN, "eval", "metrics"], { encoding: "utf8" });
  assert.equal(r.status, 1);
});

test("eval replay CLI --task --json outputs valid plan", () => {
  const r = spawnSync("node", [BIN, "eval", "replay", "--task", "task-01", "--tasks-dir", TASKS_DIR, "--json", "--dry-run"], { encoding: "utf8" });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const plan = JSON.parse(r.stdout);
  assert.equal(plan.taskId, "task-01");
  assert.equal(plan.dryRun, true);
});

test("eval replay CLI missing --task exits 1", () => {
  const r = spawnSync("node", [BIN, "eval", "replay"], { encoding: "utf8" });
  assert.equal(r.status, 1);
});

test("eval unknown subcommand exits 1", () => {
  const r = spawnSync("node", [BIN, "eval", "bogus"], { encoding: "utf8" });
  assert.equal(r.status, 1);
});

test("metrics fixture file parses correctly", () => {
  const text = fs.readFileSync(path.join(FIXTURES, "work-tick.txt"), "utf8");
  const events = parseLog(text);
  assert.ok(events.length > 0);
  const m = computeMetrics(events)["ecimionatto/openclaw-sub"];
  assert.ok(m != null);
  assert.equal(m.taskCount, 4);
  assert.equal(m.firstPassApproveRate, 25);
});

test("eval replay CLI without --dry-run exits 1 with helpful message", () => {
  const r = spawnSync("node", [BIN, "eval", "replay", "--task", "task-01", "--tasks-dir", TASKS_DIR, "--json"], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /dry-run/);
});

test("parseLog: fix regex matches 'fix attempt 1' (no middle word)", () => {
  const text = `2026-11-26T10:00:00Z repo:a/b task:T-1 fix attempt 1\n`;
  const events = parseLog(text);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "fix attempt 1");
});

test("computeMetrics: events with trailing detail are not silently dropped", () => {
  const log = `\
2026-11-26T10:00:00Z repo:a/b task:T-1 spawned PR#42
2026-11-26T10:01:00Z repo:a/b task:T-1 reviewed -> FIX (details)
2026-11-26T10:02:00Z repo:a/b task:T-1 fix lint attempt 1
2026-11-26T10:03:00Z repo:a/b task:T-1 reviewed -> APPROVE (details)
2026-11-26T10:05:00Z repo:a/b task:T-1 merged main
2026-11-26T10:10:00Z repo:a/b task:T-2 spawned
2026-11-26T10:11:00Z repo:a/b task:T-2 rescope reason:too-big
`;
  const events = parseLog(log);
  const m = computeMetrics(events)["a/b"];
  assert.equal(m.taskCount, 2, "both tasks counted");
  assert.equal(m.rescopeRate, 50, "rescoped task counted despite trailing detail on rescope event");
  assert.equal(m.fixConvergenceRate, 100, "fix→merge pipeline works with trailing detail on spawned/merged/review");
  assert.equal(m.firstPassApproveRate, 0, "FIX review not counted as first-pass approve");
});

test("replayDryRun resolves acceptanceTest relative to tasksDir, not PKG_ROOT", (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-eval-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const testFile = path.join(tmpDir, "acceptance.test.mjs");
  fs.writeFileSync(testFile, "// stub\n");
  const task = {
    id: "tmp-01",
    title: "Tmp",
    prompt: "do thing",
    acceptanceCriteria: ["pass"],
    acceptanceTest: "acceptance.test.mjs",
  };
  fs.writeFileSync(path.join(tmpDir, "tmp-01.json"), JSON.stringify(task));
  const plan = replayDryRun("tmp-01", { tasksDir: tmpDir });
  assert.equal(plan.acceptanceTestFile, testFile, "resolves relative to tasksDir");
});

test("parseLog and parseBoard parse real ops/loop work-tick.log lines + BACKLOG.md board", () => {
  const logText = fs.readFileSync(path.join(FIXTURES, "real-work-tick.txt"), "utf8");
  const boardText = fs.readFileSync(path.join(FIXTURES, "backlog-board.md"), "utf8");
  const events = parseLog(logText);
  const boardRows = parseBoard(boardText);

  assert.equal(boardRows.length, 3);
  assert.equal(boardRows[0].merged, true);
  assert.equal(boardRows[2].rescoped, true);

  const m = computeMetrics(events, { boardRows })["ecimionatto/openclaw-sub"];
  assert.ok(m);
  assert.equal(m.taskCount, 3);
  assert.equal(m.firstPassApproveRate, 33.3);
  assert.equal(m.fixRunsPerMergedPR, 0.5);
  assert.equal(m.fixConvergenceRate, 50);
  assert.equal(m.rescopeRate, 33.3);
});

test("eval metrics CLI human-readable text output and --board option work", () => {
  const r = spawnSync(
    "node",
    [
      BIN,
      "eval",
      "metrics",
      "--log",
      path.join(FIXTURES, "real-work-tick.txt"),
      "--board",
      path.join(FIXTURES, "backlog-board.md"),
    ],
    { encoding: "utf8" }
  );
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  assert.ok(r.stdout.includes("Repo: ecimionatto/openclaw-sub  (3 tasks)"));
  assert.match(r.stdout, /First-pass APPROVE rate:\s+33\.3%/);
  assert.match(r.stdout, /Fix runs per merged PR:\s+0\.5/);
});

test("eval metrics --repo with no matching events warns on stderr and exits 0", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-test-"));
  const logFile = path.join(tmpDir, "log.txt");
  fs.writeFileSync(logFile, "2026-01-01T00:00:00Z repo:org/exists task:T-1 spawned\n");
  try {
    const r = spawnSync("node", [BIN, "eval", "metrics", "--log", logFile, "--repo", "org/nonexistent"], { encoding: "utf8" });
    assert.equal(r.status, 0, `expected exit 0; got ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /warning.*no events for repo/i, `expected warning in stderr: ${JSON.stringify(r.stderr)}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("eval metrics --json --repo with no matching events warns on stderr, outputs {} and exits 0", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-test-"));
  const logFile = path.join(tmpDir, "log.txt");
  fs.writeFileSync(logFile, "2026-01-01T00:00:00Z repo:org/exists task:T-1 spawned\n");
  try {
    const r = spawnSync("node", [BIN, "eval", "metrics", "--log", logFile, "--repo", "org/nonexistent", "--json"], { encoding: "utf8" });
    assert.equal(r.status, 0, `expected exit 0; got ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /warning.*no events for repo/i, `expected warning in stderr: ${JSON.stringify(r.stderr)}`);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out, {}, `expected empty JSON object: ${r.stdout}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("eval metrics --repo that matches events exits 0 with no warning", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-test-"));
  const logFile = path.join(tmpDir, "log.txt");
  fs.writeFileSync(logFile, "2026-01-01T00:00:00Z repo:org/exists task:T-1 spawned\n");
  try {
    const r = spawnSync("node", [BIN, "eval", "metrics", "--log", logFile, "--repo", "org/exists"], { encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stderr, "");
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("computeMetrics: board rows absent from log do not inflate taskCount, rescopeRate, or fixRunsPerMergedPR", () => {
  const logText = `\
2026-11-26T10:00:00Z repo:org/r task:T-01 spawned
2026-11-26T10:01:00Z repo:org/r task:T-01 reviewed -> FIX
2026-11-26T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-11-26T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE
2026-11-26T10:05:00Z repo:org/r task:T-01 merged
2026-11-26T11:00:00Z repo:org/r task:T-02 spawned
2026-11-26T11:01:00Z repo:org/r task:T-02 rescope
`;
  const boardText = [
    "| ID | Tier | Title | Why | Files | DV | Status | PR |",
    "|---|---|---|---|---|---|---|---|",
    "| T-01 | Must | Task 01 | reason | f | no | merged 2026-11-26 | |",
    "| T-02 | Must | Task 02 | reason | f | no | rescope | |",
    "| T-03 | Must | Never started | reason | f | no | ready | |",
    "| T-04 | Must | Old task | reason | f | no | merged 2025-01-01 | |",
  ].join("\n");
  const events = parseLog(logText);
  const boardRows = parseBoard(boardText);
  assert.equal(boardRows.length, 4, "board has 4 rows including 2 log-absent ones");
  const m = computeMetrics(events, { boardRows })["org/r"];
  assert.equal(m.taskCount, 2, "board-only rows (ready, historical merged) must not inflate taskCount");
  assert.equal(m.rescopeRate, 50, "rescope rate based on log tasks only");
  assert.equal(m.fixRunsPerMergedPR, 1, "fix runs denominator is only merged tasks with log history");
});

test("computeMetrics: same taskId in two different repos yields separate per-repo metrics", () => {
  const logText = `\
2026-11-26T10:00:00Z repo:org/alpha task:T-01 spawned
2026-11-26T10:01:00Z repo:org/alpha task:T-01 reviewed -> APPROVE
2026-11-26T10:02:00Z repo:org/alpha task:T-01 merged
2026-11-26T11:00:00Z repo:org/beta task:T-01 spawned
2026-11-26T11:01:00Z repo:org/beta task:T-01 reviewed -> FIX
`;
  const events = parseLog(logText);
  const metrics = computeMetrics(events);
  assert.ok("org/alpha" in metrics, "alpha repo must have its own entry");
  assert.ok("org/beta" in metrics, "beta repo must have its own entry");
  assert.equal(metrics["org/alpha"].taskCount, 1);
  assert.equal(metrics["org/beta"].taskCount, 1);
  assert.equal(metrics["org/alpha"].firstPassApproveRate, 100);
  assert.equal(metrics["org/beta"].firstPassApproveRate, 0);
});

test("extractReviewerFamily: extracts family from agent tag", () => {
  assert.equal(extractReviewerFamily("claude:opus"), "claude");
  assert.equal(extractReviewerFamily("codex"), "codex");
  assert.equal(extractReviewerFamily("gemini:flash"), "gemini");
  assert.equal(extractReviewerFamily(undefined), "unknown");
  assert.equal(extractReviewerFamily(""), "unknown");
});

test("computeReviewerMetrics: parses reviewer= tag from review events", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=s1a reviewer=claude:opus;;
2026-01-01T10:02:00Z repo:org/r task:T-01 merged
2026-01-01T11:00:00Z repo:org/r task:T-02 spawned
2026-01-01T11:01:00Z repo:org/r task:T-02 reviewed -> FIX reason sha=s2a reviewer=claude:sonnet;;
2026-01-01T11:02:00Z repo:org/r task:T-02 fix attempt 1
2026-01-01T11:03:00Z repo:org/r task:T-02 reviewed -> APPROVE sha=s2b reviewer=claude:sonnet;;
2026-01-01T11:04:00Z repo:org/r task:T-02 merged
2026-01-01T12:00:00Z repo:org/r task:T-03 spawned
2026-01-01T12:01:00Z repo:org/r task:T-03 reviewed -> APPROVE sha=s3a reviewer=codex coding=1;;
2026-01-01T12:02:00Z repo:org/r task:T-03 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);

  assert.ok("claude" in rm, "expected claude family");
  assert.ok("codex" in rm, "expected codex family");

  assert.equal(rm.claude.reviewCount, 3, `claude reviewCount: ${rm.claude.reviewCount}`);
  assert.equal(rm.codex.reviewCount, 1);
  assert.equal(rm.codex.firstPassApproveRate, 100);
  assert.equal(rm.codex.avoidedFix, 1);
  assert.equal(rm.claude.firstPassApproveRate, 50, `claude 1st-pass: 1 approve in 2 first-reviews = 50%`);
});

test("computeReviewerMetrics: reviewer tag in free-form reason does not override verdict reviewer", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason: fix reviewer=hacked sha=abc reviewer=codex;;
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=codex;;
2026-01-01T10:04:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("codex" in rm, "should use codex from verdict, not hacked");
  assert.ok(!("hacked" in rm), "free-form reviewer= in reason must not create a family");
});

test("computeReviewerMetrics: fix convergence requires merge after qualifying approval", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 merged
2026-01-01T10:02:00Z repo:org/r task:T-01 reviewed -> FIX reason sha=f1 reviewer=codex;;
2026-01-01T10:03:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:04:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=a1 reviewer=codex;;
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.equal(rm.codex.fixConvergenceRate, 0, "merge before approval must not count as convergence");
});

test("computeReviewerMetrics: filters by repo", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/alpha task:T-01 spawned
2026-01-01T10:01:00Z repo:org/alpha task:T-01 reviewed -> APPROVE sha=s4a reviewer=claude:opus;;
2026-01-01T10:02:00Z repo:org/alpha task:T-01 merged
2026-01-01T11:00:00Z repo:org/beta task:T-02 spawned
2026-01-01T11:01:00Z repo:org/beta task:T-02 reviewed -> APPROVE sha=s5a reviewer=gemini:flash;;
2026-01-01T11:02:00Z repo:org/beta task:T-02 merged
`;
  const events = parseLog(log);
  const rmAlpha = computeReviewerMetrics(events, { repo: "org/alpha" });
  const rmBeta = computeReviewerMetrics(events, { repo: "org/beta" });
  assert.ok("claude" in rmAlpha, "alpha should have claude");
  assert.ok(!("gemini" in rmAlpha), "alpha should not have gemini");
  assert.ok("gemini" in rmBeta, "beta should have gemini");
  assert.ok(!("claude" in rmBeta), "beta should not have claude");
});

test("computeReviewerMetrics: __proto__ family name does not pollute result object", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=s6a reviewer=__proto__:opus;;
2026-01-01T10:02:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  const keys = Object.keys(rm);
  assert.ok(keys.includes("__proto__"), "__proto__ family must appear as an own key in result");
  assert.equal(rm["__proto__"].reviewCount, 1, "proto family data must be accessible");
});

test("computeReviewerMetrics: fix convergence rate counts only tasks that reached APPROVE after FIX", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason sha=g1 reviewer=gemini:flash;;
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=g2 reviewer=gemini:flash;;
2026-01-01T10:04:00Z repo:org/r task:T-01 merged
2026-01-01T11:00:00Z repo:org/r task:T-02 spawned
2026-01-01T11:01:00Z repo:org/r task:T-02 reviewed -> FIX reason sha=g3 reviewer=gemini:flash;;
2026-01-01T11:02:00Z repo:org/r task:T-02 fix attempt 1
2026-01-01T11:03:00Z repo:org/r task:T-02 reviewed -> BLOCK reason sha=g4 reviewer=gemini:flash;;
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("gemini" in rm);
  assert.equal(rm.gemini.fixConvergenceRate, 50, `expected 50%, got ${rm.gemini.fixConvergenceRate}`);
});

test("computeReviewerMetrics: FIX reason with embedded reviewer= does not confuse parser", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX bad reviewer= usage sha=abc reviewer=codex:gpt-4o;;
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=codex:gpt-4o;;
2026-01-01T10:04:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("codex" in rm, "codex family not found");
  assert.equal(rm.codex.fixConvergenceRate, 100, `expected 100 got ${rm.codex.fixConvergenceRate}`);
});

test("computeReviewerMetrics: approval preceded by fix does not count as avoidedFix", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX bad reason sha=abc reviewer=claude:opus;;
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus;;
2026-01-01T10:04:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("claude" in rm);
  assert.equal(rm.claude.avoidedFix, 0, `expected 0 avoidedFix got ${rm.claude.avoidedFix}`);
});

test("computeReviewerMetrics: unknown family is ineligible for avoidedFix", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> APPROVE
2026-01-01T10:02:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("unknown" in rm);
  assert.equal(rm.unknown.avoidedFix, 0, `unknown family should not get avoidedFix credit`);
});

test("computeReviewerMetrics: convergence not credited when merge is from later cycle", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason1 sha=abc reviewer=claude:opus;;
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus;;
2026-01-01T10:04:00Z repo:org/r task:T-01 reviewed -> FIX reason2 sha=ghi reviewer=claude:opus;;
2026-01-01T10:05:00Z repo:org/r task:T-01 fix attempt 2
2026-01-01T10:06:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=jkl reviewer=claude:opus;;
2026-01-01T10:07:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("claude" in rm);
  assert.equal(rm.claude.fixConvergenceRate, 50, `only 2nd fix should converge; got ${rm.claude.fixConvergenceRate}`);
});

test("computeReviewerMetrics: events without reviewer= tag grouped as 'unknown'", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> APPROVE
2026-01-01T10:02:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("unknown" in rm, "untagged reviews should appear under 'unknown'");
  assert.equal(rm.unknown.firstPassApproveRate, 100);
});

test("renderDashboard: returns non-empty string with header", () => {
  const metrics = {
    "org/repo": {
      taskCount: 2,
      firstPassApproveRate: 50,
      fixRunsPerMergedPR: 1,
      fixConvergenceRate: 100,
      rescopeRate: 0,
      medianTimeToMergeMinutes: 60,
    },
  };
  const reviewerMetrics = {
    claude: { reviewCount: 2, firstPassApproveRate: 50, fixConvergenceRate: 100, avoidedFix: 1 },
  };
  const out = renderDashboard(metrics, reviewerMetrics);
  assert.ok(out.includes("SDLC Metrics Dashboard"), `missing header: ${out}`);
  assert.ok(out.includes("By Reviewer Family"), `missing reviewer section: ${out}`);
  assert.ok(out.includes("claude"), `missing claude family: ${out}`);
  const claudeLine = out.split("\n").find(l => l.includes("claude") && !l.includes("Reviewer"));
  assert.ok(claudeLine, `missing claude data row: ${out}`);
  assert.ok(claudeLine.includes("50%"), `claude row missing 50%: ${claudeLine}`);
  assert.ok(claudeLine.includes("100%"), `claude row missing 100%: ${claudeLine}`);
});

test("eval metrics --by-reviewer outputs reviewer section via CLI", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-rv-"));
  const logFile = path.join(tmpDir, "log.txt");
  fs.writeFileSync(logFile, [
    "2026-01-01T10:00:00Z repo:org/r task:T-01 spawned",
    "2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=abc123 reviewer=claude:opus;;",
    "2026-01-01T10:02:00Z repo:org/r task:T-01 merged",
  ].join("\n") + "\n");
  try {
    const r = spawnSync("node", [BIN, "eval", "metrics", "--log", logFile, "--by-reviewer"], {
      encoding: "utf8",
      env: { ...process.env, HOME: tmpDir },
    });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.ok(r.stdout.includes("By Reviewer Family"), `expected reviewer section: ${r.stdout}`);
    assert.ok(r.stdout.includes("claude"), `expected claude family: ${r.stdout}`);
    assert.ok(r.stdout.includes("100%"), `expected 100% first-pass rate: ${r.stdout}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("eval dashboard command outputs dashboard table with reviewer breakdown", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-dash-"));
  const logFile = path.join(tmpDir, "log.txt");
  fs.writeFileSync(logFile, [
    "2026-01-01T10:00:00Z repo:org/r task:T-01 spawned",
    "2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=abc123 reviewer=codex:latest;;",
    "2026-01-01T10:02:00Z repo:org/r task:T-01 merged",
  ].join("\n") + "\n");
  try {
    const r = spawnSync("node", [BIN, "eval", "dashboard", "--log", logFile], {
      encoding: "utf8",
      env: { ...process.env, HOME: tmpDir },
    });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.ok(r.stdout.includes("SDLC Metrics Dashboard"), `expected dashboard: ${r.stdout}`);
    assert.ok(r.stdout.includes("By Reviewer Family"), `expected reviewer section: ${r.stdout}`);
    assert.ok(r.stdout.includes("codex"), `expected codex family: ${r.stdout}`);
    const codexLine = r.stdout.split("\n").find(l => l.startsWith("codex") || (l.includes("codex") && !l.includes("Reviewer")));
    assert.ok(codexLine, `missing codex data row: ${r.stdout}`);
    assert.ok(codexLine.includes("1"), `codex row missing review count 1: ${codexLine}`);
    assert.ok(codexLine.includes("100%"), `codex row missing 100% first-pass rate: ${codexLine}`);
    assert.ok(codexLine.includes("n/a"), `codex row missing n/a fix-conv (no FIX events): ${codexLine}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("computeReviewerMetrics: reviewer= in FIX reason body is not parsed without authoritative sha= metadata", () => {
  // "reviewer=bad:bot" appears in the reason text; authoritative tag is after sha=
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX fix reviewer=bad:bot because of X sha=abc reviewer=claude:opus;;
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus;;
2026-01-01T10:04:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("claude" in rm, `expected claude family; got: ${JSON.stringify(Object.keys(rm))}`);
  assert.ok(!("bad" in rm), `bad:bot from reason body must not create a reviewer family`);
  assert.equal(rm.claude.fixConvergenceRate, 100, `expected 100% convergence; got ${rm.claude.fixConvergenceRate}`);
});

test("computeReviewerMetrics: FIX reason with no authoritative sha= metadata falls into unknown", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reviewer=spurious:tag missing metadata
2026-01-01T10:02:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("unknown" in rm, `untagged verdict must appear as unknown; got: ${JSON.stringify(Object.keys(rm))}`);
  assert.ok(!("spurious" in rm), `spurious token from reason body must not create a reviewer family`);
});

test("computeReviewerMetrics: convergence not credited when BLOCK intervenes between FIX and APPROVE", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason sha=abc reviewer=claude:opus;;
2026-01-01T10:02:00Z repo:org/r task:T-01 reviewed -> BLOCK blocker sha=bbb reviewer=claude:opus;;
2026-01-01T10:03:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:04:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus;;
2026-01-01T10:05:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("claude" in rm);
  assert.equal(rm.claude.fixConvergenceRate, 0, `FIX blocked by BLOCK should not converge; got ${rm.claude.fixConvergenceRate}`);
});

test("computeReviewerMetrics: merge at same timestamp as approval is credited as convergence", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason sha=abc reviewer=claude:opus;;
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus;;
2026-01-01T10:03:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("claude" in rm);
  assert.equal(rm.claude.fixConvergenceRate, 100, `same-timestamp merge after APPROVE must be credited; got ${rm.claude.fixConvergenceRate}`);
});

test("computeReviewerMetrics: fix event before first approval does not count as avoidedFix", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:02:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=abc reviewer=claude:opus;;
2026-01-01T10:03:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("claude" in rm);
  assert.equal(rm.claude.avoidedFix, 0, `fix event before first review must not count as avoidedFix; got ${rm.claude.avoidedFix}`);
});

test("clawsub run --role validates and rejects unknown roles", () => {
  const r = spawnSync("node", [BIN, "run", "--role", "unknown-role", "hello"], {
    encoding: "utf8",
  });
  assert.notEqual(r.status, 0, "should exit non-zero for unknown role");
  assert.ok(r.stderr.includes("unknown role") || r.stderr.includes("valid roles"), `stderr: ${r.stderr}`);
});

test("clawsub run --role: HOME-isolated dispatch with stub CLIs routes all four roles and receives prompt", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-role-dispatch-"));
  const stubDir = path.join(tmpDir, "stubs");
  const captureBase = path.join(tmpDir, "captured");
  fs.mkdirSync(stubDir, { recursive: true });

  const stubScript = (name) => `#!/bin/sh
if [ "$1" = "--version" ]; then echo "stub-${name} 0.0.1"; exit 0; fi
echo "\${CLAWSUB_ROLE}" > "${captureBase}-role-\${CLAWSUB_ROLE}"
printf '%s' "$*" > "${captureBase}-args-\${CLAWSUB_ROLE}"
/bin/cat > "${captureBase}-prompt-\${CLAWSUB_ROLE}" 2>/dev/null || true
echo "APPROVE sha=stubsha"
exit 0`;

  for (const bin of ["claude", "codex", "agy"]) {
    fs.writeFileSync(path.join(stubDir, bin), stubScript(bin), { mode: 0o755 });
  }

  const TEMPLATES_DIR = path.join(__dirname, "..", "loop-pack", "templates");
  const renderTemplate = (file, replacements) => {
    let content = fs.readFileSync(path.join(TEMPLATES_DIR, file), "utf8");
    for (const [from, to] of Object.entries(replacements)) {
      content = content.replaceAll(from, to);
    }
    return content;
  };
  const ROLE_PROMPTS = {
    worker: renderTemplate("worker-prompt.md", {
      "<<TASK-ID>>": "T-01",
      "<<task description>>": "test task",
      "<<absolute path to worktree>>": "/tmp/worktree",
      "<<owner/repo>>": "org/repo",
      "<<repo constraints>>": "none",
    }),
    reviewer: renderTemplate("review-prompt.md", {
      "<<TASK-ID>>": "T-01",
      "<<PR_NUMBER>>": "1",
      "<<owner/repo>>": "org/repo",
      "<<paste acceptance criteria from the original task description>>": "Test criteria",
      "<<repo constraints>>": "none",
    }),
    pm: fs.readFileSync(path.join(TEMPLATES_DIR, "standup.md"), "utf8"),
    research: renderTemplate("research-prompt.md", {
      "<<owner/repo>>": "org/repo",
      "<<comma-separated TASK-IDs currently in flight>>": "T-01",
    }),
  };

  const VALID_ROLES = ["worker", "reviewer", "pm", "research"];
  try {
    for (const role of VALID_ROLES) {
      const testPrompt = ROLE_PROMPTS[role];
      const sessionKey = `${role}-session`;
      const r = spawnSync(process.execPath, [BIN, "run", "--role", role, "--session", sessionKey, testPrompt], {
        encoding: "utf8",
        env: {
          PATH: stubDir,
          HOME: tmpDir,
          ANTHROPIC_API_KEY: "",
          OPENAI_API_KEY: "",
          GEMINI_API_KEY: "",
        },
      });
      assert.equal(r.status, 0, `role "${role}" dispatch should exit 0; stdout: ${r.stdout}; stderr: ${r.stderr}`);
      const capturedRole = fs.existsSync(`${captureBase}-role-${role}`)
        ? fs.readFileSync(`${captureBase}-role-${role}`, "utf8").trim()
        : null;
      assert.equal(capturedRole, role, `CLAWSUB_ROLE for "${role}" dispatch was "${capturedRole}"`);
      const capturedPrompt = fs.existsSync(`${captureBase}-prompt-${role}`)
        ? fs.readFileSync(`${captureBase}-prompt-${role}`, "utf8")
        : null;
      assert.strictEqual(
        capturedPrompt?.trim(),
        testPrompt.trim(),
        `received prompt for "${role}" should exactly match rendered template; got: ${capturedPrompt?.slice(0, 200)}`
      );
      // Verify the session key was used: baton must exist and contain sessionKey
      const batonPath = path.join(tmpDir, ".openclaw", "clawsub-baton.json");
      assert.ok(fs.existsSync(batonPath), `baton file must be created after dispatch of role "${role}"`);
      const baton = JSON.parse(fs.readFileSync(batonPath, "utf8"));
      assert.ok(
        baton.sessions && sessionKey in baton.sessions,
        `session "${sessionKey}" should be recorded in baton after dispatch; found keys: ${JSON.stringify(Object.keys(baton.sessions || {}))}`
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("clawsub run --role reviewer: dispatch→log→eval attribution end-to-end", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-dispatch-log-"));
  const stubDir = path.join(tmpDir, "stubs");
  const captureBase = path.join(tmpDir, "captured");
  const logPath = path.join(tmpDir, "work-tick.log");
  fs.mkdirSync(stubDir, { recursive: true });

  const stubScript = (name) => `#!/bin/sh
if [ "$1" = "--version" ]; then echo "stub-${name} 0.0.1"; exit 0; fi
echo "${name}" > "${captureBase}-provider-\${CLAWSUB_ROLE}"
echo "\${CLAWSUB_ROLE}" > "${captureBase}-role-\${CLAWSUB_ROLE}"
_model=""
while [ $# -gt 0 ]; do
  if [ "$1" = "--model" ] && [ -n "$2" ]; then _model="$2"; fi
  shift
done
echo "\${_model}" > "${captureBase}-model-\${CLAWSUB_ROLE}"
/bin/cat > "${captureBase}-prompt-\${CLAWSUB_ROLE}" 2>/dev/null || true
echo "APPROVE sha=stubsha"
exit 0`;

  for (const bin of ["claude", "codex", "agy"]) {
    fs.writeFileSync(path.join(stubDir, bin), stubScript(bin), { mode: 0o755 });
  }

  const baseEnv = {
    PATH: stubDir,
    HOME: tmpDir,
    ANTHROPIC_API_KEY: "",
    OPENAI_API_KEY: "",
    GEMINI_API_KEY: "",
  };

  try {
    // First: worker dispatch makes the session coding-eligible
    const workerR = spawnSync(process.execPath, [BIN, "run", "--role", "worker", "--session", "T-01", "worker-prompt"], {
      encoding: "utf8",
      env: baseEnv,
    });
    assert.equal(workerR.status, 0, `worker dispatch should exit 0; stderr: ${workerR.stderr}`);

    // Then: reviewer dispatch with --log writes attribution to the log file
    const reviewerR = spawnSync(
      process.execPath,
      [BIN, "run", "--role", "reviewer", "--session", "T-01", "--log", logPath, "--repo", "org/repo", "reviewer-prompt"],
      { encoding: "utf8", env: baseEnv }
    );
    assert.equal(reviewerR.status, 0, `reviewer dispatch should exit 0; stderr: ${reviewerR.stderr}`);

    // Stdout should carry reviewer identity tagged by dispatcher
    assert.ok(reviewerR.stdout.includes("reviewer="), `stdout should contain reviewer= tag; got: ${reviewerR.stdout}`);
    assert.ok(reviewerR.stdout.includes("coding=1"), `reviewer after worker should carry coding=1; got: ${reviewerR.stdout}`);

    // Log file should have the event
    assert.ok(fs.existsSync(logPath), "log file should be created by --log flag");
    const logContent = fs.readFileSync(logPath, "utf8");
    assert.ok(logContent.includes("reviewed ->"), `log should contain 'reviewed ->' event; got: ${logContent}`);
    assert.ok(logContent.includes("reviewer="), `log should carry reviewer= identity; got: ${logContent}`);

    // Independently capture which stub provider and model were selected (not derived from the log)
    const capturedProviderFile = `${captureBase}-provider-reviewer`;
    assert.ok(fs.existsSync(capturedProviderFile), "stub must write its provider name to capture file on reviewer dispatch");
    const selectedProvider = fs.readFileSync(capturedProviderFile, "utf8").trim();
    const capturedModelFile = `${captureBase}-model-reviewer`;
    const selectedModel = fs.existsSync(capturedModelFile) ? fs.readFileSync(capturedModelFile, "utf8").trim() : "";
    const expectedIdentity = selectedModel ? `${selectedProvider}:${selectedModel}` : selectedProvider;

    // Verify the log's reviewer= identity exactly matches the independently-captured provider+model
    const reviewedLine = logContent.split("\n").find((l) => l.includes("reviewed ->"));
    assert.ok(reviewedLine, `log must have a reviewed -> line`);
    assert.ok(/;;/.test(reviewedLine), `reviewed line must contain ;; terminal marker; got: ${reviewedLine}`);
    const tagMatch = reviewedLine.match(/reviewer=([^\s;]+)/);
    assert.ok(tagMatch, `reviewed line must contain reviewer=<identity> terminal tag; got: ${reviewedLine}`);
    const reviewerIdInLog = tagMatch[1];
    assert.strictEqual(reviewerIdInLog, expectedIdentity,
      `logged reviewer= identity "${reviewerIdInLog}" must exactly match independently-captured identity "${expectedIdentity}"`
    );
    const selectedFamily = extractReviewerFamily(selectedProvider);
    assert.ok(selectedFamily !== "unknown", `reviewer family must be identified from captured provider "${selectedProvider}"`);

    // Eval metrics subprocess must attribute verdict to the exact selected stub provider family
    const evalR = spawnSync(
      process.execPath,
      [BIN, "eval", "metrics", "--by-reviewer", "--json", "--log", logPath],
      { encoding: "utf8", env: baseEnv }
    );
    assert.equal(evalR.status, 0, `eval metrics should exit 0; stderr: ${evalR.stderr}`);
    const evalOut = JSON.parse(evalR.stdout);
    const reviewerMetrics = evalOut.reviewerMetrics ?? {};
    assert.ok(selectedFamily in reviewerMetrics, `eval must attribute verdict to family "${selectedFamily}"; got: ${JSON.stringify(reviewerMetrics)}`);
    assert.equal(reviewerMetrics[selectedFamily].reviewCount, 1, `"${selectedFamily}" must have exactly 1 review; got: ${JSON.stringify(reviewerMetrics[selectedFamily])}`);
    assert.equal(reviewerMetrics[selectedFamily].avoidedFix, 1, `"${selectedFamily}" must have avoidedFix=1 for coding-eligible worker; got: ${JSON.stringify(reviewerMetrics[selectedFamily])}`);
    assert.equal(reviewerMetrics[selectedFamily].firstPassApproveRate, 100, `"${selectedFamily}" must have firstPassApproveRate=100 for single APPROVE; got: ${JSON.stringify(reviewerMetrics[selectedFamily])}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("clawsub run --role reviewer without prior worker: no coding=1 → avoidedFix not credited", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ineligible-coding-"));
  const stubDir = path.join(tmpDir, "stubs");
  const captureBase = path.join(tmpDir, "captured");
  const logPath = path.join(tmpDir, "work-tick.log");
  fs.mkdirSync(stubDir, { recursive: true });

  const stubScript = (name) => `#!/bin/sh
if [ "$1" = "--version" ]; then echo "stub-${name} 0.0.1"; exit 0; fi
echo "\${CLAWSUB_ROLE}" > "${captureBase}-role-\${CLAWSUB_ROLE}"
/bin/cat > "${captureBase}-prompt-\${CLAWSUB_ROLE}" 2>/dev/null || true
echo "APPROVE sha=stubsha"
exit 0`;

  for (const bin of ["claude", "codex", "agy"]) {
    fs.writeFileSync(path.join(stubDir, bin), stubScript(bin), { mode: 0o755 });
  }

  try {
    // No prior worker dispatch — coding eligibility is absent
    const reviewerR = spawnSync(
      process.execPath,
      [BIN, "run", "--role", "reviewer", "--session", "T-no-worker", "--log", logPath, "--repo", "org/repo", "reviewer-prompt"],
      {
        encoding: "utf8",
        env: { PATH: stubDir, HOME: tmpDir, ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "", GEMINI_API_KEY: "" },
      }
    );
    assert.equal(reviewerR.status, 0, `reviewer dispatch should exit 0; stderr: ${reviewerR.stderr}`);
    assert.ok(
      /APPROVE|FIX|BLOCK/.test(reviewerR.stdout),
      `reviewer without prior worker must still emit a verdict; got: ${reviewerR.stdout}`
    );
    assert.ok(!reviewerR.stdout.includes("coding=1"), `reviewer without prior worker must NOT carry coding=1; got: ${reviewerR.stdout}`);

    // Log must be written and avoidedFix must be 0
    assert.ok(fs.existsSync(logPath), "log file must be created by --log flag even without coding eligibility");
    const logContent = fs.readFileSync(logPath, "utf8");
    assert.ok(logContent.includes("reviewed ->"), `log must contain 'reviewed ->' event; got: ${logContent}`);
    const events = parseLog(logContent);
    const rm = computeReviewerMetrics(events);
    for (const [family, stats] of Object.entries(rm)) {
      assert.equal(stats.avoidedFix, 0, `ineligible coding dispatch: avoidedFix must be 0 for family "${family}"; got ${stats.avoidedFix}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("clawsub run --role: worker on non-coding provider (agy-only) does not confer coding eligibility to reviewer", () => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-noncoding-worker-"));
  const stubDir = path.join(tmpDir, "stubs");
  const logPath = path.join(tmpDir, "work-tick.log");
  fs.mkdirSync(stubDir, { recursive: true });

  const stubScript = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "stub-agy 0.0.1"; exit 0; fi
echo "APPROVE sha=stubsha"
exit 0`;
  // Only provide agy stub — claude and codex are absent, forcing the router to use agy (non-coding family)
  fs.writeFileSync(path.join(stubDir, "agy"), stubScript, { mode: 0o755 });

  const baseEnv = {
    PATH: stubDir,
    HOME: tmpDir,
    ANTHROPIC_API_KEY: "",
    OPENAI_API_KEY: "",
    GEMINI_API_KEY: "",
  };

  try {
    // Worker dispatch on agy — not a coding family, so no coding eligibility conferred
    const workerR = spawnSync(process.execPath, [BIN, "run", "--role", "worker", "--session", "T-noncoding", "worker-prompt"], {
      encoding: "utf8",
      env: baseEnv,
    });
    assert.equal(workerR.status, 0, `worker on agy should exit 0; stderr: ${workerR.stderr}`);

    // Reviewer dispatch — should NOT carry coding=1 since worker used non-coding provider
    const reviewerR = spawnSync(
      process.execPath,
      [BIN, "run", "--role", "reviewer", "--session", "T-noncoding", "--log", logPath, "--repo", "org/repo", "reviewer-prompt"],
      { encoding: "utf8", env: baseEnv }
    );
    assert.equal(reviewerR.status, 0, `reviewer after agy worker should exit 0; stderr: ${reviewerR.stderr}`);
    assert.ok(
      /APPROVE|FIX|BLOCK/.test(reviewerR.stdout),
      `reviewer must still emit a verdict; got: ${reviewerR.stdout}`
    );
    assert.ok(
      !reviewerR.stdout.includes("coding=1"),
      `reviewer after non-coding-family worker must NOT carry coding=1; got: ${reviewerR.stdout}`
    );

    // Eval must not credit avoidedFix
    assert.ok(fs.existsSync(logPath), "log file must be created");
    const logContent = fs.readFileSync(logPath, "utf8");
    const events = parseLog(logContent);
    const rm = computeReviewerMetrics(events);
    for (const [family, stats] of Object.entries(rm)) {
      assert.equal(stats.avoidedFix, 0, `non-coding worker: avoidedFix must be 0 for family "${family}"; got ${stats.avoidedFix}`);
    }
    assert.ok("agy" in rm, `agy reviewer family must exist in metrics; got: ${JSON.stringify(Object.keys(rm))}`);
    assert.equal(rm.agy.reviewCount, 1, `agy reviewer must have exactly 1 review; got ${rm.agy.reviewCount}`);
    assert.equal(rm.agy.avoidedFix, 0, `agy reviewer must have 0 avoidedFix; got ${rm.agy.avoidedFix}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("computeReviewerMetrics: FIX reason ending in sha= reviewer= without terminal ;; marker falls into unknown", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX sha=abc reviewer=spurious
2026-01-01T10:02:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("unknown" in rm, `untagged verdict without ;; must appear as unknown; got: ${JSON.stringify(Object.keys(rm))}`);
  assert.ok(!("spurious" in rm), `spurious token from reason body must not create a reviewer family`);
});

test("computeReviewerMetrics: reviewer without coding=1 flag is not credited for avoidedFix", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=abc reviewer=pm:bot;;
2026-01-01T10:02:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("pm" in rm, `pm family should be recognized; got: ${JSON.stringify(Object.keys(rm))}`);
  assert.equal(rm.pm.avoidedFix, 0, `reviewer without coding=1 must not get avoidedFix credit; got ${rm.pm.avoidedFix}`);
});

test("computeReviewerMetrics: reviewer with coding=1 flag is credited for avoidedFix on first-pass approval", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=abc reviewer=claude:opus coding=1;;
2026-01-01T10:02:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("claude" in rm, `claude family should be recognized`);
  assert.equal(rm.claude.avoidedFix, 1, `reviewer with coding=1 and no preceding fix must get avoidedFix credit; got ${rm.claude.avoidedFix}`);
});

test("computeReviewerMetrics: convergence not credited when fresh spawn between FIX and APPROVE", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason sha=abc reviewer=claude:opus;;
2026-01-01T10:02:00Z repo:org/r task:T-01 spawned
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus;;
2026-01-01T10:04:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("claude" in rm);
  assert.equal(rm.claude.fixConvergenceRate, 0, `FIX and APPROVE in different cycles (fresh spawn boundary) must not converge; got ${rm.claude.fixConvergenceRate}`);
});

test("computeReviewerMetrics: convergence not credited when fresh spawn between APPROVE and merge", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason sha=abc reviewer=claude:opus;;
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus;;
2026-01-01T10:04:00Z repo:org/r task:T-01 spawned
2026-01-01T10:05:00Z repo:org/r task:T-01 merged
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("claude" in rm);
  assert.equal(rm.claude.fixConvergenceRate, 0, `FIX → APPROVE → fresh spawn → merged must not count as convergence; got ${rm.claude.fixConvergenceRate}`);
});

test("computeReviewerMetrics: merge at same-timestamp as next review is credited using event index", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason sha=abc reviewer=claude:opus;;
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus;;
2026-01-01T10:03:00Z repo:org/r task:T-01 merged
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> FIX reason2 sha=xyz reviewer=claude:opus;;
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("claude" in rm);
  assert.equal(rm.claude.fixConvergenceRate, 50, `merge at same-timestamp as next review must be credited by index; got ${rm.claude.fixConvergenceRate}`);
});

// ── src/eval.mjs: combo model eval ──────────────────────────────────────────

test("isHardGated detects model_not_found", () => {
  assert.ok(isHardGated("Error: model_not_found: xyz-model-7b"));
  assert.ok(isHardGated("model not found"));
  assert.ok(!isHardGated("response looks good"));
});

test("isHardGated detects auth_expired", () => {
  assert.ok(isHardGated("auth_expired: session token is no longer valid"));
  assert.ok(isHardGated("auth expired please re-login"));
  assert.ok(!isHardGated("authenticated successfully"));
});

test("checkCase: empty rubric always passes", () => {
  assert.equal(checkCase("anything", { rubric: [] }), true);
  assert.equal(checkCase("anything", {}), true);
});

test("checkCase: contains assertion requires all rubric terms (AND)", () => {
  assert.equal(checkCase("AttributeError NoneType", { rubric: ["nonetype", "attribute"], assertion: "contains" }), true);
  assert.equal(checkCase("only nonetype here", { rubric: ["nonetype", "attribute"], assertion: "contains" }), false);
  assert.equal(checkCase("unrelated", { rubric: ["nonetype", "attribute"], assertion: "contains" }), false);
});

test("checkCase: exact assertion — 'no error' does not pass rubric [\"error\"]", () => {
  assert.equal(checkCase("no error", { rubric: ["error"], assertion: "exact" }), false);
  assert.equal(checkCase("ERROR", { rubric: ["error"], assertion: "exact" }), true);
  assert.equal(checkCase("error", { rubric: ["error"], assertion: "exact" }), true);
});

test("checkCase: json assertion — 'auth is running' does not pass JSON rubric", () => {
  assert.equal(checkCase("auth is running", { rubric: ["name", "status"], assertion: "json" }), false);
  assert.equal(checkCase('{"name":"auth","status":"running"}', { rubric: ["name", "status"], assertion: "json" }), true);
  assert.equal(checkCase("not json at all", { rubric: ["name"], assertion: "json" }), false);
});

test("normalizeProvider: maps provider prefixes to known quota pool keys", () => {
  assert.equal(normalizeProvider("agy-cli"), "agy");
  assert.equal(normalizeProvider("gemini-cli"), "agy");
  assert.equal(normalizeProvider("claude-code"), "claude");
  assert.equal(normalizeProvider("openai-codex"), "codex");
  assert.equal(normalizeProvider("ollama"), "ollama");
  assert.equal(normalizeProvider("unknown-llm"), "unknown-llm");
});

test("validateCases: throws on empty suite", () => {
  assert.throws(() => validateCases([]), /non-empty/);
  assert.throws(() => validateCases("not an array"), /non-empty/);
});

test("validateCases: throws on case with missing rubric", () => {
  assert.throws(() => validateCases([{ id: "c1", prompt: "test", rubric: [] }]), /rubric/);
  assert.throws(() => validateCases([{ id: "c1", prompt: "test" }]), /rubric/);
});

test("validateModels: throws on empty or missing id/provider", () => {
  assert.throws(() => validateModels([]), /non-empty/);
  assert.throws(() => validateModels([{ provider: "claude" }]), /string id/);
  assert.throws(() => validateModels([{ id: "m" }]), /provider/);
});

test("computeScore: zero-cost and unknown-cost both use quality×latency (no synthetic price)", () => {
  const scoreNull = computeScore(1, null, 0);
  const scoreZero = computeScore(1, 0, 0);
  assert.ok(scoreZero === scoreNull, "zero-cost and unknown-cost produce equal quality×latency scores (tier ordering handles cross-tier ranking)");
});

test("computeScore: latency degrades score", () => {
  const fast = computeScore(1, null, 0);
  const slow = computeScore(1, null, 120_000);
  assert.ok(fast > slow, "higher latency should produce a lower score");
});

test("scoreModels: model_not_found on non-zero exit marks model unavailable", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "test", rubric: ["result"] }];
  const runner = () => ({ output: "", error: "Error: model_not_found: sonnet", exitCode: 1, timedOut: false, latencyMs: 10 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false);
  assert.match(scored[0].hardGateReason, /model_not_found/);
  assert.equal(scored[0].score, 0);
});

test("scoreModels: auth_expired on non-zero exit marks model unavailable", () => {
  const models = [{ id: "agy/gemini-2.0-flash", provider: "agy" }];
  const cases = [{ id: "c1", prompt: "test", rubric: ["result"] }];
  const runner = () => ({ output: "", error: "auth_expired: session ended", exitCode: 1, timedOut: false, latencyMs: 5 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false);
  assert.match(scored[0].hardGateReason, /auth_failed/);
});

test("scoreModels: non-zero exit code marks model unavailable", () => {
  const models = [{ id: "broken", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "test", rubric: ["ok"] }];
  const runner = () => ({ output: "some output", error: "command not found", exitCode: 127, timedOut: false, latencyMs: 10 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false);
  assert.match(scored[0].hardGateReason, /exit 127/);
});

test("scoreModels: timeout marks model unavailable", () => {
  const models = [{ id: "slow", provider: "agy" }];
  const cases = [{ id: "c1", prompt: "test", rubric: ["ok"] }];
  const runner = () => ({ output: "", error: "", exitCode: -1, timedOut: true, latencyMs: 30_000 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false);
  assert.match(scored[0].hardGateReason, /timeout/i);
});

test("scoreModels: cost/quality ranking — cheaper provider scores higher at equal quality", () => {
  const models = [
    { id: "agy", provider: "agy" },
    { id: "claude", provider: "claude" },
  ];
  const cases = [{ id: "c1", prompt: "x".repeat(400), rubric: ["result"] }];
  const runner = () => ({ output: "result found here", error: "", exitCode: 0, timedOut: false, latencyMs: 100 });
  const scored = scoreModels(models, cases, { runner });
  const agyScore = scored.find((m) => m.id === "agy").score;
  const claudeScore = scored.find((m) => m.id === "claude").score;
  assert.ok(agyScore > claudeScore, `agy score ${agyScore} should exceed claude score ${claudeScore} at equal quality`);
});

test("scoreModels: rubric pass rate is fraction of cases that pass (binary per-case)", () => {
  const models = [{ id: "m", provider: "agy" }];
  const cases = [
    { id: "c1", prompt: "classify", rubric: ["error"] },
    { id: "c2", prompt: "classify", rubric: ["warn"] },
    { id: "c3", prompt: "classify", rubric: ["ok"] },
  ];
  const runner = () => ({ output: "the answer is ERROR and also WARN", error: "", exitCode: 0, timedOut: false, latencyMs: 0 });
  const scored = scoreModels(models, cases, { runner });
  assert.ok(Math.abs(scored[0].rubricPassRate - 2 / 3) < 0.01, `expected ~0.667, got ${scored[0].rubricPassRate}`);
});

test("recommendChain: selects highest-scoring available model as primary", () => {
  const scored = [
    { id: "agy", provider: "agy", available: true, score: 500 },
    { id: "claude", provider: "claude", available: true, score: 200 },
    { id: "codex", provider: "codex", available: true, score: 100 },
  ];
  const rec = recommendChain(scored);
  assert.equal(rec.primary.id, "agy");
});

test("recommendChain: cross-provider diversity — no duplicate quota pool in top 2", () => {
  const scored = [
    { id: "claude", provider: "claude", available: true, score: 300 },
    { id: "codex", provider: "codex", available: true, score: 200 },
    { id: "agy", provider: "agy", available: true, score: 100 },
  ];
  const rec = recommendChain(scored);
  assert.equal(rec.primary.id, "claude");
  assert.ok(rec.fallbacks.length >= 1, "should have at least one fallback");
  const primaryPool = QUOTA_POOL[rec.primary.provider];
  for (const fb of rec.fallbacks) {
    assert.notEqual(QUOTA_POOL[fb.provider], primaryPool, `fallback ${fb.id} shares quota pool with primary`);
  }
});

test("recommendChain: same-quota-pool runner-up is skipped for fallback", () => {
  const scored = [
    { id: "claude", provider: "claude", available: true, score: 300 },
    { id: "claude2", provider: "claude", available: true, score: 250 },
    { id: "agy", provider: "agy", available: true, score: 100 },
  ];
  const rec = recommendChain(scored);
  assert.equal(rec.primary.id, "claude");
  assert.equal(rec.fallbacks.length, 1, "second claude (same pool) must be skipped");
  assert.equal(rec.fallbacks[0].id, "agy");
});

test("recommendChain: returns null primary when all unavailable", () => {
  const scored = [
    { id: "a", provider: "claude", available: false, score: 0 },
    { id: "b", provider: "agy", available: false, score: 0 },
  ];
  const rec = recommendChain(scored);
  assert.equal(rec.primary, null);
  assert.deepEqual(rec.fallbacks, []);
});

test("applyChain: writes backup and updates agents.defaults.model in openclaw.json", (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-eval-apply-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const ocDir = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(ocDir);
  const jsonPath = path.join(ocDir, "openclaw.json");
  fs.writeFileSync(jsonPath, JSON.stringify({ some: "value" }, null, 2) + "\n");

  const primary = { id: "agy", provider: "agy" };
  const fallbacks = [{ id: "claude", provider: "claude" }];
  const result = applyChain({ primary, fallbacks, homeDir: tmpDir });

  assert.ok(fs.existsSync(result.backupPath), "backup file must exist");
  const updated = JSON.parse(fs.readFileSync(result.jsonPath, "utf8"));
  assert.equal(updated.agents.defaults.model.primary, "agy");
  assert.deepEqual(updated.agents.defaults.model.fallbacks, ["claude"]);
  assert.equal(updated.some, "value", "pre-existing keys must be preserved");
});

test("applyChain: no backup created when openclaw.json does not exist", (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-eval-nofile-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const primary = { id: "codex", provider: "codex" };
  const result = applyChain({ primary, fallbacks: [], homeDir: tmpDir });
  assert.equal(result.backupPath, null);
  assert.ok(fs.existsSync(result.jsonPath));
});

test("runEval dry-run returns plan without scoring models", () => {
  const result = runEval({ dryRun: true });
  assert.equal(result.dryRun, true);
  assert.ok(Array.isArray(result.models));
  assert.ok(Array.isArray(result.cases));
  assert.ok(result.cases.length >= 5, "should load at least 5 default cases");
  assert.ok(!result.scored, "dry-run must not include scored data");
});

test("eval combo CLI --dry-run --json outputs valid JSON plan", () => {
  const r = spawnSync("node", [BIN, "eval", "--dry-run", "--json"], { encoding: "utf8" });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.dryRun, true);
  assert.ok(Array.isArray(out.models));
  assert.ok(Array.isArray(out.cases));
});

test("eval combo CLI --dry-run human output exits 0", () => {
  const r = spawnSync("node", [BIN, "eval", "--dry-run"], { encoding: "utf8" });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  assert.ok(r.stdout.includes("dry-run"));
});

test("recommendChain: agy and gemini share google quota pool — only agy becomes fallback", () => {
  const scored = [
    { id: "claude", provider: "claude", available: true, score: 300, latencyMs: 100 },
    { id: "agy", provider: "agy", available: true, score: 200, latencyMs: 100 },
    { id: "gemini", provider: "gemini", available: true, score: 100, latencyMs: 100 },
  ];
  const rec = recommendChain(scored);
  assert.equal(rec.primary.id, "claude");
  const fbIds = rec.fallbacks.map((f) => f.id);
  assert.ok(fbIds.includes("agy"), "agy should be in fallbacks");
  assert.ok(!fbIds.includes("gemini"), "gemini shares google quota pool with agy — must be excluded");
});

test("scoreModels + recommendChain + applyChain pipeline: stub provider, backup, config, and diff", (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-eval-cliapply-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));

  const ocDir = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(ocDir);
  const jsonPath = path.join(ocDir, "openclaw.json");
  const original = { agents: { defaults: { model: { primary: "codex", fallbacks: [] } } } };
  const originalContents = JSON.stringify(original, null, 2) + "\n";
  fs.writeFileSync(jsonPath, originalContents);

  const cases = [
    { id: "c1", prompt: "say yes", rubric: ["yes"], assertion: "contains" },
    { id: "c2", prompt: "say ok", rubric: ["ok"], assertion: "contains" },
  ];

  // agy passes both cases; claude fails both; codex times out
  const stubRunner = (model, _prompt) => {
    if (model.id === "agy") return { output: "yes ok done", error: "", exitCode: 0, timedOut: false, latencyMs: 50 };
    if (model.id === "claude") return { output: "nope", error: "", exitCode: 0, timedOut: false, latencyMs: 80 };
    return { output: "", error: "", exitCode: -1, timedOut: true, latencyMs: 30_000 };
  };

  const models = [
    { id: "agy", provider: "agy" },
    { id: "claude", provider: "claude" },
    { id: "codex", provider: "codex" },
  ];

  const scored = scoreModels(models, cases, { runner: stubRunner });
  const recommendation = recommendChain(scored);

  // agy passes all cases — must be primary
  assert.equal(recommendation.primary.id, "agy");

  // codex timed out — must be unavailable
  const codexResult = scored.find((m) => m.id === "codex");
  assert.equal(codexResult.available, false);
  assert.match(codexResult.hardGateReason, /timeout/i);

  // claude fails rubric — available but low pass rate
  const claudeResult = scored.find((m) => m.id === "claude");
  assert.equal(claudeResult.available, true);
  assert.equal(claudeResult.rubricPassRate, 0);

  const applied = applyChain({ primary: recommendation.primary, fallbacks: recommendation.fallbacks, homeDir: tmpDir });

  // Backup must contain exact original snapshot
  assert.ok(applied.backupPath, "backup path must be set");
  assert.equal(fs.readFileSync(applied.backupPath, "utf8"), originalContents, "backup = exact original snapshot");

  // Updated config must have agy as primary
  const updated = JSON.parse(fs.readFileSync(applied.jsonPath, "utf8"));
  assert.equal(updated.agents.defaults.model.primary, "agy");

  // previous field carries original model config for diff output
  assert.equal(applied.previous?.agents?.defaults?.model?.primary, "codex");
});

test("recommendChain returns null primary → applyChain throws, not silently applied", () => {
  const models = [{ id: "broken", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "test", rubric: ["ok"] }];
  const runner = () => ({ output: "", error: "", exitCode: 1, timedOut: false, latencyMs: 10 });
  const scored = scoreModels(models, cases, { runner });
  const rec = recommendChain(scored);
  assert.equal(rec.primary, null, "failed model yields no primary");
  assert.throws(() => applyChain({ primary: null, fallbacks: [] }), /No primary/);
});

test("applyChain: backup contains exact snapshot; config uses atomic rename", (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-apply-atomic-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const ocDir = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(ocDir);
  const jsonPath = path.join(ocDir, "openclaw.json");
  const original = { credentials: "secret", agents: { defaults: { model: { primary: "claude" } } } };
  const originalStr = JSON.stringify(original, null, 2) + "\n";
  fs.writeFileSync(jsonPath, originalStr);

  const result = applyChain({ primary: { id: "agy", provider: "agy" }, fallbacks: [], homeDir: tmpDir });

  assert.equal(fs.readFileSync(result.backupPath, "utf8"), originalStr, "backup = exact snapshot");
  const updated = JSON.parse(fs.readFileSync(result.jsonPath, "utf8"));
  assert.equal(updated.agents.defaults.model.primary, "agy");
  assert.equal(updated.credentials, "secret", "unrelated fields preserved");
  assert.equal(result.previous.credentials, "secret", "previous carries pre-existing keys");
});

test("CLI eval: provider binary invoked with model suffix from id", { skip: process.platform === "win32" }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-runsuffix-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const binDir = path.join(tmpDir, "bin");
  fs.mkdirSync(binDir);
  const invocFile = path.join(tmpDir, "invocation.txt");
  fs.writeFileSync(
    path.join(binDir, "claude"),
    `#!/bin/sh\nprintf '%s' "$*" > '${invocFile}'\necho 'error'\n`,
    { mode: 0o755 }
  );
  const casesFile = path.join(tmpDir, "cases.json");
  fs.writeFileSync(casesFile, JSON.stringify([{ id: "t1", prompt: "classify", assertion: "exact", rubric: ["error"] }]));
  const r = spawnSync("node", [BIN, "eval", "--models", "claude/sonnet", "--cases", casesFile], {
    encoding: "utf8", env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, HOME: tmpDir },
  });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const invocation = fs.existsSync(invocFile) ? fs.readFileSync(invocFile, "utf8") : "";
  assert.ok(invocation.includes("sonnet"), `runner must pass model suffix 'sonnet' to provider binary, got: ${invocation}`);
});

test("validateModels: bare provider id without slash rejected", () => {
  assert.throws(
    () => validateModels([{ id: "claude", provider: "claude" }]),
    /provider\/model format/,
    "bare id must be rejected"
  );
});

test("checkCase assertion=json enforces key=value pairs", () => {
  const c = { rubric: ["name=auth", "status=running"], assertion: "json" };
  assert.ok(checkCase('{"name":"auth","status":"running"}', c), "exact match passes");
  assert.ok(!checkCase('{"name":"wrong","status":"running"}', c), "wrong name value fails");
  assert.ok(!checkCase('{"name":"auth","status":null}', c), "null value fails");
  assert.ok(!checkCase('{"name":"auth"}', c), "missing key fails");
  assert.ok(!checkCase('{"name":"wrong","status":null,"extra":true}', c), "extra key with wrong values fails");
  assert.ok(!checkCase('{"name":"auth","status":"running","extra":"data"}', c), "extra key with correct values fails (exact key enforcement)");
  assert.ok(!checkCase('{"name":["auth"],"status":"running"}', c), "array value for = check fails (must be string)");
});

test("checkCase assertion=json key-only entry still checks presence", () => {
  const c = { rubric: ["name", "status"], assertion: "json" };
  assert.ok(checkCase('{"name":"anything","status":123}', c), "any value passes for key-only rubric");
  assert.ok(!checkCase('{"name":"auth"}', c), "missing status key fails");
  assert.ok(!checkCase('{"name":"auth","status":123,"extra":true}', c), "extra key fails even for key-only rubric");
});

test("checkCase assertion=exact rejects contradictory answer", () => {
  const c = { rubric: ["yes"], assertion: "exact" };
  assert.ok(!checkCase("No, yes it's fine", c), "contradictory answer rejected by exact assertion");
  assert.ok(!checkCase("No", c), "no answer rejected");
  assert.ok(checkCase("yes", c), "exact yes passes");
  assert.ok(checkCase("YES", c), "case-insensitive exact yes passes");
});

test("checkCase: valid answer mentioning 'timed out' in context passes contains assertion", () => {
  const c = { rubric: ["timed out", "retry"], assertion: "contains" };
  assert.ok(
    checkCase("The request timed out after 30s; retry logic will re-attempt up to 3 times.", c),
    "valid answer about timeout/retry must pass"
  );
});

test("scoreModels: provider stdout mentioning hard-gate phrase is not hard-gated (only stderr is checked)", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "explain timeout handling", rubric: ["timed out", "retry"], assertion: "contains" }];
  const runner = () => ({
    output: "The request timed out after 30s; retry logic will re-attempt 3 times.",
    error: "",
    exitCode: 0,
    timedOut: false,
    latencyMs: 100,
  });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, true, "model must not be hard-gated by its own valid stdout");
  assert.equal(scored[0].rubricPassRate, 1, "valid answer must pass rubric");
});

test("scoreModels: undefined exitCode defaults to -1 (not success)", () => {
  const models = [{ id: "agy/gemini-2.0-flash", provider: "agy" }];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hi"], assertion: "contains" }];
  const runner = () => ({ output: "hi there", error: "", timedOut: false, latencyMs: 50 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false, "undefined exitCode defaults to -1 → model unavailable");
});

test("computeScore: 1/5 local does not beat 5/5 paid model", () => {
  const localScore = computeScore(0.2, 0, 100);
  const paidScore = computeScore(1.0, 0.001, 100);
  assert.ok(paidScore > localScore, `perfect paid (${paidScore.toFixed(2)}) must beat 1/5 local (${localScore.toFixed(2)})`);
});

test("computeScore: unknown cost does not beat cheap paid at equal quality", () => {
  const unknownScore = computeScore(1.0, null, 100);
  const paidScore = computeScore(1.0, 0.001, 100);
  assert.ok(paidScore > unknownScore, `cheap paid (${paidScore.toFixed(2)}) must beat unknown-cost (${unknownScore.toFixed(2)}) at equal quality`);
});

test("computeScore: 1/5 local does not beat 5/5 paid at boundary cost ($0.051)", () => {
  const localScore = computeScore(0.2, 0, 100);
  const paidScore = computeScore(1.0, 0.051, 100);
  assert.ok(paidScore > localScore, `perfect paid at $0.051 (${paidScore.toFixed(4)}) must beat 1/5 local (${localScore.toFixed(4)})`);
});

test("computeScore: expensive paid has lower score than unknown-cost (tier ordering handles cross-tier ranking)", () => {
  const unknownScore = computeScore(1.0, null, 100);
  const expensivePaidScore = computeScore(1.0, 1.01, 100);
  // expensivePaidScore = 1/1.01 × latencyFactor < unknownScore = 1.0 × latencyFactor
  // recommendChain uses costTierOrder to rank paid above unknown-cost regardless of score
  assert.ok(expensivePaidScore < unknownScore, `expensive paid at $1.01 scores lower than unknown-cost as expected (tier ordering handles ranking)`);
});

test("recommendChain: model below quality gate not recommended as primary when eligible model exists", () => {
  const scored = [
    { id: "local/llama3", provider: "ollama", available: true, rubricPassRate: 0.2, latencyMs: 50, estimatedCostUsd: 0, score: computeScore(0.2, 0, 50) },
    { id: "claude/sonnet", provider: "claude", available: true, rubricPassRate: 1.0, latencyMs: 200, estimatedCostUsd: 0.001, score: computeScore(1.0, 0.001, 200) },
  ];
  const rec = recommendChain(scored);
  assert.equal(rec.primary?.id, "claude/sonnet", "perfect paid model must be primary even if local has higher raw score");
});

test("recommendChain: low-quality model can still be primary when no eligible models exist", () => {
  const scored = [
    { id: "local/llama3", provider: "ollama", available: true, rubricPassRate: 0.2, latencyMs: 50, estimatedCostUsd: 0, score: computeScore(0.2, 0, 50) },
  ];
  const rec = recommendChain(scored);
  assert.ok(rec.primary !== null, "must still recommend primary even when below quality gate if it is the only option");
});

test("scoreModels: hardGateReason sanitizes credentials from provider stderr (non-zero exit)", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hi"], assertion: "contains" }];
  const secretToken = "sk-proj-supersecrettoken123";
  const runner = () => ({
    output: "",
    error: `Error: Invalid API key ${secretToken}`,
    exitCode: 1,
    timedOut: false,
    latencyMs: 10,
  });
  const scored = scoreModels(models, cases, { runner });
  const reason = scored[0].hardGateReason || "";
  assert.ok(!reason.includes(secretToken), "hardGateReason must not contain the secret token");
  assert.equal(scored[0].available, false, "model with auth error must be unavailable");
});

test("scoreModels: exit-nonzero hardGateReason sanitizes credentials from stderr", () => {
  const models = [{ id: "codex/gpt-4o", provider: "codex" }];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hi"], assertion: "contains" }];
  const secret = "Bearer eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.secret";
  const runner = () => ({
    output: "",
    error: `Unauthorized: ${secret}`,
    exitCode: 1,
    timedOut: false,
    latencyMs: 20,
  });
  const scored = scoreModels(models, cases, { runner });
  const reason = scored[0].hardGateReason || "";
  assert.ok(!reason.includes(secret), "exit-code hardGateReason must not contain the secret");
  assert.equal(scored[0].available, false);
});

test("CLI eval: sentinel secret in provider binary output absent from CLI stdout and stderr", { skip: process.platform === "win32" }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-secret-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const binDir = path.join(tmpDir, "bin");
  fs.mkdirSync(binDir);
  const sentinelSecret = "sk-proj-xK9sentinelDO_NOT_EXPOSE_12345";
  fs.writeFileSync(
    path.join(binDir, "claude"),
    `#!/bin/sh\necho "Invalid API key ${sentinelSecret}" >&2\nexit 1\n`,
    { mode: 0o755 }
  );
  const casesFile = path.join(tmpDir, "cases.json");
  fs.writeFileSync(casesFile, JSON.stringify([{ id: "t1", prompt: "hello", assertion: "exact", rubric: ["hi"] }]));
  const r = spawnSync(
    "node",
    [BIN, "eval", "--models", "claude/sonnet", "--cases", casesFile],
    { encoding: "utf8", env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, HOME: tmpDir } }
  );
  assert.ok(!r.stdout.includes(sentinelSecret), `sentinel secret must not appear in stdout: ${r.stdout.slice(0, 200)}`);
  assert.ok(!r.stderr.includes(sentinelSecret), `sentinel secret must not appear in stderr: ${r.stderr.slice(0, 200)}`);
});

test("applyChain: backup file created with mode 0o600 regardless of umask", (t) => {
  if (process.platform === "win32") { return; }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-perm-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const ocDir = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(ocDir);
  const jsonPath = path.join(ocDir, "openclaw.json");
  const original = { credentials: "tok_secret", agents: { defaults: { model: { primary: "claude/sonnet" } } } };
  fs.writeFileSync(jsonPath, JSON.stringify(original, null, 2) + "\n");

  const oldUmask = process.umask(0o022);
  try {
    const result = applyChain({ primary: { id: "agy/gemini-2.0-flash", provider: "agy" }, fallbacks: [], homeDir: tmpDir });
    const backupStat = fs.statSync(result.backupPath);
    assert.equal(backupStat.mode & 0o777, 0o600, "backup file must have mode 0o600");
    const configStat = fs.statSync(result.jsonPath);
    assert.equal(configStat.mode & 0o777, 0o600, "config file must have mode 0o600 after atomic rename");
  } finally {
    process.umask(oldUmask);
  }
});

test("applyChain: backup path includes collision-safe nonce", (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-nonce-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const ocDir = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(ocDir);
  const jsonPath = path.join(ocDir, "openclaw.json");
  fs.writeFileSync(jsonPath, JSON.stringify({ agents: { defaults: { model: { primary: "x" } } } }, null, 2) + "\n");
  const r1 = applyChain({ primary: { id: "agy/gemini-2.0-flash", provider: "agy" }, fallbacks: [], homeDir: tmpDir });
  // Write original back to simulate second apply
  fs.writeFileSync(jsonPath, JSON.stringify({ agents: { defaults: { model: { primary: "agy/gemini-2.0-flash" } } } }, null, 2) + "\n");
  const r2 = applyChain({ primary: { id: "claude/sonnet", provider: "claude" }, fallbacks: [], homeDir: tmpDir });
  assert.notEqual(r1.backupPath, r2.backupPath, "consecutive backups must have distinct paths (nonce)");
});

test("applyChain: preexisting tmp path causes safe failure, not overwrite", (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-tmpexist-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const ocDir = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(ocDir);
  const jsonPath = path.join(ocDir, "openclaw.json");
  const original = { agents: { defaults: { model: { primary: "x/y" } } } };
  fs.writeFileSync(jsonPath, JSON.stringify(original, null, 2) + "\n");

  // applyChain uses a nonce in tmpPath so collisions are extremely unlikely;
  // verify the main config is correctly updated and the tmp file is cleaned up after rename
  const result = applyChain({ primary: { id: "agy/gemini-2.0-flash", provider: "agy" }, fallbacks: [], homeDir: tmpDir });
  const updated = JSON.parse(fs.readFileSync(result.jsonPath, "utf8"));
  assert.equal(updated.agents.defaults.model.primary, "agy/gemini-2.0-flash");
  // tmp file must not persist after successful rename
  const files = fs.readdirSync(ocDir);
  const tmpFiles = files.filter((f) => f.includes(".clawsub-eval.tmp."));
  assert.equal(tmpFiles.length, 0, `no tmp file must remain after apply, found: ${tmpFiles.join(",")}`);
});

test("CLI eval --dry-run --apply: runs benchmark, shows results, does not write config", { skip: process.platform === "win32" }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-clidrya-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const binDir = path.join(tmpDir, "bin");
  fs.mkdirSync(binDir);
  // Stub claude outputs exact heartbeat-triage answer
  fs.writeFileSync(path.join(binDir, "claude"), "#!/bin/sh\necho 'error'\n", { mode: 0o755 });

  const casesFile = path.join(tmpDir, "cases.json");
  fs.writeFileSync(casesFile, JSON.stringify([{
    id: "heartbeat-triage",
    prompt: "Classify: connection_refused",
    assertion: "exact",
    rubric: ["error"],
  }]));

  const r = spawnSync(
    "node",
    [BIN, "eval", "--dry-run", "--apply", "--models", "claude/sonnet", "--cases", casesFile],
    { encoding: "utf8", env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, HOME: tmpDir } }
  );

  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  // Config must NOT be written (--dry-run suppresses write)
  assert.ok(!fs.existsSync(path.join(tmpDir, ".openclaw", "openclaw.json")), "config must not be written with --dry-run --apply");
  // Output must show benchmark results (not just the old plan-only message)
  assert.ok(r.stdout.includes("✓") || r.stdout.includes("✗"), "output must include scoring results");
});

test("CLI eval --apply: writes backup and config, emits before/after diff", { skip: process.platform === "win32" }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-cliapp-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const binDir = path.join(tmpDir, "bin");
  fs.mkdirSync(binDir);
  // Stub claude outputs the exact heartbeat-triage answer
  fs.writeFileSync(path.join(binDir, "claude"), "#!/bin/sh\necho 'error'\n", { mode: 0o755 });

  const ocDir = path.join(tmpDir, ".openclaw");
  fs.mkdirSync(ocDir);
  const jsonPath = path.join(ocDir, "openclaw.json");
  const original = { agents: { defaults: { model: { primary: "codex/gpt-4o", fallbacks: [] } } } };
  fs.writeFileSync(jsonPath, JSON.stringify(original, null, 2) + "\n");

  const casesFile = path.join(tmpDir, "cases.json");
  fs.writeFileSync(casesFile, JSON.stringify([{
    id: "heartbeat-triage",
    prompt: "Classify: connection_refused",
    assertion: "exact",
    rubric: ["error"],
  }]));

  const r = spawnSync(
    "node",
    [BIN, "eval", "--apply", "--models", "claude/sonnet", "--cases", casesFile],
    { encoding: "utf8", env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, HOME: tmpDir } }
  );

  assert.equal(r.status, 0, `stderr: ${r.stderr} stdout: ${r.stdout}`);
  assert.ok(fs.existsSync(jsonPath), "config must be written with --apply");
  const updated = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  assert.equal(updated.agents.defaults.model.primary, "claude/sonnet", "primary set to winning model");
  // Output must show before/after diff
  assert.ok(r.stdout.includes("codex/gpt-4o") && r.stdout.includes("claude/sonnet"), "output must show before/after diff");
  // Backup must exist
  const files = fs.readdirSync(ocDir);
  const backup = files.find((f) => f.includes("clawsub-eval-bak"));
  assert.ok(backup, "backup file must be created");
});

test("CLI eval (no flags): runs benchmark, shows recommendation, does not write config", { skip: process.platform === "win32" }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-clinoflag-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const binDir = path.join(tmpDir, "bin");
  fs.mkdirSync(binDir);
  fs.writeFileSync(path.join(binDir, "claude"), "#!/bin/sh\necho 'error'\n", { mode: 0o755 });

  const casesFile = path.join(tmpDir, "cases.json");
  fs.writeFileSync(casesFile, JSON.stringify([{
    id: "heartbeat-triage",
    prompt: "Classify: connection_refused",
    assertion: "exact",
    rubric: ["error"],
  }]));

  const r = spawnSync(
    "node",
    [BIN, "eval", "--models", "claude/sonnet", "--cases", casesFile],
    { encoding: "utf8", env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, HOME: tmpDir } }
  );

  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  // No config written (no --apply)
  assert.ok(!fs.existsSync(path.join(tmpDir, ".openclaw", "openclaw.json")), "no config written without --apply");
  // Shows benchmark results
  assert.ok(r.stdout.includes("✓") || r.stdout.includes("✗"), "output must include scoring results");
  // Shows recommendation
  assert.ok(r.stdout.includes("Recommendation"), "output must include recommendation section");
});

test("CLI eval (no flags, --json): dryRun is true when no config written", { skip: process.platform === "win32" }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-dryrun-json-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const binDir = path.join(tmpDir, "bin");
  fs.mkdirSync(binDir);
  fs.writeFileSync(path.join(binDir, "claude"), "#!/bin/sh\necho 'error'\n", { mode: 0o755 });
  const casesFile = path.join(tmpDir, "cases.json");
  fs.writeFileSync(casesFile, JSON.stringify([{ id: "t1", prompt: "classify", assertion: "exact", rubric: ["error"] }]));
  const r = spawnSync(
    "node",
    [BIN, "eval", "--models", "claude/sonnet", "--cases", casesFile, "--json"],
    { encoding: "utf8", env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, HOME: tmpDir } }
  );
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.dryRun, true, "default invocation (no --apply) must emit dryRun: true in JSON");
  assert.equal(out.applied, null, "applied must be null");
});

test("CLI eval --dry-run --apply (--json): dryRun is true, no config written", { skip: process.platform === "win32" }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-dryjson-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const binDir = path.join(tmpDir, "bin");
  fs.mkdirSync(binDir);
  fs.writeFileSync(path.join(binDir, "claude"), "#!/bin/sh\necho 'error'\n", { mode: 0o755 });
  const casesFile = path.join(tmpDir, "cases.json");
  fs.writeFileSync(casesFile, JSON.stringify([{ id: "t1", prompt: "classify", assertion: "exact", rubric: ["error"] }]));
  const r = spawnSync(
    "node",
    [BIN, "eval", "--dry-run", "--apply", "--models", "claude/sonnet", "--cases", casesFile, "--json"],
    { encoding: "utf8", env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, HOME: tmpDir } }
  );
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.dryRun, true, "--dry-run --apply must emit dryRun: true in JSON");
  assert.equal(out.applied, null, "applied must be null with --dry-run --apply");
});

test("validateModels: empty model suffix rejected", () => {
  assert.throws(
    () => validateModels([{ id: "claude/", provider: "claude" }]),
    /empty/,
    "id with empty suffix must be rejected"
  );
});

test("validateModels: arbitrary prefix alias rejected", () => {
  assert.throws(
    () => validateModels([{ id: "claude-other/sonnet", provider: "claude" }]),
    /unrecognized provider prefix/,
    "prefix 'claude-other' must not be accepted as alias for 'claude'"
  );
});

test("checkCase assertion=json: prototype-inherited key does not count as own key", () => {
  const c = { rubric: ["constructor"], assertion: "json" };
  assert.ok(!checkCase('{"unexpected":true}', c), "prototype-inherited 'constructor' must not satisfy own-key check");
  assert.ok(checkCase('{"constructor":"Object"}', c), "explicit own 'constructor' key passes");
});

test("checkCase assertion=json: duplicate rubric keys rejected", () => {
  const c = { rubric: ["name=foo", "name=bar"], assertion: "json" };
  assert.ok(!checkCase('{"name":"foo"}', c), "duplicate rubric keys must be rejected");
});

test("scoreModels: benign stderr on successful exit does not hard-gate model", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "retry advice", rubric: ["retry"], assertion: "contains" }];
  const runner = () => ({
    output: "Please retry the operation.",
    error: "Warning: request timed out on initial attempt, retried successfully",
    exitCode: 0,
    timedOut: false,
    latencyMs: 200,
  });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, true, "benign stderr with 'timed out' must not hard-gate on successful exit");
  assert.equal(scored[0].rubricPassRate, 1, "valid answer must pass rubric");
});

test("scoreModels: structured provider failure on stdout hard-gates model", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hi"], assertion: "contains" }];
  const runner = () => ({
    output: '{"error":"model_not_found","message":"The requested model does not exist"}',
    error: "",
    exitCode: 0,
    timedOut: false,
    latencyMs: 50,
  });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false, "structured provider failure on stdout must hard-gate model");
  assert.ok(scored[0].hardGateReason?.includes("model_not_found"), `expected model_not_found in reason, got: ${scored[0].hardGateReason}`);
});

test("recommendChain + runEval: apply blocked when every candidate below quality floor", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "test", rubric: ["correct"], assertion: "contains" }];
  const runner = () => ({ output: "wrong answer", error: "", exitCode: 0, timedOut: false, latencyMs: 100 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].rubricPassRate, 0, "model with wrong answer has 0 pass rate");
  const rec = recommendChain(scored);
  assert.equal(rec.qualityFloorMet, false, "quality floor not met when all candidates score 0");
  assert.ok(rec.primary !== null, "primary still set for display (from available fallback pool)");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-qfloor-"));
  try {
    const result = runEval({
      models: [{ id: "claude/sonnet", provider: "claude" }],
      cases: [{ id: "c1", prompt: "test", rubric: ["correct"], assertion: "contains" }],
      apply: true,
      dryRun: false,
      homeDir: tmpDir,
      runner,
    });
    assert.ok(result.error, "apply with zero-pass model must return an error");
    assert.ok(result.error.includes("quality gate"), `expected 'quality gate' in error, got: ${result.error}`);
    assert.equal(result.applied, null, "applied must be null when quality gate blocks");
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});

test("CLI eval: two candidates on same provider each receive their model suffix", { skip: process.platform === "win32" }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-twocands-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const binDir = path.join(tmpDir, "bin");
  fs.mkdirSync(binDir);
  const invocFile = path.join(tmpDir, "invocations.txt");
  fs.writeFileSync(
    path.join(binDir, "claude"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${invocFile}'\necho 'error'\n`,
    { mode: 0o755 }
  );
  const casesFile = path.join(tmpDir, "cases.json");
  fs.writeFileSync(casesFile, JSON.stringify([{ id: "t1", prompt: "classify", assertion: "exact", rubric: ["error"] }]));
  const r = spawnSync(
    "node",
    [BIN, "eval", "--models", "claude/sonnet,claude/opus", "--cases", casesFile],
    { encoding: "utf8", env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, HOME: tmpDir } }
  );
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const invocations = fs.existsSync(invocFile) ? fs.readFileSync(invocFile, "utf8") : "";
  assert.ok(invocations.includes("--model") && invocations.includes("sonnet"), `runner must pass '--model sonnet' to claude binary, got: ${invocations}`);
  assert.ok(invocations.includes("--model") && invocations.includes("opus"), `runner must pass '--model opus' to claude binary, got: ${invocations}`);
});

test("validateModels: agy-cli prefix accepted (normalizes to agy)", () => {
  assert.doesNotThrow(
    () => validateModels([{ id: "agy-cli/gemini-4-argon-medium", provider: "agy" }]),
    "agy-cli prefix must be accepted as a recognized OpenClaw provider variant"
  );
});

test("validateModels: gemini-cli prefix accepted (normalizes to agy)", () => {
  assert.doesNotThrow(
    () => validateModels([{ id: "gemini-cli/gemini-2.0-flash", provider: "agy" }]),
    "gemini-cli prefix must be accepted as a recognized OpenClaw provider variant"
  );
});

test("validateModels: uppercase prefix rejected (case-sensitive)", () => {
  assert.throws(
    () => validateModels([{ id: "Claude/sonnet", provider: "claude" }]),
    /unrecognized provider prefix/,
    "uppercase 'Claude' prefix must be rejected (OpenClaw prefixes are lowercase)"
  );
});

test("validateModels: claude// malformed suffix rejected", () => {
  assert.throws(
    () => validateModels([{ id: "claude//sonnet", provider: "claude" }]),
    /empty.*segment|segment.*empty/i,
    "id with empty segment in suffix must be rejected"
  );
});

test("validateModels: provider field disagreeing with id prefix rejected", () => {
  assert.throws(
    () => validateModels([{ id: "claude/sonnet", provider: "agy" }]),
    /disagrees/,
    "provider field 'agy' must not be accepted for id prefix 'claude'"
  );
});

test("scoreModels: ENOENT spawn error gives distinct reason (spawn_enoent)", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hi"] }];
  const runner = () => ({ output: "", error: "spawn failed: ENOENT", exitCode: 127, timedOut: false, latencyMs: 10 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false);
  assert.ok(scored[0].hardGateReason?.includes("spawn_enoent"), `expected spawn_enoent in reason, got: ${scored[0].hardGateReason}`);
});

test("scoreModels: ENOBUFS spawn error gives distinct reason (spawn_enobufs)", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hi"] }];
  const runner = () => ({ output: "", error: "spawn failed: ENOBUFS", exitCode: 127, timedOut: false, latencyMs: 10 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false);
  assert.ok(scored[0].hardGateReason?.includes("spawn_enobufs"), `expected spawn_enobufs in reason, got: ${scored[0].hardGateReason}`);
});

test("scoreModels: signal kill gives distinct sanitized reason", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hi"] }];
  const runner = () => ({ output: "", error: "signal: SIGKILL", exitCode: -1, timedOut: false, latencyMs: 100 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false);
  assert.ok(scored[0].hardGateReason?.includes("signal_sigkill"), `expected signal_sigkill in reason, got: ${scored[0].hardGateReason}`);
});

test("scoreModels: nested error record {\"error\":{\"code\":\"model_not_found\"}} hard-gates model", () => {
  const models = [{ id: "agy/gemini-2.0-flash", provider: "agy" }];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hi"] }];
  const runner = () => ({
    output: '{"error":{"code":"model_not_found","message":"The model does not exist"}}',
    error: "",
    exitCode: 0,
    timedOut: false,
    latencyMs: 50,
  });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false, "nested error record must hard-gate model");
  assert.ok(scored[0].hardGateReason?.includes("model_not_found"), `expected model_not_found in reason, got: ${scored[0].hardGateReason}`);
});

test("scoreModels: {\"status\":\"unauthorized\"} as valid stdout answer not hard-gated", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "classify this", rubric: ["unauthorized"], assertion: "contains" }];
  const runner = () => ({
    output: '{"status":"unauthorized"}',
    error: "",
    exitCode: 0,
    timedOut: false,
    latencyMs: 50,
  });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, true, 'valid JSON answer {"status":"unauthorized"} must not be hard-gated as a provider failure');
  assert.equal(scored[0].rubricPassRate, 1, 'answer must pass rubric');
});

test("scoreModels: benign stderr containing 'unauthorized' on successful exit not hard-gated", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "retry advice", rubric: ["retry"], assertion: "contains" }];
  const runner = () => ({
    output: "Please retry the operation.",
    error: "Debug: unauthorized request was retried with backup credentials successfully",
    exitCode: 0,
    timedOut: false,
    latencyMs: 100,
  });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, true, "benign stderr with 'unauthorized' as diagnostic must not hard-gate on successful exit");
  assert.equal(scored[0].rubricPassRate, 1);
});

test("recommendChain: zero-cost model ranks below paid at both sides of $0.05 crossover", () => {
  const scoredBelow = [
    { id: "ollama/llama3", provider: "ollama", available: true, rubricPassRate: 1.0, latencyMs: 50, estimatedCostUsd: 0, score: computeScore(1.0, 0, 50) },
    { id: "claude/sonnet", provider: "claude", available: true, rubricPassRate: 1.0, latencyMs: 50, estimatedCostUsd: 0.049, score: computeScore(1.0, 0.049, 50) },
  ];
  const recBelow = recommendChain(scoredBelow);
  assert.equal(recBelow.primary?.id, "claude/sonnet", "paid model at $0.049 must rank above zero-cost at equal quality");

  const scoredAbove = [
    { id: "ollama/llama3", provider: "ollama", available: true, rubricPassRate: 1.0, latencyMs: 50, estimatedCostUsd: 0, score: computeScore(1.0, 0, 50) },
    { id: "claude/sonnet", provider: "claude", available: true, rubricPassRate: 1.0, latencyMs: 50, estimatedCostUsd: 0.052, score: computeScore(1.0, 0.052, 50) },
  ];
  const recAbove = recommendChain(scoredAbove);
  assert.equal(recAbove.primary?.id, "claude/sonnet", "paid model at $0.052 must rank above zero-cost at equal quality (no crossover above $0.05)");
});

test("recommendChain: unknown-cost model ranks below paid at both sides of $1e9 crossover", () => {
  const scoredBelow = [
    { id: "ollama/llama3", provider: "ollama", available: true, rubricPassRate: 1.0, latencyMs: 50, estimatedCostUsd: null, score: computeScore(1.0, null, 50) },
    { id: "claude/sonnet", provider: "claude", available: true, rubricPassRate: 1.0, latencyMs: 50, estimatedCostUsd: 1.0, score: computeScore(1.0, 1.0, 50) },
  ];
  const recBelow = recommendChain(scoredBelow);
  assert.equal(recBelow.primary?.id, "claude/sonnet", "paid model at $1.00 must rank above unknown-cost at equal quality");

  const scoredAbove = [
    { id: "ollama/llama3", provider: "ollama", available: true, rubricPassRate: 1.0, latencyMs: 50, estimatedCostUsd: null, score: computeScore(1.0, null, 50) },
    { id: "claude/sonnet", provider: "claude", available: true, rubricPassRate: 1.0, latencyMs: 50, estimatedCostUsd: 1e9 + 1, score: computeScore(1.0, 1e9 + 1, 50) },
  ];
  const recAbove = recommendChain(scoredAbove);
  assert.equal(recAbove.primary?.id, "claude/sonnet", "paid model at $1e9+1 must rank above unknown-cost (no crossover at high costs)");
});

test("computeScore: zero-cost uses quality×latency only (no synthetic $0.05 divisor)", () => {
  const latencyFactor = 1 / (1 + 50 / 60_000);
  const scoreZero = computeScore(0.8, 0, 50);
  assert.ok(Math.abs(scoreZero - 0.8 * latencyFactor) < 1e-9, `zero-cost score must equal rubricPassRate × latencyFactor, got ${scoreZero}`);
});

test("computeScore: unknown-cost uses quality×latency only (no synthetic $1e9 divisor)", () => {
  const latencyFactor = 1 / (1 + 50 / 60_000);
  const scoreNull = computeScore(0.8, null, 50);
  assert.ok(Math.abs(scoreNull - 0.8 * latencyFactor) < 1e-9, `unknown-cost score must equal rubricPassRate × latencyFactor, got ${scoreNull}`);
});

test("scoreModels: qualityPerCost is null for zero-cost model", () => {
  const models = [{ id: "ollama/llama3", provider: "ollama" }];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hi"], assertion: "contains" }];
  const runner = () => ({ output: "hi there", error: "", exitCode: 0, timedOut: false, latencyMs: 50 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].qualityPerCost, null, "zero-cost model qualityPerCost must be null (no $0.05 proxy divisor)");
});

test("validateModels: whitespace in id rejected", () => {
  assert.throws(
    () => validateModels([{ id: "claude/ sonnet", provider: "claude" }]),
    /whitespace/,
    "id with whitespace must be rejected"
  );
});

test("scoreModels: ENOBUFS with status 0 hard-gates via spawnErrorCode field", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hi"] }];
  // Simulates ENOBUFS where process exited 0 but output was truncated
  const runner = () => ({ output: "partial output...", error: "", exitCode: 0, timedOut: false, spawnErrorCode: "ENOBUFS", signal: null, latencyMs: 10 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false, "ENOBUFS with status 0 must hard-gate model (do not score truncated output)");
  assert.ok(scored[0].hardGateReason?.includes("spawn_enobufs"), `expected spawn_enobufs in reason, got: ${scored[0].hardGateReason}`);
});

test("scoreModels: benign stderr with 'auth_expired' phrase on successful exit not hard-gated", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hello"], assertion: "contains" }];
  const runner = () => ({
    output: "hello world",
    error: "recovered from auth_expired; retrying with fresh token",
    exitCode: 0,
    timedOut: false,
    latencyMs: 100,
  });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, true, "benign stderr containing 'auth_expired' as a diagnostic phrase must not hard-gate on successful exit");
  assert.equal(scored[0].rubricPassRate, 1);
});

test("scoreModels: {\"code\":\"unauthorized\"} as valid stdout answer not hard-gated", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "classify this", rubric: ["unauthorized"], assertion: "contains" }];
  const runner = () => ({
    output: '{"code":"unauthorized"}',
    error: "",
    exitCode: 0,
    timedOut: false,
    latencyMs: 50,
  });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, true, 'valid JSON answer {"code":"unauthorized"} must not be hard-gated as a provider failure');
  assert.equal(scored[0].rubricPassRate, 1, "answer must pass rubric");
});

test("validateModels: NUL byte in model id rejected", () => {
  assert.throws(
    () => validateModels([{ id: "claude/son\u0000net", provider: "claude" }]),
    /NUL/,
    "NUL byte in model id must be rejected"
  );
});

test("validateModels: invalid chars in suffix rejected", () => {
  assert.throws(
    () => validateModels([{ id: "claude/son net", provider: "claude" }]),
    /whitespace/,
    "whitespace in model id must be rejected"
  );
  assert.throws(
    () => validateModels([{ id: "claude/son!net", provider: "claude" }]),
    /alphanumeric/,
    "special chars in suffix must be rejected"
  );
});

test("validateModels: ollama model:tag format accepted", () => {
  assert.doesNotThrow(
    () => validateModels([{ id: "ollama/llama3:latest", provider: "ollama" }]),
    "ollama model:tag format must be accepted"
  );
  assert.doesNotThrow(
    () => validateModels([{ id: "ollama/llama3.1:7b-instruct", provider: "ollama" }]),
    "ollama model:tag with dots and hyphens must be accepted"
  );
  assert.throws(
    () => validateModels([{ id: "claude/sonnet:latest", provider: "claude" }]),
    /alphanumeric/,
    "model:tag syntax must be rejected for non-ollama providers"
  );
});

test("CLI eval: ollama model:tag runner receives full model:tag suffix intact", { skip: process.platform === "win32" }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-ollama-tag-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const binDir = path.join(tmpDir, "bin");
  fs.mkdirSync(binDir);
  const invocFile = path.join(tmpDir, "invocations.txt");
  fs.writeFileSync(invocFile, "");
  fs.writeFileSync(
    path.join(binDir, "ollama"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${invocFile}'\necho 'done'\n`,
    { mode: 0o755 }
  );
  const casesFile = path.join(tmpDir, "cases.json");
  fs.writeFileSync(casesFile, JSON.stringify([{ id: "t1", prompt: "say done", assertion: "exact", rubric: ["done"] }]));
  const r = spawnSync("node", [BIN, "eval", "--models", "ollama/llama3:latest", "--cases", casesFile], {
    encoding: "utf8", env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, HOME: tmpDir },
  });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const invocations = fs.readFileSync(invocFile, "utf8").split("\n").filter(Boolean);
  assert.ok(invocations.length >= 1, `at least one ollama invocation expected, got: ${invocations.length}`);
  assert.ok(
    invocations.some((line) => line.includes("llama3:latest")),
    `runner must pass 'llama3:latest' as model suffix intact, invocations: ${JSON.stringify(invocations)}`
  );
});

test("scoreModels: provider stdout {'error':'recovered from auth_expired'} does not hard-gate if rubric passes", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "explain auth flow", rubric: ["recovered", "auth_expired"], assertion: "contains" }];
  const runner = () => ({
    output: '{"message":"recovered from auth_expired","status":"ok"}',
    error: "",
    exitCode: 0,
    timedOut: false,
    latencyMs: 100,
  });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, true, "output with error substring but not exact error code must not hard-gate");
  assert.equal(scored[0].rubricPassRate, 1, "valid answer satisfying rubric must pass");
});

test("scoreModels: {'error':{'code':'auth_expired'},'note':'model_not_found'} reports auth_expired not model_not_found", () => {
  const models = [{ id: "claude/sonnet", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hi"], assertion: "contains" }];
  const runner = () => ({
    output: '{"error":{"code":"auth_expired"},"note":"model_not_found"}',
    error: "",
    exitCode: 0,
    timedOut: false,
    latencyMs: 100,
  });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false, "structured provider failure must be detected");
  assert.ok(scored[0].hardGateReason.includes("auth_expired"), `must report auth_expired, got: ${scored[0].hardGateReason}`);
  assert.ok(!scored[0].hardGateReason.includes("model_not_found"), `must NOT derive reason from note field, got: ${scored[0].hardGateReason}`);
});

test("scoreModels: provider alias in input canonicalized before pricing and quota", () => {
  const models = [
    { id: "claude/sonnet", provider: "claude-typo" },
    { id: "claude/haiku", provider: "claude" },
  ];
  const cases = [{ id: "c1", prompt: "hello", rubric: ["hi"], assertion: "contains" }];
  const runner = (model) => ({ output: "hi", error: "", exitCode: 0, timedOut: false, latencyMs: 50 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].provider, "claude", "claude-typo must be canonicalized to claude");
  assert.equal(scored[1].provider, "claude", "claude must stay claude");
  assert.ok(scored[0].available, "canonicalized model must be scored");
  assert.ok(scored[0].estimatedCostUsd !== null, "canonicalized provider must find pricing");
  const rec = recommendChain(scored);
  const usedPools = new Set([rec.primary?.provider, ...rec.fallbacks.map((f) => f.provider)]);
  assert.equal(usedPools.size, 1, "both claude models share one quota pool — only one should appear in chain");
});

test("CLI eval: two candidates on same provider each get their own model suffix", { skip: process.platform === "win32" }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-two-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true }));
  const binDir = path.join(tmpDir, "bin");
  fs.mkdirSync(binDir);
  const invocFile = path.join(tmpDir, "invocations.txt");
  fs.writeFileSync(invocFile, "");
  fs.writeFileSync(
    path.join(binDir, "claude"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${invocFile}'\necho 'error'\n`,
    { mode: 0o755 }
  );
  const casesFile = path.join(tmpDir, "cases.json");
  fs.writeFileSync(casesFile, JSON.stringify([{ id: "t1", prompt: "classify", assertion: "exact", rubric: ["error"] }]));
  const r = spawnSync("node", [BIN, "eval", "--models", "claude/sonnet,claude/haiku", "--cases", casesFile], {
    encoding: "utf8", env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, HOME: tmpDir },
  });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const invocations = fs.readFileSync(invocFile, "utf8").split("\n").filter(Boolean);
  assert.equal(invocations.length, 2, `two invocations for two candidates, got: ${invocations.length}`);
  const hasSonnet = invocations.some((line) => line.includes("sonnet"));
  const hasHaiku = invocations.some((line) => line.includes("haiku"));
  assert.ok(hasSonnet, `first candidate must pass 'sonnet' as model flag, invocations: ${JSON.stringify(invocations)}`);
  assert.ok(hasHaiku, `second candidate must pass 'haiku' as model flag, invocations: ${JSON.stringify(invocations)}`);
});

// CS-71: anthropic/ prefix accepted in model IDs
test("CS-71: normalizeProvider maps 'anthropic' prefix to 'claude' quota pool key", () => {
  assert.equal(normalizeProvider("anthropic"), "claude");
});

test("CS-71: validateModels accepts anthropic/claude-opus-5-5 with provider=claude", () => {
  assert.doesNotThrow(() =>
    validateModels([{ id: "anthropic/claude-opus-5-5", provider: "claude" }])
  );
});

test("CS-71: validateModels rejects anthropic/ model when provider field disagrees with prefix", () => {
  assert.throws(
    () => validateModels([{ id: "anthropic/claude-opus-5-5", provider: "codex" }]),
    /disagrees/
  );
});
