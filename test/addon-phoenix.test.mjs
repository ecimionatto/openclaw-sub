import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  checkUfwActive,
  checkUfwStatus,
  createAuthChecker,
  createLanProxyHandler,
  generateLanProxyScript,
  generateLanProxySystemdUnit,
  generatePhoenixSystemdUnit,
  generatePhoenixVenvCommands,
  installPhoenixAddon,
  systemdEscapeExecPath,
  systemdEscapeEnvFilePath,
  systemdEscapeEnvValue,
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
  assert.ok(script.includes("delete fwdHeaders.authorization"), "must strip auth header before forwarding");
  assert.ok(script.includes("/summary"), "must serve summary route");
});

test("LAN proxy handler - 401 for missing auth", (_, done) => {
  const mockPhoenix = http.createServer((_req, res) => { res.writeHead(200); res.end("phoenix"); });
  mockPhoenix.listen(0, "127.0.0.1", () => {
    const phoenixPort = mockPhoenix.address().port;
    const handler = createLanProxyHandler({ username: "u", password: "p", targetPort: phoenixPort });
    const proxyServer = http.createServer(handler);
    proxyServer.listen(0, "127.0.0.1", () => {
      const proxyPort = proxyServer.address().port;
      const req = http.request({ host: "127.0.0.1", port: proxyPort, path: "/whatever" }, (res) => {
        assert.equal(res.statusCode, 401);
        proxyServer.close();
        mockPhoenix.close();
        done();
      });
      req.on("error", done);
      req.end();
    });
  });
});

test("LAN proxy handler - 401 for wrong credentials", (_, done) => {
  const mockPhoenix = http.createServer((_req, res) => { res.writeHead(200); res.end("phoenix"); });
  mockPhoenix.listen(0, "127.0.0.1", () => {
    const phoenixPort = mockPhoenix.address().port;
    const handler = createLanProxyHandler({ username: "u", password: "p", targetPort: phoenixPort });
    const proxyServer = http.createServer(handler);
    proxyServer.listen(0, "127.0.0.1", () => {
      const proxyPort = proxyServer.address().port;
      const wrongAuth = "Basic " + Buffer.from("u:wrong").toString("base64");
      const req = http.request({ host: "127.0.0.1", port: proxyPort, path: "/whatever", headers: { authorization: wrongAuth } }, (res) => {
        assert.equal(res.statusCode, 401);
        proxyServer.close();
        mockPhoenix.close();
        done();
      });
      req.on("error", done);
      req.end();
    });
  });
});

test("LAN proxy handler - summary route returns HTML with Phoenix link", (_, done) => {
  const mockPhoenix = http.createServer((_req, res) => { res.writeHead(200); res.end("phoenix"); });
  mockPhoenix.listen(0, "127.0.0.1", () => {
    const phoenixPort = mockPhoenix.address().port;
    const handler = createLanProxyHandler({ username: "u", password: "p", targetPort: phoenixPort });
    const proxyServer = http.createServer(handler);
    proxyServer.listen(0, "127.0.0.1", () => {
      const proxyPort = proxyServer.address().port;
      const auth = "Basic " + Buffer.from("u:p").toString("base64");
      const req = http.request({ host: "127.0.0.1", port: proxyPort, path: "/", headers: { authorization: auth } }, (res) => {
        assert.equal(res.statusCode, 200);
        let body = "";
        res.on("data", (d) => { body += d; });
        res.on("end", () => {
          assert.ok(body.includes("Phoenix"), "summary must mention Phoenix");
          assert.ok(body.includes("/app"), "summary must link to Phoenix UI");
          proxyServer.close();
          mockPhoenix.close();
          done();
        });
      });
      req.on("error", done);
      req.end();
    });
  });
});

test("LAN proxy handler - correct credentials reach Phoenix without auth header", (_, done) => {
  let receivedAuth;
  const mockPhoenix = http.createServer((req, res) => {
    receivedAuth = req.headers.authorization;
    res.writeHead(200);
    res.end("phoenix response");
  });
  mockPhoenix.listen(0, "127.0.0.1", () => {
    const phoenixPort = mockPhoenix.address().port;
    const handler = createLanProxyHandler({ username: "u", password: "p", targetPort: phoenixPort });
    const proxyServer = http.createServer(handler);
    proxyServer.listen(0, "127.0.0.1", () => {
      const proxyPort = proxyServer.address().port;
      const auth = "Basic " + Buffer.from("u:p").toString("base64");
      const req = http.request({ host: "127.0.0.1", port: proxyPort, path: "/traces", headers: { authorization: auth } }, (res) => {
        let body = "";
        res.on("data", (d) => { body += d; });
        res.on("end", () => {
          assert.equal(res.statusCode, 200);
          assert.equal(body, "phoenix response");
          assert.equal(receivedAuth, undefined, "must strip authorization header before forwarding");
          proxyServer.close();
          mockPhoenix.close();
          done();
        });
      });
      req.on("error", done);
      req.end();
    });
  });
});

test("generatePhoenixVenvCommands returns pip install commands scoped to homeDir", () => {
  const cmds = generatePhoenixVenvCommands({ homeDir: "/tmp/test-home" });
  assert.ok(Array.isArray(cmds));
  assert.ok(cmds.length >= 2);
  const argvStr = cmds.flatMap((c) => c.argv || []).join(" ");
  assert.ok(argvStr.includes("/tmp/test-home"), "venv path must be under homeDir");
  assert.ok(argvStr.includes("arize-phoenix"), "must install arize-phoenix");
  assert.ok(!argvStr.includes("/home/ecimio"), "must not hardcode user path");
  assert.ok(argvStr.includes("pip"), "must invoke pip");
  assert.ok(cmds.some((c) => c.type === "ensure-venv-deps" || (c.argv && c.argv.some((a) => a.includes("venv")))), "must check/install venv prerequisite");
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

test("generatePhoenixSystemdUnit escapes special chars in paths", () => {
  const unit = generatePhoenixSystemdUnit({ homeDir: "/home/my$user/with%spaces", port: 6006 });
  assert.ok(!unit.includes("my$user"), "must escape dollar sign — unescaped 'my$user' must not appear");
  assert.ok(!unit.includes("with%spaces"), "must escape percent sign — unescaped '%spaces' must not appear");
});

test("generateLanProxySystemdUnit includes EnvironmentFile for credentials", () => {
  const { unit, username, password, credsPath } = generateLanProxySystemdUnit({
    homeDir: "/tmp/test-home",
    port: 6007,
    phoenixPort: 6006,
  });
  assert.ok(unit.includes("[Unit]"), "must have [Unit] section");
  assert.ok(unit.includes("6007"), "must reference LAN port");
  assert.ok(typeof username === "string" && username.length > 0, "must have username");
  assert.ok(typeof password === "string" && password.length > 0, "must have password");
  assert.ok(unit.includes("EnvironmentFile="), "must use EnvironmentFile for credentials");
  assert.ok(!unit.includes("CLAWSUB_PROXY_USER="), "must not embed user in unit directly");
  assert.ok(!unit.includes("CLAWSUB_PROXY_PASS="), "must not embed pass in unit directly");
  assert.ok(typeof credsPath === "string" && credsPath.length > 0, "must return credsPath");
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

test("generateLanProxySystemdUnit quotes paths with special chars in systemd ExecStart", () => {
  const { unit } = generateLanProxySystemdUnit({
    homeDir: "/home/my user/with spaces",
    port: 6007,
    nodeBin: "/usr/bin/node",
  });
  assert.ok(unit.includes('"'), "must quote paths containing spaces");
});

test("generateLanProxySystemdUnit escapes dollar sign and percent in paths", () => {
  const { unit } = generateLanProxySystemdUnit({
    homeDir: "/home/user$name/dir%test",
    port: 6007,
    nodeBin: "/usr/bin/node",
  });
  assert.ok(!unit.includes("user$name"), "must escape dollar sign — unescaped 'user$name' must not appear");
  assert.ok(!unit.includes("dir%test"), "must escape percent sign — unescaped 'dir%test' must not appear");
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
    assert.ok(result.steps.some((s) => s.type === "exec" && s.argv && s.argv.some((a) => a.includes("arize-phoenix"))));
    assert.ok(result.steps.some((s) => s.type === "write" && s.path.includes("clawsub-phoenix.service")));
    assert.ok(result.steps.some((s) => s.type === "exec" && s.argv && s.argv.includes("systemctl")));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("installPhoenixAddon --dry-run with --lan includes LAN service step, creds file step, and credentials", () => {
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
    assert.ok(
      result.steps.some((s) => s.type === "write-creds" && s.path.includes("proxy-creds")),
      "must include credentials file write step with restricted permissions"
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

test("installPhoenixAddon --dry-run writes creds file with restricted permissions", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-phoenix-test-"));
  try {
    const result = installPhoenixAddon({
      homeDir: tmpHome,
      lan: true,
      dryRun: false,
      runner: () => {},
    });
    assert.equal(result.ok, true);
    const credsStep = result.executed.find((s) => s.type === "write-creds");
    assert.ok(credsStep, "must have executed a write-creds step");
    const stat = fs.statSync(credsStep.path);
    assert.equal(stat.mode & 0o777, 0o600, "creds file must have 0o600 permissions");
    const content = fs.readFileSync(credsStep.path, "utf8");
    assert.ok(content.includes("CLAWSUB_PROXY_USER="), "creds file must contain user");
    assert.ok(content.includes("CLAWSUB_PROXY_PASS="), "creds file must contain pass");
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("parsePRLog correctly tracks PR state from log events (keyed by repo:task)", () => {
  const log = [
    "2026-11-26T10:00:00Z repo:org/repo task:T-01 spawned",
    "2026-11-26T10:01:00Z repo:org/repo task:T-01 opened",
    "2026-11-26T10:05:00Z repo:org/repo task:T-01 merged",
    "2026-11-26T11:00:00Z repo:org/repo task:T-02 spawned",
    "2026-11-26T11:01:00Z repo:org/repo task:T-02 opened",
    "2026-11-26T12:00:00Z repo:org/repo task:T-03 spawned",
  ].join("\n");

  const prs = parsePRLog(log);
  assert.deepEqual(prs.merged, ["org/repo:T-01"]);
  assert.deepEqual(prs.active, ["org/repo:T-02"]);
  assert.deepEqual(prs.queued, ["org/repo:T-03"]);
});

test("parsePRLog keeps identical task IDs from different repos separate", () => {
  const log = [
    "2026-11-26T10:00:00Z repo:org/repo-a task:T-01 spawned",
    "2026-11-26T10:01:00Z repo:org/repo-a task:T-01 opened",
    "2026-11-26T10:00:00Z repo:org/repo-b task:T-01 spawned",
    "2026-11-26T10:01:00Z repo:org/repo-b task:T-01 opened",
  ].join("\n");
  const prs = parsePRLog(log);
  assert.equal(prs.active.length, 2, "must track T-01 from two different repos as separate entries");
  assert.ok(prs.active.includes("org/repo-a:T-01"), "must include repo-a entry");
  assert.ok(prs.active.includes("org/repo-b:T-01"), "must include repo-b entry");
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
  assert.equal(prs.active.filter((id) => id === "org/repo:T-01").length, 1, "must not duplicate active entries");
  assert.equal(prs.queued.filter((id) => id === "org/repo:T-01").length, 0, "must not remain in queued");
});

test("parsePRLog handles direct queue-to-merge transition without opened event", () => {
  const log = [
    "2026-11-26T10:00:00Z repo:org/repo task:T-10 spawned",
    "2026-11-26T10:05:00Z repo:org/repo task:T-10 merged",
  ].join("\n");
  const prs = parsePRLog(log);
  assert.deepEqual(prs.queued, [], "must remove from queued on direct merge");
  assert.deepEqual(prs.active, [], "must not be in active");
  assert.deepEqual(prs.merged, ["org/repo:T-10"], "must be in merged");
});

test("parsePRLog counts mergedToday using real time window and excludes future merges", () => {
  const now = new Date("2026-11-26T18:00:00Z");
  const log = [
    "2026-11-26T10:00:00Z repo:org/repo task:T-01 spawned",
    "2026-11-26T10:01:00Z repo:org/repo task:T-01 merged",
    "2026-11-25T23:59:00Z repo:org/repo task:T-02 spawned",
    "2026-11-25T23:59:30Z repo:org/repo task:T-02 merged",
    "2026-11-26T20:00:00Z repo:org/repo task:T-03 spawned",
    "2026-11-26T20:01:00Z repo:org/repo task:T-03 merged",
  ].join("\n");
  const prs = parsePRLog(log, { now });
  assert.equal(prs.mergedToday, 1, "only today's merge within [todayStart, now] should count — not yesterday's or future");
});

test("parsePRLog mergedToday includes exact UTC midnight, oneHourAgo, and now boundaries", () => {
  const now = new Date("2026-11-26T18:00:00Z");
  const midnight = new Date("2026-11-26T00:00:00Z");
  const oneHourAgo = new Date("2026-11-26T17:00:00Z");
  const justBefore = new Date("2026-11-25T23:59:59.999Z");
  const justAfter = new Date("2026-11-26T18:00:00.001Z");
  const log = [
    `${midnight.toISOString()} repo:org/repo task:T-midnight spawned`,
    `${midnight.toISOString()} repo:org/repo task:T-midnight merged`,
    `${oneHourAgo.toISOString()} repo:org/repo task:T-hour spawned`,
    `${oneHourAgo.toISOString()} repo:org/repo task:T-hour merged`,
    `${now.toISOString()} repo:org/repo task:T-now spawned`,
    `${now.toISOString()} repo:org/repo task:T-now merged`,
    `${justBefore.toISOString()} repo:org/repo task:T-before spawned`,
    `${justBefore.toISOString()} repo:org/repo task:T-before merged`,
    `${justAfter.toISOString()} repo:org/repo task:T-after spawned`,
    `${justAfter.toISOString()} repo:org/repo task:T-after merged`,
  ].join("\n");
  const prs = parsePRLog(log, { now });
  assert.equal(prs.mergedToday, 3, "UTC midnight, oneHourAgo, and now are all within [todayStart, now]");
});

test("createLanProxyHandler enforces Basic auth, serves summary with spans, and strips auth before proxying", async () => {
  const stubSpans = [{ name: "agent.turn", duration: 500 }];
  let stubReceivedAuth = null;
  const stubPhoenix = http.createServer((req, res) => {
    stubReceivedAuth = req.headers.authorization;
    if (req.url.startsWith("/api/v1/spans")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: stubSpans }));
    } else {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>Phoenix UI</html>");
    }
  });
  await new Promise((r) => stubPhoenix.listen(0, "127.0.0.1", r));
  const stubPort = stubPhoenix.address().port;

  const handler = createLanProxyHandler({ username: "user", password: "s3cr3t", targetPort: stubPort });
  const proxy = http.createServer(handler);
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  const proxyPort = proxy.address().port;

  const base = `http://127.0.0.1:${proxyPort}`;
  const correctCreds = "Basic " + Buffer.from("user:s3cr3t").toString("base64");
  const wrongCreds = "Basic " + Buffer.from("user:wrong").toString("base64");

  try {
    // No auth → 401
    const r1 = await fetch(`${base}/`);
    assert.equal(r1.status, 401, "must reject unauthenticated requests");

    // Wrong password → 401
    const r2 = await fetch(`${base}/`, { headers: { authorization: wrongCreds } });
    assert.equal(r2.status, 401, "must reject wrong credentials");

    // /summary with correct auth → 200 HTML dashboard with span data
    const r3 = await fetch(`${base}/summary`, { headers: { authorization: correctCreds } });
    assert.equal(r3.status, 200, "must serve summary with valid auth");
    const html = await r3.text();
    assert.ok(html.includes("<!DOCTYPE html>"), "summary must be a full HTML document");
    assert.ok(html.includes("agent.turn"), "summary must include span data fetched from Phoenix");

    // /app with correct auth must proxy to Phoenix and strip the Authorization header
    stubReceivedAuth = null;
    const r4 = await fetch(`${base}/app`, { headers: { authorization: correctCreds } });
    assert.equal(r4.status, 200, "must proxy /app to Phoenix");
    assert.ok(!stubReceivedAuth, "must strip Authorization before forwarding to Phoenix");
  } finally {
    await new Promise((r) => proxy.close(r));
    await new Promise((r) => stubPhoenix.close(r));
  }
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

test("renderDashboardHtml includes word-break and overflow-x:hidden for narrow viewport", () => {
  const longId = "org/very-long-repository-name-that-exceeds-screen:TASK-" + "X".repeat(60);
  const longSpanName = "agent.operation." + "y".repeat(80);
  const html = renderDashboardHtml({
    prs: { active: [longId], queued: [], merged: [] },
    spans: [{ name: longSpanName, duration: 100 }],
  });
  assert.ok(html.includes("word-break"), "must include word-break CSS");
  assert.ok(html.includes("overflow-wrap"), "must include overflow-wrap CSS");
  assert.ok(html.includes("overflow-x: hidden"), "body must have overflow-x: hidden to prevent horizontal scroll at narrow viewport");
  assert.ok(html.includes(longId.replace(/</g, "&lt;").replace(/>/g, "&gt;") || longId), "must render long IDs");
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

test("renderDashboard filters spans to 1h window and excludes future spans", () => {
  const now = new Date("2026-11-26T12:00:00Z");
  const spans = [
    { name: "recent-span", duration: 100, timestamp: "2026-11-26T11:30:00Z" },
    { name: "old-span", duration: 200, timestamp: "2026-11-26T10:00:00Z" },
    { name: "future-span", duration: 50, timestamp: "2026-11-26T13:00:00Z" },
    { name: "undated-span", duration: 75 },
  ];
  const result = renderDashboard({ spans, now });
  assert.equal(result.ok, true);
  assert.ok(result.html.includes("recent-span"), "must include recent span");
  assert.ok(!result.html.includes("old-span"), "must exclude span older than 1h");
  assert.ok(!result.html.includes("future-span"), "must exclude future span");
  assert.ok(!result.html.includes("undated-span"), "must exclude undated span");
});

test("renderDashboard loads boardPath fixture and merges tasks into dashboard", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-board-test-"));
  try {
    const boardPath = path.join(tmpDir, "board.json");
    fs.writeFileSync(boardPath, JSON.stringify({
      tasks: [
        { id: "BOARD-1", status: "active" },
        { id: "BOARD-2", status: "queued" },
        { id: "BOARD-3", status: "merged" },
      ]
    }), "utf8");
    const result = renderDashboard({ boardPath });
    assert.equal(result.ok, true);
    assert.ok(result.html.includes("BOARD-1"), "must render active task from board");
    assert.ok(result.html.includes("BOARD-2"), "must render queued task from board");
    assert.ok(result.html.includes("BOARD-3"), "must render merged task from board");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("renderDashboard returns error when board file is unreadable", () => {
  const result = renderDashboard({ boardPath: "/nonexistent/board.json" });
  assert.equal(result.ok, false);
  assert.ok(result.error.includes("/nonexistent/board.json"));
});

test("renderDashboard returns error when board file is invalid JSON", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-board-test-"));
  try {
    const boardPath = path.join(tmpDir, "board.json");
    fs.writeFileSync(boardPath, "not json", "utf8");
    const result = renderDashboard({ boardPath });
    assert.equal(result.ok, false);
    assert.ok(result.error.includes("Cannot parse board file"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
