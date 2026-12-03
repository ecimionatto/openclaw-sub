import fs from "node:fs";
import { computeMetrics, computeReviewerMetrics, parseBoard, parseLog } from "./metrics.mjs";

function padEnd(str, len) {
  return String(str).padEnd(len);
}

function padStart(str, len) {
  return String(str).padStart(len);
}

function fmt(val, suffix = "") {
  return val != null ? `${val}${suffix}` : "n/a";
}

export function renderDashboard(metrics, reviewerMetrics, { repo } = {}) {
  const lines = [];

  lines.push("=== SDLC Metrics Dashboard ===");
  if (repo) lines.push(`Repo: ${repo}`);

  lines.push("\n--- Per-Repo Summary ---");
  const repoCols = ["Repo", "Tasks", "1st-Pass%", "FixRuns/PR", "FixConv%", "Rescope%", "MedianTTM"];
  lines.push(repoCols.map((c, i) => padEnd(c, [30, 7, 10, 11, 9, 9, 10][i])).join("  "));

  for (const [r, m] of Object.entries(metrics)) {
    lines.push(
      [
        padEnd(r, 30),
        padStart(m.taskCount, 7),
        padStart(fmt(m.firstPassApproveRate, "%"), 10),
        padStart(fmt(m.fixRunsPerMergedPR), 11),
        padStart(fmt(m.fixConvergenceRate, "%"), 9),
        padStart(fmt(m.rescopeRate, "%"), 9),
        padStart(fmt(m.medianTimeToMergeMinutes, " min"), 10),
      ].join("  ")
    );
  }

  if (Object.keys(reviewerMetrics).length > 0) {
    lines.push("\n--- By Reviewer Family ---");
    const rvCols = ["Reviewer", "Reviews", "1st-Pass%", "FixConv%", "QuotaSaved"];
    lines.push(rvCols.map((c, i) => padEnd(c, [18, 8, 10, 9, 11][i])).join("  "));
    for (const [family, s] of Object.entries(reviewerMetrics)) {
      lines.push(
        [
          padEnd(family, 18),
          padStart(s.reviewCount, 8),
          padStart(fmt(s.firstPassApproveRate, "%"), 10),
          padStart(fmt(s.fixConvergenceRate, "%"), 9),
          padStart(s.primaryQuotaSaved, 11),
        ].join("  ")
      );
    }
  }

  return lines.join("\n");
}

export function evalDashboard({ logPath, boardPath, repo, json } = {}) {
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
  const metrics = computeMetrics(events, { repo, boardRows });
  const reviewerMetrics = computeReviewerMetrics(events, { repo });

  if (json) {
    console.log(JSON.stringify({ metrics, reviewerMetrics }, null, 2));
  } else {
    console.log(renderDashboard(metrics, reviewerMetrics, { repo }));
  }
}
