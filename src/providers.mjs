import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isAuthError, isQuotaError } from "./quota.mjs";

/**
 * Built-in subscription CLI provider definitions.
 * Each adapter specifies how to detect installation, verify OAuth login state,
 * check headless safety, and build a non-interactive CLI invocation.
 */
export const PROVIDERS = {
  claude: {
    id: "claude",
    name: "Claude Code CLI",
    subscription: "Claude Pro / Max",
    binary: "claude",
    installHint: "npm install -g @anthropic-ai/claude-code",
    loginHint: "claude login",
    headlessLoginHint: "Set CLAUDE_CODE_OAUTH_TOKEN=<token>  or run: claude setup-token",
    buildCommand(prompt, opts = {}) {
      const args = ["-p", "--output-format", "text"];
      if (opts.model) {
        args.push("--model", opts.model);
      }
      if (opts.extraArgs?.length) {
        args.push(...opts.extraArgs);
      }
      return {
        command: "claude",
        args,
        input: prompt,
      };
    },
    checkAuth(homeDir = os.homedir()) {
      const claudeJson = path.join(homeDir, ".claude.json");
      const claudeDir = path.join(homeDir, ".claude");
      const hasConfig = fs.existsSync(claudeJson) || fs.existsSync(claudeDir);
      return {
        configured: hasConfig,
        detail: hasConfig
          ? "Config directory found (~/.claude) — not runtime-verified"
          : "No ~/.claude config found — run `claude login`",
      };
    },
    checkHeadlessSafety() {
      return {
        safe: true,
        warnings: [],
        detail: "Uses `claude -p --output-format text` (headless print mode)",
      };
    },
  },

  codex: {
    id: "codex",
    name: "OpenAI Codex CLI",
    subscription: "ChatGPT Plus / Pro",
    binary: "codex",
    installHint: "npm install -g @openai/codex",
    loginHint: "codex login",
    headlessLoginHint: "Run: codex login --device-auth  or forward port: ssh -L 1455:localhost:1455 <host>",
    buildCommand(prompt, opts = {}) {
      const args = ["exec", "--skip-git-repo-check"];
      if (opts.model) {
        args.push("--model", opts.model);
      }
      if (opts.extraArgs?.length) {
        args.push(...opts.extraArgs);
      }
      args.push(prompt);
      return {
        command: "codex",
        args,
        input: undefined,
      };
    },
    checkAuth(homeDir = os.homedir()) {
      const codexDir = path.join(homeDir, ".codex");
      const authFile = path.join(codexDir, "auth.json");
      const hasAuth = fs.existsSync(authFile) || fs.existsSync(codexDir);
      return {
        configured: hasAuth,
        detail: hasAuth
          ? "Config directory found (~/.codex) — not runtime-verified"
          : "No ~/.codex config found — run `codex login`",
      };
    },
    checkHeadlessSafety() {
      return {
        safe: true,
        warnings: [],
        detail: "Uses `codex exec --skip-git-repo-check` (non-interactive mode)",
      };
    },
  },

  agy: {
    id: "agy",
    name: "Google Antigravity / Gemini CLI",
    subscription: "Google AI Pro / Ultra / Free Tier",
    binary: "agy",
    altBinary: "gemini",
    installHint: "Install Antigravity CLI (`agy`) or Gemini CLI (`npm install -g @google/gemini-cli`)",
    loginHint: "agy (or `gemini`) and complete browser sign-in",
    headlessLoginHint: "Run: NO_BROWSER=true gemini  (or: NO_BROWSER=true agy)",
    buildCommand(prompt, opts = {}) {
      const bin = opts.binary || "agy";
      const args = ["-p", prompt];
      if (opts.model) {
        args.push("--model", opts.model);
      }
      if (opts.extraArgs?.length) {
        args.push(...opts.extraArgs);
      }
      return {
        command: bin,
        args,
        input: undefined,
      };
    },
    checkAuth(homeDir = os.homedir()) {
      const agyDir = path.join(homeDir, ".gemini", "antigravity-cli");
      const geminiDir = path.join(homeDir, ".gemini");
      const hasAuth = fs.existsSync(agyDir) || fs.existsSync(geminiDir);
      return {
        configured: hasAuth,
        detail: hasAuth
          ? "Config directory found (~/.gemini) — not runtime-verified"
          : "No ~/.gemini config found — launch `agy` or `gemini` once to authenticate",
      };
    },
    checkHeadlessSafety(homeDir = os.homedir()) {
      const settingsPath = path.join(homeDir, ".gemini", "antigravity-cli", "settings.json");
      const warnings = [];
      if (!fs.existsSync(settingsPath)) {
        warnings.push(
          "~/.gemini/antigravity-cli/settings.json not found. Ensure out-of-workspace reads or shell commands are auto-approved or scoped to --workspace so headless turns never block on TUI prompts."
        );
      }
      return {
        safe: warnings.length === 0,
        warnings,
        detail:
          warnings.length === 0
            ? "Antigravity settings.json present; pass --workspace to keep file operations inside workspace boundary"
            : warnings[0],
      };
    },
  },

  ollama: {
    id: "ollama",
    name: "Ollama Local CLI (Zero-Cost Offline Fallback)",
    subscription: "Free / Local Hardware",
    binary: "ollama",
    installHint: "curl -fsSL https://ollama.com/install.sh | sh",
    loginHint: "ollama pull llama3.2",
    buildCommand(prompt, opts = {}) {
      const model = opts.model || "llama3.2";
      const rawPredict = opts.numPredict ?? (process.env.CLAWSUB_OLLAMA_NUM_PREDICT ? Number(process.env.CLAWSUB_OLLAMA_NUM_PREDICT) : undefined);
      const numPredict = Number.isInteger(rawPredict) && rawPredict > 0 ? rawPredict : undefined;
      if (numPredict !== undefined) {
        const host = (process.env.OLLAMA_HOST || "http://127.0.0.1:11434").replace(/\/$/, "");
        return {
          command: "node",
          args: ["-e", buildOllamaRunScript(host, model, numPredict)],
          input: prompt,
        };
      }
      return {
        command: "ollama",
        args: ["run", model, prompt],
        input: undefined,
      };
    },
    checkAuth() {
      return {
        configured: true,
        detail: "Local daemon (no cloud login required)",
      };
    },
    checkHeadlessSafety() {
      return {
        safe: true,
        warnings: [],
        detail: "Local non-interactive execution",
      };
    },
  },

  "local-openai": {
    id: "local-openai",
    name: "Local OpenAI-Compatible Server (llama.cpp / MLX / LM Studio / vLLM)",
    subscription: "Free / Local Hardware",
    binary: "node",
    installHint: "Run llama-server, mlx_lm.server, LM Studio, or vLLM locally",
    loginHint: "Start your local OpenAI-compatible server on http://127.0.0.1:8080/v1",
    headlessLoginHint: "Set CLAWSUB_LOCAL_OPENAI_URL=http://<host>:8080/v1 (loopback/LAN only unless allowRemote:true)",
    buildCommand(prompt, opts = {}) {
      const baseUrl = (opts.url || process.env.CLAWSUB_LOCAL_OPENAI_URL || "http://127.0.0.1:8080/v1").replace(/\/$/, "");
      const model = opts.model || "default";
      const allowRemote = opts.allowRemote === true || (opts.allowRemote !== false && process.env.CLAWSUB_LOCAL_OPENAI_ALLOW_REMOTE === "1");
      validateLocalOpenAIUrl(baseUrl, allowRemote);
      if (opts.probe === true) {
        return { command: "node", args: ["-e", buildLocalOpenAIProbeScript(baseUrl)], input: undefined };
      }
      return { command: "node", args: ["-e", buildLocalOpenAIRunScript(baseUrl, model)], input: prompt };
    },
    checkAuth() {
      return { configured: true, detail: "Local server (no cloud login required)" };
    },
    checkHeadlessSafety() {
      return { safe: true, warnings: [], detail: "Local HTTP endpoint, no interactive prompts" };
    },
    async listModels(opts = {}) {
      const baseUrl = (opts.url || process.env.CLAWSUB_LOCAL_OPENAI_URL || "http://127.0.0.1:8080/v1").replace(/\/$/, "");
      const allowRemote = opts.allowRemote === true || (opts.allowRemote !== false && process.env.CLAWSUB_LOCAL_OPENAI_ALLOW_REMOTE === "1");
      validateLocalOpenAIUrl(baseUrl, allowRemote);
      const r = await fetch(baseUrl + "/models", { redirect: "error" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (!j || !Array.isArray(j.data)) throw new Error("unexpected models format");
      return j.data.map((m) => m.id ?? m).filter(Boolean);
    },
  },
};

// ── local-openai helpers ─────────────────────────────────────────────────────

export function isPrivateOrLoopbackUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const h = u.hostname;
    if (h === "localhost") return true;
    if (h === "[::1]" || h === "::1") return true;
    // fc00::/7 ULA: first byte is 0xfc or 0xfd (top 7 bits = 1111110)
    if (/^\[f[cd][0-9a-f]{2}(:[0-9a-f]{0,4})*\]$/i.test(h)) return true;
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return false;
    if (/^127\./.test(h)) return true;
    if (/^10\./.test(h)) return true;
    if (/^192\.168\./.test(h)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
    return false;
  } catch {
    return false;
  }
}

function validateLocalOpenAIUrl(urlStr, allowRemote) {
  let u;
  try { u = new URL(urlStr); } catch { throw new Error(`local-openai: invalid URL "${urlStr}"`); }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error(`local-openai: URL "${urlStr}" must use http or https protocol.`);
  }
  if (!isPrivateOrLoopbackUrl(urlStr) && !allowRemote) {
    throw new Error(
      `local-openai: URL "${urlStr}" is not a loopback/private-LAN address. ` +
        `Set allowRemote:true in entry config or CLAWSUB_LOCAL_OPENAI_ALLOW_REMOTE=1 to permit remote endpoints.`
    );
  }
}

function buildOllamaRunScript(host, model, numPredict) {
  const generateUrl = JSON.stringify(host + "/api/generate");
  const modelStr = JSON.stringify(model);
  const numPredictStr = JSON.stringify(numPredict);
  return (
    `let p='';process.stdin.setEncoding('utf8');` +
    `process.stdin.on('data',d=>p+=d);` +
    `process.stdin.on('end',async()=>{` +
    `const body=JSON.stringify({model:${modelStr},prompt:p.trim(),stream:false,options:{num_predict:${numPredictStr}}});` +
    `try{const r=await fetch(${generateUrl},{method:'POST',headers:{'Content-Type':'application/json'},body,redirect:'error'});` +
    `if(!r.ok)throw new Error('HTTP '+r.status);` +
    `const j=await r.json();` +
    `const txt=j.response||'';` +
    `await new Promise(res=>process.stdout.write(txt,res));` +
    `}catch(e){process.stderr.write(String(e));process.exit(1);}` +
    `});`
  );
}

function buildLocalOpenAIRunScript(baseUrl, model) {
  const chatUrl = JSON.stringify(baseUrl + "/chat/completions");
  const modelStr = JSON.stringify(model);
  return (
    `let p='';process.stdin.setEncoding('utf8');` +
    `process.stdin.on('data',d=>p+=d);` +
    `process.stdin.on('end',async()=>{` +
    `const body=JSON.stringify({model:${modelStr},messages:[{role:'user',content:p.trim()}],stream:false});` +
    `try{const r=await fetch(${chatUrl},{method:'POST',headers:{'Content-Type':'application/json'},body,redirect:'error'});` +
    `if(!r.ok)throw new Error('HTTP '+r.status);` +
    `const j=await r.json();` +
    `const txt=j.choices[0].message.content||'';` +
    `await new Promise(res=>process.stdout.write(txt,res));` +
    `}catch(e){process.stderr.write(String(e));process.exit(1);}` +
    `});`
  );
}

function buildLocalOpenAIProbeScript(baseUrl) {
  const modelsUrl = JSON.stringify(baseUrl + "/models");
  return (
    `(async()=>{` +
    `try{const r=await fetch(${modelsUrl},{redirect:'error'});` +
    `if(!r.ok)throw new Error('HTTP '+r.status);` +
    `const j=await r.json();` +
    `if(!j||!Array.isArray(j.data))throw new Error('unexpected models format');` +
    `process.exit(0);}catch(e){process.stderr.write(String(e));process.exit(1);}` +
    `})();`
  );
}

/**
 * Returns native CLI re-authentication hint and the OpenClaw command for a provider.
 * @param {string} providerId
 * @returns {{ nativeHint: string, openclawCommand: string }}
 */
const OPENCLAW_PROVIDER_IDS = {
  claude: "anthropic",
  codex: "codex",
  agy: "agy-cli",
  ollama: "ollama",
  "local-openai": "local-openai",
};

export function isHeadless(envGetter = (k) => process.env[k]) {
  const sshConn = envGetter("SSH_CONNECTION");
  const display = envGetter("DISPLAY");
  const waylandDisplay = envGetter("WAYLAND_DISPLAY");
  return Boolean(sshConn) || (!display && !waylandDisplay);
}

export function formatAuthRemediation(providerId, opts = {}) {
  const provider = PROVIDERS[providerId];
  const nativeHint = provider?.loginHint ?? `${providerId} login`;
  const openclawId = OPENCLAW_PROVIDER_IDS[providerId] ?? providerId;
  const headless = opts.isHeadless !== undefined ? opts.isHeadless : isHeadless(opts.envGetter);
  const headlessLoginHint = headless ? (provider?.headlessLoginHint ?? null) : null;
  return {
    nativeHint,
    openclawCommand: `openclaw models auth login --provider ${openclawId} --force`,
    ...(headlessLoginHint ? { headlessLoginHint } : {}),
  };
}

/**
 * Checks if a binary exists on PATH and returns its version output.
 * @param {string} binary
 * @returns {{ installed: boolean, binary: string, version: string | null }}
 */
export function detectBinary(binary) {
  try {
    const res = spawnSync(binary, ["--version"], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (res.status === 0 || (res.stdout && res.stdout.trim())) {
      const line = (res.stdout || res.stderr || "").trim().split("\n")[0];
      return { installed: true, binary, version: line || "installed" };
    }
  } catch {
    // ignore
  }
  return { installed: false, binary, version: null };
}

/**
 * Inspects a provider's installation, authentication, and headless safety status.
 * @param {string} providerId
 * @param {{ homeDir?: string }} [opts]
 */
export function inspectProvider(providerId, opts = {}) {
  const provider = PROVIDERS[providerId];
  if (!provider) {
    throw new Error(`Unknown provider: ${providerId}`);
  }
  let binInfo = detectBinary(provider.binary);
  if (!binInfo.installed && provider.altBinary) {
    binInfo = detectBinary(provider.altBinary);
  }
  const auth = provider.checkAuth(opts.homeDir);
  const headless = provider.checkHeadlessSafety(opts.homeDir);
  return {
    id: provider.id,
    name: provider.name,
    subscription: provider.subscription,
    installed: binInfo.installed,
    binary: binInfo.binary,
    version: binInfo.version,
    configured: auth.configured,
    authDetail: auth.detail,
    headlessSafe: headless.safe,
    headlessDetail: headless.detail,
    warnings: headless.warnings,
    installHint: provider.installHint,
    loginHint: provider.loginHint,
  };
}

/**
 * Runs a bounded probe against a provider CLI to verify runtime authentication.
 * Never copies credentials or mutates config.
 *
 * @param {string} providerId
 * @param {{
 *   homeDir?: string,
 *   model?: string,
 *   workspace?: string,
 *   timeoutMs?: number,
 *   commandRunner?: Function,
 * }} [opts]
 * @returns {{ providerId: string, status: "success"|"auth"|"quota"|"timeout"|"unavailable", checkedAt: string, exitCode?: number, detail?: string }}
 */
export function probeProvider(providerId, opts = {}) {
  const provider = PROVIDERS[providerId];
  if (!provider) throw new Error(`Unknown provider: ${providerId}`);

  const checkedAt = new Date().toISOString();
  const runner = opts.commandRunner || defaultCommandRunner;
  const isCustomRunner = Boolean(opts.commandRunner);

  let binInfo = detectBinary(provider.binary);
  if (!binInfo.installed && provider.altBinary) binInfo = detectBinary(provider.altBinary);

  const effectiveHomeDir = opts.homeDir ?? os.homedir();
  const identityFields = {
    command: binInfo.installed ? binInfo.binary : provider.binary,
    model: opts.model ?? null,
    homeDir: effectiveHomeDir,
    workspace: opts.workspace ?? null,
  };

  if (!binInfo.installed && !isCustomRunner) {
    return { providerId, status: "unavailable", checkedAt, detail: `${provider.binary} not found on PATH`, ...identityFields };
  }

  const selectedBinary = binInfo.installed ? binInfo.binary : provider.binary;

  const cmd = provider.buildCommand("echo ok", {
    binary: selectedBinary,
    model: opts.model,
    workspace: opts.workspace,
    probe: Boolean(opts.probe),
    url: opts.url,
    allowRemote: opts.allowRemote,
    ...(opts.providerOptions || {}),
    extraArgs: opts.args,
  });

  const timeoutMs = opts.timeoutMs ?? 10_000;
  const runnerEnv = opts.homeDir ? { ...process.env, HOME: opts.homeDir } : undefined;
  let result;
  try {
    result = runner({ ...cmd, cwd: opts.workspace, timeoutMs, env: runnerEnv });
  } catch (err) {
    return { providerId, status: "unavailable", checkedAt, detail: redactSecrets(err.message), ...identityFields };
  }

  if (result.error && /timeout|ETIMEDOUT|ESRCH/i.test(result.error)) {
    return { providerId, status: "timeout", checkedAt, detail: "probe timed out", ...identityFields };
  }

  if (result.exitCode === 0) {
    return {
      providerId,
      status: "success",
      checkedAt,
      exitCode: result.exitCode,
      ...identityFields,
      command: selectedBinary,
    };
  }

  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const combined = `${stdout} ${stderr}`;
  if (isQuotaError(combined)) {
    return { providerId, status: "quota", checkedAt, exitCode: result.exitCode, detail: "quota exceeded", ...identityFields, command: selectedBinary };
  }
  if (isAuthError(combined)) {
    return { providerId, status: "auth", checkedAt, exitCode: result.exitCode, detail: "authentication required", ...identityFields, command: selectedBinary };
  }

  const rawDetail = redactSecrets(stderr || stdout).slice(0, 200);
  return {
    providerId,
    status: "unavailable",
    checkedAt,
    exitCode: result.exitCode,
    detail: rawDetail,
    ...identityFields,
    command: selectedBinary,
  };
}

function redactSecrets(text) {
  return text
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk|pk|api_key|token|key|secret)-[A-Za-z0-9_-]+/gi, "[REDACTED]")
    .replace(/\b[A-Za-z0-9/+=]{40,}\b/g, "[REDACTED]");
}

const CODEX_EXEC_FLAGS = ["effort", "verbosity", "reasoning-summary", "service-tier", "approval-reviewer"];

/**
 * Runs `codex exec --help` and reports per-flag capability states for Codex 0.180+.
 * Never performs inference or makes paid calls.
 *
 * @param {{
 *   binary?: string,
 *   timeoutMs?: number,
 *   commandRunner?: Function,
 * }} [opts]
 * @returns {{
 *   binary: string,
 *   version: string|null,
 *   checkedAt: string,
 *   capabilities: Record<string, "supported"|"unsupported"|"unknown">,
 *   detail?: string,
 * }}
 */
export function probeCodexCapabilities(opts = {}) {
  const binary = opts.binary ?? "codex";
  const timeoutMs = opts.timeoutMs ?? 5000;
  const checkedAt = new Date().toISOString();
  const unknownAll = (detail) => ({
    binary,
    version: null,
    checkedAt,
    capabilities: Object.fromEntries(CODEX_EXEC_FLAGS.map((f) => [f, "unknown"])),
    detail,
  });

  const runner = opts.commandRunner || defaultCommandRunner;
  const isCustomRunner = Boolean(opts.commandRunner);

  const binInfo = isCustomRunner ? { installed: true, binary, version: null } : detectBinary(binary);
  if (!binInfo.installed) return unknownAll(`${binary} not found on PATH`);

  let result;
  try {
    result = runner({ command: binary, args: ["exec", "--help"], timeoutMs, input: undefined });
  } catch (err) {
    return { ...unknownAll("command runner threw"), version: binInfo.version };
  }

  if (result.timedOut || (result.error && /timeout|ETIMEDOUT/i.test(result.error))) {
    return { ...unknownAll("probe timed out"), version: binInfo.version };
  }

  if (result.exitCode !== 0) {
    return { ...unknownAll(`exit code ${result.exitCode}`), version: binInfo.version };
  }

  const stdoutText = (result.stdout ?? "").trim();

  // Require a "Usage: codex exec" header line — rejects unrelated help whose examples mention "codex exec"
  if (!stdoutText || !/^\s*Usage:\s+codex\s+exec\b/m.test(stdoutText)) {
    return { ...unknownAll("unrecognized help output"), version: binInfo.version };
  }

  const capabilities = Object.fromEntries(
    CODEX_EXEC_FLAGS.map((f) => [
      f,
      // Anchor to line-start so flag in a description ("Use with --effort") does not match;
      // negative lookahead prevents --effort-level from matching --effort
      new RegExp(`^\\s*--${f}(?![-\\w])`, "m").test(stdoutText) ? "supported" : "unsupported",
    ])
  );

  return { binary, version: binInfo.version, checkedAt, capabilities };
}

/**
 * Default synchronous/promise command runner using child_process.spawnSync.
 */
export function defaultCommandRunner({ command, args, input, cwd, timeoutMs = 900_000, env }) {
  const start = Date.now();
  const res = spawnSync(command, args, {
    input,
    cwd,
    env: env ?? process.env,
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
    stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
  });
  const latencyMs = Date.now() - start;
  const stdout = (res.stdout || "").trim();
  const stderr = (res.stderr || "").trim();
  const exitCode = res.status ?? (res.error ? 1 : 0);
  const timedOut = res.error?.code === "ETIMEDOUT";
  return {
    exitCode,
    stdout,
    stderr,
    latencyMs,
    timedOut,
    error: res.error ? res.error.message : null,
  };
}
