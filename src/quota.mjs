/**
 * Quota & rate-limit detection + reset timestamp parser for subscription CLIs
 * (Claude Code CLI, OpenAI Codex CLI, Google Antigravity / Gemini CLI).
 */

export const LIMIT_PATTERNS = [
  /usage_limit_reached/i,
  /hit your (?:5-hour|weekly|daily|monthly|session|usage) limit/i,
  /You[\x27‘’]ve hit your (?:usage|session|weekly|daily|monthly|5-hour|Opus|Sonnet|model) limit/i,
  /You[\x27’’]ve hit your limit\b/i,
  /\bRate limit reached\b/i,
  /rate_limit_error/i,
  /quota[ _-]?exceeded/i,
  /ResourceExhausted/i,
  /\bRESOURCE_EXHAUSTED\b/i,
  /\bMODEL_CAPACITY_EXHAUSTED\b/i,
  /too many requests/i,
  /\bHTTP\s*429\b/i,
  /\bstatus(?:\s+code)?:\s*429\b/i,
  /Request rejected \(429\)/i,
  /exceeded your current quota/i,
  /try again in \d+\s*(?:minutes?|hours?|seconds?)/i,
];

export const AUTH_PATTERNS = [
  /not logged in/i,
  /OAuth token refresh failed/i,
  /OAuth token has expired/i,
  /Invalid API key/i,
  /RefreshTokenFailed/i,
  /\brefresh_token_reused\b/i,
  /\binvalid_grant\b/i,
  /\bUNAUTHENTICATED\b/,
  /authentication required/i,
  /auth_expired/i,
  /\bbearer token\b[^.]*\b(?:missing|invalid|required|not (?:found|provided)|expired)\b/i,
  /\b(?:missing|invalid|required)\b[^.]*\b(?:bearer(?: or basic)?)\b[^.]*\b(?:token|auth(?:entication)?)\b/i,
  /\bbasic auth(?:entication)?\b[^.]*\b(?:failed|missing|invalid|required)\b/i,
  /\b(?:missing|invalid|required)\b[^.]*\bbasic auth(?:entication)?\b/i,
  /\bHTTP\s*401\b/i,
  /\b401\s+Unauthorized\b/i,
];

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

const WEEKDAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

// Iteratively converge on the UTC ms for a given local year/month/day/hour/minute in `tz`.
// Two iterations suffice for any real-world UTC offset; the third guards against edge cases.
// For spring-forward gap times (nonexistent local times) the result lands past the gap but
// the exact returned minute is unspecified. For fall-back ambiguous times use _localTimeToUTCCandidates.
function _localTimeToUTC(year, month, day, hour, minute, tz) {
  const targetMs = Date.UTC(year, month, day, hour, minute, 0);
  let utcMs = targetMs;
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(new Date(utcMs));
    const p = t => parseInt(parts.find(x => x.type === t)?.value ?? '0', 10);
    const h = p('hour');
    const tzMs = Date.UTC(p('year'), p('month') - 1, p('day'), h === 24 ? 0 : h, p('minute'));
    if (tzMs === targetMs) break;
    utcMs += targetMs - tzMs;
  }
  return new Date(utcMs);
}

function _isValidTimeZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; }
  catch { return false; }
}

// During DST fall-back, two UTC instants share the same local time; returns both ascending.
// Probes ±30 min and ±60 min to cover both standard (1-hour) and Lord_Howe (30-minute) DST shifts.
// For spring-forward gaps, returns only the first valid instant after the gap.
function _localTimeToUTCCandidates(year, month, day, hour, minute, tz) {
  const first = _localTimeToUTC(year, month, day, hour, minute, tz);
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const matches = candidate => {
    const parts = fmt.formatToParts(candidate);
    const p = type => parseInt(parts.find(x => x.type === type)?.value ?? '0', 10);
    const h = p('hour');
    return (h === 24 ? 0 : h) === hour && p('minute') === minute;
  };
  const seen = new Set([first.getTime()]);
  const candidates = [first];
  for (const delta of [-3600_000, -1800_000, 1800_000, 3600_000]) {
    const probe = new Date(first.getTime() + delta);
    if (!seen.has(probe.getTime()) && matches(probe)) {
      seen.add(probe.getTime());
      candidates.push(probe);
    }
  }
  return candidates.sort((a, b) => a.getTime() - b.getTime());
}

function _weekdayInTZ(date, tz) {
  const wd = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(date);
  return WEEKDAYS[wd.toLowerCase().slice(0, 3)] ?? 0;
}

function _nowPartsInTZ(now, tz) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(now);
  const p = t => parseInt(parts.find(x => x.type === t)?.value ?? '0', 10);
  const h = p('hour');
  return { year: p('year'), month: p('month') - 1, day: p('day'), hour: h === 24 ? 0 : h, minute: p('minute') };
}

/**
 * Returns true if the CLI stdout/stderr indicates a subscription quota or rate limit.
 * @param {string} output
 * @returns {boolean}
 */
export function isQuotaError(output) {
  if (!output || typeof output !== "string") return false;
  return LIMIT_PATTERNS.some((re) => re.test(output));
}

/**
 * Returns true if the CLI stdout/stderr indicates an auth/credential failure.
 * @param {string} output
 * @returns {boolean}
 */
export function isAuthError(output) {
  if (!output || typeof output !== "string") return false;
  return AUTH_PATTERNS.some((re) => re.test(output));
}

/**
 * Parses a human-readable reset timestamp from a CLI quota message.
 * Supports:
 *  - "resets 6:50pm" / "resets 10am" / "resets at 14:30"
 *  - "resets Nov 28, 10:00am" / "resets Nov 28 at 2pm"
 *  - "try again in 45 minutes" / "try again in 2 hours" / "retry after 120s"
 *
 * @param {string} output
 * @param {Date} [now]
 * @returns {Date | null}
 */
export function parseResetTime(output, now = new Date()) {
  if (!output || typeof output !== "string") return null;

  // 1. Relative duration: "try again in 45 minutes" / "retry after 300s"
  const relMatch = output.match(
    /(?:try again in|retry after|resets in)\s+(\d+)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\b/i
  );
  if (relMatch) {
    const amount = Number.parseInt(relMatch[1], 10);
    const unit = relMatch[2].toLowerCase();
    const mult = unit.startsWith("h")
      ? 3600_000
      : unit.startsWith("m")
      ? 60_000
      : 1_000;
    return new Date(now.getTime() + amount * mult);
  }

  // 2a. Codex absolute date: "Try again at 3:45 PM" or "Try again at Nov 28th, 2026 3:45 PM"
  const codexAbsMatch = output.match(
    /[Tt]ry again at\s+(?:([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})?\s*)?(\d{1,2})(?::(\d{2}))?\s*([AP]M)/i
  );
  if (codexAbsMatch) {
    let hour = Number.parseInt(codexAbsMatch[4], 10);
    const minute = Number.parseInt(codexAbsMatch[5] || "0", 10);
    const meridiem = codexAbsMatch[6].toUpperCase();
    if (meridiem === "PM" && hour < 12) hour += 12;
    if (meridiem === "AM" && hour === 12) hour = 0;
    const candidate = new Date(now);
    if (codexAbsMatch[1]) {
      const monthIdx = MONTHS[codexAbsMatch[1].toLowerCase()];
      if (monthIdx === undefined) return null;
      const day = Number.parseInt(codexAbsMatch[2], 10);
      const year = codexAbsMatch[3]
        ? Number.parseInt(codexAbsMatch[3], 10)
        : candidate.getFullYear();
      candidate.setFullYear(year, monthIdx, day);
      candidate.setHours(hour, minute, 0, 0);
      if (!codexAbsMatch[3] && candidate.getTime() < now.getTime() - 6 * 3600_000) {
        candidate.setFullYear(candidate.getFullYear() + 1);
      }
    } else {
      candidate.setHours(hour, minute, 0, 0);
      if (candidate.getTime() <= now.getTime()) {
        candidate.setDate(candidate.getDate() + 1);
      }
    }
    return candidate;
  }

  // 2b. Weekday reset: "resets Mon 12:00am" or "resets Monday at 9am (America/New_York)"
  const weekdayMatch = output.match(
    /resets(?:\s+on)?\s+(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*([ap]m)?(?:\s*\(([^)]+)\))?/i
  );
  if (weekdayMatch) {
    const targetDay = WEEKDAYS[weekdayMatch[1].toLowerCase().slice(0, 3)];
    if (targetDay !== undefined) {
      let hour = Number.parseInt(weekdayMatch[2], 10);
      const minute = Number.parseInt(weekdayMatch[3] || "0", 10);
      const meridiem = (weekdayMatch[4] || "").toLowerCase();
      if (meridiem === "pm" && hour < 12) hour += 12;
      if (meridiem === "am" && hour === 12) hour = 0;
      const rawTzW = weekdayMatch[5]?.trim();
      const tz = rawTzW && _isValidTimeZone(rawTzW) ? rawTzW : null;
      if (tz) {
        const local = _nowPartsInTZ(now, tz);
        const todayWeekday = _weekdayInTZ(now, tz);
        let daysUntil = (targetDay - todayWeekday + 7) % 7;
        if (daysUntil === 0) {
          const next = _localTimeToUTCCandidates(local.year, local.month, local.day, hour, minute, tz)
            .find(c => c.getTime() > now.getTime());
          if (next) return next;
          daysUntil = 7;
        }
        const futureCands = _localTimeToUTCCandidates(local.year, local.month, local.day + daysUntil, hour, minute, tz);
        return futureCands.find(c => c.getTime() > now.getTime()) ?? futureCands[0];
      }
      const candidate = new Date(now);
      candidate.setHours(hour, minute, 0, 0);
      const daysUntil = (targetDay - now.getDay() + 7) % 7 || (candidate <= now ? 7 : 0);
      candidate.setDate(candidate.getDate() + daysUntil);
      return candidate;
    }
  }

  // 2c. Explicit month + day + time: "resets Nov 28, 10:00am" or "resets Nov 28 at 6pm"
  const dateMatch = output.match(
    /resets(?:\s+on)?\s+([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:,|\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*([ap]m)?/i
  );
  if (dateMatch) {
    const monthIdx = MONTHS[dateMatch[1].toLowerCase()];
    if (monthIdx !== undefined) {
      const day = Number.parseInt(dateMatch[2], 10);
      let hour = Number.parseInt(dateMatch[3], 10);
      const minute = Number.parseInt(dateMatch[4] || "0", 10);
      const meridiem = (dateMatch[5] || "").toLowerCase();
      if (meridiem === "pm" && hour < 12) hour += 12;
      if (meridiem === "am" && hour === 12) hour = 0;

      const candidate = new Date(now);
      candidate.setFullYear(now.getFullYear(), monthIdx, day);
      candidate.setHours(hour, minute, 0, 0);
      if (candidate.getTime() < now.getTime() - 6 * 3600_000) {
        candidate.setFullYear(candidate.getFullYear() + 1);
      }
      return candidate;
    }
  }

  // 3. Same-day/next-day time of day: "resets 6:50pm" / "resets 3:20pm (America/New_York)"
  const timeMatch = output.match(
    /resets(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*([ap]m)\b(?:\s*\(([^)]+)\))?/i
  );
  if (timeMatch) {
    let hour = Number.parseInt(timeMatch[1], 10) % 12;
    if (timeMatch[3].toLowerCase() === "pm") hour += 12;
    const minute = Number.parseInt(timeMatch[2] || "0", 10);
    const rawTz = timeMatch[4]?.trim();
    const tz = rawTz && _isValidTimeZone(rawTz) ? rawTz : null;
    if (tz) {
      const local = _nowPartsInTZ(now, tz);
      const next = _localTimeToUTCCandidates(local.year, local.month, local.day, hour, minute, tz)
        .find(c => c.getTime() > now.getTime());
      if (next) return next;
      const nextDayCands = _localTimeToUTCCandidates(local.year, local.month, local.day + 1, hour, minute, tz);
      return nextDayCands.find(c => c.getTime() > now.getTime()) ?? nextDayCands[0];
    }
    const candidate = new Date(now);
    candidate.setHours(hour, minute, 0, 0);
    if (candidate > now) {
      return candidate;
    }
    // If reset time just passed within the last 10 minutes, lift soon; otherwise tomorrow
    const diffMs = now.getTime() - candidate.getTime();
    if (diffMs < 10 * 60_000) {
      return new Date(now.getTime() + 60_000);
    }
    candidate.setDate(candidate.getDate() + 1);
    return candidate;
  }

  return null;
}

const HTTP_DATE_IMF = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;
const HTTP_DATE_RFC850 = /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{2}-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} \d{2}:\d{2}:\d{2} GMT$/;
const HTTP_DATE_ASCTIME = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/;

function isHttpDate(s) {
  return HTTP_DATE_IMF.test(s) || HTTP_DATE_RFC850.test(s) || HTTP_DATE_ASCTIME.test(s);
}

function parseHttpDate(s) {
  if (HTTP_DATE_ASCTIME.test(s)) return new Date(s + ' GMT');
  return new Date(s);
}

/**
 * Parses a raw Retry-After header value as either integer seconds or an HTTP-date.
 * Returns a future Date on success, or null for malformed/past values.
 * Only accepts the two forms defined in RFC 9110: delay-seconds and HTTP-date.
 * Note: CLI header availability is not guaranteed — treat absence as a normal fallback.
 *
 * @param {string} value
 * @param {Date} [now]
 * @returns {Date | null}
 */
export function parseRetryAfterValue(value, now = new Date()) {
  if (!value || typeof value !== "string") return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    const secs = Number.parseInt(trimmed, 10);
    if (secs <= 0) return null;
    const result = new Date(now.getTime() + secs * 1_000);
    return result > now ? result : null;
  }
  if (!isHttpDate(trimmed)) return null;
  const parsed = parseHttpDate(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed > now ? parsed : null;
}

/**
 * Computes the cooldown expiration timestamp for an exhausted provider.
 * When the CLI output contains a `Retry-After:` header and the output is a
 * classified throttle failure, the hint is honored (provenance: 'hint').
 * Falls back to parseResetTime (provenance: 'parsed') or the default duration
 * (provenance: 'default') when no valid hint is present.
 * Adds a buffer when a concrete reset timestamp is parsed.
 *
 * @param {string} output
 * @param {{ now?: Date, defaultMinutes?: number, bufferMinutes?: number }} [opts]
 * @returns {Date & { provenance: 'hint' | 'parsed' | 'default' }}
 */
export function computeCooldownUntil(output, opts = {}) {
  const now = opts.now || new Date();
  const defaultMinutes = opts.defaultMinutes ?? 60;
  const bufferMinutes = opts.bufferMinutes ?? 5;

  const stamp = (date, provenance) => Object.assign(new Date(date.getTime()), { provenance });

  if (isQuotaError(output)) {
    const headerMatch = output.match(/^[ \t]*Retry-After:[ \t]*([^\r\n]*)/im);
    if (headerMatch) {
      const hint = parseRetryAfterValue(headerMatch[1], now);
      if (hint) {
        return stamp(new Date(hint.getTime() + bufferMinutes * 60_000), 'hint');
      }
    }
  }

  const parsed = parseResetTime(output, now);
  if (parsed) {
    return stamp(new Date(parsed.getTime() + bufferMinutes * 60_000), 'parsed');
  }
  return stamp(new Date(now.getTime() + defaultMinutes * 60_000), 'default');
}

/**
 * Detects whether a prompt is an automated OpenClaw background heartbeat poll.
 * @param {string} prompt
 * @returns {boolean}
 */
export function isHeartbeatPrompt(prompt) {
  if (!prompt || typeof prompt !== "string") return false;
  return (
    prompt.includes("[OpenClaw heartbeat poll]") ||
    prompt.includes("If nothing needs attention, reply NO_REPLY")
  );
}

export const QUOTA_STALE_MS = 10 * 60_000;

export const DEFAULT_QUOTA_CONFIG = {
  warningPct: 80,
  criticalPct: 90,
};

/**
 * Normalizes a raw quota telemetry entry for a single provider/account.
 * Returns a canonical form with unknown/stale flags and computed pct/ratio.
 *
 * @param {{ providerId?: string, source?: string, accountId?: string, allowanceUsed?: number, allowanceTotal?: number, checkedAt?: string }} raw
 * @param {Date} [now]
 * @returns {{ providerId: string|null, source: string|null, accountId: string|null, allowanceUsed: number|null, allowanceTotal: number|null, ratio: number|"overflow"|null, pct: number|"overflow"|null, checkedAt: string|null, unknown: boolean, stale: boolean }}
 */
export function normalizeQuotaTelemetry(raw, now = new Date()) {
  const { providerId, source, accountId, allowanceUsed, allowanceTotal, checkedAt } = raw || {};
  const hasData =
    Number.isFinite(allowanceUsed) &&
    allowanceUsed >= 0 &&
    Number.isFinite(allowanceTotal) &&
    allowanceTotal > 0;
  const unknown = !hasData;
  const checkedAtMs = checkedAt ? new Date(checkedAt).getTime() : null;
  const freshnessBad =
    checkedAtMs === null ||
    Number.isNaN(checkedAtMs) ||
    checkedAtMs > now.getTime() ||
    now.getTime() - checkedAtMs > QUOTA_STALE_MS;
  const stale = freshnessBad;
  const rawRatio = hasData ? (allowanceUsed / allowanceTotal) * 100 : null;
  const isOverflow = rawRatio !== null && !Number.isFinite(rawRatio);
  const ratio = isOverflow ? "overflow" : rawRatio;
  const pct = isOverflow ? "overflow" : (ratio !== null ? Math.round(ratio) : null);
  return {
    providerId: providerId ?? null,
    source: source ?? null,
    accountId: accountId ?? null,
    allowanceUsed: hasData ? allowanceUsed : null,
    allowanceTotal: hasData ? allowanceTotal : null,
    ratio,
    pct,
    isOverflow,
    checkedAt: checkedAt ?? null,
    unknown,
    stale,
  };
}

function _buildQuotaPools(normalizedList) {
  const sourceMap = new Map();
  for (const entry of normalizedList) {
    const key =
      entry.accountId != null ? `acct:${entry.accountId}` :
      entry.source != null ? `src:${entry.source}` :
      "noidentity";
    if (!sourceMap.has(key)) {
      sourceMap.set(key, { source: entry.source, accountId: entry.accountId, entries: [] });
    }
    sourceMap.get(key).entries.push(entry);
  }
  const pools = [];
  for (const [, pool] of sourceMap) {
    const measuredEntries = pool.entries.filter((e) => !e.unknown && !e.stale);
    const staleEntries = pool.entries.filter((e) => !e.unknown && e.stale);
    if (measuredEntries.length > 0) {
      const isOverflowPool = measuredEntries.some((e) => e.isOverflow);
      if (isOverflowPool) {
        pools.push({ source: pool.source, accountId: pool.accountId, ratio: "overflow", pct: "overflow", unknown: false, stale: false, isOverflow: true, entries: pool.entries });
      } else {
        const maxRatio = Math.max(...measuredEntries.map((e) => e.ratio));
        pools.push({ source: pool.source, accountId: pool.accountId, ratio: maxRatio, pct: Math.round(maxRatio), unknown: false, stale: false, isOverflow: false, entries: pool.entries });
      }
    } else if (staleEntries.length > 0) {
      pools.push({ source: pool.source, accountId: pool.accountId, ratio: null, pct: null, unknown: false, stale: true, isOverflow: false, entries: pool.entries });
    } else {
      const allStale = pool.entries.every((e) => e.stale);
      pools.push({ source: pool.source, accountId: pool.accountId, ratio: null, pct: null, unknown: true, stale: allStale, isOverflow: false, entries: pool.entries });
    }
  }
  return pools;
}

/**
 * Assesses overall quota health from a list of normalized telemetry entries.
 * - Shared-account models (same non-null source) are treated as one pool.
 * - Percentage thresholds apply only to pools with measured (non-unknown, non-stale) data.
 * - Degraded redundancy (only one independent pool with healthy routes) triggers warning.
 *
 * @param {Array} telemetryList  Results of normalizeQuotaTelemetry()
 * @param {{ warningPct?: number, criticalPct?: number }} [config]
 * @param {Record<string,boolean>|null} [readinessMap]  CS-50 verified-readiness evidence (providerId → isReady)
 * @returns {{ level: 'ok'|'warning'|'critical', reason: string, shouldDeferBackground: boolean, pools: Array }}
 */
export function assessQuotaHealth(telemetryList, config = {}, readinessMap = null) {
  const warningPct = config.warningPct ?? DEFAULT_QUOTA_CONFIG.warningPct;
  const criticalPct = config.criticalPct ?? DEFAULT_QUOTA_CONFIG.criticalPct;
  const pools = _buildQuotaPools(telemetryList || []);

  // Overflow pools outrank every finite pool regardless of insertion order.
  const checkOrder = [...pools].sort((a, b) => (b.isOverflow ? 1 : 0) - (a.isOverflow ? 1 : 0));

  for (const pool of checkOrder) {
    if (pool.unknown || pool.stale) continue;
    if (pool.isOverflow || (pool.ratio !== null && pool.ratio >= criticalPct)) {
      const usageStr = pool.isOverflow ? "overflow" : `${pool.pct}%`;
      return {
        level: "critical",
        reason: `quota pool '${pool.source ?? pool.accountId ?? "unknown"}' at ${usageStr} (critical >= ${criticalPct}%)`,
        shouldDeferBackground: true,
        pools,
      };
    }
  }
  for (const pool of checkOrder) {
    if (pool.unknown || pool.stale) continue;
    if (!pool.isOverflow && pool.ratio !== null && pool.ratio >= warningPct) {
      const usageStr = pool.isOverflow ? "overflow" : `${pool.pct}%`;
      return {
        level: "warning",
        reason: `quota pool '${pool.source ?? pool.accountId ?? "unknown"}' at ${usageStr} (warning >= ${warningPct}%)`,
        shouldDeferBackground: true,
        pools,
      };
    }
  }

  // Degraded redundancy: count independent verified routes from CS-50 readiness evidence.
  // Null and empty readiness maps both mean zero evidence; require explicit accountId for independence.
  const rm = readinessMap ?? {};
  const knownHealthyPools = pools.filter((p) => {
    if (p.accountId == null) return false;
    return p.entries.some((e) => rm[e.providerId] === true);
  });
  const verifiedCount = knownHealthyPools.length;
  if (pools.length > 0 && verifiedCount < 2) {
    const routeWord = verifiedCount === 1 ? "route" : "routes";
    return {
      level: "warning",
      reason: `degraded redundancy: ${verifiedCount} verified independent ${routeWord} remain${verifiedCount === 1 ? "s" : ""}`,
      shouldDeferBackground: true,
      pools,
    };
  }

  return { level: "ok", reason: "all quota pools healthy", shouldDeferBackground: false, pools };
}
