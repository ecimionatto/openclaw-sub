import { execSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export function validatePort(port) {
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`Invalid port: ${port}. Must be an integer between 1 and 65535.`);
  }
  return n;
}

export function createAuthChecker({ username, password }) {
  const expected = "Basic " + Buffer.from(`${username}:${password}`).toString("base64");
  return (authHeader) => typeof authHeader === "string" && authHeader === expected;
}

function shellQuote(p) {
  return "'" + String(p).replace(/'/g, "'\\''") + "'";
}

function systemdEscapePath(p) {
  const escaped = String(p)
    .replace(/\\/g, () => "\\\\")
    .replace(/"/g, () => '\\"')
    .replace(/\$/g, () => "\\$")
    .replace(/%/g, () => "%%");
  return `"${escaped}"`;
}

export function createLanProxyHandler({ username, password, targetPort }) {
  const expected = "Basic " + Buffer.from(`${username}:${password}`).toString("base64");
  return function handler(req, res) {
    if (req.headers.authorization !== expected) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="clawsub Phoenix"', "Content-Type": "text/plain" });
      res.end("Unauthorized");
      return;
    }
    if (req.url === "/" || req.url === "/summary") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>clawsub</title></head>' +
        '<body><h1>clawsub Phoenix Dashboard</h1>' +
        '<p><a href="/app">Open full Phoenix UI</a></p>' +
        "</body></html>"
      );
      return;
    }
    const fwdHeaders = Object.assign({}, req.headers);
    delete fwdHeaders.authorization;
    fwdHeaders.host = "127.0.0.1";
    const opts = { host: "127.0.0.1", port: targetPort, path: req.url, method: req.method, headers: fwdHeaders };
    const proxy = http.request(opts, (pr) => {
      res.writeHead(pr.statusCode, pr.headers);
      pr.pipe(res);
    });
    proxy.on("error", () => { res.writeHead(502); res.end("Bad Gateway"); });
    req.pipe(proxy);
  };
}

export function generateLanProxyScript() {
  return `#!/usr/bin/env node
import http from "node:http";

const user = process.env.CLAWSUB_PROXY_USER;
const pass = process.env.CLAWSUB_PROXY_PASS;
const targetPort = Number(process.env.CLAWSUB_PHOENIX_PORT) || 6006;
const listenPort = Number(process.env.CLAWSUB_LAN_PORT) || 6007;

if (!user || !pass) {
  process.stderr.write("CLAWSUB_PROXY_USER and CLAWSUB_PROXY_PASS must be set\\n");
  process.exit(1);
}

const expected = "Basic " + Buffer.from(user + ":" + pass).toString("base64");

http.createServer((req, res) => {
  if (req.headers.authorization !== expected) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="clawsub Phoenix"', "Content-Type": "text/plain" });
    res.end("Unauthorized");
    return;
  }
  if (req.url === "/" || req.url === "/summary") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!DOCTYPE html><html><head><meta charset=\\"UTF-8\\"><title>clawsub</title></head><body><h1>clawsub Phoenix Dashboard</h1><p><a href=\\"/app\\">Open full Phoenix UI</a></p></body></html>");
    return;
  }
  const fwdHeaders = Object.assign({}, req.headers);
  delete fwdHeaders.authorization;
  fwdHeaders.host = "127.0.0.1";
  const opts = { host: "127.0.0.1", port: targetPort, path: req.url, method: req.method, headers: fwdHeaders };
  const proxy = http.request(opts, (pr) => {
    res.writeHead(pr.statusCode, pr.headers);
    pr.pipe(res);
  });
  proxy.on("error", () => { res.writeHead(502); res.end("Bad Gateway"); });
  req.pipe(proxy);
}).listen(listenPort, "0.0.0.0", () => {
  process.stdout.write("clawsub LAN proxy listening on 0.0.0.0:" + listenPort + "\\n");
});
`;
}

export function generatePhoenixVenvCommands({ homeDir = os.homedir() } = {}) {
  const venvDir = path.join(homeDir, ".local", "share", "clawsub", "phoenix-venv");
  const pythonBin = path.join(venvDir, "bin", "python");
  return [
    "python3 -c 'import venv' 2>/dev/null || sudo apt-get install -y python3-venv python3-pip",
    `python3 -m venv ${shellQuote(venvDir)}`,
    `${shellQuote(pythonBin)} -m pip install --quiet arize-phoenix opentelemetry-sdk opentelemetry-exporter-otlp`,
  ];
}

export function generatePhoenixSystemdUnit({ homeDir = os.homedir(), port = 6006 } = {}) {
  const venvDir = path.join(homeDir, ".local", "share", "clawsub", "phoenix-venv");
  const pythonBin = path.join(venvDir, "bin", "python");
  return `[Unit]
Description=Phoenix Observability Server (clawsub)
After=network.target

[Service]
Type=simple
ExecStart=${systemdEscapePath(pythonBin)} -m phoenix.server.main --host 127.0.0.1 --port ${port}
Restart=on-failure
RestartSec=5
Environment=HOME=${systemdEscapePath(homeDir)}

[Install]
WantedBy=default.target
`;
}

export function generateLanProxySystemdUnit({ homeDir = os.homedir(), port = 6007, phoenixPort = 6006, username, password, nodeBin = process.execPath } = {}) {
  const resolvedUsername = username || "clawsub";
  const resolvedPassword = password || crypto.randomBytes(12).toString("base64url");
  const proxyScriptPath = path.join(homeDir, ".local", "share", "clawsub", "lan-proxy.mjs");
  const credsPath = path.join(homeDir, ".local", "share", "clawsub", "proxy-creds");
  const unit = `[Unit]
Description=Phoenix LAN Proxy - authenticated dashboard (clawsub)
After=network.target clawsub-phoenix.service

[Service]
Type=simple
ExecStart=${systemdEscapePath(nodeBin)} ${systemdEscapePath(proxyScriptPath)}
Restart=on-failure
RestartSec=5
EnvironmentFile=${systemdEscapePath(credsPath)}
Environment=CLAWSUB_PHOENIX_PORT=${phoenixPort}
Environment=CLAWSUB_LAN_PORT=${port}

[Install]
WantedBy=default.target
`;
  return { unit, username: resolvedUsername, password: resolvedPassword, proxyScriptPath, credsPath };
}

export function checkUfwStatus({ runner } = {}) {
  const spawnRun = runner || ((cmd) => spawnSync("sh", ["-c", cmd], { encoding: "utf8" }));
  try {
    const result = spawnRun("ufw status");
    const stdout = typeof result === "string" ? result : (result.stdout || "");
    const stderr = typeof result === "string" ? "" : (result.stderr || "");
    if (stdout.includes("Status: active")) return "active";
    if (stdout.includes("Status: inactive")) return "inactive";
    if (stderr.includes("ermission") || stderr.includes("root") || stderr.includes("sudo")) return "unknown";
    if (!stdout.trim() && !stderr.trim()) return "unknown";
    return "inactive";
  } catch {
    return "unknown";
  }
}

export function checkUfwActive({ runner } = {}) {
  return checkUfwStatus({ runner }) === "active";
}

export function installPhoenixAddon({ homeDir, port = 6006, lanPort = 6007, lan = false, dryRun = false, runner, ufwRunner } = {}) {
  const resolvedHome = homeDir || os.homedir();
  const venvCmds = generatePhoenixVenvCommands({ homeDir: resolvedHome });
  const phoenixUnit = generatePhoenixSystemdUnit({ homeDir: resolvedHome, port });
  const { unit: lanUnit, username, password, proxyScriptPath, credsPath } = generateLanProxySystemdUnit({
    homeDir: resolvedHome,
    port: lanPort,
    phoenixPort: port,
  });

  const systemdDir = path.join(resolvedHome, ".config", "systemd", "user");
  const phoenixServicePath = path.join(systemdDir, "clawsub-phoenix.service");
  const lanServicePath = path.join(systemdDir, "clawsub-phoenix-lan.service");

  const ufwStatus = checkUfwStatus({ runner: ufwRunner });
  const ufwActive = ufwStatus === "active";
  const ufwCmd = lan && ufwActive ? `ufw allow ${lanPort}/tcp comment 'clawsub Phoenix LAN dashboard'` : null;

  const proxyScript = generateLanProxyScript();

  const steps = [
    ...venvCmds.map((cmd) => ({ type: "shell", cmd })),
    { type: "write", path: phoenixServicePath, content: phoenixUnit },
    ...(lan ? [
      { type: "write-creds", path: credsPath, content: `CLAWSUB_PROXY_USER=${username}\nCLAWSUB_PROXY_PASS=${password}\n` },
      { type: "write", path: proxyScriptPath, content: proxyScript },
      { type: "write", path: lanServicePath, content: lanUnit },
    ] : []),
    { type: "shell", cmd: "systemctl --user daemon-reload" },
    { type: "shell", cmd: "systemctl --user enable --now clawsub-phoenix.service" },
    ...(lan ? [{ type: "shell", cmd: "systemctl --user enable --now clawsub-phoenix-lan.service" }] : []),
  ];

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      steps,
      phoenixUnit,
      lanUnit: lan ? lanUnit : null,
      credentials: lan ? { username, password } : null,
      ufwStatus,
      ufwActive,
      ufwCmd: lan && ufwActive ? ufwCmd : null,
    };
  }

  const shellRun = runner || ((cmd) => execSync(cmd, { stdio: "inherit" }));
  const executed = [];

  for (const step of steps) {
    if (step.type === "shell") {
      try {
        shellRun(step.cmd);
        executed.push({ ...step, ok: true });
      } catch (err) {
        executed.push({ ...step, ok: false, error: err.message });
        return { ok: false, executed, error: `Failed: ${step.cmd}` };
      }
    } else if (step.type === "write") {
      try {
        fs.mkdirSync(path.dirname(step.path), { recursive: true });
        fs.writeFileSync(step.path, step.content, "utf8");
        executed.push({ ...step, ok: true });
      } catch (err) {
        executed.push({ ...step, ok: false, error: err.message });
        return { ok: false, executed, error: `Failed to write: ${step.path}` };
      }
    } else if (step.type === "write-creds") {
      try {
        fs.mkdirSync(path.dirname(step.path), { recursive: true });
        fs.writeFileSync(step.path, step.content, { encoding: "utf8", mode: 0o600 });
        executed.push({ ...step, ok: true });
      } catch (err) {
        executed.push({ ...step, ok: false, error: err.message });
        return { ok: false, executed, error: `Failed to write credentials: ${step.path}` };
      }
    }
  }

  return {
    ok: true,
    executed,
    phoenixUnit,
    lanUnit: lan ? lanUnit : null,
    credentials: lan ? { username, password } : null,
    ufwStatus,
    ufwActive,
    ufwCmd,
  };
}
