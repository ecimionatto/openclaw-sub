import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const KNOWN_PROVIDERS = ["claude", "codex", "agy", "ollama", "local-openai"];

function normalizeEntry(raw) {
  if (typeof raw === "string") {
    let str = raw.trim();
    const optional = str.endsWith("?");
    if (optional) str = str.slice(0, -1);
    const colonIdx = str.indexOf(":");
    const provider = (colonIdx >= 0 ? str.slice(0, colonIdx) : str).toLowerCase();
    const model = colonIdx >= 0 ? str.slice(colonIdx + 1) : undefined;
    if (model !== undefined && model === "") {
      throw new Error(`Empty model in entry "${raw.trim()}"`);
    }
    const key = model ? `${provider}:${model}` : provider;
    return { key, provider, model, optional, failover: undefined, args: undefined };
  }
  if (typeof raw === "object" && raw !== null) {
    let { provider, model, optional = false, failover, args, url, allowRemote } = raw;
    if (typeof provider !== "string" || provider === "") {
      throw new Error(`Entry "provider" must be a non-empty string, got ${JSON.stringify(raw.provider)}`);
    }
    provider = provider.toLowerCase();
    if (model === null) model = undefined;
    if (model !== undefined && (typeof model !== "string" || model === "")) {
      throw new Error(`Entry "model" must be a non-empty string or absent, got ${JSON.stringify(model)}`);
    }
    if (typeof optional !== "boolean") {
      throw new Error(`Entry "optional" must be a boolean, got ${JSON.stringify(optional)}`);
    }
    if (failover !== undefined && typeof failover !== "boolean") {
      throw new Error(`Entry "failover" must be a boolean or absent, got ${JSON.stringify(failover)}`);
    }
    if (args !== undefined) {
      if (!Array.isArray(args)) {
        throw new Error(`Entry "args" must be an array or absent, got ${JSON.stringify(args)}`);
      }
      for (const arg of args) {
        if (typeof arg !== "string") {
          throw new Error(`Entry "args" elements must be strings, got ${JSON.stringify(arg)}`);
        }
      }
    }
    const key = model ? `${provider}:${model}` : provider;
    return { key, provider, model, optional, failover, args, ...(url != null ? { url } : {}), ...(allowRemote != null ? { allowRemote } : {}) };
  }
  throw new Error(`Invalid chain entry: ${JSON.stringify(raw)}`);
}

export function normalizeChain(config) {
  const rawChain = config.chain;
  if (!Array.isArray(rawChain)) {
    throw new Error(`chain must be an array, got ${typeof rawChain}`);
  }
  if (rawChain.length === 0) {
    throw new Error("chain must not be empty");
  }

  const rawFailover = config.failover;
  if (rawFailover !== undefined && typeof rawFailover !== "boolean") {
    throw new Error(`failover must be a boolean, got ${typeof rawFailover} (${JSON.stringify(rawFailover)})`);
  }
  const failover = rawFailover !== undefined ? rawFailover : true;

  const entries = rawChain.map((raw, i) => {
    const entry = normalizeEntry(raw);
    if (!KNOWN_PROVIDERS.includes(entry.provider)) {
      throw new Error(
        `Unknown provider "${entry.provider}" at chain[${i}]. Known providers: ${KNOWN_PROVIDERS.join(", ")}`
      );
    }
    return entry;
  });

  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.key)) {
      throw new Error(`Duplicate chain entry "${entry.key}"`);
    }
    seen.add(entry.key);
  }

  return { ...config, chain: entries, failover };
}

export function normalizeRoles(rolesRaw) {
  if (!rolesRaw || typeof rolesRaw !== "object" || Array.isArray(rolesRaw)) {
    throw new Error("roles must be an object");
  }
  const result = Object.create(null);
  for (const [name, raw] of Object.entries(rolesRaw)) {
    if (!raw || typeof raw !== "object") throw new Error(`role "${name}" must be an object`);
    // Accept shorthand { provider, model? } written by wizard <= 0.5.20
    const chain = raw.chain ?? (typeof raw.provider === "string"
      ? [{ provider: raw.provider, ...(raw.model ? { model: raw.model } : {}) }]
      : []);
    const normalized = normalizeChain({ chain, failover: raw.failover });
    result[name] = {
      chainEntries: normalized.chain,
      chain: normalized.chain.map((e) => e.provider),
      ...(raw.failover !== undefined ? { failover: normalized.failover } : {}),
      ...(raw.systemPrompt !== undefined ? { systemPrompt: raw.systemPrompt } : {}),
      ...(raw.source !== undefined ? { source: raw.source } : {}),
      ...(raw.pinned !== undefined ? { pinned: raw.pinned } : {}),
    };
  }
  return result;
}

export const DEFAULT_CONFIG = {
  chain: ["claude", "codex", "agy"],
  workspace: process.cwd(),
  defaultCooldownMinutes: 60,
  cooldownBufferMinutes: 5,
  pauseHeartbeatsWhenAllCoolingDown: true,
  quietWindows: ["23:00-08:00"],
  quotaReservationWindows: ["06:30-08:45", "19:00-21:30"],
};

export function getDefaultStateDir() {
  return process.env.CLAWSUB_HOME || path.join(os.homedir(), ".openclaw");
}

export function getConfigPath(stateDir = getDefaultStateDir()) {
  return path.join(stateDir, "clawsub.json");
}

export function getStatePath(stateDir = getDefaultStateDir()) {
  return path.join(stateDir, "clawsub-state.json");
}

export function loadConfig(stateDir = getDefaultStateDir()) {
  const file = getConfigPath(stateDir);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    const validated = normalizeChain(DEFAULT_CONFIG);
    return {
      ...DEFAULT_CONFIG,
      chain: validated.chain.map((e) => e.provider),
      chainEntries: validated.chain,
      failover: validated.failover,
    };
  }
  const merged = { ...DEFAULT_CONFIG, ...raw };
  const validated = normalizeChain(merged);
  const base = {
    ...merged,
    chain: validated.chain.map((e) => e.provider),
    chainEntries: validated.chain,
    failover: validated.failover,
  };
  if (merged.roles) {
    base.roles = normalizeRoles(merged.roles);
  }
  return base;
}

export function saveConfig(config, stateDir = getDefaultStateDir()) {
  fs.mkdirSync(stateDir, { recursive: true });
  const merged = { ...DEFAULT_CONFIG, ...config };
  fs.writeFileSync(getConfigPath(stateDir), JSON.stringify(merged, null, 2) + "\n", "utf8");
  return merged;
}

export function loadState(stateDir = getDefaultStateDir()) {
  const file = getStatePath(stateDir);
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      providers: raw.providers || {},
      lastActiveProvider: raw.lastActiveProvider || null,
      updatedAt: raw.updatedAt || null,
      savings: raw.savings || { providers: {}, firstRecordedAt: null, lastRecordedAt: null },
      rate_limits: raw.rate_limits || null,
      quotaHealth: raw.quotaHealth || null,
    };
  } catch {
    return {
      providers: {},
      lastActiveProvider: null,
      updatedAt: null,
      savings: { providers: {}, firstRecordedAt: null, lastRecordedAt: null },
      rate_limits: null,
      quotaHealth: null,
    };
  }
}

/**
 * Records prompt/response character counts for a successful turn, used for cost savings estimation.
 * @param {object} state
 * @param {string} providerId
 * @param {{ promptChars: number, responseChars: number, now?: Date }} opts
 */
export function recordTurnSavings(state, providerId, { promptChars, responseChars, role, now = new Date() } = {}) {
  if (!state.savings) {
    state.savings = { providers: {}, firstRecordedAt: null, lastRecordedAt: null };
  }
  const s = state.savings;
  if (!s.firstRecordedAt) s.firstRecordedAt = now.toISOString();
  s.lastRecordedAt = now.toISOString();
  if (!s.providers[providerId]) {
    s.providers[providerId] = { turnCount: 0, promptChars: 0, responseChars: 0 };
  }
  const p = s.providers[providerId];
  p.turnCount += 1;
  p.promptChars += promptChars || 0;
  p.responseChars += responseChars || 0;
  if (role) {
    if (!s.byRole) s.byRole = Object.create(null);
    if (!Object.hasOwn(s.byRole, role)) {
      Object.defineProperty(s.byRole, role, {
        value: { turnCount: 0, promptChars: 0, responseChars: 0 },
        writable: true, enumerable: true, configurable: true,
      });
    }
    const r = s.byRole[role];
    r.turnCount += 1;
    r.promptChars += promptChars || 0;
    r.responseChars += responseChars || 0;
  }
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code !== "ESRCH"; }
}

function withStateLock(stateDir, fn) {
  fs.mkdirSync(stateDir, { recursive: true });
  const lockPath = getStatePath(stateDir) + ".lock";
  const RETRIES = 40;
  const DELAY_MS = 50;
  const STALE_MS = 5000;
  let acquired = false;
  for (let i = 0; i < RETRIES; i++) {
    try {
      fs.writeFileSync(lockPath, String(process.pid), { flag: "wx", encoding: "utf8" });
      acquired = true;
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (i >= Math.floor(RETRIES / 2)) {
        const reclaimPath = `${lockPath}.reclaim`;
        const tmpReclaim = `${reclaimPath}.pid.${process.pid}`;
        let ownedReclaim = false;
        try {
          fs.writeFileSync(tmpReclaim, String(process.pid), "utf8");
          try {
            fs.linkSync(tmpReclaim, reclaimPath);
            ownedReclaim = true;
          } catch (re) {
            if (re.code !== "EEXIST") throw re;
            // Pre-check before stealing: only steal if content is dead or empty
            try {
              const content = fs.readFileSync(reclaimPath, "utf8").trim();
              const reclaimPid = parseInt(content, 10);
              if (isNaN(reclaimPid) || !isPidAlive(reclaimPid)) {
                const tmpDead = `${reclaimPath}.dead.${process.pid}`;
                try {
                  fs.renameSync(reclaimPath, tmpDead);
                  const after = fs.readFileSync(tmpDead, "utf8").trim();
                  const afterPid = parseInt(after, 10);
                  if (!isNaN(afterPid) && isPidAlive(afterPid)) {
                    // Raced with a new live reclaimer — restore without overwriting via linkSync
                    try { fs.linkSync(tmpDead, reclaimPath); } catch {}
                  } else {
                    // Zombie cleared — try to claim .reclaim ourselves
                    try {
                      fs.linkSync(tmpReclaim, reclaimPath);
                      ownedReclaim = true;
                    } catch {}
                  }
                } catch (stealErr) {
                  if (stealErr.code !== "ENOENT") throw stealErr;
                } finally {
                  try { fs.unlinkSync(tmpDead); } catch {}
                }
              }
              // else: live reclaimer — do not interfere
            } catch (readErr) {
              if (readErr.code !== "ENOENT") throw readErr;
              // .reclaim removed between EEXIST and read — normal contention
            }
          }
          if (ownedReclaim) {
            try {
              const st = fs.statSync(lockPath);
              if (Date.now() - st.mtimeMs > STALE_MS) {
                const lockPid = parseInt(fs.readFileSync(lockPath, "utf8").trim(), 10);
                if (!isNaN(lockPid) && !isPidAlive(lockPid)) {
                  const tmpClaim = `${lockPath}.claiming.${process.pid}`;
                  fs.writeFileSync(tmpClaim, String(process.pid), "utf8");
                  fs.renameSync(tmpClaim, lockPath);
                  acquired = true;
                }
              }
            } catch (statErr) {
              if (statErr.code !== "ENOENT") throw statErr;
            }
          }
        } finally {
          try { fs.unlinkSync(tmpReclaim); } catch {}
          if (ownedReclaim) {
            try {
              const reclaimContent = fs.readFileSync(reclaimPath, "utf8").trim();
              if (reclaimContent === String(process.pid)) fs.unlinkSync(reclaimPath);
            } catch {}
          }
        }
        if (acquired) break;
      }
      const _sleepEnd = Date.now() + DELAY_MS; while (Date.now() < _sleepEnd) {}
    }
  }
  if (!acquired) {
    throw new Error(`withStateLock: could not acquire lock at ${lockPath} after ${RETRIES} retries`);
  }
  try {
    return fn();
  } finally {
    try {
      const content = fs.readFileSync(lockPath, "utf8");
      if (content.trim() === String(process.pid)) {
        fs.unlinkSync(lockPath);
      }
    } catch {}
  }
}

function saveStateRaw(state, stateDir) {
  fs.mkdirSync(stateDir, { recursive: true });
  const next = {
    ...state,
    updatedAt: new Date().toISOString(),
  };
  const dest = getStatePath(stateDir);
  const tmp = `${dest}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, dest);
  return next;
}

export function saveState(state, stateDir = getDefaultStateDir()) {
  return withStateLock(stateDir, () => saveStateRaw(state, stateDir));
}

export function updateState(fn, stateDir = getDefaultStateDir()) {
  return withStateLock(stateDir, () => {
    const current = loadState(stateDir);
    return saveStateRaw(fn(current), stateDir);
  });
}

export function updateStateRateLimits(rateLimits, stateDir = getDefaultStateDir()) {
  return updateState((current) => recordRateLimits(current, rateLimits), stateDir);
}

/**
 * Checks if a provider is currently in an active quota cooldown.
 * @param {object} state
 * @param {string} providerId
 * @param {Date} [now]
 * @returns {{ coolingDown: boolean, until: string | null, remainingMinutes: number }}
 */
export function getProviderCooldown(state, providerId, now = new Date()) {
  const entry = state?.providers?.[providerId];
  if (!entry || !entry.cooldownUntil) {
    return { coolingDown: false, until: null, remainingMinutes: 0 };
  }
  const untilDate = new Date(entry.cooldownUntil);
  if (Number.isNaN(untilDate.getTime()) || now >= untilDate) {
    return { coolingDown: false, until: null, remainingMinutes: 0 };
  }
  const remainingMinutes = Math.max(1, Math.ceil((untilDate.getTime() - now.getTime()) / 60_000));
  return {
    coolingDown: true,
    until: entry.cooldownUntil,
    remainingMinutes,
  };
}

/**
 * Returns a compact single-line status string for use in status bars and pre-flight hooks.
 * Format: active=X · cooling=Y(42m),Z(1h5m) · ready=A,B · auth_expired=C
 *
 * @param {object} state
 * @param {object} config  — expects config.chainEntries (normalized) or config.chain (string[])
 * @param {{ now?: Date }} [opts]
 * @returns {string}
 */
export function formatShortStatus(state, config, { now = new Date() } = {}) {
  const entries = config.chainEntries || (config.chain || []).map((p) => ({ provider: p, key: p }));
  const lastActive = state.lastActiveProvider || null;

  const cooling = [];
  const ready = [];
  const authExpired = [];

  for (const entry of entries) {
    const key = typeof entry === "string" ? entry : (entry.key || entry.provider);
    const pState = state.providers?.[key] || {};
    const cd = getProviderCooldown(state, key, now);

    if (pState.status === "auth_expired") {
      authExpired.push(key);
    } else if (cd.coolingDown) {
      const mins = cd.remainingMinutes;
      const fmt = mins >= 60 ? `${Math.floor(mins / 60)}h${mins % 60}m` : `${mins}m`;
      cooling.push(`${key}(${fmt})`);
    } else {
      ready.push(key);
    }
  }

  const segments = [];

  const activeKey = (lastActive && ready.includes(lastActive)) ? lastActive : (ready[0] || null);
  if (activeKey) {
    segments.push(`active=${activeKey}`);
    if (cooling.length > 0) segments.push(`cooling=${cooling.join(",")}`);
    segments.push(`ready=${ready.join(",")}`);
  } else {
    if (cooling.length > 0) segments.push(`cooling=${cooling.join(",")}`);
  }

  if (authExpired.length > 0) segments.push(`auth_expired=${authExpired.join(",")}`);

  return segments.join(" · ") || "no_providers";
}

/**
 * Parses Claude Code statusLine JSON piped to stdin.
 * Returns { five_hour?, seven_day? } with { used_percentage, resets_at } or null if absent/malformed.
 */
export function parseStatuslineInput(text) {
  if (!text || !text.trim()) return null;
  try {
    const data = JSON.parse(text.trim());
    if (!data || typeof data !== "object") return null;
    const rl = data.rate_limits;
    if (!rl || typeof rl !== "object") return null;
    const result = {};
    for (const window of ["five_hour", "seven_day"]) {
      const w = rl[window];
      if (!w || typeof w !== "object") continue;
      if (typeof w.used_percentage !== "number" || !Number.isFinite(w.used_percentage) ||
          w.used_percentage < 0 || w.used_percentage > 100) continue;
      if (typeof w.resets_at !== "string" && typeof w.resets_at !== "number") continue;
      result[window] = { used_percentage: w.used_percentage, resets_at: w.resets_at };
    }
    return Object.keys(result).length > 0 ? result : null;
  } catch {
    return null;
  }
}

/**
 * Returns a new state object with rate_limits merged in from a statusLine event.
 * Does NOT mutate state or write to disk — caller must call saveState if persisting.
 */
export function recordRateLimits(state, rateLimits, { now = new Date() } = {}) {
  return {
    ...state,
    rate_limits: {
      ...rateLimits,
      checkedAt: now.toISOString(),
      source: "claude_statusline",
    },
  };
}

/**
 * Checks whether `now` falls inside any "HH:MM-HH:MM" time window.
 * Supports overnight spans like "23:00-08:00".
 * When `timezone` is a valid IANA name, times are evaluated in that zone;
 * otherwise falls back to the host's local time.
 *
 * @param {string[]} windows
 * @param {Date} [now]
 * @param {string} [timezone]  IANA timezone name e.g. "America/New_York"
 * @returns {string | null} Matching window string, or null
 */
export function findActiveTimeWindow(windows = [], now = new Date(), timezone = undefined) {
  let curMinutes;
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        hour: "numeric", minute: "numeric", hourCycle: "h23", timeZone: timezone,
      }).formatToParts(now);
      const h = Number.parseInt(parts.find(p => p.type === "hour")?.value ?? "0", 10) % 24;
      const m = Number.parseInt(parts.find(p => p.type === "minute")?.value ?? "0", 10);
      curMinutes = h * 60 + m;
    } catch {
      curMinutes = now.getHours() * 60 + now.getMinutes();
    }
  } else {
    curMinutes = now.getHours() * 60 + now.getMinutes();
  }
  for (const win of windows) {
    const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(String(win).trim());
    if (!m) continue;
    const start = Number.parseInt(m[1], 10) * 60 + Number.parseInt(m[2], 10);
    const end = Number.parseInt(m[3], 10) * 60 + Number.parseInt(m[4], 10);
    if (start <= end) {
      if (curMinutes >= start && curMinutes < end) return win;
    } else {
      // Overnight window e.g. 23:00-08:00
      if (curMinutes >= start || curMinutes < end) return win;
    }
  }
  return null;
}

/**
 * Records a quota health level transition in state, deduplicating same-level repeats.
 * Returns { state, emitted } — emitted is true only when the level actually changed.
 *
 * @param {object} state
 * @param {string} level  'ok'|'warning'|'critical'
 * @param {string} reason
 * @param {Date} [now]
 * @returns {{ state: object, emitted: boolean }}
 */
export function recordQuotaHealthTransition(state, level, reason, now = new Date()) {
  const qh = state.quotaHealth ?? { level: null, lastTransitionAt: null, notices: [] };
  const assessedAt = now.toISOString();
  if (qh.level === level) {
    return { state: { ...state, quotaHealth: { ...qh, assessedAt } }, emitted: false };
  }
  const notice = { level, reason, transitionedAt: now.toISOString(), read: false };
  const updatedQh = {
    level,
    lastTransitionAt: now.toISOString(),
    assessedAt,
    notices: [...(qh.notices ?? []), notice],
  };
  return { state: { ...state, quotaHealth: updatedQh }, emitted: true };
}

/**
 * Returns unread quota health notices, optionally filtered to those after afterIso.
 *
 * @param {object} state
 * @param {string|null} [afterIso]
 * @returns {Array}
 */
export function getUnreadQuotaNotices(state, afterIso = null) {
  const notices = state?.quotaHealth?.notices ?? [];
  return notices.filter(
    (n) => !n.read && (afterIso === null || n.transitionedAt > afterIso),
  );
}

/**
 * Returns state with all quota notices marked as read.
 *
 * @param {object} state
 * @returns {object}
 */
export function markQuotaNoticesRead(state) {
  const notices = state?.quotaHealth?.notices;
  if (!notices?.length) return state;
  return {
    ...state,
    quotaHealth: {
      ...state.quotaHealth,
      notices: notices.map((n) => ({ ...n, read: true })),
    },
  };
}
