import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { computeMetrics, parseBoard, parseLog } from "../src/eval/metrics.mjs";
import { listTasks, loadTask, replayDryRun } from "../src/eval/replay.mjs";
import {
  applyChain,
  checkCase,
  computeScore,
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
  assert.equal(ids.length, 3);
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

test("computeScore: null cost ranks below zero cost at same quality", () => {
  const scoreNull = computeScore(1, null, 0);
  const scoreZero = computeScore(1, 0, 0);
  assert.ok(scoreZero > scoreNull, "zero-cost (local) should outscore unknown-pricing at same quality");
});

test("computeScore: latency degrades score", () => {
  const fast = computeScore(1, null, 0);
  const slow = computeScore(1, null, 120_000);
  assert.ok(fast > slow, "higher latency should produce a lower score");
});

test("scoreModels: model_not_found output marks model unavailable", () => {
  const models = [{ id: "test-model", provider: "claude" }];
  const cases = [{ id: "c1", prompt: "test", rubric: ["result"] }];
  const runner = () => ({ output: "Error: model_not_found: test-model", error: "", exitCode: 0, timedOut: false, latencyMs: 10 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false);
  assert.match(scored[0].hardGateReason, /model_not_found/);
  assert.equal(scored[0].score, 0);
});

test("scoreModels: auth_expired in error field marks model unavailable", () => {
  const models = [{ id: "test-model", provider: "agy" }];
  const cases = [{ id: "c1", prompt: "test", rubric: ["result"] }];
  const runner = () => ({ output: "", error: "auth_expired: session ended", exitCode: 0, timedOut: false, latencyMs: 5 });
  const scored = scoreModels(models, cases, { runner });
  assert.equal(scored[0].available, false);
  assert.match(scored[0].hardGateReason, /auth_expired/);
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
