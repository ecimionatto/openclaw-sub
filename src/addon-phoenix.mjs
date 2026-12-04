import { execSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function generatePhoenixVenvCommands({ homeDir = os.homedir(), port = 6006 } = {}) {
  void port;
  const venvDir = path.join(homeDir, ".local", "share", "clawsub", "phoenix-venv");
  return [
    `python3 -m venv ${venvDir}`,
    `${venvDir}/bin/pip install --quiet arize-phoenix opentelemetry-sdk opentelemetry-exporter-otlp`,
  ];
}

export function generatePhoenixSystemdUnit({ homeDir = os.homedir(), port = 6006 } = {}) {
  const venvDir = path.join(homeDir, ".local", "share", "clawsub", "phoenix-venv");
  return `[Unit]
Description=Phoenix Observability Server (clawsub)
After=network.target

[Service]
Type=simple
ExecStart=${venvDir}/bin/python -m phoenix.server.main --host 127.0.0.1 --port ${port}
Restart=on-failure
RestartSec=5
Environment=HOME=${homeDir}

[Install]
WantedBy=default.target
`;
}

export function generateLanProxySystemdUnit({ homeDir = os.homedir(), port = 6007, phoenixPort = 6006, username, password } = {}) {
  void homeDir;
  const resolvedUsername = username || "clawsub";
  const resolvedPassword = password || crypto.randomBytes(12).toString("base64url");
  const unit = `[Unit]
Description=Phoenix LAN Proxy - authenticated dashboard (clawsub)
After=network.target clawsub-phoenix.service

[Service]
Type=simple
ExecStart=/usr/bin/socat TCP-LISTEN:${port},reuseaddr,fork TCP:127.0.0.1:${phoenixPort}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;
  return { unit, username: resolvedUsername, password: resolvedPassword };
}

export function checkUfwActive({ runner } = {}) {
  const shellRun = runner ||
    ((cmd) => spawnSync("sh", ["-c", cmd], { encoding: "utf8" }).stdout || "");
  try {
    const out = shellRun("ufw status 2>/dev/null");
    return typeof out === "string" && out.includes("Status: active");
  } catch {
    return false;
  }
}

export function installPhoenixAddon({ homeDir, port = 6006, lanPort = 6007, lan = false, dryRun = false, runner, ufwRunner } = {}) {
  const resolvedHome = homeDir || os.homedir();
  const venvCmds = generatePhoenixVenvCommands({ homeDir: resolvedHome, port });
  const phoenixUnit = generatePhoenixSystemdUnit({ homeDir: resolvedHome, port });
  const { unit: lanUnit, username, password } = generateLanProxySystemdUnit({
    homeDir: resolvedHome,
    port: lanPort,
    phoenixPort: port,
  });

  const systemdDir = path.join(resolvedHome, ".config", "systemd", "user");
  const phoenixServicePath = path.join(systemdDir, "clawsub-phoenix.service");
  const lanServicePath = path.join(systemdDir, "clawsub-phoenix-lan.service");

  const ufwActive = checkUfwActive({ runner: ufwRunner });
  const ufwCmd = `ufw allow ${lanPort}/tcp comment 'clawsub Phoenix LAN dashboard'`;

  const steps = [
    ...venvCmds.map((cmd) => ({ type: "shell", cmd })),
    { type: "write", path: phoenixServicePath, content: phoenixUnit },
    ...(lan ? [{ type: "write", path: lanServicePath, content: lanUnit }] : []),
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
    }
  }

  return {
    ok: true,
    executed,
    phoenixUnit,
    lanUnit: lan ? lanUnit : null,
    credentials: lan ? { username, password } : null,
    ufwActive,
    ufwCmd: lan && ufwActive ? ufwCmd : null,
  };
}
