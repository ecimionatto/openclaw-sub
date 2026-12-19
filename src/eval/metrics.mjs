import fs from "node:fs";

const STRUCTURED_LINE_RE =
  /^(?:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\s+)?repo:(\S+)\s+task:(\S+)\s+(.+)$/;

const TICK_TS_RE = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) tick:/;

const PREFIX_REPO_MAP = {
  CS: "ecimionatto/openclaw-sub",
  DT: "ecimionatto/daily-train-app",
  CR: "ecimionatto/crescendo-app",
  RC: "ecimionatto/relaykit",
  ST: "ecimionatto/statura",
};

export function repoFromTaskId(taskId, repoMap = PREFIX_REPO_MAP) {
  const prefix = String(taskId || "").split("-")[0];
  return repoMap[prefix] || `unknown/${prefix.toLowerCase() || "repo"}`;
}

export function parseBoard(text, { repoMap = PREFIX_REPO_MAP } = {}) {
  const rows = [];
  if (!text) return rows;
  for (const raw of String(text).split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("|")) continue;
    const cells = line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
    if (cells.length < 7) continue;
    const id = cells[0];
    if (!/^[A-Z]+-[A-Za-z0-9]+$/.test(id)) continue;
    const status = cells[6] || "";
    const prCell = cells[7] || "";
    const prUrlMatch = /https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/\d+/.exec(prCell);
    const repo = prUrlMatch ? prUrlMatch[1] : repoFromTaskId(id, repoMap);
    rows.push({
      taskId: id,
      tier: cells[1] || "",
      title: cells[2] || "",
      status,
      pr: prCell,
      repo,
      merged: /^merged\b/i.test(status),
      rescoped: /^rescope\b/i.test(status),
    });
  }
  return rows;
}

export function parseLog(text, { repoMap = PREFIX_REPO_MAP } = {}) {
  const lines = String(text || "").split("\n");

  // First pass: build taskId→repo from opened PR URLs so all events for a task share one repo
  const taskRepoOverride = {};
  const OPENED_URL_RE = /^([A-Z]+-[A-Za-z0-9]+)\s+opened\s+https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/\d+/;
  for (const raw of lines) {
    const m = OPENED_URL_RE.exec(raw.trim());
    if (m) taskRepoOverride[m[1]] = m[2];
  }

  function repoFor(taskId) {
    return taskRepoOverride[taskId] || repoFromTaskId(taskId, repoMap);
  }

  const events = [];
  let lastTickTs = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    const tickMatch = TICK_TS_RE.exec(line);
    if (tickMatch) {
      lastTickTs = new Date(tickMatch[1].replace(" ", "T") + "Z");
      continue;
    }

    const sm = STRUCTURED_LINE_RE.exec(line);
    if (sm) {
      const [, tsRaw, repo, taskId, eventRaw] = sm;
      events.push({
        ts: tsRaw ? new Date(tsRaw) : lastTickTs,
        repo,
        taskId,
        event: eventRaw.trim(),
      });
      continue;
    }

    // Real ops/loop work-tick.log lines:
    // 1. "spawned CS-14 pid=165042"
    let m = /^spawned\s+([A-Z]+-[A-Za-z0-9]+)\b(.*)$/.exec(line);
    if (m) {
      events.push({
        ts: lastTickTs,
        repo: repoFor(m[1]),
        taskId: m[1],
        event: ("spawned" + (m[2] || "")).trim(),
      });
      continue;
    }

    // 2. "CS-14 opened https://github.com/ecimionatto/openclaw-sub/pull/9"
    m = /^([A-Z]+-[A-Za-z0-9]+)\s+opened\s+(https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+.*)$/.exec(line);
    if (m) {
      events.push({
        ts: lastTickTs,
        repo: repoFor(m[1]),
        taskId: m[1],
        event: `opened ${m[2].trim()}`,
      });
      continue;
    }

    // 3. "CS-14: reviewed -> APPROVE|FIX|BLOCK"
    m = /^([A-Z]+-[A-Za-z0-9]+):\s+(reviewed ->\s*(?:APPROVE|FIX|BLOCK).*)$/.exec(line);
    if (m) {
      events.push({
        ts: lastTickTs,
        repo: repoFor(m[1]),
        taskId: m[1],
        event: m[2].trim(),
      });
      continue;
    }

    // 4. "fix CS-14 attempt 1 pid=167022"
    m = /^fix\s+([A-Z]+-[A-Za-z0-9]+)\s+(attempt\s+\d+.*)$/.exec(line);
    if (m) {
      events.push({
        ts: lastTickTs,
        repo: repoFor(m[1]),
        taskId: m[1],
        event: `fix ${m[2].trim()}`,
      });
      continue;
    }

    // 5. "CS-14: 3 fix attempts failed -> rescope by Louis" or "CS-14: reviewer BLOCK -> rescope by Louis"
    m = /^([A-Z]+-[A-Za-z0-9]+):.*->\s*rescope\b(.*)$/.exec(line);
    if (m) {
      events.push({
        ts: lastTickTs,
        repo: repoFor(m[1]),
        taskId: m[1],
        event: ("rescope" + (m[2] || "")).trim(),
      });
      continue;
    }

    // 6. "merged CS-14", "CS-14 merged", "CS-14: merged"
    m = /^(?:🚀\s*)?merged\s+([A-Z]+-[A-Za-z0-9]+)\b(.*)$/.exec(line);
    if (m) {
      events.push({
        ts: lastTickTs,
        repo: repoFor(m[1]),
        taskId: m[1],
        event: ("merged" + (m[2] || "")).trim(),
      });
      continue;
    }

    m = /^([A-Z]+-[A-Za-z0-9]+):?\s+merged\b(.*)$/.exec(line);
    if (m) {
      events.push({
        ts: lastTickTs,
        repo: repoFor(m[1]),
        taskId: m[1],
        event: ("merged" + (m[2] || "")).trim(),
      });
      continue;
    }
  }
  return events;
}

function groupByTask(events, boardRows = []) {
  const tasks = new Map();
  for (const ev of events) {
    const key = `${ev.repo}::${ev.taskId}`;
    if (!tasks.has(key)) tasks.set(key, { repo: ev.repo, taskId: ev.taskId, events: [], boardRow: null });
    tasks.get(key).events.push(ev);
  }
  for (const row of boardRows) {
    for (const task of tasks.values()) {
      if (task.taskId === row.taskId) task.boardRow = row;
    }
  }
  return [...tasks.values()];
}

function median(nums) {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export function computeMetrics(events, { repo, boardRows = [] } = {}) {
  const allTasks = groupByTask(events, boardRows);
  const tasks = repo ? allTasks.filter((t) => t.repo === repo) : allTasks;

  const repos = [...new Set(tasks.map((t) => t.repo))];
  const result = {};

  for (const r of repos) {
    const repoTasks = tasks.filter((t) => t.repo === r);

    let firstPassApprove = 0;
    let tasksWithReview = 0;
    let totalFixRuns = 0;
    let mergedCount = 0;
    let fixedThenMerged = 0;
    let hadFix = 0;
    let rescopedCount = 0;
    const timesToMerge = [];

    for (const task of repoTasks) {
      const evs = task.events;
      const spawnEv = evs.find((e) => e.event === "spawned" || e.event.startsWith("spawned "));
      const mergedEv = evs.find((e) => e.event === "merged" || e.event.startsWith("merged "));
      const reviews = evs.filter((e) => e.event.startsWith("reviewed ->"));
      const fixes = evs.filter((e) => /^fix(?: .+)? attempt \d+/.test(e.event));
      const hasApproval = reviews.some((e) => e.event.startsWith("reviewed -> APPROVE"));
      const isMerged = Boolean(mergedEv) || Boolean(task.boardRow?.merged);
      const hasRescope =
        evs.some((e) => e.event === "rescope" || e.event.startsWith("rescope ")) ||
        Boolean(task.boardRow?.rescoped);

      if (reviews.length > 0) {
        tasksWithReview++;
        if (reviews[0].event.startsWith("reviewed -> APPROVE")) firstPassApprove++;
      }

      if (isMerged) {
        mergedCount++;
        totalFixRuns += fixes.length;
        const hadFixReview = reviews.some((e) => e.event.startsWith("reviewed -> FIX"));
        if (hadFixReview) fixedThenMerged++;
        if (spawnEv?.ts && mergedEv?.ts && mergedEv.ts >= spawnEv.ts) {
          timesToMerge.push((mergedEv.ts - spawnEv.ts) / 60000);
        }
      }

      if (evs.some((e) => e.event.startsWith("reviewed -> FIX"))) hadFix++;
      if (hasRescope) rescopedCount++;
    }

    result[r] = {
      taskCount: repoTasks.length,
      firstPassApproveRate:
        tasksWithReview > 0
          ? Math.round((firstPassApprove / tasksWithReview) * 1000) / 10
          : null,
      fixRunsPerMergedPR:
        mergedCount > 0
          ? Math.round((totalFixRuns / mergedCount) * 100) / 100
          : null,
      fixConvergenceRate:
        hadFix > 0
          ? Math.round((fixedThenMerged / hadFix) * 1000) / 10
          : null,
      rescopeRate:
        repoTasks.length > 0
          ? Math.round((rescopedCount / repoTasks.length) * 1000) / 10
          : null,
      medianTimeToMergeMinutes: median(timesToMerge),
    };
  }

  return result;
}

// Require sha= before reviewer= with terminal ;; marker so stray reviewer= tokens in FIX reason text are not parsed
const REVIEWER_TAG_RE = /\bsha=\S+\s+reviewer=(\S+)(\s+coding=1)?;;\s*$/;

export function extractReviewerFamily(agent) {
  if (!agent) return "unknown";
  const colon = agent.indexOf(":");
  return colon > 0 ? agent.slice(0, colon) : agent;
}

export function computeReviewerMetrics(events, { repo } = {}) {
  const filtered = repo ? events.filter((e) => e.repo === repo) : events;
  const byTask = new Map();
  for (const ev of filtered) {
    const key = `${ev.repo}::${ev.taskId}`;
    if (!byTask.has(key)) byTask.set(key, []);
    byTask.get(key).push(ev);
  }

  const reviewerStats = new Map();

  function ensureFamily(family) {
    if (!reviewerStats.has(family)) {
      reviewerStats.set(family, {
        reviewCount: 0,
        firstPassOpportunities: 0,
        firstPassApprove: 0,
        fixRequested: 0,
        fixConverged: 0,
        avoidedFix: 0,
      });
    }
    return reviewerStats.get(family);
  }

  for (const taskEvents of byTask.values()) {
    const reviews = taskEvents.filter((e) => e.event.startsWith("reviewed ->"));
    if (reviews.length === 0) continue;

    const fixes = taskEvents.filter((e) => /^fix(?: .+)? attempt \d+/.test(e.event));

    for (let i = 0; i < reviews.length; i++) {
      const ev = reviews[i];
      const tagMatch = REVIEWER_TAG_RE.exec(ev.event);
      const agent = tagMatch ? tagMatch[1] : "unknown";
      const isCodingEligible = Boolean(tagMatch?.[2]);
      const family = extractReviewerFamily(agent);
      const s = ensureFamily(family);
      s.reviewCount++;

      const isApprove = ev.event.startsWith("reviewed -> APPROVE");
      const isFix = ev.event.startsWith("reviewed -> FIX");

      if (i === 0) {
        s.firstPassOpportunities++;
        if (isApprove) {
          s.firstPassApprove++;
          const firstReviewIdx = taskEvents.indexOf(ev);
          const hasFixBefore = fixes.some((f) => taskEvents.indexOf(f) < firstReviewIdx);
          if (!hasFixBefore && isCodingEligible) s.avoidedFix++;
        }
      }
      if (isFix) {
        s.fixRequested++;
        const fixIdx = taskEvents.indexOf(ev);
        const laterApproveIdx = reviews.findIndex(
          (r, j) =>
            j > i &&
            r.event.startsWith("reviewed -> APPROVE") &&
            !reviews.slice(i + 1, j).some((rb) => rb.event.startsWith("reviewed -> BLOCK"))
        );
        if (laterApproveIdx >= 0) {
          const qualifyingApprove = reviews[laterApproveIdx];
          const approveIdx = taskEvents.indexOf(qualifyingApprove);
          const freshSpawnBetween = taskEvents.some(
            (e, ei) =>
              ei > fixIdx && ei < approveIdx &&
              (e.event === "spawned" || e.event.startsWith("spawned "))
          );
          if (!freshSpawnBetween) {
            const nextReviewTaskIdx = laterApproveIdx + 1 < reviews.length
              ? taskEvents.indexOf(reviews[laterApproveIdx + 1])
              : taskEvents.length;
            const nextSpawnAfterApprove = taskEvents.findIndex(
              (e, ei) => ei > approveIdx && (e.event === "spawned" || e.event.startsWith("spawned "))
            );
            const mergeUpperBound = nextSpawnAfterApprove >= 0
              ? Math.min(nextReviewTaskIdx, nextSpawnAfterApprove)
              : nextReviewTaskIdx;
            const mergedAfterApprove = taskEvents.some(
              (e, ei) =>
                (e.event === "merged" || e.event.startsWith("merged ")) &&
                ei > approveIdx &&
                ei < mergeUpperBound
            );
            if (mergedAfterApprove) s.fixConverged++;
          }
        }
      }
    }
  }

  const result = Object.create(null);
  for (const [family, s] of reviewerStats) {
    result[family] = {
      reviewCount: s.reviewCount,
      firstPassApproveRate:
        s.firstPassOpportunities > 0
          ? Math.round((s.firstPassApprove / s.firstPassOpportunities) * 1000) / 10
          : null,
      fixConvergenceRate:
        s.fixRequested > 0 ? Math.round((s.fixConverged / s.fixRequested) * 1000) / 10 : null,
      avoidedFix: s.avoidedFix,
    };
  }
  return result;
}

export function evalMetrics({ logPath, boardPath, repo, json, byReviewer } = {}) {
  let text;
  try {
    text = fs.readFileSync(logPath, "utf8");
  } catch {
    process.stderr.write(`error: cannot read log file: ${logPath}\n`);
    process.exit(1);
  }
  let boardRows = [];
  if (boardPath) {
    try {
      boardRows = parseBoard(fs.readFileSync(boardPath, "utf8"));
    } catch {
      process.stderr.write(`error: cannot read board file: ${boardPath}\n`);
      process.exit(1);
    }
  }
  const events = parseLog(text);
  const nonBlankLines = text.split("\n").filter((l) => l.trim()).length;
  if (events.length === 0 && nonBlankLines > 0) {
    process.stderr.write(
      `error: 0 events parsed from ${nonBlankLines} non-blank line(s) — verify log contains work-loop events\n`
    );
    process.exit(1);
  }
  const metrics = computeMetrics(events, { repo, boardRows });
  const entries = Object.entries(metrics);
  if (entries.length === 0 && repo) {
    process.stderr.write(`warning: no events for repo ${repo}\n`);
  }

  if (byReviewer) {
    const reviewerMetrics = computeReviewerMetrics(events, { repo });
    if (json) {
      console.log(JSON.stringify({ metrics, reviewerMetrics }, null, 2));
    } else {
      if (entries.length === 0 && !repo) console.log("No events found.");
      for (const [r, m] of entries) {
        console.log(`\nRepo: ${r}  (${m.taskCount} tasks)`);
        console.log(`  First-pass APPROVE rate:    ${m.firstPassApproveRate != null ? m.firstPassApproveRate + "%" : "n/a"}`);
        console.log(`  Fix runs per merged PR:     ${m.fixRunsPerMergedPR ?? "n/a"}`);
        console.log(`  Fix convergence rate:       ${m.fixConvergenceRate != null ? m.fixConvergenceRate + "%" : "n/a"}`);
        console.log(`  Rescope rate:               ${m.rescopeRate != null ? m.rescopeRate + "%" : "n/a"}`);
        console.log(
          `  Median time-to-merge:       ${m.medianTimeToMergeMinutes != null ? m.medianTimeToMergeMinutes + " min" : "n/a"}`
        );
      }
      const rvEntries = Object.entries(reviewerMetrics);
      if (rvEntries.length > 0) {
        console.log("\nBy Reviewer Family:");
        for (const [family, s] of rvEntries) {
          console.log(`  ${family}:`);
          console.log(`    Reviews:               ${s.reviewCount}`);
          console.log(`    First-pass APPROVE:    ${s.firstPassApproveRate != null ? s.firstPassApproveRate + "%" : "n/a"}`);
          console.log(`    Fix convergence rate:  ${s.fixConvergenceRate != null ? s.fixConvergenceRate + "%" : "n/a"}`);
          console.log(`    Avoided-fix count:     ${s.avoidedFix}`);
        }
      }
    }
    return;
  }

  if (json) {
    console.log(JSON.stringify(metrics, null, 2));
  } else {
    if (entries.length === 0) {
      if (!repo) console.log("No events found.");
      return;
    }
    for (const [r, m] of entries) {
      console.log(`\nRepo: ${r}  (${m.taskCount} tasks)`);
      console.log(`  First-pass APPROVE rate:    ${m.firstPassApproveRate != null ? m.firstPassApproveRate + "%" : "n/a"}`);
      console.log(`  Fix runs per merged PR:     ${m.fixRunsPerMergedPR ?? "n/a"}`);
      console.log(`  Fix convergence rate:       ${m.fixConvergenceRate != null ? m.fixConvergenceRate + "%" : "n/a"}`);
      console.log(`  Rescope rate:               ${m.rescopeRate != null ? m.rescopeRate + "%" : "n/a"}`);
      console.log(
        `  Median time-to-merge:       ${m.medianTimeToMergeMinutes != null ? m.medianTimeToMergeMinutes + " min" : "n/a"}`
      );
    }
  }
}
