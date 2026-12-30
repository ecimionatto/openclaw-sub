import {
  getSessionBaton,
  injectSessionBaton,
  loadBatonStore,
  recordCompletedTurn,
  recordMidTurnCreditExhaustion,
  saveBatonStore,
} from "./baton.mjs";
import { PROVIDERS, defaultCommandRunner, detectBinary, formatAuthRemediation } from "./providers.mjs";
import { computeCooldownUntil, isAuthError, isHeartbeatPrompt, isQuotaError, QUOTA_STALE_MS } from "./quota.mjs";
import { performance } from "node:perf_hooks";
import {
  findActiveTimeWindow,
  getProviderCooldown,
  loadConfig,
  loadState,
  normalizeChain,
  recordTurnSavings,
  updateState,
} from "./state.mjs";

const CODING_FAMILIES = new Set(["claude", "codex"]);

function resolveChainEntries(rawConfig) {
  if (rawConfig.chainEntries) return rawConfig.chainEntries;
  const normalized = normalizeChain({
    chain: rawConfig.chain || ["claude", "codex", "agy"],
    failover: rawConfig.failover,
  });
  return normalized.chain;
}

/**
 * Executes a prompt across the configured subscription CLI chain (`claude` -> `codex` -> `agy`)
 * with shared cross-model session pass-down (Context Baton).
 *
 * Features:
 *  - 0ms fast-skip for providers currently in a 5-hour or weekly quota cooldown.
 *  - Per-entry state keying by `entry.key` (`provider:model`) so e.g. `claude:opus`
 *    cooldown does not block `claude:sonnet`.
 *  - Optional entries whose CLI binary is not on PATH are skipped (status: skipped_optional).
 *  - `failover:false` on an entry (or top-level config) stops the chain after that entry's error.
 *  - Shared Context & Session Pass-Down (`src/baton.mjs`).
 *  - Single common exit: state and baton are persisted once after the loop, never mid-loop.
 *
 * @param {string} prompt
 * @param {{
 *   stateDir?: string,
 *   config?: object,
 *   state?: object,
 *   batonStore?: object,
 *   sessionKey?: string,
 *   now?: Date,
 *   runner?: Function,
 *   detectBinary?: Function,
 *   onlyProvider?: string,
 * }} [opts]
 */
export function routePrompt(prompt, opts = {}) {
  const now = opts.now || new Date();
  const stateDir = opts.stateDir;
  const config = opts.config || loadConfig(stateDir);
  const harnessContext = config.harnessContext ?? null;
  const topLevelFailover = config.failover !== undefined ? config.failover : true;
  const state = opts.state || loadState(stateDir);
  const batonStore = opts.batonStore || loadBatonStore(stateDir);
  const sessionKey = opts.sessionKey || "main";
  const runner = opts.runner || defaultCommandRunner;
  const checkBinary = opts.detectBinary || detectBinary;
  const role = opts.role || null;
  const background = opts.background === true;
  const heartbeat = isHeartbeatPrompt(prompt);
  const rawPerAttempt = opts.perAttemptTimeoutMs ?? config.perAttemptTimeoutMs;
  if (rawPerAttempt != null && !(Number.isInteger(rawPerAttempt) && rawPerAttempt > 0)) {
    return { ok: false, provider: null, output: `config error: perAttemptTimeoutMs must be a positive integer, got ${JSON.stringify(rawPerAttempt)}`, attempts: [], configError: true };
  }
  const perAttemptTimeoutMs = rawPerAttempt ?? 900_000;
  const rawChainDeadline = opts.chainDeadlineMs ?? config.chainDeadlineMs ?? null;
  if (rawChainDeadline != null && !(Number.isInteger(rawChainDeadline) && rawChainDeadline > 0)) {
    return { ok: false, provider: null, output: `config error: chainDeadlineMs must be a positive integer, got ${JSON.stringify(rawChainDeadline)}`, attempts: [], configError: true };
  }
  const chainDeadlineMs = rawChainDeadline;

  // 1. Check quiet windows & quota-reservation windows for background/heartbeat runs
  if (heartbeat || background) {
    const tz = config.timezone || undefined;
    const activeQuiet = findActiveTimeWindow(config.quietWindows || [], now, tz);
    if (activeQuiet) {
      return {
        ok: true,
        provider: null,
        output: "NO_REPLY",
        skippedReason: `quiet_window (${activeQuiet})`,
        attempts: [],
      };
    }
    const activeReserve = findActiveTimeWindow(config.quotaReservationWindows || [], now, tz);
    if (activeReserve) {
      return {
        ok: true,
        provider: null,
        output: "NO_REPLY",
        skippedReason: `quota_reservation_window (${activeReserve})`,
        attempts: [],
      };
    }
    const quotaLevel = state.quotaHealth?.level;
    if (quotaLevel === "warning" || quotaLevel === "critical") {
      // Deferral requires a valid ISO timestamp in assessedAt. Malformed or absent values
      // (e.g. arrays, nulls, non-date strings) are treated as unknown: deferral does not
      // fire, so the next real assessment — a successful heartbeat — restores normal routing.
      // Once the assessment ages past QUOTA_STALE_MS, deferral also ceases; the next
      // heartbeat re-evaluates and either re-arms deferral or clears it entirely.
      const raw = state.quotaHealth?.assessedAt;
      const assessedAtMs = typeof raw === "string" && raw.length > 0 ? new Date(raw).getTime() : NaN;
      const fresh = !Number.isNaN(assessedAtMs) && assessedAtMs <= now.getTime() && now.getTime() - assessedAtMs < QUOTA_STALE_MS;
      if (fresh) {
        return {
          ok: true,
          provider: null,
          output: "NO_REPLY",
          skippedReason: "quota_health_deferral",
          attempts: [],
        };
      }
    }
  }

  const roleConfig = role && config.roles && Object.hasOwn(config.roles, role) ? config.roles[role] : null;
  const roleLevelFailover = roleConfig?.failover !== undefined ? roleConfig.failover : topLevelFailover;
  const allEntries = roleConfig
    ? (roleConfig.chainEntries || resolveChainEntries(roleConfig))
    : resolveChainEntries(config);
  const chain = opts.onlyProvider
    ? (() => {
        const match = allEntries.find(e => e.provider === opts.onlyProvider || e.key === opts.onlyProvider);
        return [match ?? { key: opts.onlyProvider, provider: opts.onlyProvider, model: undefined, optional: false, failover: undefined, args: undefined }];
      })()
    : allEntries;

  const routeStartMs = performance.now();
  const attempts = [];
  let successResult = null;
  let stateDirty = false;
  let batonDirty = false;
  let stoppedByFailover = false;
  const dirtyProviderKeys = new Set();
  let lastActiveProviderChanged = false;
  let savingsRecord = null;

  for (const entry of chain) {
    const { key: entryKey, provider: providerId } = entry;
    const provider = PROVIDERS[providerId];

    if (!provider) {
      attempts.push({ provider: providerId, key: entryKey, status: "unknown_provider" });
      continue;
    }

    // 2. Skip optional entries whose CLI binary is not on PATH
    if (entry.optional) {
      const binCheck = checkBinary(provider.binary);
      if (!binCheck.installed) {
        attempts.push({ provider: providerId, key: entryKey, status: "skipped_optional" });
        continue;
      }
    }

    // 3. Fast-skip entries currently in active quota cooldown (keyed by entry.key)
    const cd = getProviderCooldown(state, entryKey, now);
    if (cd.coolingDown) {
      const pState = state.providers?.[entryKey] || {};
      const authExpired = pState.status === "auth_expired";
      attempts.push({
        provider: providerId,
        key: entryKey,
        status: authExpired ? "auth_expired" : "skipped_cooldown",
        cooldownUntil: cd.until,
        remainingMinutes: cd.remainingMinutes,
        ...(authExpired && pState.remediation && { remediation: pState.remediation }),
      });
      continue;
    }

    // 4. Inject Shared Session Baton
    const baton =
      !heartbeat && config.enableSessionBaton !== false
        ? injectSessionBaton(batonStore, {
            sessionKey,
            targetProvider: entryKey,
            prompt,
          })
        : { prompt, handoffInjected: false, header: null };

    // 5. Build and execute the headless CLI command, forwarding entry.model and entry.args
    // Entry-level values take precedence over provider-level options
    const elapsedMs = Math.max(Math.round(performance.now() - routeStartMs), attempts.reduce((sum, a) => sum + (a.latencyMs || 0), 0));
    const remaining = chainDeadlineMs !== null ? Math.floor(chainDeadlineMs - elapsedMs) : null;
    if (remaining !== null && remaining <= 0) {
      for (const skipped of chain.slice(chain.indexOf(entry))) {
        attempts.push({ provider: skipped.provider, key: skipped.key, status: "skipped_budget" });
      }
      break;
    }
    const effectiveTimeoutMs = remaining !== null ? Math.min(perAttemptTimeoutMs, remaining) : perAttemptTimeoutMs;

    const provOpts = config.providerOptions?.[providerId] || {};
    const effectiveWorkspace = opts.workspace ?? config.workspace ?? harnessContext?.workspaceDir ?? undefined;
    const basePrompt = roleConfig?.systemPrompt
      ? `${roleConfig.systemPrompt}\n\n${baton.prompt}`
      : baton.prompt;
    const promptWithCtx = (() => {
      if (!harnessContext) return basePrompt;
      const parts = [];
      if (harnessContext.skills?.length) parts.push('Available skills: ' + harnessContext.skills.map(s => s.name).join(', '));
      if (harnessContext.asyncTasks?.length) parts.push('Scheduled tasks: ' + harnessContext.asyncTasks.map(t => t.name ?? t.id).filter(Boolean).join(', '));
      if (harnessContext.cronJobs?.length) parts.push('Cron jobs: ' + harnessContext.cronJobs.map(j => (j.name ?? j.id) + ' (' + j.schedule + ')').join(', '));
      if (!parts.length) return basePrompt;
      return '[Context]\n' + parts.join('\n') + '\n[/Context]\n\n' + basePrompt;
    })();
    const cmdSpec = provider.buildCommand(promptWithCtx, {
      workspace: effectiveWorkspace,
      ...provOpts,
      ...(entry.model !== undefined ? { model: entry.model } : {}),
      ...(entry.args !== undefined ? { extraArgs: entry.args } : {}),
      ...(entry.url !== undefined ? { url: entry.url } : {}),
      ...(entry.allowRemote !== undefined ? { allowRemote: entry.allowRemote } : {}),
    });

    const result = runner({
      ...cmdSpec,
      cwd: effectiveWorkspace,
      timeoutMs: effectiveTimeoutMs,
    });

    const combinedOutput = [result.stdout, result.stderr, result.error].filter(Boolean).join("\n");

    // Effective failover: entry-level overrides role-level, role-level overrides top-level config.failover
    const effectiveFailover = entry.failover !== undefined ? entry.failover : roleLevelFailover;

    // 6a-pre. Timed-out attempt — classify distinctly, no cooldown recorded
    if (result.timedOut) {
      if (!heartbeat && config.enableSessionBaton !== false && effectiveFailover !== false) {
        recordMidTurnCreditExhaustion(batonStore, {
          sessionKey,
          failedProvider: entryKey,
          prompt,
          partialOutput: result.stdout || "",
          cwd: config.workspace,
          failureReason: "timed_out",
          now,
        });
        batonDirty = true;
      }
      attempts.push({ provider: providerId, key: entryKey, status: "timed_out", latencyMs: result.latencyMs, timeoutMs: effectiveTimeoutMs });
      if (effectiveFailover === false) { stoppedByFailover = true; break; }
      continue;
    }

    // 6b. Auth/credential failure → 6h cooldown, remediation hint
    if ((result.exitCode !== 0 || result.error) && isAuthError(combinedOutput)) {
      const until = new Date(now.getTime() + 6 * 3600_000);
      const remediationHints = formatAuthRemediation(providerId);
      const remediationStr = `${remediationHints.nativeHint}\n${remediationHints.openclawCommand}`;
      state.providers[entryKey] = {
        ...(state.providers[entryKey] || {}),
        status: "auth_expired",
        cooldownUntil: until.toISOString(),
        lastErrorAt: now.toISOString(),
        lastError: combinedOutput.slice(-400),
        remediation: remediationStr,
        remediationHints,
      };
      dirtyProviderKeys.add(entryKey);
      stateDirty = true;
      attempts.push({
        provider: providerId,
        key: entryKey,
        status: "auth_expired",
        cooldownUntil: until.toISOString(),
        latencyMs: result.latencyMs,
        remediation: remediationStr,
        remediationHints,
        error: combinedOutput.slice(-200),
      });
      if (effectiveFailover === false) { stoppedByFailover = true; break; }
      continue;
    }

    // 6c. Subscription quota / rate-limit exhaustion
    if (isQuotaError(combinedOutput)) {
      const until = computeCooldownUntil(combinedOutput, {
        now,
        defaultMinutes: config.defaultCooldownMinutes ?? 60,
        bufferMinutes: config.cooldownBufferMinutes ?? 5,
      });
      state.providers[entryKey] = {
        status: "cooldown",
        cooldownUntil: until.toISOString(),
        lastLimitAt: now.toISOString(),
        lastError: combinedOutput.slice(-400),
      };
      dirtyProviderKeys.add(entryKey);
      stateDirty = true;

      if (!heartbeat && config.enableSessionBaton !== false) {
        recordMidTurnCreditExhaustion(batonStore, {
          sessionKey,
          failedProvider: entryKey,
          prompt,
          partialOutput: result.stdout || "",
          cwd: config.workspace,
          failureReason: "quota_exhausted",
          now,
        });
        batonDirty = true;
      }

      attempts.push({
        provider: providerId,
        key: entryKey,
        status: "quota_exhausted",
        cooldownUntil: until.toISOString(),
        cooldownProvenance: until.provenance,
        latencyMs: result.latencyMs,
        handoffRecorded: !heartbeat,
        error: combinedOutput.slice(-200),
      });
      if (effectiveFailover === false) { stoppedByFailover = true; break; }
      continue;
    }

    // 6d. Non-quota execution failure → record and fail over (or stop if failover:false)
    if (result.exitCode !== 0 || !result.stdout) {
      state.providers[entryKey] = {
        ...(state.providers[entryKey] || {}),
        status: "error",
        lastErrorAt: now.toISOString(),
        lastError: combinedOutput.slice(-400) || `exit code ${result.exitCode}`,
      };
      dirtyProviderKeys.add(entryKey);
      stateDirty = true;

      if (!heartbeat && config.enableSessionBaton !== false && effectiveFailover !== false) {
        recordMidTurnCreditExhaustion(batonStore, {
          sessionKey,
          failedProvider: entryKey,
          prompt,
          partialOutput: result.stdout || "",
          cwd: config.workspace,
          failureReason: "exec_error",
          now,
        });
        batonDirty = true;
      }

      attempts.push({
        provider: providerId,
        key: entryKey,
        status: "exec_error",
        exitCode: result.exitCode,
        latencyMs: result.latencyMs,
        error: combinedOutput.slice(-200),
      });
      if (effectiveFailover === false) { stoppedByFailover = true; break; }
      continue;
    }

    // 7. Success — clear stale cooldown, record completed turn, collect result
    state.providers[entryKey] = {
      status: "healthy",
      cooldownUntil: null,
      lastSuccessAt: now.toISOString(),
      lastLatencyMs: result.latencyMs,
    };
    dirtyProviderKeys.add(entryKey);
    state.lastActiveProvider = entryKey;
    lastActiveProviderChanged = true;
    stateDirty = true;

    if (!heartbeat && config.enableSessionBaton !== false && result.stdout !== "NO_REPLY") {
      recordCompletedTurn(batonStore, {
        sessionKey,
        provider: entryKey,
        prompt,
        response: result.stdout,
        now,
        role,
      });
      batonDirty = true;
    }

    if (role === "worker" && CODING_FAMILIES.has(providerId)) {
      const session = getSessionBaton(batonStore, sessionKey);
      session.codingEligible = true;
      batonDirty = true;
    }

    const savingsArgs = { promptChars: promptWithCtx.length, responseChars: (result.stdout || "").length, now, role };
    savingsRecord = { providerId, ...savingsArgs };
    recordTurnSavings(state, providerId, savingsArgs);

    attempts.push({
      provider: providerId,
      key: entryKey,
      status: "ok",
      latencyMs: result.latencyMs,
      handoffInjected: baton.handoffInjected,
    });

    const authExpiredHints = attempts
      .filter((a) => a.status === "auth_expired")
      .map((a) => ({
        provider: a.provider,
        remediation: a.remediation,
        loginHint: PROVIDERS[a.provider]?.loginHint,
      }));

    const codingEligible = (role === "worker" && CODING_FAMILIES.has(providerId)) ||
      (role === "reviewer" && Boolean(getSessionBaton(batonStore, sessionKey).codingEligible));

    successResult = {
      ok: true,
      provider: providerId,
      key: entryKey,
      output: result.stdout,
      latencyMs: result.latencyMs,
      handoffInjected: baton.handoffInjected,
      authExpiredHints: authExpiredHints.length ? authExpiredHints : undefined,
      harnessContext: harnessContext ?? undefined,
      codingEligible,
      attempts,
    };
    break;
  }

  // 8. Single common exit: persist state and baton once after the loop
  if (stateDirty && (stateDir || !opts.state)) {
    const dirtyProviders = Object.fromEntries([...dirtyProviderKeys].map((k) => [k, state.providers[k]]));
    const newLastActive = lastActiveProviderChanged ? state.lastActiveProvider : undefined;
    updateState((fresh) => {
      const next = {
        ...fresh,
        providers: { ...fresh.providers, ...dirtyProviders },
        ...(newLastActive !== undefined ? { lastActiveProvider: newLastActive } : {}),
      };
      if (savingsRecord) recordTurnSavings(next, savingsRecord.providerId, savingsRecord);
      return next;
    }, stateDir);
  }
  if (batonDirty && (stateDir || !opts.batonStore)) {
    saveBatonStore(batonStore, stateDir);
  }

  if (successResult) {
    return successResult;
  }

  // 9a. Chain stopped by failover:false — return the failing entry's error directly
  if (stoppedByFailover) {
    const last = attempts[attempts.length - 1];
    let output = last?.error || `Provider ${last?.provider ?? "unknown"} failed (failover disabled)`;
    if (last?.cooldownUntil) output += `\nCooldown until: ${last.cooldownUntil}`;
    if (last?.remediation) output += `\nFix: ${last.remediation}`;
    return {
      ok: false,
      provider: last?.provider ?? null,
      key: last?.key ?? null,
      output,
      stoppedByFailover: true,
      attempts,
    };
  }

  // 9b. All configured entries exhausted
  if (heartbeat && config.pauseHeartbeatsWhenAllCoolingDown !== false) {
    return {
      ok: true,
      provider: null,
      output: "NO_REPLY",
      allCoolingDown: true,
      attempts,
    };
  }

  const authExpiredKeys = chain
    .map((e) => e.key)
    .filter((k) => state.providers?.[k]?.status === "auth_expired");

  const quotaCooldowns = chain
    .filter((e) => !authExpiredKeys.includes(e.key))
    .map((e) => ({ id: e.key, ...getProviderCooldown(state, e.key, now) }))
    .filter((c) => c.coolingDown && c.until)
    .sort((a, b) => new Date(a.until).getTime() - new Date(b.until).getTime());

  const earliest = quotaCooldowns[0];
  const authLines = authExpiredKeys
    .map((k) => {
      const rem = state.providers[k]?.remediation;
      return rem ? `  ${k}: auth_expired — ${rem}` : `  ${k}: auth_expired`;
    })
    .join("\n");

  const chainLabel = chain.map((e) => e.key).join(" -> ");

  const otherCauses = attempts
    .filter(a => !["quota_exhausted", "auth_expired", "skipped_cooldown"].includes(a.status))
    .map(a => {
      switch (a.status) {
        case "timed_out": return `  ${a.key}: timed_out (${a.latencyMs ?? "?"}ms, limit ${a.timeoutMs ?? "?"}ms)`;
        case "skipped_budget": return `  ${a.key}: skipped (chain budget exceeded)`;
        case "skipped_optional": return `  ${a.key}: skipped (not installed)`;
        case "unknown_provider": return `  ${a.key}: unknown provider`;
        default: return `  ${a.key}: exec_error (exit ${a.exitCode ?? "?"})`;
      }
    }).join("\n");

  const allFailedDueToAuth = attempts.length > 0 && attempts.every(a => a.status === "auth_expired");

  let resetMsg;
  if (allFailedDueToAuth && quotaCooldowns.length === 0) {
    resetMsg = `All configured subscription CLIs (${chainLabel}) have expired credentials:\n${authLines}`;
  } else if (earliest) {
    const authNote = authExpiredKeys.length > 0 ? `\nAuth expired:\n${authLines}` : "";
    resetMsg = `All configured subscription CLIs (${chainLabel}) are currently in quota cooldown. Earliest reset: ${earliest.id} at ${earliest.until} (~${earliest.remainingMinutes} min).${authNote}`;
  } else {
    const authNote = authExpiredKeys.length > 0 ? `\nAuth expired:\n${authLines}` : "";
    resetMsg = `All configured subscription CLIs (${chainLabel}) failed to respond. Run \`clawsub doctor\` to check CLI login state.${authNote}`;
  }
  if (otherCauses) resetMsg += `\n${otherCauses}`;

  return {
    ok: false,
    provider: null,
    output: resetMsg,
    allCoolingDown: quotaCooldowns.length > 0 || authExpiredKeys.length > 0,
    attempts,
  };
}

export function route({ providers, prompt, stateDir, runner, ...rest }) {
  const chainEntries = providers.map(({ id }) => ({
    key: id,
    provider: id,
    model: undefined,
    optional: false,
    failover: undefined,
    args: undefined,
  }));
  return routePrompt(prompt, { stateDir, runner, config: { chainEntries }, ...rest });
}
