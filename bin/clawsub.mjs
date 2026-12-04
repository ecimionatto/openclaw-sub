#!/usr/bin/env node
import fs from "node:fs";
import {
  getSessionBaton,
  loadBatonStore,
  saveBatonStore,
} from "../src/baton.mjs";
import { generateOpenClawIntegration, runDoctor, writeOpenClawJson } from "../src/openclaw-config.mjs";
import { PROVIDERS, detectBinary, inspectProvider } from "../src/providers.mjs";
import { routePrompt } from "../src/router.mjs";
import { computeSavings } from "../src/savings.mjs";
import {
  formatShortStatus,
  getDefaultStateDir,
  getProviderCooldown,
  loadConfig,
  loadState,
  normalizeChain,
  saveConfig,
  saveState,
} from "../src/state.mjs";
import {
  CLAWSUB_VERSION,
  getInstalledVersions,
  installOpenClawUbuntu,
  installSkill,
  recordVersionSnapshot,
} from "../src/versions.mjs";
import { installSystemdService } from "../src/ubuntu-systemd.mjs";
import { evalMetrics } from "../src/eval/metrics.mjs";
import { evalReplay } from "../src/eval/replay.mjs";
import { renderDashboard } from "../src/eval/dashboard.mjs";
import { installPhoenixAddon, validatePort } from "../src/addon-phoenix.mjs";
import { loopInit } from "../src/loop.mjs";
import { uninstall } from "../src/uninstall.mjs";

function printHelp() {
  console.log(`🦞 clawsub (openclaw-sub v${CLAWSUB_VERSION})
Run OpenClaw 24/7 on flat-rate AI subscriptions (Claude, Codex, Antigravity/Gemini) with $0 API bills.

Usage:
  clawsub loop init [--workspace <path>] [--dry-run] [--force]
  clawsub init [--chain claude,codex,agy] [--workspace <path>] [--install-openclaw] [--openclaw-version <ver>] [--install-skill] [--probe]
  clawsub install-ubuntu [--openclaw-version <ver>] [--chain claude,codex,agy] [--dry-run]
  clawsub install-systemd [--enable] [--migrate] [--dry-run]
  clawsub install-skill [--workspace <path>] [--global]
  clawsub version [--json]
  clawsub status [--short] [--json]
  clawsub baton [--session <key>] [--clear] [--json]
  clawsub doctor [--json]
  clawsub savings [--json]
  clawsub eval metrics --log <file> [--board <file>] [--repo <repo>] [--json]
  clawsub eval replay --task <id> [--tasks-dir <dir>] [--json] --dry-run
  clawsub run [--session <key>] <prompt>
  clawsub exec <provider> [--session <key>] [--] <prompt>
  clawsub test [--chain claude,codex,agy]
  clawsub addon install phoenix [--lan] [--port <port>] [--dry-run]
  clawsub dashboard [--log <file>] [--board <file>] [--output <html-file>] [--serve <port>]
  clawsub uninstall [--dry-run]
  clawsub reset [provider]
  clawsub help

Examples:
  curl -fsSL https://raw.githubusercontent.com/ecimionatto/openclaw-sub/main/scripts/install-ubuntu.sh | bash
  npx openclaw-sub init --chain claude,codex,agy --install-openclaw --install-skill --probe
  clawsub version
  clawsub status
  clawsub doctor
`);
}

function parseFlags(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-v") {
      flags.version = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function readStdinIfPiped() {
  if (process.stdin.isTTY) return "";
  try {
    return fs.readFileSync(0, "utf8").trim();
  } catch {
    return "";
  }
}

function cmdInit(flags) {
  const stateDir = getDefaultStateDir();
  let existing;
  try {
    existing = loadConfig(stateDir);
  } catch (err) {
    if (!flags.chain) {
      console.error(`Error loading existing config: ${err.message}`);
      process.exit(1);
    }
    console.warn(`Warning: existing config invalid (${err.message}); workspace and other saved settings may not be preserved`);
    existing = {};
  }
  const rawChain = flags.chain
    ? String(flags.chain)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : existing.chainEntries || existing.chain || ["claude", "codex", "agy"];
  const failover = flags["no-failover"] ? false : flags["failover"] ? true : (existing.failover !== undefined ? existing.failover : true);

  let normalized;
  try {
    normalized = normalizeChain({ chain: rawChain, failover });
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
  const requestedChain = normalized.chain;
  const chainProviderIds = requestedChain.map((e) => e.provider);

  const workspace = flags.workspace || existing.workspace || process.cwd();
  const openclawVersion = flags["openclaw-version"] || "latest";

  console.log(`🦞 clawsub v${CLAWSUB_VERSION} — OpenClaw on Flat-Rate AI Subscriptions ($0 API Bill)\n`);

  let oc = detectBinary("openclaw");
  console.log("[1/5] Checking OpenClaw installation...");
  if (oc.installed && !flags["install-openclaw"]) {
    console.log(`  ✓ openclaw detected (${oc.version})`);
  } else if (flags["install-openclaw"]) {
    console.log(`  ⬇ Installing openclaw@${openclawVersion}...`);
    recordVersionSnapshot(stateDir, "pre-install-openclaw");
    const inst = installOpenClawUbuntu({
      openclawVersion,
      dryRun: Boolean(flags["dry-run"]),
    });
    if (inst.ok) {
      oc = detectBinary("openclaw");
      console.log(`  ✓ openclaw@${openclawVersion} installed (${oc.version || "ready"})`);
    } else {
      console.log(`  ✗ Failed to install openclaw@${openclawVersion}`);
    }
  } else {
    console.log(
      "  ⚠ openclaw not found on PATH. Re-run with `--install-openclaw` or run `scripts/install-ubuntu.sh`."
    );
  }

  console.log("\n[2/5] Scanning Subscription CLIs...");
  const inspected = chainProviderIds.map((id) => inspectProvider(id));
  for (const p of inspected) {
    const binBadge = p.installed ? "✓" : "✗";
    const authBadge = p.authenticated ? "logged in" : "needs login";
    console.log(
      `  ${binBadge} ${p.id.padEnd(7)} (${p.name}) — ${
        p.installed ? `${p.version} · ${authBadge}` : `missing (install: ${p.installHint})`
      }`
    );
  }

  const readyCount = inspected.filter((p) => p.installed && p.authenticated).length;
  if (readyCount === 1 && !chainProviderIds.includes("agy") && !chainProviderIds.includes("ollama")) {
    console.log(
      "\n  💡 Tip: You have 1 paid subscription CLI configured. Add `agy` (Google Gemini/Antigravity free tier) or `ollama` via `--chain claude,agy` for automatic $0 failover when your 5-hour quota window hits."
    );
  }

  console.log("\n[3/5] Writing Subscription-Saver Config, Cooldown Shims & Version Snapshot...");
  const { chainEntries: _ce, ...existingClean } = existing;
  const saved = saveConfig(
    {
      ...existingClean,
      chain: requestedChain,
      failover: normalized.failover,
      workspace,
    },
    stateDir
  );
  const integration = generateOpenClawIntegration({
    stateDir,
    chain: saved.chain.map((e) => (typeof e === "string" ? e : e.provider)),
    workspace: saved.workspace,
  });
  const snap = recordVersionSnapshot(stateDir, "init");

  let ocWrite;
  try {
    ocWrite = writeOpenClawJson();
  } catch (err) {
    console.error(`  ✗ openclaw.json: ${err.message}`);
    console.error("    Fix the issue above and re-run `clawsub init`.");
    process.exit(1);
  }
  if (ocWrite.changed) {
    if (ocWrite.backupPath) {
      console.log(`  ✓ Backup written:   ${ocWrite.backupPath}`);
    }
    console.log(`  ✓ openclaw.json:    ${ocWrite.jsonPath} (clawsub keys merged)`);
  } else if (ocWrite.warning) {
    console.warn(`  ⚠ openclaw.json:    ${ocWrite.warning}`);
  } else {
    console.log(`  ✓ openclaw.json:    ${ocWrite.jsonPath} (already up-to-date, no-op)`);
  }
  console.log(`  ✓ Config saved:     ${stateDir}/clawsub.json`);
  console.log(`  ✓ Profile saved:    ${integration.profilePath}`);
  console.log(`  ✓ Version snapshot: ${stateDir}/clawsub-versions.json (clawsub v${snap.clawsub})`);
  console.log(`  ✓ Router shim:      ${integration.routerWrapperPath}`);
  for (const [id, shimPath] of Object.entries(integration.providerShims)) {
    console.log(`  ✓ Provider shim:    ${shimPath} (${id})`);
  }

  console.log("\n[4/5] Agent Skill (SKILL.md)...");
  if (flags["install-skill"] !== false) {
    const sk = installSkill({ workspace });
    for (const p of sk.installedPaths) {
      console.log(`  ✓ Installed skill:  ${p}`);
    }
  } else {
    console.log("  • Skipped skill install (run `clawsub install-skill` anytime)");
  }

  if (flags.probe) {
    console.log("\n[5/5] Running Live Verification Probes...");
    cmdTest({ chain: requestedChain.map((e) => e.key).join(",") });
  } else {
    console.log("\n[5/5] Next Steps:");
    console.log("  • Run `clawsub test` to verify DIRECT_OK / FALLBACK_OK across your CLIs.");
    console.log("  • Run `clawsub status` or `clawsub version` anytime.");
    console.log("  • Run `openclaw onboard` if you haven't connected Telegram/Discord/WhatsApp yet.");
  }
}

function cmdInstallUbuntu(flags) {
  const stateDir = getDefaultStateDir();
  const openclawVersion = flags["openclaw-version"] || "latest";
  const chain = flags.chain
    ? String(flags.chain)
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : ["claude", "codex", "agy"];
  const dryRun = Boolean(flags["dry-run"]);

  recordVersionSnapshot(stateDir, "pre-install-ubuntu");
  const res = installOpenClawUbuntu({
    openclawVersion,
    providers: flags["with-clis"] ? chain : [],
    dryRun,
  });

  if (dryRun) {
    console.log("🦞 clawsub install-ubuntu (dry-run)\n");
    for (const c of res.commands) {
      console.log(`  $ ${c}`);
    }
    return;
  }

  if (!res.ok) {
    console.error("✗ Ubuntu OpenClaw installation failed.");
    process.exit(1);
  }

  recordVersionSnapshot(stateDir, "post-install-ubuntu");
  console.log(`✓ Installed: ${res.npmPackages.join(", ")}`);
}

function cmdInstallSystemd(flags) {
  const dryRun = Boolean(flags["dry-run"]);
  const enable = Boolean(flags.enable);
  const migrate = Boolean(flags.migrate);

  const res = installSystemdService({ dryRun, enable, migrate });

  for (const w of res.warnings || []) {
    console.warn(`⚠ ${w}`);
  }

  if (res.gatewayServiceMissing) {
    console.error(`✗ ${res.message}`);
    process.exit(1);
  }

  if (res.legacyServiceExists && !migrate) {
    console.warn(`⚠ Legacy openclaw-sub.service detected at ${res.legacyServicePath}`);
    console.warn("  Run with --migrate to disable it and avoid port 18789 conflicts.");
  }

  if (dryRun) {
    console.log("clawsub install-systemd (dry-run)\n");
    console.log(`Drop-in file: ${res.servicePath}\n`);
    console.log(res.content);
    if (migrate && res.legacyServiceExists) {
      console.log(`Legacy openclaw-sub.service detected at: ${res.legacyServicePath}`);
      console.log("Commands that would run to migrate:");
      console.log("  $ systemctl --user disable openclaw-sub");
      console.log("  $ systemctl --user stop openclaw-sub");
    }
    console.log("Run these commands after writing the file:");
    for (const cmd of res.lingerInstructions) {
      console.log(`  $ ${cmd}`);
    }
    return;
  }

  console.log(`✓ Wrote drop-in conf: ${res.servicePath}\n`);

  if (enable && res.enableResult) {
    if (res.enableResult.reloaded) console.log("✓ systemctl --user daemon-reload succeeded");
    if (res.enableResult.restarted) console.log("✓ systemctl --user restart openclaw-gateway succeeded");
    for (const err of res.enableResult.errors) {
      console.error(`✗ ${err}`);
    }
    if (res.enableResult.errors.length > 0) process.exitCode = 1;
  }

  if (migrate && res.migrateResult) {
    if (res.migrateResult.disabled) console.log("✓ systemctl --user disable openclaw-sub succeeded");
    if (res.migrateResult.stopped) console.log("✓ systemctl --user stop openclaw-sub succeeded");
    for (const err of res.migrateResult.errors) {
      console.error(`✗ ${err}`);
    }
    if (res.migrateResult.errors.length > 0) process.exitCode = 1;
  }

  console.log("To complete setup and survive reboots and SSH disconnects, run:");
  for (const cmd of res.lingerInstructions) {
    console.log(`  $ ${cmd}`);
  }
  console.log(
    "\n💡 loginctl enable-linger ensures your systemd --user services start at boot without a login session."
  );
}

function cmdInstallSkill(flags) {
  const stateDir = getDefaultStateDir();
  const config = loadConfig(stateDir);
  const workspace = flags.workspace || config.workspace || process.cwd();
  const res = installSkill({ workspace, global: Boolean(flags.global) });
  console.log("🦞 Installed clawsub SKILL.md:");
  for (const p of res.installedPaths) {
    console.log(`  ✓ ${p}`);
  }
}

function cmdVersion(flags) {
  const versions = getInstalledVersions();
  if (flags.json) {
    console.log(JSON.stringify(versions, null, 2));
    return;
  }
  console.log(`🦞 clawsub v${versions.clawsub} (${versions.platform}, node ${versions.node})\n`);
  console.log(
    `OpenClaw:  ${
      versions.openclaw.installed ? `✓ ${versions.openclaw.version}` : "✗ not installed"
    }`
  );
  console.log("Providers:");
  for (const [id, info] of Object.entries(versions.providers)) {
    console.log(
      `  • ${id.padEnd(7)} (${info.binary}): ${
        info.installed ? `✓ ${info.version}` : "✗ not installed"
      }`
    );
  }
}

function cmdStatus(flags) {
  const stateDir = getDefaultStateDir();
  const config = loadConfig(stateDir);
  const state = loadState(stateDir);
  const now = new Date();

  const rows = (config.chainEntries || config.chain || []).map((entry, idx) => {
    const id = typeof entry === "string" ? entry : entry.provider;
    const entryKey = typeof entry === "string" ? entry : entry.key;
    const info = inspectProvider(id);
    const cd = getProviderCooldown(state, id, now);
    const pState = state.providers?.[id] || {};
    return {
      role: idx === 0 ? "primary" : `fallback-#${idx}`,
      id,
      key: entryKey,
      optional: typeof entry === "object" ? entry.optional : false,
      name: info.name,
      subscription: info.subscription,
      version: info.version,
      installed: info.installed,
      authenticated: info.authenticated,
      status: pState.status === "auth_expired"
        ? "auth_expired"
        : cd.coolingDown
        ? `cooling_down (resets ${cd.until}, ~${cd.remainingMinutes}m)`
        : info.installed && info.authenticated
        ? "ready"
        : "not_ready",
      loginHint: pState.status === "auth_expired" ? (PROVIDERS[id]?.loginHint ?? null) : null,
      lastLatencyMs: pState.lastLatencyMs ?? null,
    };
  });

  if (flags.short && flags.json) {
    console.log(JSON.stringify({ short: formatShortStatus(state, config, { now }) }));
    return;
  }

  if (flags.short) {
    console.log(formatShortStatus(state, config, { now }));
    return;
  }

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          clawsubVersion: CLAWSUB_VERSION,
          chain: config.chainEntries || config.chain,
          failover: config.failover !== undefined ? config.failover : true,
          workspace: config.workspace,
          lastActiveProvider: state.lastActiveProvider,
          quietWindows: config.quietWindows,
          quotaReservationWindows: config.quotaReservationWindows,
          providers: rows,
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`🦞 clawsub status (v${CLAWSUB_VERSION})\n`);
  console.log(`Chain:               ${(config.chainEntries || config.chain || []).map((e) => (typeof e === "string" ? e : e.key)).join(" -> ")}`);
  console.log(`Workspace:           ${config.workspace}`);
  console.log(`Last Active CLI:     ${state.lastActiveProvider || "(none yet)"}`);
  console.log(`Quiet Windows:       ${(config.quietWindows || []).join(", ") || "none"}`);
  console.log(`Quota Reservation:   ${(config.quotaReservationWindows || []).join(", ") || "none"}\n`);
  console.log("Providers:");
  for (const r of rows) {
    const latency = r.lastLatencyMs ? ` (${r.lastLatencyMs}ms)` : "";
    const loginInfo = r.loginHint ? ` — run \`${r.loginHint}\`` : "";
    console.log(`  • [${r.role}] ${r.id} (${r.subscription}): ${r.status}${latency}${loginInfo}`);
  }
}

function cmdDoctor(flags) {
  const stateDir = getDefaultStateDir();
  const config = loadConfig(stateDir);

  // Treat a provider as optional only if ALL its chainEntries are optional
  const chainEntries = config.chainEntries || [];
  const providerEntryCount = new Map();
  const providerOptionalCount = new Map();
  for (const e of chainEntries) {
    providerEntryCount.set(e.provider, (providerEntryCount.get(e.provider) || 0) + 1);
    if (e.optional) providerOptionalCount.set(e.provider, (providerOptionalCount.get(e.provider) || 0) + 1);
  }
  const optionalProviderIds = new Set(
    [...providerEntryCount.keys()].filter(
      (id) => (providerOptionalCount.get(id) || 0) === providerEntryCount.get(id)
    )
  );

  const report = runDoctor({ stateDir });

  // Downgrade only the missing-binary case for optional providers
  const optionalNotInstalled = new Set(
    report.providers.filter((p) => optionalProviderIds.has(p.id) && !p.installed).map((p) => p.id)
  );
  // If every provider in the chain is optional and not installed, the "no authenticated CLIs" aggregate
  // issue is also optional-only — downgrade it alongside the per-provider missing messages.
  const allProvidersOptionalAndMissing =
    report.providers.length > 0 && report.providers.every((p) => optionalNotInstalled.has(p.id));
  const isOptionalMissingIssue = (issue) => {
    if (allProvidersOptionalAndMissing && issue.includes("No authenticated subscription CLIs found")) return true;
    return [...optionalNotInstalled].some((id) => {
      const name = PROVIDERS[id]?.name;
      return name && issue.includes(name);
    });
  };
  const requiredIssues = report.issues.filter((issue) => !isOptionalMissingIssue(issue));
  const optionalInfos = report.issues.filter(isOptionalMissingIssue);

  if (flags.json) {
    const ok = requiredIssues.length === 0;
    console.log(JSON.stringify({ ...report, ok, issues: requiredIssues }, null, 2));
    process.exit(ok ? 0 : 1);
  }

  console.log(`🩺 clawsub doctor (v${CLAWSUB_VERSION})\n`);
  console.log(
    `OpenClaw: ${
      report.openclaw.installed ? `✓ ${report.openclaw.version}` : "✗ not found on PATH"
    }`
  );
  for (const p of report.providers) {
    const isOptional = optionalProviderIds.has(p.id);
    const optTag = isOptional ? " (optional)" : "";
    if (!p.installed && isOptional) {
      console.log(`Provider [${p.id}]${optTag}: ℹ not installed — optional CLI, skipped automatically`);
    } else {
      console.log(
        `Provider [${p.id}]${optTag}: ${p.installed ? `✓ ${p.version}` : "✗ missing"} · ${
          p.authenticated ? "✓ authenticated" : "✗ not logged in"
        } · ${p.headlessSafe ? "✓ headless-safe" : "⚠ check headless settings"}`
      );
    }
  }

  if (requiredIssues.length > 0) {
    console.log("\nIssues:");
    for (const issue of requiredIssues) {
      console.log(`  ✗ ${issue}`);
    }
  }

  if (optionalInfos.length > 0) {
    console.log("\nInfo (optional CLIs):");
    for (const info of optionalInfos) {
      console.log(`  ℹ ${info}`);
    }
  }

  if (report.recommendations.length > 0) {
    console.log("\nRecommendations:");
    for (const rec of report.recommendations) {
      console.log(`  💡 ${rec}`);
    }
  }

  if (requiredIssues.length === 0) {
    console.log("\n✅ All checks passed!");
  } else {
    process.exitCode = 1;
  }
}

function cmdTest(flags) {
  const stateDir = getDefaultStateDir();
  const config = loadConfig(stateDir);
  let chain;
  if (flags.chain) {
    const rawEntries = String(flags.chain).split(",").map((s) => s.trim()).filter(Boolean);
    try {
      chain = normalizeChain({ chain: rawEntries }).chain.map((e) => e.provider);
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
  } else {
    chain = (config.chain || ["claude", "codex", "agy"]).map((e) => (typeof e === "string" ? e : e.provider));
  }

  console.log(`🧪 Testing subscription CLI chain: ${chain.join(" -> ")}\n`);
  for (let i = 0; i < chain.length; i++) {
    const id = chain[i];
    const token = i === 0 ? `${id.toUpperCase()}_DIRECT_OK` : `${id.toUpperCase()}_FALLBACK_OK`;
    const info = inspectProvider(id);
    if (!info.installed || !info.authenticated) {
      console.log(`  ⚠ [${id}] skipped (${!info.installed ? "not installed" : "not logged in"})`);
      continue;
    }
    const res = routePrompt(`reply with exactly: ${token}`, {
      stateDir,
      onlyProvider: id,
    });
    const matched = res.ok && res.output.includes(token);
    if (matched) {
      console.log(`  ✓ [${id}] -> ${token} (${res.latencyMs}ms)`);
    } else {
      console.log(`  ✗ [${id}] probe failed: ${res.output.slice(0, 160)}`);
    }
  }
}

function cmdUninstall(flags) {
  const dryRun = Boolean(flags["dry-run"]);
  if (dryRun) console.log("🦞 clawsub uninstall (dry-run)\n");
  else console.log("🦞 clawsub uninstall\n");

  const result = uninstall({ dryRun });

  for (const r of result.restored) {
    console.log(`  ${dryRun ? "(would restore)" : "✓ restored"} ${r.from} → ${r.to}`);
  }
  for (const f of result.removed) {
    console.log(`  ${dryRun ? "(would remove)" : "✓ removed"} ${f}`);
  }
  if (result.noBackupMessage) {
    console.log(`  ⚠️  ${result.noBackupMessage}`);
  }
  if (result.restored.length === 0 && result.removed.length === 0 && !result.noBackupMessage) {
    console.log("  Nothing to remove.");
  }
  if (!dryRun) console.log("\nDone. clawsub artifacts removed.");
}

function cmdReset(targetProvider) {
  const stateDir = getDefaultStateDir();
  const state = loadState(stateDir);
  if (targetProvider) {
    delete state.providers[targetProvider];
    saveState(state, stateDir);
    console.log(`✓ Cleared cooldown state for ${targetProvider}`);
  } else {
    state.providers = {};
    saveState(state, stateDir);
    console.log("✓ Cleared cooldown state for all providers");
  }
}

function cmdSavings(flags) {
  const stateDir = getDefaultStateDir();
  const state = loadState(stateDir);
  const result = computeSavings(state.savings);

  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`💰 clawsub savings (v${CLAWSUB_VERSION})\n`);
  if (result.turnsTracked === 0) {
    console.log("No turns tracked yet. Run `clawsub run <prompt>` to start saving.");
    return;
  }
  console.log(`Total Turns Routed:  ${result.turnsTracked}`);
  console.log(`Days Tracked:        ${result.daysTracked}`);
  console.log(`Total API Cost Saved: $${result.totalSavedUsd.toFixed(4)}`);
  console.log(`Daily Average:        $${result.dailyAvgUsd.toFixed(4)}/day`);
  console.log(`Monthly Projection:   $${result.monthlyProjectionUsd.toFixed(2)}/month\n`);
  console.log("By Provider:");
  for (const p of result.byProvider) {
    console.log(
      `  • ${p.provider.padEnd(8)} (${p.label}): ${p.turnCount} turns, ` +
        `${p.inputTokens.toLocaleString()} input + ${p.outputTokens.toLocaleString()} output tokens → $${p.savedUsd.toFixed(4)} saved`
    );
  }
}

function cmdLoopInit(flags) {
  const stateDir = getDefaultStateDir();
  const config = loadConfig(stateDir);
  const workspace = flags.workspace || config.workspace || process.cwd();
  const dryRun = Boolean(flags["dry-run"]);

  const force = Boolean(flags.force);
  const result = loopInit({ workspace, dryRun, force });

  if (dryRun) {
    console.log("🦞 clawsub loop init (dry-run)\n");
    console.log(`Destination: ${result.destDir}\n`);
    console.log("Files to copy:");
    for (const p of result.copied) {
      console.log(`  ${p}`);
    }
  } else {
    console.log("🦞 clawsub loop init\n");
    console.log(`Copied loop-pack to: ${result.destDir}\n`);
    for (const p of result.copied) {
      console.log(`  ✓ ${p}`);
    }
    if (result.skipped.length > 0) {
      console.log("\nSkipped (already exist — use --force to overwrite):");
      for (const p of result.skipped) {
        console.log(`  ⊘ ${p}`);
      }
    }
  }

  console.log("\nSuggested crontab entries (run `crontab -e` to add):");
  for (const line of result.cronLines) {
    console.log(`  ${line}`);
  }
}

function cmdBaton(flags) {
  const stateDir = getDefaultStateDir();
  const store = loadBatonStore(stateDir);
  const sessionKey = typeof flags.session === "string" ? flags.session : "main";

  if (flags.clear) {
    delete store.sessions[sessionKey];
    saveBatonStore(store, stateDir);
    console.log(`✓ Cleared shared session baton for session '${sessionKey}'`);
    return;
  }

  const session = getSessionBaton(store, sessionKey);
  if (flags.json) {
    console.log(JSON.stringify(session, null, 2));
    return;
  }

  console.log(`🦞 clawsub baton (session: ${sessionKey})\n`);
  console.log(`Total Turns:         ${session.turnCounter}`);
  console.log(`Last Active Model:   ${session.lastProvider || "(none)"}`);
  console.log(
    `Provider Watermarks: ${
      Object.entries(session.lastSeenTurnByProvider)
        .map(([k, v]) => `${k}=#${v}`)
        .join(", ") || "(none)"
    }`
  );
  if (session.pendingMidTurnHandoff) {
    console.log(
      `Pending Handoff:     ⚠ Mid-turn credit exhaustion from ${session.pendingMidTurnHandoff.failedProvider} at ${session.pendingMidTurnHandoff.failedAt}`
    );
  }
  if (session.turns.length > 0) {
    console.log("\nRecent Shared Turns:");
    for (const t of session.turns.slice(-5)) {
      console.log(`  • [#${t.turnId} via ${t.provider}] ${t.prompt.slice(0, 80)}`);
    }
  }
}

function cmdAddonInstallPhoenix(flags) {
  const dryRun = Boolean(flags["dry-run"]);
  const lan = Boolean(flags.lan);
  const phoenixPort = 6006;
  let lanPort = 6007;
  const rawPort = flags.port || flags["lan-port"];
  if (rawPort !== undefined) {
    if (rawPort === true) { console.error("✗ --port requires a numeric value"); process.exit(1); }
    try { lanPort = validatePort(rawPort); }
    catch (err) { console.error(`✗ ${err.message}`); process.exit(1); }
  }
  if (lan && lanPort === phoenixPort) {
    console.error(`✗ --port ${lanPort} conflicts with Phoenix port ${phoenixPort}. Choose a different LAN port.`);
    process.exit(1);
  }

  if (dryRun) {
    console.log("🦞 clawsub addon install phoenix (dry-run)\n");
  } else {
    console.log("🦞 clawsub addon install phoenix\n");
  }

  const result = installPhoenixAddon({ port: phoenixPort, lanPort, lan, dryRun });

  if (dryRun) {
    console.log("Steps that would be executed:");
    for (const step of result.steps) {
      if (step.type === "shell") {
        console.log(`  $ ${step.cmd}`);
      } else if (step.type === "write") {
        console.log(`  write ${step.path}`);
      }
    }
    if (lan && result.credentials) {
      console.log(`\n  LAN dashboard credentials:`);
      console.log(`    Username: ${result.credentials.username}`);
      console.log(`    Password: ${result.credentials.password}`);
    }
    if (result.ufwCmd) {
      console.log(`\n  UFW is active — run to allow LAN access:`);
      console.log(`    sudo ${result.ufwCmd}`);
    }
    return;
  }

  if (!result.ok) {
    console.error(`✗ ${result.error}`);
    process.exit(1);
  }

  console.log("  ✓ Phoenix venv installed");
  console.log("  ✓ clawsub-phoenix.service installed");
  if (lan) {
    console.log("  ✓ clawsub-phoenix-lan.service installed");
    console.log(`\n  LAN dashboard credentials:`);
    console.log(`    Username: ${result.credentials.username}`);
    console.log(`    Password: ${result.credentials.password}`);
    console.log(`    URL:      http://<lan-ip>:${lanPort}`);
  }
  if (result.ufwCmd) {
    console.log(`\n  UFW is active — run to allow LAN access:`);
    console.log(`    sudo ${result.ufwCmd}`);
  } else if (lan && result.ufwStatus === "unknown") {
    console.log(`\n  UFW status unknown — if firewall is active, run:`);
    console.log(`    sudo ufw allow ${lanPort}/tcp comment 'clawsub Phoenix LAN dashboard'`);
  }
  console.log(`\n  Phoenix UI: http://localhost:${phoenixPort}`);
  console.log("  Run `clawsub dashboard` to open the mobile summary view.");
}

async function cmdDashboard(flags) {
  let spans = [];
  if (flags["spans-file"]) {
    try {
      const spansContent = fs.readFileSync(flags["spans-file"], "utf8");
      spans = JSON.parse(spansContent);
      if (!Array.isArray(spans)) throw new Error("spans file must contain a JSON array");
    } catch (err) {
      console.error(`✗ Cannot load spans: ${err.message}`);
      process.exit(1);
    }
  } else {
    // Fetch recent spans from Phoenix by default; silently skip if Phoenix is unavailable
    const phoenixUrl = flags["phoenix-url"] || "http://localhost:6006";
    try {
      const { default: nodeHttp } = await import("node:http");
      spans = await new Promise((resolve) => {
        nodeHttp.get(`${phoenixUrl}/api/v1/spans?limit=20`, (res) => {
          let body = "";
          res.on("data", (d) => { body += d; });
          res.on("end", () => {
            try {
              const parsed = JSON.parse(body);
              resolve(Array.isArray(parsed?.data) ? parsed.data : (Array.isArray(parsed) ? parsed : []));
            } catch { resolve([]); }
          });
        }).on("error", () => resolve([]));
      });
    } catch { spans = []; }
  }

  const result = renderDashboard({
    logPath: flags.log,
    boardPath: flags.board,
    outputPath: flags.output,
    phoenixUrl: flags["phoenix-url"] || "http://localhost:6006",
    spans,
  });

  if (!result.ok) {
    console.error(`✗ ${result.error}`);
    process.exit(1);
  }

  if (flags.output) {
    console.log(`✓ Dashboard written to ${result.outputPath}`);
  } else {
    console.log(result.html);
  }

  if (flags.serve) {
    const port = Number(flags.serve) || 6008;
    const http = await import("node:http");
    const html = result.html;
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    });
    server.listen(port, "127.0.0.1", () => {
      console.log(`  Dashboard serving at http://127.0.0.1:${port}`);
      console.log("  Press Ctrl+C to stop.");
    });
  }
}

function main() {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  if (flags.version && positional.length === 0) {
    console.log(CLAWSUB_VERSION);
    return;
  }

  const subcmd = positional[0] || "help";

  if (subcmd === "help" || flags.help) {
    printHelp();
    return;
  }

  if (subcmd === "version") {
    cmdVersion(flags);
    return;
  }

  if (subcmd === "loop") {
    const loopSubcmd = positional[1];
    if (loopSubcmd === "init") {
      cmdLoopInit(flags);
    } else {
      console.error(`Unknown loop subcommand: ${loopSubcmd || "(none)"}. Use: clawsub loop init`);
      process.exit(1);
    }
    return;
  }

  if (subcmd === "init") {
    cmdInit(flags);
    return;
  }

  if (subcmd === "install-ubuntu") {
    cmdInstallUbuntu(flags);
    return;
  }

  if (subcmd === "install-skill") {
    cmdInstallSkill(flags);
    return;
  }

  if (subcmd === "install-systemd") {
    cmdInstallSystemd(flags);
    return;
  }

  if (subcmd === "status") {
    cmdStatus(flags);
    return;
  }

  if (subcmd === "doctor") {
    cmdDoctor(flags);
    return;
  }

  if (subcmd === "test") {
    cmdTest(flags);
    return;
  }

  if (subcmd === "uninstall") {
    cmdUninstall(flags);
    return;
  }

  if (subcmd === "reset") {
    cmdReset(positional[1]);
    return;
  }

  if (subcmd === "savings") {
    cmdSavings(flags);
    return;
  }

  if (subcmd === "eval") {
    const evalSubcmd = positional[1];
    if (evalSubcmd === "metrics") {
      if (!flags.log) {
        console.error("Usage: clawsub eval metrics --log <file> [--board <file>] [--repo <repo>] [--json]");
        process.exit(1);
      }
      evalMetrics({ logPath: flags.log, boardPath: flags.board, repo: flags.repo, json: flags.json });
      return;
    }
    if (evalSubcmd === "replay") {
      if (!flags.task) {
        console.error("Usage: clawsub eval replay --task <id> [--tasks-dir <dir>] [--json] --dry-run");
        process.exit(1);
      }
      if (!flags["dry-run"]) {
        console.error("error: live replay not implemented -- pass --dry-run to preview the plan");
        process.exit(1);
      }
      evalReplay({ taskId: flags.task, tasksDir: flags["tasks-dir"], json: flags.json });
      return;
    }
    console.error(`Unknown eval subcommand: ${evalSubcmd}`);
    console.error("Available: metrics, replay");
    process.exit(1);
  }

  if (subcmd === "baton") {
    cmdBaton(flags);
    return;
  }

  if (subcmd === "addon") {
    const addonSubcmd = positional[1];
    if (addonSubcmd === "install") {
      const addonName = positional[2];
      if (addonName === "phoenix") {
        cmdAddonInstallPhoenix(flags);
      } else {
        console.error(`Unknown addon: ${addonName || "(none)"}. Available: phoenix`);
        process.exit(1);
      }
    } else {
      console.error(`Unknown addon subcommand: ${addonSubcmd || "(none)"}. Use: clawsub addon install <name>`);
      process.exit(1);
    }
    return;
  }

  if (subcmd === "dashboard") {
    cmdDashboard(flags);
    return;
  }

  if (subcmd === "run") {
    const prompt = positional.slice(1).join(" ").trim() || readStdinIfPiped();
    if (!prompt) {
      console.error("Usage: clawsub run [--session <key>] <prompt>");
      process.exit(1);
    }
    const sessionKey = typeof flags.session === "string" ? flags.session : "main";
    const res = routePrompt(prompt, { sessionKey });
    if (res.authExpiredHints?.length) {
      for (const h of res.authExpiredHints) {
        const nativeCmd = h.loginHint ? ` run \`${h.loginHint}\` then` : "";
        process.stderr.write(`warning: [auth_expired] ${h.provider} —${nativeCmd} run \`${h.remediation}\`\n`);
      }
    }
    console.log(res.output);
    process.exit(res.ok ? 0 : 1);
  }

  if (subcmd === "exec") {
    const providerId = positional[1];
    if (!providerId || !PROVIDERS[providerId]) {
      console.error(`Usage: clawsub exec <${Object.keys(PROVIDERS).join("|")}> [--] <prompt>`);
      process.exit(1);
    }
    const prompt = positional.slice(2).join(" ").trim() || readStdinIfPiped();
    if (!prompt) {
      console.error(`Usage: clawsub exec ${providerId} <prompt>`);
      process.exit(1);
    }
    const sessionKey = typeof flags.session === "string" ? flags.session : "main";
    const res = routePrompt(prompt, { onlyProvider: providerId, sessionKey });
    console.log(res.output);
    process.exit(res.ok ? 0 : 1);
  }

  console.error(`Unknown command: ${subcmd}`);
  printHelp();
  process.exit(1);
}

main();
