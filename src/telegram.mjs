import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_BASE_URL = "https://api.telegram.org";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RETRIES = 2;

export function redactToken(token) {
  if (!token || typeof token !== "string") return "[redacted]";
  if (token.length <= 6) return "***";
  return `${token.slice(0, 3)}***${token.slice(-3)}`;
}

export function redactSecrets(obj) {
  if (!obj || typeof obj !== "object") return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (/token|secret|key|password|credential|auth/i.test(k) && typeof v === "string" && v.length > 0) {
      out[k] = redactToken(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function getStateDir(homeDir) {
  return process.env.CLAWSUB_HOME ?? path.join(homeDir ?? os.homedir(), ".clawsub");
}

function getStateFile(homeDir) {
  return path.join(getStateDir(homeDir), "telegram-state.json");
}

function loadState(homeDir) {
  const f = getStateFile(homeDir);
  try {
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {}
  return { sent: {} };
}

function saveState(state, homeDir) {
  const dir = getStateDir(homeDir);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const f = getStateFile(homeDir);
  fs.writeFileSync(f, JSON.stringify(state, null, 2), { mode: 0o600 });
}

async function fetchWithTimeout(url, opts, timeoutMs) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(tid);
  }
}

async function telegramRequest(method, body, { token, baseUrl = DEFAULT_BASE_URL, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const url = `${baseUrl}/bot${token}/${method}`;
  let lastErr;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetchWithTimeout(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }, timeoutMs);
      const data = await res.json();
      if (!res.ok || !data.ok) {
        return { ok: false, status: res.status, description: data.description ?? "unknown error" };
      }
      return { ok: true, result: data.result };
    } catch (err) {
      lastErr = err;
    }
  }
  return { ok: false, description: lastErr?.message ?? "fetch failed" };
}

export async function verifyTelegramBot(token, { baseUrl = DEFAULT_BASE_URL, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!token || typeof token !== "string" || !token.includes(":")) {
    return { ok: false, description: "invalid token format" };
  }
  const res = await telegramRequest("getMe", {}, { token, baseUrl, timeoutMs });
  if (!res.ok) return { ok: false, description: res.description, status: res.status };
  return { ok: true, bot: res.result };
}

export async function sendTelegramMessage(token, chatId, text, {
  baseUrl = DEFAULT_BASE_URL,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  parseMode,
  dedupeKey,
  homeDir,
} = {}) {
  if (!token || !chatId || !text) return { ok: false, description: "token, chatId, and text are required" };

  if (dedupeKey) {
    const state = loadState(homeDir);
    if (state.sent[dedupeKey]) {
      return { ok: true, deduped: true, dedupeKey };
    }
  }

  const body = { chat_id: chatId, text };
  if (parseMode) body.parse_mode = parseMode;

  const res = await telegramRequest("sendMessage", body, { token, baseUrl, timeoutMs });
  if (!res.ok) return { ok: false, description: res.description };

  if (dedupeKey) {
    const state = loadState(homeDir);
    state.sent[dedupeKey] = { sentAt: new Date().toISOString() };
    saveState(state, homeDir);
  }

  return { ok: true, messageId: res.result?.message_id };
}

export function getTelegramConfig(homeDir) {
  const dir = getStateDir(homeDir);
  const cfgFile = path.join(dir, "telegram.json");
  try {
    if (fs.existsSync(cfgFile)) return JSON.parse(fs.readFileSync(cfgFile, "utf8"));
  } catch {}
  return null;
}

export function saveTelegramConfig(config, homeDir) {
  const dir = getStateDir(homeDir);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const cfgFile = path.join(dir, "telegram.json");
  const safe = { chatId: config.chatId, tokenRef: config.tokenRef ?? "TELEGRAM_BOT_TOKEN" };
  fs.writeFileSync(cfgFile, JSON.stringify(safe, null, 2), { mode: 0o600 });
}

export function patchOpenClawTelegram(openClawHome, telegramConfig) {
  const cfgFile = path.join(openClawHome, "openclaw.json");
  let existing = {};
  try {
    if (fs.existsSync(cfgFile)) existing = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
  } catch {}
  const updated = {
    ...existing,
    channels: {
      ...(existing.channels ?? {}),
      telegram: {
        enabled: true,
        chatId: telegramConfig.chatId,
        tokenRef: telegramConfig.tokenRef ?? "TELEGRAM_BOT_TOKEN",
      },
    },
  };
  const tmpFile = `${cfgFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmpFile, JSON.stringify(updated, null, 2), { mode: 0o600 });
  fs.renameSync(tmpFile, cfgFile);
  return updated;
}
