import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDefaultStateDir } from "./state.mjs";

const MAX_TURNS_STORED = 30;
const MAX_HANDOFF_TURNS = 8;
const MAX_TEXT_CHARS = 1200;

export function getBatonPath(stateDir = getDefaultStateDir()) {
  return path.join(stateDir, "clawsub-baton.json");
}

/**
 * Loads the shared cross-model session baton store.
 * Keyed by sessionKey (default: "main") so multiple conversations or worker tasks
 * each maintain their own cross-provider continuity ledger.
 */
export function loadBatonStore(stateDir = getDefaultStateDir()) {
  const file = getBatonPath(stateDir);
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      sessions: raw.sessions || {},
      updatedAt: raw.updatedAt || null,
    };
  } catch {
    return { sessions: {}, updatedAt: null };
  }
}

export function saveBatonStore(store, stateDir = getDefaultStateDir()) {
  fs.mkdirSync(stateDir, { recursive: true });
  const next = {
    ...store,
    updatedAt: new Date().toISOString(),
  };
  const finalPath = getBatonPath(stateDir);
  const tmpPath = `${finalPath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  fs.renameSync(tmpPath, finalPath);
  return next;
}

export function getSessionBaton(store, sessionKey = "main") {
  if (!store.sessions[sessionKey]) {
    store.sessions[sessionKey] = {
      sessionKey,
      turnCounter: 0,
      lastProvider: null,
      providerNativeSessions: {},
      lastSeenTurnByProvider: {},
      pendingMidTurnHandoff: null,
      turns: [],
    };
  }
  return store.sessions[sessionKey];
}

function truncateText(text, maxChars = MAX_TEXT_CHARS) {
  if (!text || typeof text !== "string") return "";
  const cleaned = text.trim();
  if (cleaned.length <= maxChars) return cleaned;
  return cleaned.slice(0, maxChars) + "... [truncated]";
}

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{20,}/g,
  /ghp_[A-Za-z0-9]{36}/g,
  /github_pat_[A-Za-z0-9_]{82}/g,
  /AKIA[A-Z0-9]{16}/g,
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/g,
];

export function redactSecrets(text) {
  if (!text || typeof text !== "string") return text;
  let result = text;
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, "[REDACTED]");
  }
  return result;
}

/**
 * Captures git workspace/worktree state (modified/untracked files + diff stat)
 * when a model runs out of credits mid-task so the fallback model knows what was already changed.
 */
export function captureWorktreeSnapshot(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return null;
  try {
    const statusRes = spawnSync("git", ["-C", cwd, "status", "--short"], {
      encoding: "utf8",
      timeout: 3000,
    });
    if (statusRes.status !== 0) return null;
    const statusText = (statusRes.stdout || "").trim();
    if (!statusText) return null;

    const diffRes = spawnSync("git", ["-C", cwd, "diff", "--stat"], {
      encoding: "utf8",
      timeout: 3000,
    });
    const diffStat = (diffRes.stdout || "").trim();

    return {
      modifiedFiles: statusText.split("\n").map((l) => l.trim()).filter(Boolean),
      diffStat: truncateText(diffStat, 600),
    };
  } catch {
    return null;
  }
}

/**
 * Records a mid-turn credit exhaustion event so the next provider in the failover chain
 * receives any partial output and uncommitted file changes made before the credit limit hit.
 */
export function recordMidTurnCreditExhaustion(
  store,
  {
    sessionKey = "main",
    failedProvider,
    prompt,
    partialOutput = "",
    cwd = null,
    failureReason = "quota_exhausted",
    now = new Date(),
  }
) {
  const session = getSessionBaton(store, sessionKey);
  const worktree = captureWorktreeSnapshot(cwd);
  session.pendingMidTurnHandoff = {
    failedProvider,
    failedAt: now.toISOString(),
    prompt: truncateText(redactSecrets(prompt), 800),
    partialOutput: truncateText(redactSecrets(partialOutput), 800),
    worktree,
    failureReason,
  };
  return session.pendingMidTurnHandoff;
}

/**
 * Records a completed turn into the shared session baton and updates the provider's watermark.
 */
export function recordCompletedTurn(
  store,
  {
    sessionKey = "main",
    provider,
    nativeSessionId = null,
    prompt,
    response,
    now = new Date(),
    role = null,
  }
) {
  const session = getSessionBaton(store, sessionKey);
  session.turnCounter += 1;
  const turnId = session.turnCounter;

  if (nativeSessionId) {
    session.providerNativeSessions[provider] = nativeSessionId;
  }

  session.turns.push({
    turnId,
    timestamp: now.toISOString(),
    provider,
    prompt: truncateText(redactSecrets(prompt)),
    response: truncateText(redactSecrets(response)),
    ...(role != null ? { role } : {}),
  });

  if (session.turns.length > MAX_TURNS_STORED) {
    session.turns = session.turns.slice(-MAX_TURNS_STORED);
  }

  session.lastProvider = provider;
  session.lastSeenTurnByProvider[provider] = turnId;
  session.pendingMidTurnHandoff = null;
  return turnId;
}

function _buildHandoffResult(store, { sessionKey = "main", targetProvider }) {
  const session = getSessionBaton(store, sessionKey);
  const lastSeen = session.lastSeenTurnByProvider[targetProvider] || 0;

  // Separate the compacted-history marker (if any) from real content turns.
  const compactedMarker = session.turns.find((t) => t.provider === "[compacted]") || null;
  const realTurns = session.turns.filter((t) => t.provider !== "[compacted]");

  const allMissedInBuffer = realTurns
    .filter((t) => t.turnId > lastSeen && t.provider !== targetProvider);
  const missedTurns = allMissedInBuffer.slice(-MAX_HANDOFF_TURNS);

  const midTurn = session.pendingMidTurnHandoff;
  const hasMidTurn = Boolean(midTurn && midTurn.failedProvider !== targetProvider);

  const shownCount = missedTurns.length;
  const bufferedMissedCount = allMissedInBuffer.length;
  const omittedFromBuffer = bufferedMissedCount - shownCount;

  // knownCounter: true for new stores where turnCounter is a non-negative integer; false for legacy stores.
  const knownCounter = Number.isInteger(session.turnCounter) && session.turnCounter >= 0;

  // Evicted = turns that fell off the rolling buffer before the compacted range (or buffer start).
  let evictedMissedCount = null;
  if (knownCounter) {
    if (compactedMarker?._compactedRange) {
      evictedMissedCount = Math.max(0, compactedMarker._compactedRange.firstId - 1 - lastSeen);
    } else if (!compactedMarker) {
      const firstRealId = realTurns.length > 0 ? realTurns[0].turnId : null;
      evictedMissedCount = firstRealId != null
        ? Math.max(0, firstRealId - 1 - lastSeen)
        : Math.max(0, session.turnCounter - lastSeen);
    }
    // Legacy compacted marker without _compactedRange: eviction unknown → leave null
  }

  // Compacted = turns whose content was replaced by the summary marker; content is irrecoverably gone.
  let compactedDiscarded = 0;
  let hasLegacyCompaction = false;
  if (compactedMarker) {
    const range = compactedMarker._compactedRange;
    if (range) {
      if (range.lastId > lastSeen) {
        const summarizedCount = compactedMarker._summarizedCount ?? 1;
        if (range.firstId > lastSeen) {
          compactedDiscarded = summarizedCount;
        } else {
          // Exact count is derivable only when summarizedCount equals the ID span (1:1 contiguous).
          // Otherwise the range has gaps/deletions and overlap cannot be determined exactly.
          const rangeSpan = range.lastId - range.firstId + 1;
          if (summarizedCount === rangeSpan) {
            compactedDiscarded = range.lastId - lastSeen;
          } else {
            hasLegacyCompaction = true;
          }
        }
      }
    } else {
      hasLegacyCompaction = true; // No _compactedRange: full extent unknown, overlap cannot be ruled out.
    }
  }

  const isLegacy = !knownCounter || hasLegacyCompaction;
  const hasKnownEviction = evictedMissedCount != null && evictedMissedCount > 0;
  const hasKnownOmission = omittedFromBuffer > 0 || hasKnownEviction || compactedDiscarded > 0 || hasLegacyCompaction;

  const coverage = {
    shown: shownCount,
    bufferedMissed: bufferedMissedCount,
    omittedFromBuffer,
    evictedMissed: evictedMissedCount,
    compactedDiscarded: compactedDiscarded > 0 ? compactedDiscarded : (hasLegacyCompaction ? null : 0),
    isLegacy,
  };

  if (missedTurns.length === 0 && !hasMidTurn && !hasKnownOmission) {
    return null;
  }

  const lines = [
    `[CLAWSUB SHARED SESSION BATON — HANDOFF TO ${targetProvider.toUpperCase()}]`,
    "You are continuing an active session across multiple subscription CLI models.",
    "This baton supplies a bounded recap of recent turns; native tool-state resume depends on the receiving provider's own session mechanism.",
    "Maintain seamless continuity with the prior turns and decisions below — do not restart or re-ask answered questions.",
  ];

  if (hasKnownOmission) {
    const totalEvicted = evictedMissedCount ?? 0;
    if (isLegacy) {
      const omissionParts = [];
      if (compactedDiscarded > 0) omissionParts.push(`${compactedDiscarded} compacted/discarded`);
      if (hasLegacyCompaction) omissionParts.push(`unknown discarded content (prior compaction range unknown)`);
      omissionParts.push(`prior eviction history unknown`);
      lines.push(`[Coverage: showing last ${shownCount} of ~${bufferedMissedCount}+ missed turns — ${omittedFromBuffer} omitted; ${omissionParts.join(", ")}]`);
    } else if (compactedDiscarded > 0) {
      const totalMissed = bufferedMissedCount + totalEvicted + compactedDiscarded;
      const totalDiscarded = omittedFromBuffer + totalEvicted + compactedDiscarded;
      const parts = [`${compactedDiscarded} compacted/discarded`];
      if (hasKnownEviction) parts.push(`${totalEvicted} evicted from buffer`);
      lines.push(`[Coverage: showing last ${shownCount} of ${totalMissed} missed turns — ${totalDiscarded} omitted (${parts.join(", ")}; decisions in that range are irrecoverably gone)]`);
    } else if (hasKnownEviction) {
      const totalMissed = bufferedMissedCount + evictedMissedCount;
      const totalOmitted = omittedFromBuffer + evictedMissedCount;
      lines.push(`[Coverage: showing last ${shownCount} of ${totalMissed} missed turns — ${totalOmitted} omitted (${evictedMissedCount} evicted from buffer)]`);
    } else {
      lines.push(`[Coverage: showing last ${shownCount} of ${bufferedMissedCount} missed turns — ${omittedFromBuffer} omitted]`);
    }
  }

  if (shownCount > 0) {
    lines.push("", "--- Prior Turns Completed on Other Models ---");
    for (const t of missedTurns) {
      lines.push(`[Turn #${t.turnId} via ${t.provider}]`);
      lines.push(`User: ${t.prompt}`);
      lines.push(`Assistant (${t.provider}): ${t.response}`);
    }
  }

  if (hasMidTurn) {
    const failureReason = midTurn.failureReason || "quota_exhausted";
    const failureDesc =
      failureReason === "timed_out"
        ? `timed out (hit per-attempt timeout limit) — inspect any uncommitted edits before continuing`
        : failureReason === "exec_error"
          ? `exited with an unexpected error — inspect any uncommitted edits before continuing`
          : `ran out of subscription credits`;
    lines.push(
      "",
      `--- Mid-Turn Handoff from ${midTurn.failedProvider} (${failureReason}) ---`,
      `Provider '${midTurn.failedProvider}' ${failureDesc}.`
    );
    if (midTurn.worktree?.modifiedFiles?.length) {
      lines.push(
        "Files already modified in workspace/worktree by the previous model (inspect before editing):",
        ...midTurn.worktree.modifiedFiles.map((f) => `  ${f}`)
      );
      if (midTurn.worktree.diffStat) {
        lines.push(`Diff stat:\n${midTurn.worktree.diffStat}`);
      }
    }
    if (midTurn.partialOutput) {
      lines.push(`Partial output before credit limit:\n${midTurn.partialOutput}`);
    }
  }

  lines.push("[END CLAWSUB SESSION BATON]", "");
  return { text: lines.join("\n"), coverage };
}

/**
 * Builds the cross-model Session Pass-Down header for `targetProvider`.
 *
 * Returns the header string, or `null` if `targetProvider` is already caught up and there is no
 * mid-turn handoff. For structured coverage metadata, use `injectSessionBaton`.
 */
export function buildSessionHandoffHeader(store, { sessionKey = "main", targetProvider }) {
  const result = _buildHandoffResult(store, { sessionKey, targetProvider });
  return result ? result.text : null;
}

/**
 * Compacts a session's turn history in-place, condensing all turns older than the most recent
 * `maxTurns` into a single summary entry. Writes the updated store back to disk.
 *
 * Returns `{ compacted, kept }` counts.
 */
export function compactBatonSession(sessionKey = "main", { maxTurns = 2, maxCharsPerTurn, stateDir } = {}) {
  if (!Number.isInteger(maxTurns) || maxTurns < 1) {
    throw new RangeError(`maxTurns must be a positive integer, got: ${maxTurns}`);
  }

  const dir = stateDir || getDefaultStateDir();
  const store = loadBatonStore(dir);
  const session = getSessionBaton(store, sessionKey);
  const turns = session.turns;

  const redactAndMaybeTruncate = (t) => ({
    ...t,
    prompt: maxCharsPerTurn
      ? truncateText(redactSecrets(t.prompt), maxCharsPerTurn)
      : redactSecrets(t.prompt),
    response: maxCharsPerTurn
      ? truncateText(redactSecrets(t.response), maxCharsPerTurn)
      : redactSecrets(t.response),
  });

  // If the first turn is already a compacted summary, extract how many real turns it represents.
  const existingSummaryCount =
    turns.length > 0 && turns[0].provider === "[compacted]"
      ? (turns[0]._summarizedCount ?? 1)
      : 0;
  const nonSummaryTurns = existingSummaryCount > 0 ? turns.slice(1) : turns;

  if (nonSummaryTurns.length <= maxTurns) {
    // Nothing new to compact, but still apply redaction to kept turns.
    const keptTurns = nonSummaryTurns.map(redactAndMaybeTruncate);
    if (existingSummaryCount > 0) {
      session.turns = [turns[0], ...keptTurns];
    } else {
      session.turns = keptTurns;
    }
    saveBatonStore(store, dir);
    return { compacted: 0, kept: keptTurns.length };
  }

  const toCompact = nonSummaryTurns.slice(0, nonSummaryTurns.length - maxTurns);
  const toKeep = nonSummaryTurns.slice(nonSummaryTurns.length - maxTurns);

  const keptTurns = toKeep.map(redactAndMaybeTruncate);
  const newlySummarizedCount = existingSummaryCount + toCompact.length;

  const existingRange = existingSummaryCount > 0 ? (turns[0]._compactedRange || null) : null;
  const isExistingLegacy = existingSummaryCount > 0 && existingRange === null;
  // If the previous summary had no known range (legacy), preserve unknown-range metadata rather
  // than establishing a false range that excludes the original marker's unknown extent.
  const compactedRange = isExistingLegacy ? null : {
    firstId: existingRange ? existingRange.firstId : toCompact[0].turnId,
    lastId: toCompact[toCompact.length - 1].turnId,
  };

  const summaryEntry = {
    turnId: toCompact[0].turnId,
    timestamp: toCompact[0].timestamp,
    provider: "[compacted]",
    prompt: `[Compacted History: ${newlySummarizedCount} earlier turns]`,
    response: "",
    _summarizedCount: newlySummarizedCount,
    ...(compactedRange !== null && { _compactedRange: compactedRange }),
  };

  session.turns = [summaryEntry, ...keptTurns];
  saveBatonStore(store, dir);
  return { compacted: toCompact.length, kept: keptTurns.length };
}

/**
 * Decorates a user prompt with the cross-model session baton if `targetProvider` missed turns
 * or is taking over from a mid-turn credit exhaustion.
 */
export function injectSessionBaton(store, { sessionKey = "main", targetProvider, prompt }) {
  const result = _buildHandoffResult(store, { sessionKey, targetProvider });
  if (!result) return { prompt, handoffInjected: false, header: null, coverage: null };
  return {
    prompt: `${result.text}\n${prompt}`,
    handoffInjected: true,
    header: result.text,
    coverage: result.coverage,
  };
}
