import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { renderDashboardHtml } from "./eval/dashboard.mjs";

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

// ExecStart= path: $$ for literal $, %% for %, wrap in double-quoted token
export function systemdEscapeExecPath(p) {
  const s = String(p)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "$$$$")
    .replace(/%/g, "%%");
  return `"${s}"`;
}

// Environment=VAR=VALUE: \$ for literal $, %% for %, wrap in double quotes
export function systemdEscapeEnvValue(v) {
  const s = String(v)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "\\$")
    .replace(/%/g, "%%");
  return `"${s}"`;
}

// EnvironmentFile= path: $$ for literal $, %% for %, wrap in double quotes
export function systemdEscapeEnvFilePath(p) {
  const s = String(p)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "$$$$")
    .replace(/%/g, "%%");
  return `"${s}"`;
}

// Synchronously probe a URL using a child Node process; returns true when server responds.
function waitForHttpSync(url, timeoutSecs = 10, { httpChecker } = {}) {
  if (httpChecker) return httpChecker(url, timeoutSecs);
  const deadline = Date.now() + timeoutSecs * 1000;
  while (Date.now() < deadline) {
    const r = spawnSync(
      process.execPath,
      ["-e", `require("http").get(process.env.U,(r)=>process.exit(r.statusCode<500?0:1)).on("error",()=>process.exit(1))`],
      { env: { ...process.env, U: url }, timeout: 1500 }
    );
    if (r.status === 0) return true;
  }
  return false;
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
      // Fetch spans from upstream Phoenix and render the full mobile dashboard
      const spansReq = http.request(
        { host: "127.0.0.1", port: targetPort, path: "/api/v1/spans?limit=10", method: "GET" },
        (pr) => {
          let body = "";
          pr.on("data", (d) => { body += d; });
          pr.on("end", () => {
            let spans = [];
            try {
              const parsed = JSON.parse(body);
              spans = Array.isArray(parsed?.data) ? parsed.data : (Array.isArray(parsed) ? parsed : []);
            } catch {}
            const html = renderDashboardHtml({ spans, phoenixUrl: "/app" });
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(html);
          });
        }
      );
      spansReq.on("error", () => {
        const html = renderDashboardHtml({ spans: [], phoenixUrl: "/app" });
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
      });
      spansReq.end();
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

function esc(s) {
  return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

function renderMini(spans) {
  const items = spans.slice(0,10).map(s=>\`<li>\${esc(s.name??s)}\${s.duration?\` (\${esc(String(s.duration))}ms)\`:""}</li>\`).join("");
  return \`<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>clawsub</title><style>body{background:#0f1117;color:#e2e8f0;font-family:system-ui;padding:12px}h1{font-size:1.1rem;color:#94a3b8;margin-bottom:12px}.k{display:grid;grid-template-columns:repeat(2,1fr);gap:12px;margin-bottom:12px}.c{background:#1a1d2e;border-radius:12px;padding:16px;text-align:center}.v{font-size:1.8rem;font-weight:700;color:#6366f1}.l{font-size:0.75rem;color:#94a3b8}ul{list-style:none;padding:0}li{padding:5px 0;border-bottom:1px solid rgba(148,163,184,0.1);font-size:0.85rem}a.pl{display:block;background:#6366f1;color:white;text-decoration:none;text-align:center;padding:14px;border-radius:12px;font-weight:600;margin-top:12px}</style></head><body><h1>&#x1F99E; clawsub</h1><div class="k"><div class="c"><div class="v">\${spans.length}</div><div class="l">Spans (fetched)</div></div></div><ul>\${items||'<li style="color:#94a3b8">No spans — start Phoenix to collect traces</li>'}</ul><a class="pl" href="/app">Open Full Phoenix UI &#x2192;</a></body></html>\`;
}

http.createServer((req, res) => {
  if (req.headers.authorization !== expected) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="clawsub Phoenix"', "Content-Type": "text/plain" });
    res.end("Unauthorized");
    return;
  }
  if (req.url === "/" || req.url === "/summary") {
    const spansReq = http.request({host:"127.0.0.1",port:targetPort,path:"/api/v1/spans?limit=10",method:"GET"}, (pr) => {
      let body = "";
      pr.on("data",(d)=>{body+=d;});
      pr.on("end",()=>{
        let spans = [];
        try{const p=JSON.parse(body);spans=Array.isArray(p?.data)?p.data:(Array.isArray(p)?p:[]);}catch{}
        res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});
        res.end(renderMini(spans));
      });
    });
    spansReq.on("error",()=>{res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});res.end(renderMini([]));});
    spansReq.end();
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
    // Check venv module; install prerequisites if missing
    { type: "ensure-venv-deps" },
    // Create venv using argument vector (no shell)
    { type: "exec", argv: ["python3", "-m", "venv", venvDir] },
    // Verify venv was actually created (catches missing ensurepip)
    { type: "verify-file", path: pythonBin, error: "venv creation failed: python3-venv may require ensurepip — install python3.X-venv" },
    // Install Phoenix packages
    { type: "exec", argv: [pythonBin, "-m", "pip", "install", "--quiet", "arize-phoenix", "opentelemetry-sdk", "opentelemetry-exporter-otlp"] },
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
ExecStart=${systemdEscapeExecPath(pythonBin)} -m phoenix.server.main --host 127.0.0.1 --port ${port}
Restart=on-failure
RestartSec=5
Environment=HOME=${systemdEscapeEnvValue(homeDir)}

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
ExecStart=${systemdEscapeExecPath(nodeBin)} ${systemdEscapeExecPath(proxyScriptPath)}
Restart=on-failure
RestartSec=5
EnvironmentFile=${systemdEscapeEnvFilePath(credsPath)}
Environment=CLAWSUB_PHOENIX_PORT=${phoenixPort}
Environment=CLAWSUB_LAN_PORT=${port}

[Install]
WantedBy=default.target
`;
  return { unit, username: resolvedUsername, password: resolvedPassword, proxyScriptPath, credsPath };
}

export function checkUfwStatus({ runner } = {}) {
  try {
    const result = runner
      ? runner("ufw status")
      : spawnSync("ufw", ["status"], { encoding: "utf8" });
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

export function installPhoenixAddon({ homeDir, port = 6006, lanPort = 6007, lan = false, dryRun = false, runner, ufwRunner, httpChecker } = {}) {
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
    ...venvCmds,
    { type: "write", path: phoenixServicePath, content: phoenixUnit },
    ...(lan ? [
      { type: "write-creds", path: credsPath, content: `CLAWSUB_PROXY_USER=${username}\nCLAWSUB_PROXY_PASS=${password}\n` },
      { type: "write", path: proxyScriptPath, content: proxyScript },
      { type: "write", path: lanServicePath, content: lanUnit },
    ] : []),
    { type: "exec", argv: ["systemctl", "--user", "daemon-reload"] },
    { type: "exec", argv: ["systemctl", "--user", "enable", "--now", "clawsub-phoenix.service"] },
    ...(lan ? [{ type: "exec", argv: ["systemctl", "--user", "enable", "--now", "clawsub-phoenix-lan.service"] }] : []),
    // Restart to apply any credential/config changes
    { type: "exec", argv: ["systemctl", "--user", "restart", "clawsub-phoenix.service"] },
    ...(lan ? [{ type: "exec", argv: ["systemctl", "--user", "restart", "clawsub-phoenix-lan.service"] }] : []),
    // Verify both listeners are answering HTTP before returning success
    { type: "wait-http", url: `http://127.0.0.1:${port}`, timeout: 10 },
    ...(lan ? [{ type: "wait-http", url: `http://127.0.0.1:${lanPort}`, timeout: 10 }] : []),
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

  const executed = [];

  for (const step of steps) {
    if (step.type === "ensure-venv-deps") {
      if (runner) {
        try {
          runner("python3 -c 'import venv' 2>/dev/null || sudo apt-get install -y python3-venv python3-pip");
          executed.push({ ...step, ok: true });
        } catch (err) {
          executed.push({ ...step, ok: false, error: err.message });
          return { ok: false, executed, error: "Failed to install python3-venv prerequisites" };
        }
      } else {
        const check = spawnSync("python3", ["-c", "import venv"], { encoding: "utf8" });
        if ((check.status ?? 1) !== 0) {
          const install = spawnSync("sudo", ["apt-get", "install", "-y", "python3-venv", "python3-pip"], { stdio: "inherit" });
          if ((install.status ?? 1) !== 0) {
            executed.push({ ...step, ok: false });
            return { ok: false, executed, error: "Failed to install python3-venv prerequisites" };
          }
        }
        executed.push({ ...step, ok: true });
      }
    } else if (step.type === "exec") {
      const argv = step.argv;
      if (runner) {
        try {
          runner(argv.join(" "));
          executed.push({ ...step, ok: true });
        } catch (err) {
          executed.push({ ...step, ok: false, error: err.message });
          return { ok: false, executed, error: `Failed: ${argv.join(" ")}` };
        }
      } else {
        const result = spawnSync(argv[0], argv.slice(1), { stdio: "inherit" });
        if ((result.status ?? 1) !== 0) {
          executed.push({ ...step, ok: false });
          return { ok: false, executed, error: `Failed: ${argv.join(" ")}` };
        }
        executed.push({ ...step, ok: true });
      }
    } else if (step.type === "verify-file") {
      // Skip binary existence check when using a custom runner (test/mock mode)
      if (runner || fs.existsSync(step.path)) {
        executed.push({ ...step, ok: true });
      } else {
        executed.push({ ...step, ok: false });
        return { ok: false, executed, error: step.error || `Required file missing: ${step.path}` };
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
      // Atomically replace: write to temp file at 0600, then rename
      const tmpPath = step.path + ".tmp." + process.pid;
      try {
        fs.mkdirSync(path.dirname(step.path), { recursive: true });
        fs.writeFileSync(tmpPath, step.content, { encoding: "utf8", mode: 0o600 });
        fs.chmodSync(tmpPath, 0o600);
        fs.renameSync(tmpPath, step.path);
        executed.push({ ...step, ok: true });
      } catch (err) {
        try { fs.unlinkSync(tmpPath); } catch {}
        executed.push({ ...step, ok: false, error: err.message });
        return { ok: false, executed, error: `Failed to write credentials: ${step.path}` };
      }
    } else if (step.type === "wait-http") {
      // Skip readiness check when using a custom runner (test/mock mode)
      const ok = runner ? true : waitForHttpSync(step.url, step.timeout ?? 10, { httpChecker });
      if (!ok) {
        executed.push({ ...step, ok: false });
        return { ok: false, executed, error: `Service did not respond at ${step.url} within ${step.timeout ?? 10}s` };
      }
      executed.push({ ...step, ok: true });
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
