import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  checkUfwActive,
  generateLanProxySystemdUnit,
  generatePhoenixSystemdUnit,
  generatePhoenixVenvCommands,
  installPhoenixAddon,
} from "../src/addon-phoenix.mjs";
import { parsePRLog, renderDashboardHtml } from "../src/eval/dashboard.mjs";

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

test("installPhoenixAddon --dry-run with --lan includes LAN service step and credentials", () => {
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
