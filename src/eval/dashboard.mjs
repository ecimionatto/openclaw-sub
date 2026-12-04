import fs from "node:fs";
import path from "node:path";

export function parsePRLog(logContent) {
  const prs = { active: [], queued: [], merged: [] };
  const lines = logContent.split("\n").filter(Boolean);
  for (const line of lines) {
    const m = line.match(/task:(\S+)\s+(\w+)/);
    if (!m) continue;
    const taskId = m[1];
    const event = m[2];
    if (event === "spawned") {
      prs.queued.push(taskId);
    } else if (event === "opened") {
      const qi = prs.queued.indexOf(taskId);
      if (qi !== -1) prs.queued.splice(qi, 1);
      prs.active.push(taskId);
    } else if (event === "merged") {
      const ai = prs.active.indexOf(taskId);
      if (ai !== -1) prs.active.splice(ai, 1);
      prs.merged.push(taskId);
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
  const kpiCards = [
    { label: "Active PRs", value: String(prs.active?.length ?? kpis.activePRs ?? 0), icon: "🔄" },
    { label: "Queued Tasks", value: String(prs.queued?.length ?? kpis.queuedTasks ?? 0), icon: "⏳" },
    { label: "Merged Today", value: String(prs.merged?.length ?? kpis.mergedToday ?? 0), icon: "✅" },
    { label: "Spans (1h)", value: String(spans.length ?? kpis.recentSpans ?? 0), icon: "📊" },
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
    (prs.active || []).map((id) => `<li class="pr-item pr-active">${id}</li>`).join("") +
    (prs.queued || []).map((id) => `<li class="pr-item pr-queued">${id}</li>`).join("") +
    (prs.merged || []).map((id) => `<li class="pr-item pr-merged">${id}</li>`).join("");

  const spansHtml = (spans || [])
    .slice(0, 10)
    .map(
      (s) =>
        `<li class="span-item"><span class="span-name">${s.name ?? s}</span>${
          s.duration ? `<span class="span-dur">${s.duration}ms</span>` : ""
        }</li>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
  <title>${title}</title>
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
    body { background: var(--bg); color: var(--text); font-family: system-ui, sans-serif; padding: var(--gap); min-height: 100vh; }
    h1 { font-size: 1.1rem; color: var(--text-muted); margin-bottom: var(--gap); }
    .kpi-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: var(--gap); margin-bottom: var(--gap); }
    .kpi-card { background: var(--card-bg); border-radius: var(--radius); padding: 16px; display: flex; flex-direction: column; align-items: center; gap: 4px; }
    .kpi-icon { font-size: 1.5rem; }
    .kpi-value { font-size: 1.8rem; font-weight: 700; color: var(--accent); }
    .kpi-label { font-size: 0.75rem; color: var(--text-muted); text-align: center; }
    .section { background: var(--card-bg); border-radius: var(--radius); padding: 16px; margin-bottom: var(--gap); }
    .section h2 { font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); margin-bottom: 8px; }
    ul { list-style: none; }
    .pr-item { padding: 6px 0; font-size: 0.9rem; border-bottom: 1px solid rgba(148,163,184,0.1); }
    .pr-active::before { content: "🔄 "; }
    .pr-queued::before { content: "⏳ "; }
    .pr-merged::before { content: "✅ "; }
    .span-item { display: flex; justify-content: space-between; padding: 5px 0; font-size: 0.85rem; border-bottom: 1px solid rgba(148,163,184,0.1); }
    .span-dur { color: var(--text-muted); }
    .phoenix-link { display: block; background: var(--accent); color: white; text-decoration: none; text-align: center; padding: 14px; border-radius: var(--radius); font-weight: 600; margin-bottom: var(--gap); }
    .empty { color: var(--text-muted); font-size: 0.85rem; }
    @media (min-width: 480px) { .kpi-grid { grid-template-columns: repeat(4, 1fr); } }
  </style>
</head>
<body>
  <h1>🦞 ${title}</h1>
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
  <a class="phoenix-link" href="${phoenixUrl}" target="_blank" rel="noopener">Open Full Phoenix UI →</a>
</body>
</html>`;
}

export function renderDashboard({ logPath, boardPath, outputPath, phoenixUrl } = {}) {
  void boardPath;
  let prs = { active: [], queued: [], merged: [] };

  if (logPath) {
    try {
      const logContent = fs.readFileSync(logPath, "utf8");
      prs = parsePRLog(logContent);
    } catch {}
  }

  const html = renderDashboardHtml({ prs, phoenixUrl });

  if (outputPath) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, html, "utf8");
    return { ok: true, outputPath, html };
  }

  return { ok: true, html };
}
