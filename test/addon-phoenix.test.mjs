import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  checkUfwActive,
  checkUfwStatus,
  createAuthChecker,
  generateLanProxyScript,
  generateLanProxySystemdUnit,
  generatePhoenixSystemdUnit,
  generatePhoenixVenvCommands,
  installPhoenixAddon,
  validatePort,
} from "../src/addon-phoenix.mjs";
import { parsePRLog, renderDashboard, renderDashboardHtml } from "../src/eval/dashboard.mjs";

test("validatePort accepts valid ports", () => {
  assert.equal(validatePort(1), 1);
  assert.equal(validatePort(6006), 6006);
  assert.equal(validatePort(65535), 65535);
  assert.equal(validatePort("6007"), 6007);
});

test("validatePort rejects invalid ports", () => {
  assert.throws(() => validatePort(0), /Invalid port/);
  assert.throws(() => validatePort(65536), /Invalid port/);
  assert.throws(() => validatePort(-1), /Invalid port/);
  assert.throws(() => validatePort("abc"), /Invalid port/);
  assert.throws(() => validatePort(6.5), /Invalid port/);
});

test("createAuthChecker returns true for correct credentials", () => {
  const check = createAuthChecker({ username: "alice", password: "secret" });
  const header = "Basic " + Buffer.from("alice:secret").toString("base64");
  assert.equal(check(header), true);
});

test("createAuthChecker returns false for wrong password", () => {
  const check = createAuthChecker({ username: "alice", password: "secret" });
  const header = "Basic " + Buffer.from("alice:wrong").toString("base64");
  assert.equal(check(header), false);
});

test("createAuthChecker returns false for missing header", () => {
  const check = createAuthChecker({ username: "alice", password: "secret" });
  assert.equal(check(undefined), false);
  assert.equal(check(""), false);
  assert.equal(check(null), false);
});

test("createAuthChecker returns false for wrong username", () => {
  const check = createAuthChecker({ username: "alice", password: "secret" });
  const header = "Basic " + Buffer.from("bob:secret").toString("base64");
  assert.equal(check(header), false);
});

test("generateLanProxyScript returns a non-empty Node.js script with auth enforcement", () => {
  const script = generateLanProxyScript();
  assert.ok(typeof script === "string" && script.length > 0, "must return a non-empty string");
  assert.ok(script.includes("CLAWSUB_PROXY_USER"), "must read user from env");
  assert.ok(script.includes("CLAWSUB_PROXY_PASS"), "must read pass from env");
  assert.ok(script.includes("401"), "must send 401 for unauthenticated requests");
  assert.ok(script.includes("WWW-Authenticate"), "must send WWW-Authenticate header");
  assert.ok(script.includes("http.createServer"), "must create HTTP server");
  assert.ok(script.includes("http.request"), "must proxy to Phoenix");
});

test("generatePhoenixVenvCommands returns pip install commands scoped to homeDir", () => {
  const cmds = generatePhoenixVenvCommands({ homeDir: "/tmp/test-home" });
  assert.ok(Array.isArray(cmds));
  assert.ok(cmds.length >= 2);
  assert.ok(cmds[0].includes("/tmp/test-home"), "venv path must be under homeDir");
  assert.ok(cmds.some((c) => c.includes("arize-phoenix")), "must install arize-phoenix");
  assert.ok(!cmds.some((c) => c.includes("/home/ecimio")), "must not hardcode user path");
});

test("generatePhoenixSystemdUnit produces valid unit with correct port and no hardcoded paths", () => {
  const unit = generatePhoenixSystemdUnit({ homeDir: "/tmp/test-home", port: 6006 });
  assert.ok(unit.includes("[Unit]"), "must have [Unit] section");
  assert.ok(unit.includes("[Service]"), "must have [Service] section");
  assert.ok(unit.includes("[Install]"), "must have [Install] section");
  assert.ok(unit.includes("6006"), "must reference port 6006");
  assert.ok(unit.includes("127.0.0.1"), "must bind to localhost");
  assert.ok(unit.includes("/tmp/test-home"), "must use provided homeDir");
  assert.ok(!unit.includes("/home/ecimio"), "must not hardcode user paths");
});

test("generateLanProxySystemdUnit includes credentials and correct port", () => {
  const { unit, username, password } = generateLanProxySystemdUnit({
    homeDir: "/tmp/test-home",
    port: 6007,
    phoenixPort: 6006,
  });
  assert.ok(unit.includes("[Unit]"), "must have [Unit] section");
  assert.ok(unit.includes("6007"), "must reference LAN port");
  assert.ok(typeof username === "string" && username.length > 0, "must have username");
  assert.ok(typeof password === "string" && password.length > 0, "must have password");
  assert.ok(unit.includes("CLAWSUB_PROXY_USER"), "must set user env var");
  assert.ok(unit.includes("CLAWSUB_PROXY_PASS"), "must set pass env var");
  assert.ok(!unit.includes("socat"), "must not use socat");
});

test("generateLanProxySystemdUnit accepts custom username/password", () => {
  const { username, password } = generateLanProxySystemdUnit({
    homeDir: "/tmp/test-home",
    username: "myuser",
    password: "mypass",
  });
  assert.equal(username, "myuser");
  assert.equal(password, "mypass");
});

test("generateLanProxySystemdUnit quotes paths with spaces in systemd ExecStart", () => {
  const { unit } = generateLanProxySystemdUnit({
    homeDir: "/home/my user/with spaces",
    port: 6007,
    nodeBin: "/usr/bin/node",
  });
  assert.ok(unit.includes('"'), "must quote paths containing spaces");
});

test("checkUfwStatus returns inactive when ufw output is inactive", () => {
  const result = checkUfwStatus({ runner: () => "Status: inactive\n" });
  assert.equal(result, "inactive");
});

test("checkUfwStatus returns active when ufw output is active", () => {
  const result = checkUfwStatus({ runner: () => "Status: active\n" });
  assert.equal(result, "active");
});

test("checkUfwStatus returns unknown when runner throws", () => {
  const result = checkUfwStatus({
    runner: () => { throw new Error("ufw not found"); },
  });
  assert.equal(result, "unknown");
});

test("checkUfwStatus returns unknown when stderr indicates permission denied", () => {
  const result = checkUfwStatus({
    runner: () => ({ stdout: "", stderr: "ERROR: You need to be root to run this script" }),
  });
  assert.equal(result, "unknown");
});

test("checkUfwActive returns false when ufw output is inactive", () => {
  const result = checkUfwActive({ runner: () => "Status: inactive\n" });
  assert.equal(result, false);
});

test("checkUfwActive returns true when ufw output is active", () => {
  const result = checkUfwActive({ runner: () => "Status: active\n" });
  assert.equal(result, true);
});

test("checkUfwActive returns false when runner throws", () => {
  const result = checkUfwActive({
    runner: () => { throw new Error("ufw not found"); },
  });
  assert.equal(result, false);
});

test("installPhoenixAddon --dry-run returns steps without executing any commands", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-phoenix-test-"));
  try {
    let executedCmds = 0;
    const result = installPhoenixAddon({
      homeDir: tmpHome,
      port: 6006,
      dryRun: true,
      runner: () => { executedCmds++; },
    });
    assert.equal(executedCmds, 0, "runner must not be called in dry-run");
    assert.equal(result.ok, true);
    assert.equal(result.dryRun, true);
    assert.ok(Array.isArray(result.steps));
    assert.ok(result.steps.length > 0);
    assert.ok(result.steps.some((s) => s.type === "shell" && s.cmd.includes("arize-phoenix")));
    assert.ok(result.steps.some((s) => s.type === "write" && s.path.includes("clawsub-phoenix.service")));
    assert.ok(result.steps.some((s) => s.type === "shell" && s.cmd.includes("systemctl")));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("installPhoenixAddon --dry-run with --lan includes LAN service step, proxy script step, and credentials", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-phoenix-test-"));
  try {
    const result = installPhoenixAddon({
      homeDir: tmpHome,
      lan: true,
      dryRun: true,
      runner: () => "",
    });
    assert.equal(result.ok, true);
    assert.ok(
      result.steps.some((s) => s.type === "write" && s.path.includes("clawsub-phoenix-lan.service")),
      "must include LAN service write step"
    );
    assert.ok(
      result.steps.some((s) => s.type === "write" && s.path.includes("lan-proxy.mjs")),
      "must include proxy script write step"
    );
    assert.ok(result.credentials !== null, "must return credentials when --lan");
    assert.ok(typeof result.credentials.username === "string");
    assert.ok(typeof result.credentials.password === "string");
    assert.ok(result.lanUnit !== null, "must return lanUnit when --lan");
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("installPhoenixAddon --dry-run sets ufwCmd only when UFW active and --lan", () => {
  const activeResult = installPhoenixAddon({
    homeDir: "/tmp/test-home",
    lan: true,
    dryRun: true,
    ufwRunner: () => "Status: active\n",
  });
  assert.ok(activeResult.ufwActive, "should detect UFW as active");
  assert.ok(typeof activeResult.ufwCmd === "string" && activeResult.ufwCmd.startsWith("ufw allow"));

  const inactiveResult = installPhoenixAddon({
    homeDir: "/tmp/test-home",
    lan: true,
    dryRun: true,
    ufwRunner: () => "Status: inactive\n",
  });
  assert.equal(inactiveResult.ufwCmd, null, "ufwCmd must be null when UFW inactive");

  const noLanResult = installPhoenixAddon({
    homeDir: "/tmp/test-home",
    lan: false,
    dryRun: true,
    ufwRunner: () => "Status: active\n",
  });
  assert.equal(noLanResult.ufwCmd, null, "ufwCmd must be null without --lan");
});

test("installPhoenixAddon --dry-run exposes ufwStatus for unknown ufw state", () => {
  const result = installPhoenixAddon({
    homeDir: "/tmp/test-home",
    lan: true,
    dryRun: true,
    ufwRunner: () => ({ stdout: "", stderr: "ERROR: You need to be root" }),
  });
  assert.equal(result.ufwStatus, "unknown", "must expose unknown ufw status");
  assert.equal(result.ufwCmd, null, "ufwCmd must be null when status is unknown");
});

test("parsePRLog correctly tracks PR state from log events", () => {
  const log = [
    "2026-11-26T10:00:00Z repo:org/repo task:T-01 spawned",
    "2026-11-26T10:01:00Z repo:org/repo task:T-01 opened",
    "2026-11-26T10:05:00Z repo:org/repo task:T-01 merged",
    "2026-11-26T11:00:00Z repo:org/repo task:T-02 spawned",
    "2026-11-26T11:01:00Z repo:org/repo task:T-02 opened",
    "2026-11-26T12:00:00Z repo:org/repo task:T-03 spawned",
  ].join("\n");

  const prs = parsePRLog(log);
  assert.deepEqual(prs.merged, ["T-01"]);
  assert.deepEqual(prs.active, ["T-02"]);
  assert.deepEqual(prs.queued, ["T-03"]);
});

test("parsePRLog returns empty lists for empty input", () => {
  const prs = parsePRLog("");
  assert.deepEqual(prs.active, []);
  assert.deepEqual(prs.queued, []);
  assert.deepEqual(prs.merged, []);
});

test("parsePRLog ignores duplicate events for the same task", () => {
  const log = [
    "2026-11-26T10:00:00Z repo:org/repo task:T-01 spawned",
    "2026-11-26T10:00:01Z repo:org/repo task:T-01 spawned",
    "2026-11-26T10:01:00Z repo:org/repo task:T-01 opened",
    "2026-11-26T10:01:30Z repo:org/repo task:T-01 opened",
  ].join("\n");
  const prs = parsePRLog(log);
  assert.equal(prs.active.filter((id) => id === "T-01").length, 1, "must not duplicate active entries");
  assert.equal(prs.queued.filter((id) => id === "T-01").length, 0, "must not remain in queued");
});

test("parsePRLog handles direct queue-to-merge transition without opened event", () => {
  const log = [
    "2026-11-26T10:00:00Z repo:org/repo task:T-10 spawned",
    "2026-11-26T10:05:00Z repo:org/repo task:T-10 merged",
  ].join("\n");
  const prs = parsePRLog(log);
  assert.deepEqual(prs.queued, [], "must remove from queued on direct merge");
  assert.deepEqual(prs.active, [], "must not be in active");
  assert.deepEqual(prs.merged, ["T-10"], "must be in merged");
});

test("parsePRLog counts mergedToday using real time window", () => {
  const now = new Date("2026-11-26T18:00:00Z");
  const log = [
    "2026-11-26T10:00:00Z repo:org/repo task:T-01 spawned",
    "2026-11-26T10:01:00Z repo:org/repo task:T-01 merged",
    "2026-11-25T23:59:00Z repo:org/repo task:T-02 spawned",
    "2026-11-25T23:59:30Z repo:org/repo task:T-02 merged",
  ].join("\n");
  const prs = parsePRLog(log, { now });
  assert.equal(prs.mergedToday, 1, "only today's merge should count");
});

test("renderDashboardHtml returns valid HTML with 4 KPI cards", () => {
  const html = renderDashboardHtml({
    prs: { active: ["CS-1"], queued: ["CS-2"], merged: ["CS-3"] },
    spans: [{ name: "agent.turn", duration: 1200 }],
  });
  assert.ok(html.startsWith("<!DOCTYPE html>"), "must be valid HTML document");
  assert.ok(html.includes("viewport"), "must include viewport meta for mobile");
  const kpiMatches = (html.match(/kpi-card/g) || []).length;
  assert.ok(kpiMatches >= 4, `expected at least 4 kpi-card divs, got ${kpiMatches}`);
  assert.ok(html.includes("CS-1"), "must render active PR");
  assert.ok(html.includes("CS-2"), "must render queued task");
  assert.ok(html.includes("CS-3"), "must render merged PR");
  assert.ok(html.includes("agent.turn"), "must render span names");
  assert.ok(html.includes("phoenix-link"), "must have link to Phoenix UI");
  assert.ok(!html.includes("overflow-x: scroll"), "must not force horizontal scroll");
});

test("renderDashboardHtml escapes HTML in PR IDs, span names, title, and KPI values", () => {
  const html = renderDashboardHtml({
    prs: { active: ["<script>alert(1)</script>"], queued: [], merged: [] },
    spans: [{ name: '<img src=x onerror="alert(1)">', duration: 100 }],
    title: '<b>XSS</b>',
  });
  assert.ok(!html.includes("<script>alert(1)</script>"), "must escape script tags in PR IDs");
  assert.ok(!html.includes('<img src=x onerror="alert(1)">'), "must escape span names");
  assert.ok(html.includes("&lt;script&gt;"), "must have escaped PR ID");
  assert.ok(!html.includes("<b>XSS</b>"), "must escape title");
});

test("renderDashboardHtml rejects non-HTTP phoenix URLs", () => {
  const html = renderDashboardHtml({ phoenixUrl: "javascript:alert(1)" });
  assert.ok(!html.includes("javascript:alert"), "must not allow javascript: URLs");
  assert.ok(html.includes("http://localhost:6006"), "must fall back to safe default URL");
});

test("renderDashboardHtml accepts valid HTTPS phoenix URL", () => {
  const html = renderDashboardHtml({ phoenixUrl: "https://192.168.1.100:6006" });
  assert.ok(html.includes("https://192.168.1.100:6006"), "must allow valid HTTPS URLs");
});

test("renderDashboardHtml includes word-break CSS for long IDs", () => {
  const html = renderDashboardHtml({});
  assert.ok(html.includes("word-break"), "must include word-break CSS");
  assert.ok(html.includes("overflow-wrap"), "must include overflow-wrap CSS");
});

test("renderDashboardHtml dark mode uses CSS custom properties and media query", () => {
  const html = renderDashboardHtml({});
  assert.ok(html.includes("prefers-color-scheme"), "must support prefers-color-scheme media query");
  assert.ok(html.includes("var(--bg)"), "must use CSS variables for theming");
  assert.ok(html.includes("var(--accent)"), "must use accent CSS variable");
});

test("renderDashboardHtml uses provided phoenixUrl in link", () => {
  const html = renderDashboardHtml({ phoenixUrl: "http://192.168.1.100:6006" });
  assert.ok(html.includes("http://192.168.1.100:6006"), "must use provided phoenixUrl");
});

test("renderDashboardHtml shows empty state messages when no data", () => {
  const html = renderDashboardHtml({ prs: {}, spans: [] });
  assert.ok(html.includes("No PR events found"), "must show empty state for PRs");
  assert.ok(html.includes("No spans"), "must show empty state for spans");
});

test("renderDashboard returns error when log file is unreadable", () => {
  const result = renderDashboard({ logPath: "/nonexistent/path/to/log.txt" });
  assert.equal(result.ok, false, "must return ok: false for unreadable log");
  assert.ok(result.error, "must include error message");
  assert.ok(result.error.includes("/nonexistent/path/to/log.txt"), "error must include the path");
});

test("renderDashboard with no log path returns empty dashboard successfully", () => {
  const result = renderDashboard({});
  assert.equal(result.ok, true, "must succeed with no log path");
  assert.ok(result.html, "must return html");
});

test("renderDashboard filters spans to 1h window", () => {
  const now = new Date("2026-11-26T12:00:00Z");
  const spans = [
    { name: "recent-span", duration: 100, timestamp: "2026-11-26T11:30:00Z" },
    { name: "old-span", duration: 200, timestamp: "2026-11-26T10:00:00Z" },
  ];
  const result = renderDashboard({ spans, now });
  assert.equal(result.ok, true);
  assert.ok(result.html.includes("recent-span"), "must include recent span");
  assert.ok(!result.html.includes("old-span"), "must exclude span older than 1h");
});
