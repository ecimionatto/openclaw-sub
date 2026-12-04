import fs from "node:fs";
import path from "node:path";

function escHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

function safeHttpUrl(url, fallback = "http://localhost:6006") {
  if (typeof url === "string" && url.startsWith("/")) return url;
  try {
    const u = new URL(String(url));
    return (u.protocol === "http:" || u.protocol === "https:") ? String(url) : fallback;
  } catch { return fallback; }
}

export function parsePRLog(logContent, { now = new Date() } = {}) {
  const prs = { active: [], queued: [], merged: [], mergedToday: 0 };
  const state = new Map();
  const lines = logContent.split("\n").filter(Boolean);
  const todayStart = new Date(now);
  todayStart.setUTCHours(0, 0, 0, 0);

  for (const line of lines) {
    const m = line.match(/^(\S+)\s+repo:(\S+)\s+task:(\S+)\s+(\w+)/);
    if (!m) continue;
    const [, tsStr, repo, taskId, event] = m;
    const key = `${repo}:${taskId}`;
    const ts = new Date(tsStr);
    const prev = state.get(key);

    if (event === "spawned") {
      if (!prev) {
        state.set(key, "queued");
        prs.queued.push(key);
      }
    } else if (event === "opened") {
      if (prev === "queued") {
        prs.queued.splice(prs.queued.indexOf(key), 1);
        prs.active.push(key);
        state.set(key, "active");
      } else if (!prev) {
        prs.active.push(key);
        state.set(key, "active");
      }
    } else if (event === "merged") {
      if (prev !== "merged") {
        if (prev === "queued") prs.queued.splice(prs.queued.indexOf(key), 1);
        else if (prev === "active") prs.active.splice(prs.active.indexOf(key), 1);
        prs.merged.push(key);
        state.set(key, "merged");
        if (!isNaN(ts) && ts >= todayStart && ts <= now) prs.mergedToday++;
      }
    }
  }

  return prs;
}

export function renderDashboardHtml({
  kpis = {},
  prs = {},
  spans = [],
  phoenixUrl = "http://localhost:6006",
  title = "clawsub Dashboard",
} = {}) {
  const safeUrl = safeHttpUrl(phoenixUrl);
  const kpiCards = [
    { label: "Active PRs", value: escHtml(String(prs.active?.length ?? kpis.activePRs ?? 0)), icon: "🔄" },
    { label: "Queued Tasks", value: escHtml(String(prs.queued?.length ?? kpis.queuedTasks ?? 0)), icon: "⏳" },
    { label: "Merged Today", value: escHtml(String(kpis.mergedToday ?? prs.mergedToday ?? prs.merged?.length ?? 0)), icon: "✅" },
    { label: "Spans (1h)", value: escHtml(String(kpis.recentSpans ?? spans.length ?? 0)), icon: "📊" },
  ];

  const kpiHtml = kpiCards
    .map(
      (c) => `
    <div class="kpi-card">
      <span class="kpi-icon">${c.icon}</span>
      <span class="kpi-value">${c.value}</span>
      <span class="kpi-label">${c.label}</span>
    </div>`
    )
    .join("");

  const prHtml =
    (prs.active || []).map((id) => `<li class="pr-item pr-active">${escHtml(id)}</li>`).join("") +
    (prs.queued || []).map((id) => `<li class="pr-item pr-queued">${escHtml(id)}</li>`).join("") +
    (prs.merged || []).map((id) => `<li class="pr-item pr-merged">${escHtml(id)}</li>`).join("");

  const spansHtml = (spans || [])
    .slice(0, 10)
    .map(
      (s) =>
        `<li class="span-item"><span class="span-name">${escHtml(s.name ?? s)}</span>${
          s.duration ? `<span class="span-dur">${escHtml(String(s.duration))}ms</span>` : ""
        }</li>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
  <title>${escHtml(title)}</title>
  <style>
    :root {
      --bg: #0f1117;
      --card-bg: #1a1d2e;
      --accent: #6366f1;
      --text: #e2e8f0;
      --text-muted: #94a3b8;
      --success: #22c55e;
      --warn: #f59e0b;
      --radius: 12px;
      --gap: 12px;
    }
    @media (prefers-color-scheme: light) {
      :root { --bg: #f8fafc; --card-bg: #ffffff; --text: #1e293b; --text-muted: #64748b; }
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: var(--bg); color: var(--text); font-family: system-ui, sans-serif; padding: var(--gap); min-height: 100vh; overflow-x: hidden; max-width: 100%; }
    h1 { font-size: 1.1rem; color: var(--text-muted); margin-bottom: var(--gap); }
    .kpi-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: var(--gap); margin-bottom: var(--gap); }
    .kpi-card { background: var(--card-bg); border-radius: var(--radius); padding: 16px; display: flex; flex-direction: column; align-items: center; gap: 4px; }
    .kpi-icon { font-size: 1.5rem; }
    .kpi-value { font-size: 1.8rem; font-weight: 700; color: var(--accent); }
    .kpi-label { font-size: 0.75rem; color: var(--text-muted); text-align: center; }
    .section { background: var(--card-bg); border-radius: var(--radius); padding: 16px; margin-bottom: var(--gap); }
    .section h2 { font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); margin-bottom: 8px; }
    ul { list-style: none; }
    .pr-item { padding: 6px 0; font-size: 0.9rem; border-bottom: 1px solid rgba(148,163,184,0.1); word-break: break-word; overflow-wrap: break-word; }
    .pr-active::before { content: "🔄 "; }
    .pr-queued::before { content: "⏳ "; }
    .pr-merged::before { content: "✅ "; }
    .span-item { display: flex; justify-content: space-between; padding: 5px 0; font-size: 0.85rem; border-bottom: 1px solid rgba(148,163,184,0.1); min-width: 0; }
    .span-name { word-break: break-word; overflow-wrap: break-word; min-width: 0; flex: 1 1 0; }
    .span-dur { color: var(--text-muted); flex-shrink: 0; margin-left: 8px; }
    .phoenix-link { display: block; background: var(--accent); color: white; text-decoration: none; text-align: center; padding: 14px; border-radius: var(--radius); font-weight: 600; margin-bottom: var(--gap); }
    .empty { color: var(--text-muted); font-size: 0.85rem; }
    @media (min-width: 480px) { .kpi-grid { grid-template-columns: repeat(4, 1fr); } }
  </style>
</head>
<body>
  <h1>🦞 ${escHtml(title)}</h1>
  <div class="kpi-grid">${kpiHtml}
  </div>
  <section class="section">
    <h2>PRs &amp; Tasks</h2>
    <ul>${prHtml || '<li class="empty">No PR events found</li>'}</ul>
  </section>
  <section class="section">
    <h2>Recent OTel Spans</h2>
    <ul>${spansHtml || '<li class="empty">No spans — start Phoenix to collect traces</li>'}</ul>
  </section>
  <a class="phoenix-link" href="${escHtml(safeUrl)}" target="_blank" rel="noopener">Open Full Phoenix UI →</a>
</body>
</html>`;
}

export function renderDashboard({ logPath, boardPath, outputPath, phoenixUrl, spans = [], now = new Date() } = {}) {
  let prs = { active: [], queued: [], merged: [], mergedToday: 0 };

  if (logPath) {
    let logContent;
    try {
      logContent = fs.readFileSync(logPath, "utf8");
    } catch (err) {
      return { ok: false, error: `Cannot read log file ${logPath}: ${err.message}` };
    }
    prs = parsePRLog(logContent, { now });
  }

  if (boardPath) {
    let boardContent;
    try {
      boardContent = fs.readFileSync(boardPath, "utf8");
    } catch (err) {
      return { ok: false, error: `Cannot read board file ${boardPath}: ${err.message}` };
    }
    let board;
    try {
      board = JSON.parse(boardContent);
    } catch (err) {
      return { ok: false, error: `Cannot parse board file ${boardPath}: ${err.message}` };
    }
    if (Array.isArray(board?.tasks)) {
      for (const task of board.tasks) {
        const id = String(task.id);
        // Skip if already tracked by the log (log key is repo:taskId; board key is bare taskId)
        const allTracked = [...prs.active, ...prs.queued, ...prs.merged];
        if (allTracked.some((k) => k === id || k.endsWith(`:${id}`))) continue;
        const qualifiedId = `board:${id}`;
        if (task.status === "active" && !prs.active.includes(qualifiedId)) prs.active.push(qualifiedId);
        else if (task.status === "queued" && !prs.queued.includes(qualifiedId)) prs.queued.push(qualifiedId);
        else if (task.status === "merged" && !prs.merged.includes(qualifiedId)) prs.merged.push(qualifiedId);
      }
    }
  }

  const oneHourAgo = new Date(Number(now) - 60 * 60 * 1000);
  const recentSpans = (spans || []).filter((s) => {
    if (!s.timestamp) return false;
    const t = new Date(s.timestamp);
    return !isNaN(t) && t >= oneHourAgo && t <= now;
  });

  const html = renderDashboardHtml({
    prs,
    spans: recentSpans,
    phoenixUrl,
    kpis: { mergedToday: prs.mergedToday, recentSpans: recentSpans.length },
  });

  if (outputPath) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, html, "utf8");
    return { ok: true, outputPath, html };
  }

  return { ok: true, html };
}
