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
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=s1a reviewer=claude:opus
2026-01-01T10:02:00Z repo:org/r task:T-01 merged
2026-01-01T11:00:00Z repo:org/r task:T-02 spawned
2026-01-01T11:01:00Z repo:org/r task:T-02 reviewed -> FIX reason sha=s2a reviewer=claude:sonnet
2026-01-01T11:02:00Z repo:org/r task:T-02 fix attempt 1
2026-01-01T11:03:00Z repo:org/r task:T-02 reviewed -> APPROVE sha=s2b reviewer=claude:sonnet
2026-01-01T11:04:00Z repo:org/r task:T-02 merged
2026-01-01T12:00:00Z repo:org/r task:T-03 spawned
2026-01-01T12:01:00Z repo:org/r task:T-03 reviewed -> APPROVE sha=s3a reviewer=codex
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
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason: fix reviewer=hacked sha=abc reviewer=codex
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=codex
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
2026-01-01T10:02:00Z repo:org/r task:T-01 reviewed -> FIX reason sha=f1 reviewer=codex
2026-01-01T10:03:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:04:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=a1 reviewer=codex
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.equal(rm.codex.fixConvergenceRate, 0, "merge before approval must not count as convergence");
});

test("computeReviewerMetrics: filters by repo", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/alpha task:T-01 spawned
2026-01-01T10:01:00Z repo:org/alpha task:T-01 reviewed -> APPROVE sha=s4a reviewer=claude:opus
2026-01-01T10:02:00Z repo:org/alpha task:T-01 merged
2026-01-01T11:00:00Z repo:org/beta task:T-02 spawned
2026-01-01T11:01:00Z repo:org/beta task:T-02 reviewed -> APPROVE sha=s5a reviewer=gemini:flash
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
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=s6a reviewer=__proto__:opus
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
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason sha=g1 reviewer=gemini:flash
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=g2 reviewer=gemini:flash
2026-01-01T10:04:00Z repo:org/r task:T-01 merged
2026-01-01T11:00:00Z repo:org/r task:T-02 spawned
2026-01-01T11:01:00Z repo:org/r task:T-02 reviewed -> FIX reason sha=g3 reviewer=gemini:flash
2026-01-01T11:02:00Z repo:org/r task:T-02 fix attempt 1
2026-01-01T11:03:00Z repo:org/r task:T-02 reviewed -> BLOCK reason sha=g4 reviewer=gemini:flash
`;
  const events = parseLog(log);
  const rm = computeReviewerMetrics(events);
  assert.ok("gemini" in rm);
  assert.equal(rm.gemini.fixConvergenceRate, 50, `expected 50%, got ${rm.gemini.fixConvergenceRate}`);
});

test("computeReviewerMetrics: FIX reason with embedded reviewer= does not confuse parser", () => {
  const log = `\
2026-01-01T10:00:00Z repo:org/r task:T-01 spawned
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX bad reviewer= usage sha=abc reviewer=codex:gpt-4o
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=codex:gpt-4o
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
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX bad reason sha=abc reviewer=claude:opus
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus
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
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason1 sha=abc reviewer=claude:opus
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus
2026-01-01T10:04:00Z repo:org/r task:T-01 reviewed -> FIX reason2 sha=ghi reviewer=claude:opus
2026-01-01T10:05:00Z repo:org/r task:T-01 fix attempt 2
2026-01-01T10:06:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=jkl reviewer=claude:opus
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
    "2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=abc123 reviewer=claude:opus",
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
    "2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=abc123 reviewer=codex:latest",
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
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX fix reviewer=bad:bot because of X sha=abc reviewer=claude:opus
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus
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
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason sha=abc reviewer=claude:opus
2026-01-01T10:02:00Z repo:org/r task:T-01 reviewed -> BLOCK blocker sha=bbb reviewer=claude:opus
2026-01-01T10:03:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:04:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus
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
2026-01-01T10:01:00Z repo:org/r task:T-01 reviewed -> FIX reason sha=abc reviewer=claude:opus
2026-01-01T10:02:00Z repo:org/r task:T-01 fix attempt 1
2026-01-01T10:03:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=def reviewer=claude:opus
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
2026-01-01T10:02:00Z repo:org/r task:T-01 reviewed -> APPROVE sha=abc reviewer=claude:opus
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

test("clawsub run --role HOME-isolated dispatch: routes all four roles without invalid-role error", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-role-"));
  const VALID_ROLES = ["worker", "reviewer", "pm", "research"];
  try {
    for (const role of VALID_ROLES) {
      const r = spawnSync("node", [BIN, "run", "--role", role, `dispatch-test-${role}`], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: tmpDir,
          ANTHROPIC_API_KEY: "",
          OPENAI_API_KEY: "",
          GEMINI_API_KEY: "",
        },
      });
      assert.ok(
        !r.stderr.includes(`unknown role "${role}"`),
        `role "${role}" incorrectly rejected as invalid; stderr: ${r.stderr}`
      );
      assert.ok(
        r.signal === null,
        `role "${role}" received unexpected signal: ${r.signal}`
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true });
  }
});
