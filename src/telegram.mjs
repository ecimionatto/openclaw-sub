import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_BASE_URL = "https://api.telegram.org";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RETRIES = 2;

const BOT_TOKEN_RE = /\d{6,}:[A-Za-z0-9_-]{35,}/g;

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

function redactText(text) {
  if (typeof text !== "string") return text;
  return text.replace(BOT_TOKEN_RE, "***");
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
    if (fs.existsSync(f)) {
      const parsed = JSON.parse(fs.readFileSync(f, "utf8"));
      return { sent: Object.assign(Object.create(null), parsed.sent ?? {}) };
    }
  } catch {}
  return { sent: Object.create(null) };
}

function saveState(state, homeDir) {
  const dir = getStateDir(homeDir);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const f = getStateFile(homeDir);
  const tmp = `${f}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ sent: Object.fromEntries(Object.entries(state.sent)) }, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {}
  fs.renameSync(tmp, f);
}

async function fetchWithTimeout(url, opts, timeoutMs) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    let data, parseError;
    try {
      data = await res.json();
    } catch (jsonErr) {
      if (jsonErr.name === "AbortError") throw jsonErr;
      parseError = true;
    }
    return { res, data, parseError };
  } finally {
    clearTimeout(tid);
  }
}

// sideEffecting=true: no retry; ambiguous transport failures return deliveryUnknown:true.
// sideEffecting=false (default): retries up to MAX_RETRIES (safe for read-only methods).
async function telegramRequest(method, body, { token, baseUrl = DEFAULT_BASE_URL, timeoutMs = DEFAULT_TIMEOUT_MS, sideEffecting = false }) {
  const url = `${baseUrl}/bot${token}/${method}`;
  let lastErr;
  const maxAttempts = sideEffecting ? 1 : MAX_RETRIES + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const { res, data, parseError } = await fetchWithTimeout(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        ...(sideEffecting ? { redirect: "error" } : {}),
      }, timeoutMs);
      if (parseError) {
        if (sideEffecting) return { ok: false, deliveryUnknown: true, description: "malformed server response" };
        lastErr = new Error("malformed server response");
        continue;
      }
      if (sideEffecting && typeof data?.ok !== "boolean") {
        return { ok: false, deliveryUnknown: true, description: "ambiguous server response: missing ok field" };
      }
      if (sideEffecting && data.ok === true && (
        data.result == null ||
        typeof data.result !== "object" ||
        !Number.isSafeInteger(data.result.message_id) ||
        data.result.message_id <= 0
      )) {
        return { ok: false, deliveryUnknown: true, description: "ambiguous server response: ok:true without valid message_id" };
      }
      if (!res.ok || !data.ok) {
        return { ok: false, status: res.status, description: redactText(data.description ?? "unknown error") };
      }
      return { ok: true, result: data.result };
    } catch (err) {
      if (sideEffecting) {
        return { ok: false, deliveryUnknown: true, description: redactText(err?.message ?? "fetch failed") };
      }
      lastErr = err;
    }
  }
  return { ok: false, description: redactText(lastErr?.message ?? "fetch failed") };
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
  dedupeState,
  homeDir,
} = {}) {
  if (!token || !chatId || !text) return { ok: false, description: "token, chatId, and text are required" };

  if (dedupeKey !== undefined) {
    const state = loadState(homeDir);
    const last = Object.prototype.hasOwnProperty.call(state.sent, dedupeKey) ? state.sent[dedupeKey] : undefined;
    const currentState = dedupeState ?? "default";
    if (last !== undefined && last.state === currentState) {
      return { ok: true, deduped: true, dedupeKey };
    }
  }

  const safeText = redactText(text);
  const body = { chat_id: chatId, text: safeText };
  if (parseMode) body.parse_mode = parseMode;

  const res = await telegramRequest("sendMessage", body, { token, baseUrl, timeoutMs, sideEffecting: true });
  if (!res.ok) {
    const out = { ok: false, description: res.description };
    if (res.deliveryUnknown) out.deliveryUnknown = true;
    return out;
  }

  if (dedupeKey !== undefined) {
    const state = loadState(homeDir);
    state.sent[dedupeKey] = { sentAt: new Date().toISOString(), state: dedupeState ?? "default" };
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
  const tmp = `${cfgFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(safe, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {}
  fs.renameSync(tmp, cfgFile);
}

export function saveStoredToken(token, homeDir) {
  const dir = getStateDir(homeDir);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tokenFile = path.join(dir, "telegram-token");
  const tmp = `${tokenFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, token, { mode: 0o600 });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {}
  fs.renameSync(tmp, tokenFile);
}

export function getStoredToken(homeDir) {
  const dir = getStateDir(homeDir);
  const tokenFile = path.join(dir, "telegram-token");
  try {
    if (fs.existsSync(tokenFile)) return fs.readFileSync(tokenFile, "utf8").trim();
  } catch {}
  return null;
}

export function patchOpenClawTelegram(openClawHome, telegramConfig) {
  const cfgFile = path.join(openClawHome, "openclaw.json");
  let existing = {};
  try {
    if (fs.existsSync(cfgFile)) {
      existing = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
    }
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  if (!fs.existsSync(openClawHome)) {
    fs.mkdirSync(openClawHome, { recursive: true });
  }
  const existingTelegram = existing.channels?.telegram ?? {};
  const updated = {
    ...existing,
    channels: {
      ...(existing.channels ?? {}),
      telegram: {
        ...existingTelegram,
        enabled: true,
        chatId: telegramConfig.chatId,
        tokenRef: telegramConfig.tokenRef ?? "TELEGRAM_BOT_TOKEN",
      },
    },
  };
  const tmpFile = `${cfgFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmpFile, JSON.stringify(updated, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(tmpFile, 0o600);
  } catch {}
  fs.renameSync(tmpFile, cfgFile);
  return updated;
}
