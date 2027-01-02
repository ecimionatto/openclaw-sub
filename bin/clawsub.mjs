#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  compactBatonSession,
  getSessionBaton,
  loadBatonStore,
  saveBatonStore,
} from "../src/baton.mjs";
import { generateOpenClawIntegration, runDoctor, writeOpenClawJson, patchSessionCatalogNative, formatPatchNativeTimeoutOutput } from "../src/openclaw-config.mjs";
import { buildRoleMatrix, captureHarnessContext, formatWizardPreview, planWizard, runWizard, TIERED_PROVIDER_MODELS } from "../src/onboarding.mjs";
import { PROVIDERS, detectBinary, inspectProvider, probeProvider, formatAuthRemediation, probeCodexCapabilities } from "../src/providers.mjs";
import { buildAllInventory, buildProviderInventory, formatInventoryHuman, loadInventoryCache, saveInventoryCache, getCacheKey, getAuthSignature, getResolvedBinarySignature, isCacheStale } from "../src/inventory.mjs";
import { PRESETS, recommendRoles, applyRecommendations, formatRecommendationsHuman, appendAuditEntry, POLICY_VERSION, isRolePinned, detectPointReleaseUpgrades } from "../src/recommend.mjs";
import { routePrompt } from "../src/router.mjs";
import { computeSavings } from "../src/savings.mjs";
import {
  formatShortStatus,
  getConfigPath,
  getDefaultStateDir,
  getProviderCooldown,
  loadConfig,
  loadState,
  updateState,
  normalizeChain,
  parseStatuslineInput,
  saveConfig,
  saveState,
  updateStateRateLimits,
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
import { evalDashboard } from "../src/eval/dashboard.mjs";
import { evalReplay } from "../src/eval/replay.mjs";
import { runEval, normalizeProvider } from "../src/eval.mjs";
import { runMandatoryChecks } from "../src/loop-pack.mjs";
import { loopInit } from "../src/loop.mjs";
import { uninstall } from "../src/uninstall.mjs";
import { fileURLToPath } from "node:url";
import { createBackup, planRestore, pruneBackups, readBackupManifest, restoreBackup, scheduleBackup } from "../src/backup.mjs";
import { verifyTelegramBot, sendTelegramMessage, getTelegramConfig, saveTelegramConfig, patchOpenClawTelegram, saveStoredToken, getStoredToken } from "../src/telegram.mjs";
import { runBench, appendBenchResults, compareBench, formatBenchCompareMarkdown } from "../src/bench.mjs";
const __clawsubPath = fileURLToPath(import.meta.url);

function printHelp() {
  console.log(`🦞 clawsub (openclaw-sub v${CLAWSUB_VERSION})
Run OpenClaw 24/7 on flat-rate AI subscriptions (Claude, Codex, Antigravity/Gemini) with $0 API bills.

Usage:
  clawsub loop init [--workspace <path>] [--dry-run] [--force]
  clawsub init [--chain claude,codex,agy] [--role worker=claude,codex] [--workspace <path>] [--install-openclaw] [--openclaw-version <ver>] [--install-skill] [--probe]
  clawsub init --wizard [--providers claude,codex,agy] [--workspace <path>] [--non-interactive] [--json] [--dry-run]
  clawsub install-ubuntu [--openclaw-version <ver>] [--chain claude,codex,agy] [--dry-run]
  clawsub install-systemd [--enable] [--migrate] [--dry-run]
  clawsub install-skill [--workspace <path>] [--global]
  clawsub version [--json]
  clawsub status [--short] [--json]
  clawsub baton [--session <key>] [--clear] [--compact] [--max-turns <n>] [--json]
  clawsub doctor [--json] [--probe] [--capabilities]
  clawsub models [--json] [--probe] [--model <id>] [provider...]
  clawsub recommend [--preset <name>] [--apply] [--advisor] [--mode auto|manual] [--reset-to-recommended] [--max-local-ram <GB>] [--json]
  clawsub savings [--json] [--no-cost]
  clawsub eval [--cases <file>] [--models <list>] [--apply] [--dry-run] [--json]
  clawsub eval metrics --log <file> [--board <file>] [--repo <repo>] [--json]
  clawsub eval replay --task <id> [--tasks-dir <dir>] [--json] --dry-run
  clawsub eval gate --findings <json> [--behind-main] [--json]
  clawsub run [--role <name>] [--session <key>] <prompt>
  clawsub exec <provider> [--session <key>] [--] <prompt>
  clawsub test [--chain claude,codex,agy]
  clawsub statusline [--record] [--json]
  clawsub backup [--output <file.tar.gz>] [--include-secrets] [--keep <N>]
  clawsub backup --schedule <daily|weekly> [--keep <N>] [--dry-run]
  clawsub restore <file.tar.gz> [--dry-run] [--yes] [--workspace <path>]
  clawsub telegram setup [--token <tok>] [--chat-id <id>] [--wire-openclaw] [--non-interactive] [--json]
  clawsub telegram test [--json] [--strict]
  clawsub notify --event <quota-warning|quota-critical|failover|recovery|pr|custom> --message <text> [--dedupe-key <key>] [--json] [--strict]
  clawsub bench [--models <comma-list>] [--suite <all|triage|coding|review|summary>] [--timeout <ms>] [--json]
  clawsub bench compare [--json|--markdown]
  clawsub uninstall [--dry-run]
  clawsub reset [provider]
  clawsub help

Examples:
  curl -fsSL https://raw.githubusercontent.com/ecimionatto/openclaw-sub/main/scripts/install-ubuntu.sh | bash
  npx openclaw-sub init --chain claude,codex,agy --install-openclaw --install-skill --probe
  clawsub version
  clawsub status
  clawsub doctor
  clawsub doctor --capabilities     # probe Codex exec flag support; each flag is supported|unsupported|unknown
  clawsub doctor --capabilities --json  # JSON: { codexCapabilities: { binary, version, checkedAt, detail?, capabilities } }
  #   capabilities states: supported = flag declared in CLI help; unsupported = help parsed but flag absent;
  #                        unknown   = binary missing, probe failed, or output unrecognizable
  #   NOTE: supported means the installed CLI binary accepts the flag — it does NOT guarantee model entitlement
  clawsub savings                   # full report with estimated API-equivalent cost
  clawsub savings --no-cost         # usage-only: turns, tokens, roles — no dollar figures
  clawsub savings --no-cost --json  # machine-readable usage-only output
`);
}

const BOOLEAN_FLAGS = new Set(["background", "markdown", "no-cost", "reset-to-recommended"]);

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
      if (!BOOLEAN_FLAGS.has(key) && next && !next.startsWith("--")) {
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

const API_KEY_ENV = {
  claude: 'ANTHROPIC_API_KEY',
  codex: 'OPENAI_API_KEY',
  agy: 'GOOGLE_AI_API_KEY',
};

const DEFAULT_MODELS = {
  claude: "claude-3-5-sonnet",
  codex: "gpt-4o",
  agy: "gemini-2.0-flash",
  ollama: "llama3.2",
};

function discoverModel(id, homeDir) {
  try {
    if (id === "claude") {
      const p = path.join(homeDir, ".claude.json");
      if (fs.existsSync(p)) {
        const cfg = JSON.parse(fs.readFileSync(p, "utf8"));
        return cfg?.primaryModel ?? cfg?.model ?? null;
      }
    } else if (id === "codex") {
      const p = path.join(homeDir, ".codex", "config.json");
      if (fs.existsSync(p)) {
        const cfg = JSON.parse(fs.readFileSync(p, "utf8"));
        return cfg?.model ?? null;
      }
    } else if (id === "agy") {
      for (const sub of [path.join(".gemini", "config.json"), path.join(".agy", "config.json")]) {
        const p = path.join(homeDir, sub);
        if (fs.existsSync(p)) {
          const cfg = JSON.parse(fs.readFileSync(p, "utf8"));
          if (cfg?.model) return cfg.model;
        }
      }
    } else if (id === "ollama") {
      return DEFAULT_MODELS.ollama;
    }
  } catch {
    // ignore read/parse errors
  }
  return null;
}

function verifyModelCandidates(id, { homeDir, timeoutMs }) {
  const tiered = TIERED_PROVIDER_MODELS[id];
  if (!tiered) return null;
  const strongOk = probeProvider(id, { homeDir, timeoutMs, model: tiered.strong }).status === "success";
  const fastOk = probeProvider(id, { homeDir, timeoutMs, model: tiered.fast }).status === "success";
  // Return empty verification object (not null) so buildRoleMatrix knows probes ran and failed,
  // rather than treating it as "verification never attempted" and falling back to tiered defaults.
  if (!strongOk && !fastOk) return { strong: null, fast: null };
  return { strong: strongOk ? tiered.strong : null, fast: fastOk ? tiered.fast : null };
}

function readStdinIfPiped() {
  if (process.stdin.isTTY) return "";
  try {
    return fs.readFileSync(0, "utf8").trim();
  } catch {
    return "";
  }
}

async function cmdInitWizard(flags) {
  const stateDir = getDefaultStateDir();
  const homeDir = flags._homeDir ?? os.homedir();
  // Only use --workspace when it was given a string value; a bare --workspace (boolean true) or
  // absent flag should let captureHarnessContext discover the OpenClaw-configured workspace instead.
  const workspaceDir = typeof flags.workspace === "string" ? flags.workspace : null;
  const dryRun = !!flags["dry-run"];
  const json = !!flags.json;
  const interactive = !flags["non-interactive"] && process.stdin.isTTY;

  // Validate and deduplicate providers against known registry — prevents prototype-inherited names and dupes
  const VALID_PROVIDER_KEYS = new Set(Object.keys(PROVIDERS));
  const rawIds = flags.providers
    ? String(flags.providers).split(",").map((s) => s.trim()).filter((s) => s.length > 0)
    : Object.keys(PROVIDERS);
  const unknownIds = rawIds.filter((id) => !VALID_PROVIDER_KEYS.has(id));
  const providerList = [...new Set(rawIds.filter((id) => VALID_PROVIDER_KEYS.has(id)))];

  if (providerList.length === 0) {
    const msg = `no valid providers. Valid options: ${[...VALID_PROVIDER_KEYS].join(", ")}`;
    if (json) {
      console.log(JSON.stringify({ ok: false, error: msg }));
    } else {
      console.error(`Error: ${msg}`);
    }
    process.exit(1);
  }

  if (!json) {
    if (unknownIds.length > 0) {
      // Don't echo raw unknown values — a pasted credential could appear in diagnostics
      console.warn(`Warning: ${unknownIds.length} unknown provider(s) ignored`);
    }
    console.log(`🦞 clawsub v${CLAWSUB_VERSION} — Guided Onboarding Wizard\n`);
    console.log(`Probing ${providerList.length} provider(s): ${providerList.join(", ")}`);
  }

  // Both dry-run and live mode run an authenticated probe; dry-run uses a shorter timeout.
  const probeResults = providerList.map((id) => {
    try {
      const info = inspectProvider(id, { homeDir });
      if (!info.installed) {
        return { id, ok: false, error: `not installed — ${PROVIDERS[id]?.installHint ?? "see docs"}`, model: null, _status: "not_installed" };
      }
      const timeoutMs = dryRun ? 5000 : 15000;
      const lp = probeProvider(id, { homeDir, timeoutMs });
      const ok = lp.status === "success";
      let model = null;
      let verifiedModels = null;
      if (ok) {
        verifiedModels = verifyModelCandidates(id, { homeDir, timeoutMs });
        model = verifiedModels?.strong ?? verifiedModels?.fast ?? null;
      }
      const prov = PROVIDERS[id];
      let error = null;
      if (!ok) {
        if (lp.status === "auth") error = `auth required — run: ${prov?.loginHint ?? id + " login"}`;
        else if (lp.status === "timeout") error = `probe timed out`;
        else error = `not installed — ${prov?.installHint ?? "see docs"}`;
      }
      return { id, ok, error, model, verifiedModels, _status: lp.status };
    } catch {
      return { id, ok: false, error: `probe failed for ${id}`, model: null, _status: "unavailable" };
    }
  });

  if (!json) {
    for (const r of probeResults) {
      const badge = r.ok ? "✓" : "✗";
      console.log(`  ${badge} ${r.id.padEnd(8)} — ${r.ok ? `auth OK${r.model ? ` (${r.model})` : ""}` : r.error}`);
      if (!r.ok && r._status === "auth" && interactive) {
        const prov = PROVIDERS[r.id];
        const envKey = API_KEY_ENV[r.id];
        if (envKey) {
          process.stderr.write(`    → Paste your ${envKey} and press Enter (or just Enter to skip): `);
          try {
            const res = spawnSync("bash", ["-c", "read -rs t && printf '%s' \"$t\""], { stdio: ["inherit", "pipe", "inherit"], timeout: 60000 });
            const token = res.stdout?.toString().trim();
            if (token) {
              process.env[envKey] = token;
              const retry = probeProvider(r.id, { homeDir, timeoutMs: 15000 });
              if (retry.status === "success") {
                r.ok = true;
                r.error = null;
                r.verifiedModels = verifyModelCandidates(r.id, { homeDir, timeoutMs: 15000 });
                r.model = r.verifiedModels?.strong ?? r.verifiedModels?.fast ?? null;
                r._status = "success";
                console.log(`  ✓ ${r.id.padEnd(8)} — auth OK after token entry${r.model ? ` (${r.model})` : ""}`);
              }
            }
          } catch { /* stdin not available */ }
        } else if (prov?.loginHint) {
          process.stderr.write(`    → Attempting login: ${prov.loginHint}\n`);
          try {
            const loginResult = spawnSync("bash", ["-c", `${prov.loginHint} --no-browser 2>/dev/null || ${prov.loginHint}`], { stdio: "inherit", timeout: 30000 });
            if (loginResult.status === 0) {
              const retry = probeProvider(r.id, { homeDir, timeoutMs: 15000 });
              if (retry.status === "success") {
                r.ok = true;
                r.error = null;
                r.verifiedModels = verifyModelCandidates(r.id, { homeDir, timeoutMs: 15000 });
                r.model = r.verifiedModels?.strong ?? r.verifiedModels?.fast ?? null;
                r._status = "success";
                console.log(`  ✓ ${r.id.padEnd(8)} — auth OK after login${r.model ? ` (${r.model})` : ""}`);
              }
            }
          } catch { /* command unavailable */ }
          if (!r.ok) {
            process.stderr.write(`    → Press Enter after completing login to retry... `);
            try {
              spawnSync("bash", ["-c", "read -r _"], { stdio: ["inherit", "inherit", "inherit"], timeout: 60000 });
              const retry = probeProvider(r.id, { homeDir, timeoutMs: 15000 });
              if (retry.status === "success") {
                r.ok = true;
                r.error = null;
                r.verifiedModels = verifyModelCandidates(r.id, { homeDir, timeoutMs: 15000 });
                r.model = r.verifiedModels?.strong ?? r.verifiedModels?.fast ?? null;
                r._status = "success";
                console.log(`  ✓ ${r.id.padEnd(8)} — auth OK after retry${r.model ? ` (${r.model})` : ""}`);
              }
            } catch { /* stdin not available */ }
          }
        }
      }
    }
  }

  // Plan first (pure, no FS writes) so preview can be shown before any commit
  const plan = planWizard({ homeDir, workspaceDir, probeResults });

  if (!plan.ok) {
    if (json) {
      if (plan.matrix) {
        console.log(JSON.stringify({ ok: true, preview: true, dryRun, matrix: plan.matrix, harnessContext: plan.harnessContext }));
      }
      console.log(JSON.stringify({ ok: false, error: plan.error }));
    } else {
      console.error(`\nError: ${plan.error}`);
    }
    process.exit(1);
  }

  // Emit full sanitized preview BEFORE any backup or config write (both human and JSON mode)
  if (!json) {
    console.log("\n" + formatWizardPreview({ matrix: plan.matrix, harnessContext: plan.harnessContext, dryRun }));
  } else {
    console.log(JSON.stringify({ ok: true, preview: true, dryRun, matrix: plan.matrix, harnessContext: plan.harnessContext }));
  }

  if (dryRun) {
    if (!json) console.log("\n(dry-run) No files written.");
    return;
  }

  // Commit phase — pass pre-computed plan so the written config is exactly what was previewed
  const result = runWizard({ homeDir, workspaceDir, stateDir, dryRun: false, providers: providerList, probeResults, interactive, plan });

  if (!result.ok) {
    if (json) {
      console.log(JSON.stringify({ ok: false, error: result.error }));
    } else {
      console.error(`\nError: ${result.error}`);
    }
    process.exit(1);
  }

  if (!json) {
    console.log(`\n✓ Config written to: ${stateDir}/clawsub.json`);
    if (result.backupPath) console.log(`✓ Backup: ${result.backupPath}`);
  } else {
    console.log(JSON.stringify({ ok: true, dryRun: false, matrix: result.matrix, harnessContext: result.harnessContext, backupPath: result.backupPath ?? null }));
  }

  // Optional Telegram notification setup
  if (!json && interactive) {
    const readline2 = await import("node:readline");
    const rl2 = readline2.createInterface({ input: process.stdin, output: process.stderr });
    const answer = await new Promise((resolve) => rl2.question("\nSet up Telegram notifications? (y/N): ", (a) => { rl2.close(); resolve(a.trim().toLowerCase()); }));
    if (answer === "y" || answer === "yes") {
      await cmdTelegramSetup({ _homeDir: homeDir });
    }
  }
}

function cmdInit(flags) {
  if (flags.wizard) {
    cmdInitWizard(flags).catch((e) => { console.error(e.message); process.exit(1); });
    return;
  }
  if (flags.role === true) {
    console.error("--role must be in format name=chain (e.g. --role worker=claude,codex), got no value");
    process.exit(1);
  }
  if (Array.isArray(flags.role)) {
    for (const r of flags.role) {
      if (typeof r !== "string") {
        console.error("--role must be in format name=chain (e.g. --role worker=claude,codex), got no value");
        process.exit(1);
      }
    }
  }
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

  const { chainEntries: _ce, roles: _roles, ...existingClean } = existing;
  const roleFlags = flags.role
    ? (Array.isArray(flags.role) ? flags.role : [flags.role])
    : [];
  for (const rf of roleFlags) {
    if (!rf.includes("=")) {
      console.error(`--role must be in format name=chain (e.g. --role worker=claude,codex), got: ${JSON.stringify(rf)}`);
      process.exit(1);
    }
  }
  const initRoles = roleFlags.length > 0
    ? Object.assign(Object.create(null), _roles || {})
    : (_roles ? Object.assign(Object.create(null), _roles) : null);
  for (const rf of roleFlags) {
    const eqIdx = rf.indexOf("=");
    const roleName = rf.slice(0, eqIdx).trim();
    const roleChainRaw = rf.slice(eqIdx + 1).trim().split(",").map((s) => s.trim()).filter(Boolean);
    if (!roleName) {
      console.error("--role name cannot be empty");
      process.exit(1);
    }
    if (roleChainRaw.length === 0) {
      console.error(`--role "${roleName}" chain cannot be empty`);
      process.exit(1);
    }
    const knownProviders = Object.keys(PROVIDERS);
    for (const p of roleChainRaw) {
      if (!knownProviders.includes(p)) {
        console.error(`--role "${roleName}" references unknown provider "${p}". Known: ${knownProviders.join(", ")}`);
        process.exit(1);
      }
    }
    initRoles[roleName] = { chain: roleChainRaw };
  }

  if (flags.json) {
    console.log = (...args) => console.error(...args);
  }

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
    const authBadge = p.configured ? "configured" : "needs login";
    console.log(
      `  ${binBadge} ${p.id.padEnd(7)} (${p.name}) — ${
        p.installed ? `${p.version} · ${authBadge}` : `missing (install: ${p.installHint})`
      }`
    );
  }

  const readyCount = inspected.filter((p) => p.installed && p.configured).length;
  if (readyCount === 1 && !chainProviderIds.includes("agy") && !chainProviderIds.includes("ollama")) {
    console.log(
      "\n  💡 Tip: You have 1 paid subscription CLI configured. Add `agy` (Google Gemini/Antigravity free tier) or `ollama` via `--chain claude,agy` for automatic $0 failover when your 5-hour quota window hits."
    );
  }

  console.log("\n[3/5] Writing Subscription-Saver Config, Cooldown Shims & Version Snapshot...");
  let rolesForSave;
  if (initRoles !== null && Object.entries(initRoles).length > 0) {
    const safe = Object.create(null);
    for (const [k, v] of Object.entries(initRoles)) {
      safe[k] = {
        chain: v.chainEntries
          ? v.chainEntries.map(e => {
              const hasExtras = e.failover !== undefined || e.optional || (e.args && e.args.length > 0);
              if (hasExtras) {
                const obj = { provider: e.provider };
                if (e.model !== undefined) obj.model = e.model;
                if (e.optional) obj.optional = e.optional;
                if (e.failover !== undefined) obj.failover = e.failover;
                if (e.args && e.args.length > 0) obj.args = e.args;
                return obj;
              }
              return e.model ? `${e.provider}:${e.model}` : e.provider;
            })
          : (v.chain || []),
        ...(v.failover !== undefined ? { failover: v.failover } : {}),
        ...(v.systemPrompt !== undefined ? { systemPrompt: v.systemPrompt } : {}),
      };
    }
    rolesForSave = safe;
  }
  let savedBase = saveConfig(
    {
      ...existingClean,
      chain: requestedChain,
      failover: normalized.failover,
      workspace,
      ...(rolesForSave ? { roles: rolesForSave } : {}),
    },
    stateDir
  );

  // AC1: Fresh onboarding auto-persistence — apply recommended role defaults from cached inventory
  // without requiring a separate `recommend --apply`. Existing explicit pins always win.
  // Does NOT migrate live OpenClaw jobs.
  {
    const initCache = loadInventoryCache(stateDir);
    const initInvSnapshot = {};
    const initHomeDir = os.homedir();
    for (const [pid] of Object.entries(PROVIDERS)) {
      const binary = PROVIDERS[pid]?.binary ?? pid;
      const authSig = getAuthSignature(pid, initHomeDir);
      const binSig = getResolvedBinarySignature(binary);
      const ck = getCacheKey(pid, initHomeDir, `${binary}:${binSig}`, authSig);
      const cached = initCache[ck];
      if (cached && !isCacheStale(cached)) initInvSnapshot[pid] = cached;
    }
    if (Object.keys(initInvSnapshot).length > 0) {
      const initResult = recommendRoles(initInvSnapshot, savedBase, { quotaState: savedBase?.quotaState ?? {} });
      const toApply = initResult.recommendations.filter(r => !r.skipped && !r.pinnedOverride && r.chain);
      if (toApply.length > 0) {
        const updatedRoles = applyRecommendations(savedBase, initResult.recommendations, { markAuto: true });
        savedBase = saveConfig({ ...savedBase, roles: updatedRoles }, stateDir);
        appendAuditEntry(stateDir, {
          trigger: "init",
          appliedRoles: toApply.map(r => ({ role: r.role, chain: r.chain, reason: r.reason })),
          preservedPins: initResult.recommendations.filter(r => r.pinnedOverride).map(r => r.role),
          warning: initResult.warning ?? null,
        });
        console.log(`  ✓ Recommended role defaults applied: ${toApply.map(r => r.role).join(", ")}.`);
        const pinned = initResult.recommendations.filter(r => r.pinnedOverride);
        if (pinned.length > 0) console.log(`    Preserved pinned: ${pinned.map(r => r.role).join(", ")}.`);
      }
    }
  }
  const saved = savedBase;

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

  const nativeResult = patchSessionCatalogNative();
  if (nativeResult.result === "ok") {
    console.log(`  ✓ Native config:    sessionCatalog patched via gateway (${nativeResult.patches?.join(", ") || ""})`);
  } else if (nativeResult.result === "noop") {
    console.log("  ✓ Native config:    sessionCatalog already correct (no-op)");
  } else if (nativeResult.result === "conflict") {
    console.warn("  ⚠ Native config:    config.patch conflict — re-fetch config and retry.");
  } else if (nativeResult.result === "timeout") {
    const { human, json: timeoutJson } = formatPatchNativeTimeoutOutput(nativeResult);
    if (flags.json) {
      process.stdout.write(JSON.stringify(timeoutJson) + "\n");
    } else {
      console.warn(`  ⚠ Native config:    ${human}`);
    }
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
      configured: info.configured,
      status: pState.status === "auth_expired"
        ? "auth_expired"
        : cd.coolingDown
        ? `cooling_down (resets ${cd.until}, ~${cd.remainingMinutes}m)`
        : info.installed && info.configured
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
  console.log(`Quota Reservation:   ${(config.quotaReservationWindows || []).join(", ") || "none"}`);
  if (config.roles && Object.keys(config.roles).length > 0) {
    console.log(`\nConfigured Roles:`);
    for (const [roleName, roleCfg] of Object.entries(config.roles)) {
      const roleChain = (roleCfg.chainEntries || roleCfg.chain || []).map((e) => (typeof e === "string" ? e : e.key)).join(" -> ");
      console.log(`  • ${roleName}: ${roleChain}`);
    }
  }
  console.log("\nProviders:");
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

  const report = runDoctor({ stateDir, probe: Boolean(flags.probe) });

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

  const capabilitiesResult = flags.capabilities ? probeCodexCapabilities() : null;

  if (flags.json) {
    const ok = requiredIssues.length === 0;
    const output = { ...report, ok, issues: requiredIssues };
    if (capabilitiesResult) output.codexCapabilities = capabilitiesResult;
    console.log(JSON.stringify(output, null, 2));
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
      const authLabel = p.probe
        ? p.probe.status === "success"
          ? "✓ authenticated (verified)"
          : `✗ probe: ${p.probe.status}`
        : p.configured
        ? "configured (unverified)"
        : "✗ not configured";
      console.log(
        `Provider [${p.id}]${optTag}: ${p.installed ? `✓ ${p.version}` : "✗ missing"} · ${authLabel} · ${p.headlessSafe ? "✓ headless-safe" : "⚠ check headless settings"}`
      );
      if (!p.configured) {
        const { headlessLoginHint } = formatAuthRemediation(p.id);
        if (headlessLoginHint) {
          console.log(`    💡 Headless auth: ${headlessLoginHint}`);
        }
      }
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

  if (capabilitiesResult) {
    console.log("\nCodex exec flag capabilities:");
    const v = capabilitiesResult.version ? ` (${capabilitiesResult.version})` : "";
    console.log(`  binary: ${capabilitiesResult.binary}${v}  checkedAt: ${capabilitiesResult.checkedAt}`);
    for (const [flag, state] of Object.entries(capabilitiesResult.capabilities)) {
      const icon = state === "supported" ? "✓" : state === "unsupported" ? "✗" : "?";
      console.log(`  ${icon} --${flag}: ${state}`);
    }
    if (capabilitiesResult.detail) console.log(`  detail: ${capabilitiesResult.detail}`);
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
    if (!info.installed || !info.configured) {
      console.log(`  ⚠ [${id}] skipped (${!info.installed ? "not installed" : "not configured"})`);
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

function cmdBackup(flags) {
  const stateDir = getDefaultStateDir();
  const config = (() => { try { return loadConfig(stateDir); } catch { return {}; } })();
  const workspace = flags.workspace || config.workspace;
  const dryRun = Boolean(flags["dry-run"]);
  const schedule = flags.schedule;
  let keep = 7;
  if (flags.keep !== undefined) {
    const str = String(flags.keep).trim();
    const raw = parseInt(str, 10);
    if (!Number.isSafeInteger(raw) || raw < 1 || String(raw) !== str) {
      console.error(`Invalid --keep value: '${flags.keep}'. Must be a positive integer.`);
      process.exit(1);
    }
    keep = raw;
  }

  if (schedule && schedule !== "daily" && schedule !== "weekly") {
    console.error(`Invalid --schedule value: '${schedule}'. Use 'daily' or 'weekly'.`);
    process.exit(1);
  }

  if (schedule) {
    console.log(`🦞 clawsub backup --schedule ${schedule}${dryRun ? " (dry-run)" : ""}\n`);
    const result = scheduleBackup({
      schedule,
      keep,
      nodePath: process.execPath,
      clawsubPath: __clawsubPath,
      stateDir: stateDir,
      dryRun,
    });
    if (dryRun) {
      console.log(`  Cron entry that would be added:`);
      console.log(`  ${result.cronLine}`);
    } else {
      console.log(`✓ Scheduled backup registered in crontab (${schedule}, keep=${keep}):`);
      console.log(`  ${result.cronLine}`);
    }
    return;
  }

  if (!workspace) {
    console.error("Cannot determine workspace: use --workspace <path> to specify the backup source.");
    process.exit(1);
  }

  const useBackupsDir = flags.keep !== undefined;
  const backupsDir = `${stateDir}/backups`;
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outputPath = flags.output || (useBackupsDir
    ? `${backupsDir}/clawsub-backup-${timestamp}.tar.gz`
    : `${stateDir}/clawsub-backup-${timestamp}.tar.gz`);
  const includeSecrets = Boolean(flags["include-secrets"]);

  console.log(`🦞 clawsub backup\n`);
  console.log(`  Workspace:  ${workspace}`);
  console.log(`  Output:     ${outputPath}`);
  if (!includeSecrets) console.log("  Secrets:    excluded (use --include-secrets to include)");

  const result = createBackup({ stateDir, workspace, outputPath, includeSecrets });
  console.log(`\n✓ Backup created: ${result.outputPath} (${result.fileCount} file(s))`);

  if (useBackupsDir) {
    const pruned = pruneBackups({ backupsDir, keep });
    if (pruned.removed > 0) {
      console.log(`✓ Pruned ${pruned.removed} old backup(s) (kept ${pruned.kept})`);
    }
    for (const { path: p, error } of pruned.errors) {
      console.error(`✗ Failed to remove backup: ${p} — ${error}`);
    }
    if (pruned.errors.length > 0) process.exitCode = 1;
  }
}

function cmdRestore(archivePath, flags) {
  if (!archivePath) {
    console.error("Usage: clawsub restore <file.tar.gz> [--dry-run] [--yes] [--workspace <path>]");
    process.exit(1);
  }
  const stateDir = getDefaultStateDir();
  const config = fs.existsSync(getConfigPath(stateDir))
    ? (() => { try { return loadConfig(stateDir); } catch { return {}; } })()
    : {};
  let workspace = flags.workspace || config.workspace;
  if (!workspace) {
    try {
      workspace = readBackupManifest({ archivePath }).workspace;
    } catch (e) {
      console.error(`Cannot read workspace from archive manifest: ${e.message}`);
    }
  }
  if (!workspace) {
    console.error("Cannot determine workspace: use --workspace <path> to specify the restore destination.");
    process.exit(1);
  }
  const dryRun = Boolean(flags["dry-run"]);

  if (dryRun) {
    console.log(`🦞 clawsub restore (dry-run)\n`);
    const result = restoreBackup({ archivePath, stateDir, workspace, dryRun: true });
    for (const entry of result.plan) {
      const icon = entry.status === "new" ? "+" : entry.status === "overwrite" ? "~" : "=";
      console.log(`  [${icon}] ${entry.status.padEnd(9)}  ${entry.absPath}`);
    }
    return;
  }

  if (!flags.yes) {
    console.error("Add --yes to confirm restore (this will overwrite existing files).");
    console.error("Use --dry-run to preview the plan first.");
    process.exit(1);
  }

  console.log(`🦞 clawsub restore\n`);
  const result = restoreBackup({ archivePath, stateDir, workspace });
  console.log(`  ✓ Safety backup:  ${result.safetyBackupPath}`);
  for (const p of result.restored) {
    console.log(`  ✓ Restored:       ${p}`);
  }
  console.log(`\n✓ Restore complete (${result.restored.length} file(s))`);
}

function cmdReset(targetProvider) {
  const stateDir = getDefaultStateDir();
  if (targetProvider) {
    updateState((s) => { delete s.providers[targetProvider]; return s; }, stateDir);
    console.log(`✓ Cleared cooldown state for ${targetProvider}`);
  } else {
    updateState((s) => { s.providers = {}; return s; }, stateDir);
    console.log("✓ Cleared cooldown state for all providers");
  }
}

function cmdSavings(flags) {
  const stateDir = getDefaultStateDir();
  const state = loadState(stateDir);
  const noCost = !!flags["no-cost"];
  const result = computeSavings(state.savings, { noCost });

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
  if (!noCost) {
    const pricedCount = result.byProvider.filter((p) => p.pricingKnown).length;
    const unpricedCount = result.byProvider.filter((p) => !p.pricingKnown).length;
    if (pricedCount === 0) {
      console.log(`Est. API-Equiv. Cost: unavailable (no pricing data for tracked providers)`);
    } else if (unpricedCount > 0) {
      console.log(`Est. API-Equiv. Cost: $${result.totalSavedUsd.toFixed(4)} (priced providers only; subscription fees & cache overhead excluded)`);
    } else {
      console.log(`Est. API-Equiv. Cost: $${result.totalSavedUsd.toFixed(4)} (subscription fees & cache overhead excluded)`);
    }
    if (pricedCount === 0) {
      console.log(`Daily Average:        unavailable`);
      console.log(`Monthly Projection:   unavailable\n`);
    } else {
      console.log(`Daily Average:        $${result.dailyAvgUsd.toFixed(4)}/day`);
      console.log(`Monthly Projection:   $${result.monthlyProjectionUsd.toFixed(2)}/month\n`);
    }
  }
  console.log("By Provider:");
  for (const p of result.byProvider) {
    const usageStr = `${p.inputTokens.toLocaleString()} input + ${p.outputTokens.toLocaleString()} output tokens`;
    const costStr = noCost ? "" : ` → ${p.savedUsd !== null ? `$${p.savedUsd.toFixed(4)} est. API-equiv.` : "pricing unknown"}`;
    console.log(`  • ${p.provider.padEnd(8)} (${p.label}): ${p.turnCount} turns, ${usageStr}${costStr}`);
  }
  if (flags["by-role"]) {
    console.log("\nBy Role:");
    if (!result.byRole || result.byRole.length === 0) {
      console.log("  No role-based data recorded yet.");
    } else {
      for (const r of result.byRole) {
        console.log(`  • ${r.role.padEnd(12)}: ${r.turnCount} turns, ${r.promptChars} prompt chars, ${r.responseChars} response chars`);
      }
    }
  }
}

function cmdStatusline(flags, stdinText) {
  const stateDir = getDefaultStateDir();
  const rateLimits = parseStatuslineInput(stdinText);
  const state = loadState(stateDir);
  let config;
  try {
    config = loadConfig(stateDir);
  } catch {
    config = { chain: [], chainEntries: [] };
  }
  const shortStatus = formatShortStatus(state, config);

  if (flags.json) {
    const out = { status: shortStatus };
    if (rateLimits) out.rate_limits = rateLimits;
    console.log(JSON.stringify(out, null, 2));
  } else {
    let output = shortStatus;
    if (rateLimits) {
      const parts = [];
      if (rateLimits.five_hour) parts.push(`5h:${rateLimits.five_hour.used_percentage}%`);
      if (rateLimits.seven_day) parts.push(`7d:${rateLimits.seven_day.used_percentage}%`);
      if (parts.length > 0) output += ` · ${parts.join(" ")}`;
    }
    console.log(output);
  }

  if (flags.record && rateLimits) {
    updateStateRateLimits(rateLimits, stateDir);
  }
}

// Production runner for clawsub eval: invokes each provider binary with the prompt and measures latency
function makeCliRunner({ timeoutMs = 30_000 } = {}) {
  return function runModel(model, prompt) {
    const normalizedProvider = normalizeProvider(model.provider);
    const providerDef = PROVIDERS[normalizedProvider];
    if (!providerDef || !providerDef.buildCommand) {
      return { output: "", error: `no provider definition for ${model.provider}`, exitCode: 127, timedOut: false, spawnErrorCode: null, signal: null, latencyMs: 0 };
    }
    const parts = model.id.split("/");
    const opts = parts.length > 1 ? { model: parts.slice(1).join("/") } : {};
    const { command, args, input } = providerDef.buildCommand(prompt, opts);
    const start = Date.now();
    const res = spawnSync(command, args, {
      input: input !== undefined ? input : undefined,
      timeout: timeoutMs,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    });
    const latencyMs = Date.now() - start;
    const timedOut = res.error?.code === "ETIMEDOUT";
    const isEnobufs = res.error?.code === "ENOBUFS";
    const isSpawnError = !!(res.error && !timedOut && !isEnobufs && res.status === null);
    const signalKill = !isSpawnError && !timedOut && !isEnobufs && res.signal != null;
    const spawnErrMsg = isSpawnError ? `spawn failed: ${res.error.code}` : "";
    const signalMsg = signalKill ? `signal: ${res.signal}` : "";
    return {
      output: isEnobufs ? "" : (res.stdout || ""),
      error: isEnobufs ? "spawn failed: ENOBUFS" : (spawnErrMsg || signalMsg || res.stderr || (res.error ? res.error.message : "")),
      exitCode: isEnobufs ? -1 : isSpawnError ? 127 : (res.status ?? -1),
      timedOut,
      spawnErrorCode: isEnobufs ? "ENOBUFS" : isSpawnError ? (res.error?.code || null) : null,
      signal: signalKill ? res.signal : null,
      latencyMs,
    };
  };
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

  if (flags.compact) {
    let maxTurns = 2;
    if (flags["max-turns"] !== undefined) {
      const raw = String(flags["max-turns"]);
      if (!/^\d+$/.test(raw)) {
        console.error(`Error: --max-turns must be a positive integer, got: '${raw}'`);
        process.exit(1);
      }
      maxTurns = Number(raw);
      if (maxTurns < 1) {
        console.error(`Error: --max-turns must be >= 1, got: ${maxTurns}`);
        process.exit(1);
      }
    }
    const result = compactBatonSession(sessionKey, { maxTurns, stateDir });
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `✓ Compacted session '${sessionKey}': ${result.compacted} turns condensed, ${result.kept} turns kept`
      );
    }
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

function main() {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  if (flags.version && positional.length === 0) {
    console.log(CLAWSUB_VERSION);
    return;
  }

  const subcmd = positional[0];

  if (process.argv.slice(2).length === 0) {
    const stateDir = getDefaultStateDir();
    if (fs.existsSync(getConfigPath(stateDir))) {
      cmdStatus(flags);
      console.log('\n💡 Run `clawsub init` to update settings, `clawsub doctor` to check health, or `clawsub help` for all commands.');
    } else {
      cmdInit(flags);
    }
    return;
  }

  if (!subcmd || subcmd === "help" || flags.help) {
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

  if (subcmd === "backup") {
    cmdBackup(flags);
    return;
  }

  if (subcmd === "restore") {
    cmdRestore(positional[1], flags);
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
        console.error("Usage: clawsub eval metrics --log <file> [--board <file>] [--repo <repo>] [--by-reviewer] [--json]");
        process.exit(1);
      }
      evalMetrics({ logPath: flags.log, boardPath: flags.board, repo: flags.repo, json: flags.json, byReviewer: flags["by-reviewer"] });
      return;
    }
    if (evalSubcmd === "dashboard") {
      if (!flags.log) {
        console.error("Usage: clawsub eval dashboard --log <file> [--board <file>] [--repo <repo>] [--json]");
        process.exit(1);
      }
      evalDashboard({ logPath: flags.log, boardPath: flags.board, repo: flags.repo, json: flags.json });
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
    if (evalSubcmd === "gate") {
      if (!flags.findings) {
        console.error("Usage: clawsub eval gate --findings <json> [--behind-main] [--json]");
        process.exit(1);
      }
      let findings;
      try {
        findings = JSON.parse(flags.findings);
        if (!Array.isArray(findings)) throw new Error("findings must be a JSON array");
      } catch (e) {
        console.error(`error: --findings must be a valid JSON array: ${e.message}`);
        process.exit(1);
      }
      const behindMain = Boolean(flags["behind-main"]);
      const verdict = runMandatoryChecks({ findings, behindMain });
      if (flags.json) {
        console.log(JSON.stringify(verdict ?? { verdict: null, reason: null }, null, 2));
      } else {
        if (verdict) {
          console.log(`verdict: ${verdict.verdict}  reason: ${verdict.reason}`);
        } else {
          console.log("verdict: null (no mandatory check triggered)");
        }
      }
      return;
    }
    if (!evalSubcmd) {
      const forceDryRun = !!flags["dry-run"];
      const doApply = Boolean(flags.apply) && !forceDryRun;
      // benchmark runs for: (a) default invocation, (b) --apply, (c) --dry-run --apply
      const shouldBenchmark = !forceDryRun || Boolean(flags.apply);
      // plan-only (no runner) only for bare --dry-run with no --apply
      const dryRunPlanOnly = forceDryRun && !flags.apply;

      const result = runEval({
        casesFile: flags.cases,
        models: flags.models ? String(flags.models) : undefined,
        dryRun: dryRunPlanOnly ? true : forceDryRun,
        apply: doApply,
        homeDir: undefined,
        runner: shouldBenchmark ? makeCliRunner() : undefined,
      });

      if (result.error) {
        console.error(`error: ${result.error}`);
        process.exit(1);
      }

      if (flags.json) {
        // Emit only primary/fallback fields to avoid exposing credentials in full config
        if (result.dryRun && !result.scored) {
          console.log(JSON.stringify({ dryRun: true, models: result.models, cases: result.cases, note: result.note }, null, 2));
        } else {
          const rec = result.recommendation;
          const prevModel = result.applied?.previous?.agents?.defaults?.model || {};
          const newModel = result.applied?.updated?.agents?.defaults?.model || {};
          console.log(JSON.stringify({
            dryRun: result.applied === null,
            scored: result.scored.map((m) => ({
              id: m.id,
              available: m.available,
              rubricPassRate: m.rubricPassRate,
              latencyMs: m.latencyMs,
              estimatedCostUsd: m.estimatedCostUsd,
              qualityPerCost: m.qualityPerCost ?? null,
              score: m.score,
              hardGateReason: m.hardGateReason,
            })),
            recommendation: { primary: rec.primary?.id ?? null, fallbacks: rec.fallbacks.map((f) => f.id) },
            applied: result.applied
              ? {
                  jsonPath: result.applied.jsonPath,
                  backupPath: result.applied.backupPath,
                  diff: {
                    before: { primary: prevModel.primary ?? null, fallbacks: prevModel.fallbacks ?? [] },
                    after: { primary: newModel.primary ?? null, fallbacks: newModel.fallbacks ?? [] },
                  },
                }
              : null,
          }, null, 2));
        }
      } else {
        if (result.dryRun && !result.scored) {
          console.log(`\u{1F9EA} clawsub eval (dry-run)\n`);
          console.log(`Models:  ${result.models.join(", ")}`);
          console.log(`Cases:   ${result.cases.join(", ")}`);
          console.log(`\nNote: ${result.note}`);
        } else {
          const label = result.dryRun ? `\u{1F9EA} clawsub eval (dry-run — no writes)\n` : `\u{1F9EA} clawsub eval\n`;
          console.log(label);
          for (const m of result.scored) {
            const gate = m.available ? "" : ` [REJECTED: ${m.hardGateReason}]`;
            const rate = m.available ? ` rubric=${Math.round(m.rubricPassRate * 100)}%` : "";
            const lat = m.available && m.latencyMs != null ? ` latency=${m.latencyMs}ms` : "";
            const cost =
              m.available && m.estimatedCostUsd != null
                ? ` est_cost=$${m.estimatedCostUsd.toFixed(6)}`
                : m.available
                  ? " est_cost=unknown"
                  : "";
            const qpc = m.available
              ? m.qualityPerCost != null
                ? ` quality_per_cost=${m.qualityPerCost.toFixed(2)}`
                : m.estimatedCostUsd === 0
                  ? ` quality_per_cost=local(est)`
                  : ` quality_per_cost=unknown`
              : "";
            const composite = m.available && m.score > 0 ? ` composite=${m.score.toFixed(2)}` : "";
            console.log(`  ${m.available ? "✓" : "✗"} ${m.id}${rate}${lat}${cost}${qpc}${composite}${gate}`);
          }
          if (result.recommendation.primary) {
            console.log(`\nRecommendation:`);
            console.log(`  primary:   ${result.recommendation.primary.id}`);
            console.log(`  fallbacks: ${result.recommendation.fallbacks.map((f) => f.id).join(", ") || "(none)"}`);
          }
          if (result.applied) {
            const prevModel = result.applied.previous?.agents?.defaults?.model || {};
            const newModel = result.applied.updated?.agents?.defaults?.model || {};
            console.log(`\nApplied changes:`);
            console.log(`  primary:   ${prevModel.primary || "(none)"} → ${newModel.primary}`);
            const prevFb = (prevModel.fallbacks || []).join(", ") || "(none)";
            const newFb = (newModel.fallbacks || []).join(", ") || "(none)";
            console.log(`  fallbacks: ${prevFb} → ${newFb}`);
            console.log(`\nConfig:  ${result.applied.jsonPath}`);
            if (result.applied.backupPath) console.log(`Backup:  ${result.applied.backupPath}`);
          }
        }
      }
      return;
    }
    console.error(`Unknown eval subcommand: ${evalSubcmd}`);
    console.error("Available: (no subcommand), gate, metrics, replay");
    process.exit(1);
  }

  if (subcmd === "bench") {
    const benchSubcmd = positional[1];
    cmdBench(flags, benchSubcmd).catch((e) => { console.error(e.message); process.exit(1); });
    return;
  }

  if (subcmd === "statusline") {
    const stdinText = readStdinIfPiped();
    cmdStatusline(flags, stdinText);
    return;
  }

  if (subcmd === "baton") {
    cmdBaton(flags);
    return;
  }

  if (subcmd === "run") {
    const VALID_ROLES = ["worker", "reviewer", "pm", "research"];
    const prompt = positional.slice(1).join(" ").trim() || readStdinIfPiped();
    if (!prompt) {
      console.error(`Usage: clawsub run [--role <${VALID_ROLES.join("|")}>] [--session <key>] [--background] <prompt>`);
      process.exit(1);
    }
    if (flags.role === true) {
      console.error("clawsub run --role requires a value (e.g. --role worker)");
      process.exit(1);
    }
    if (Array.isArray(flags.role)) {
      console.error("clawsub run --role may only be specified once");
      process.exit(1);
    }
    if (typeof flags.role === "string" && !flags.role.trim()) {
      console.error("clawsub run --role requires a non-empty, non-whitespace value");
      process.exit(1);
    }
    const role = typeof flags.role === "string" ? flags.role.trim() : undefined;
    if (role && !VALID_ROLES.includes(role)) {
      console.error(`error: unknown role "${role}"; valid roles: ${VALID_ROLES.join(", ")}`);
      process.exit(1);
    }
    if (role) process.env.CLAWSUB_ROLE = role;
    const sessionKey = typeof flags.session === "string" ? flags.session : (role ?? "main");
    const logPath = typeof flags.log === "string" ? flags.log : null;
    const repoLabel = typeof flags.repo === "string" ? flags.repo : "stub";
    const background = flags.background === true;
    const res = routePrompt(prompt, { sessionKey, role, background });
    if (res.ok && res.provider) {
      const dispatchModel = res.key?.includes(":") ? res.key.slice(res.provider.length + 1) : undefined;
      process.stderr.write(
        `clawsub-dispatch: provider=${res.provider}${dispatchModel ? ` model=${dispatchModel}` : ""}${role ? ` role=${role}` : ""}\n`
      );
    }
    if (res.authExpiredHints?.length) {
      for (const h of res.authExpiredHints) {
        const nativeCmd = h.loginHint ? ` run \`${h.loginHint}\` then` : "";
        process.stderr.write(`warning: [auth_expired] ${h.provider} —${nativeCmd} run \`${h.remediation}\`\n`);
      }
    }
    if (res.attempts?.length) {
      for (const a of res.attempts) {
        if (a.status === "timed_out") {
          process.stderr.write(`warning: [timed_out] ${a.key} timed out after ${a.latencyMs ?? "?"}ms (limit ${a.timeoutMs ?? "?"}ms)\n`);
        }
      }
    }
    let finalOutput = res.output;
    if (res.ok && role === "reviewer" && res.provider) {
      const dispatchModel = res.key?.includes(":") ? res.key.slice(res.provider.length + 1) : undefined;
      const dispatchTag = `reviewer=${res.provider}${dispatchModel ? `:${dispatchModel}` : ""}${res.codingEligible ? " coding=1" : ""};;`;
      finalOutput = res.output.replace(
        /^((APPROVE|FIX|BLOCK)\b[^\n]*?\bsha=\S+)(?:\s+reviewer=\S+)?(?:\s+coding=1)?(?:\s*;;)?([ \t]*)$/m,
        (_m, prefix, _verb, trail) => `${prefix} ${dispatchTag}${trail}`
      );
    }
    if (logPath && res.ok && role === "reviewer") {
      const verdictMatch = /^(APPROVE|FIX|BLOCK)\b[^\n]*/m.exec(finalOutput);
      if (verdictMatch) {
        const ts = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
        fs.appendFileSync(logPath, `${ts} repo:${repoLabel} task:${sessionKey} reviewed -> ${verdictMatch[0]}\n`);
      }
    }
    console.log(finalOutput);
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

  if (subcmd === "models") {
    const stateDir = getDefaultStateDir();
    const config = loadConfig(stateDir);
    const rawIds = positional.slice(1).length > 0 ? positional.slice(1) : Object.keys(PROVIDERS);
    const requestedIds = [...new Set(rawIds)];
    const explicitModel = typeof flags.model === "string" ? flags.model : undefined;

    const cache = loadInventoryCache(stateDir);
    const inventory = {};

    for (const id of requestedIds) {
      const binary = PROVIDERS[id]?.binary ?? id;
      const homeDir = os.homedir();
      const authSig = getAuthSignature(id, homeDir);
      const binSig = getResolvedBinarySignature(binary);
      const cacheKey = getCacheKey(id, homeDir, `${binary}:${binSig}`, authSig);
      const cached = cache[cacheKey];
      // Skip cache when probing (probe results must always be fresh) or when cache is stale.
      const useCached = cached && !isCacheStale(cached) && !flags.probe;
      if (useCached) {
        // Apply current CLI/config selection to cached results without mutating the cache.
        const currentExplicitModels = explicitModel
          ? [explicitModel]
          : (config.model ? [config.model] : []);
        const currentExplicitSet = new Set(currentExplicitModels);
        const baseModels = cached.models.map(({ explicitly_configured: _, ...rest }) => rest);
        const knownIds = new Set(baseModels.map(m => m.id));
        const selectedModels = baseModels.map(m =>
          currentExplicitSet.has(m.id) ? { ...m, explicitly_configured: true } : m
        );
        for (const modelId of currentExplicitSet) {
          if (!knownIds.has(modelId)) {
            selectedModels.push({
              id: modelId,
              status: "unknown",
              source: "explicit_config",
              checkedAt: cached.checkedAt,
              expiry: cached.expiry,
              explicitly_configured: true,
            });
          }
        }
        inventory[id] = { ...cached, models: selectedModels };
      } else {
        const chainEntry = (config.chainEntries || []).find(e => (typeof e === "string" ? e : e.provider ?? e.key) === id);
        const opts = {
          homeDir,
          explicitModels: explicitModel ? [explicitModel] : (config.model ? [config.model] : []),
          probe: Boolean(flags.probe),
          ...(chainEntry && typeof chainEntry === "object" && chainEntry.url ? { url: chainEntry.url } : {}),
          ...(chainEntry && typeof chainEntry === "object" && chainEntry.allowRemote != null ? { allowRemote: chainEntry.allowRemote } : {}),
        };
        inventory[id] = buildProviderInventory(id, opts);
        if (!flags.probe) {
          cache[cacheKey] = {
            ...inventory[id],
            models: (inventory[id].models || [])
              .filter(m => m.source !== "explicit_config")
              .map(({ explicitly_configured: _, ...rest }) => rest),
          };
        }
      }
    }

    try { saveInventoryCache(stateDir, cache); } catch { /* non-fatal */ }

    if (flags.json) {
      console.log(JSON.stringify(inventory, null, 2));
      process.exit(0);
    }
    console.log(formatInventoryHuman(inventory));
    // AC2: Surface point-release upgrade advisories during inventory refresh.
    const upgradeConfig = loadConfig(stateDir);
    const inventoryUpgrades = detectPointReleaseUpgrades(inventory, upgradeConfig);
    if (inventoryUpgrades.length > 0) {
      console.log("\nPoint-release upgrades available (pins preserved — use `clawsub recommend --reset-to-recommended` to adopt):");
      for (const u of inventoryUpgrades) {
        console.log(`  ${u.role}: ${u.pinnedModel} -> ${u.latestModel} (${u.provider})`);
      }
    }
    process.exit(0);
  }

  if (subcmd === "recommend") {
    const stateDir = getDefaultStateDir();
    let config = loadConfig(stateDir);
    const presetArg = typeof flags.preset === "string" ? flags.preset.trim() : null;

    // AC7: --mode flag: "auto" applies automatically, "manual" shows only.
    // Mode is persisted to config so it applies on future invocations without --mode.
    const modeArg = typeof flags.mode === "string" ? flags.mode.trim().toLowerCase() : null;
    if (modeArg && modeArg !== "auto" && modeArg !== "manual") {
      console.error(`Error: --mode must be "auto" or "manual", got "${flags.mode}".`);
      process.exit(1);
    }
    // Persist mode to config when specified so subsequent invocations honour it.
    if (modeArg != null && modeArg !== config.recommendMode) {
      saveConfig({ ...config, recommendMode: modeArg }, stateDir);
      config = { ...config, recommendMode: modeArg };
    }
    const effectiveMode = modeArg ?? config.recommendMode ?? "manual";
    const autoMode = effectiveMode === "auto";
    const resetToRecommended = Boolean(flags["reset-to-recommended"]);

    // AC7: --max-local-ram: configurable local RAM cap for Ollama model selection.
    const maxLocalRamArg = flags["max-local-ram"] != null ? parseFloat(flags["max-local-ram"]) : null;
    if (maxLocalRamArg != null && (isNaN(maxLocalRamArg) || maxLocalRamArg <= 0)) {
      console.error(`Error: --max-local-ram must be a positive number (GB), got "${flags["max-local-ram"]}".`);
      process.exit(1);
    }
    // Persist maxLocalRamGb into config when specified.
    if (maxLocalRamArg != null && maxLocalRamArg !== config.maxLocalRamGb) {
      saveConfig({ ...config, maxLocalRamGb: maxLocalRamArg }, stateDir);
    }

    if (presetArg && !Object.prototype.hasOwnProperty.call(PRESETS, presetArg)) {
      console.error(`Error: Unknown preset "${presetArg}". Valid presets: ${Object.keys(PRESETS).join(", ")}.`);
      process.exit(1);
    }

    // Build a lightweight inventory from cache (or empty if not yet probed).
    const cache = loadInventoryCache(stateDir);
    const inventorySnapshot = {};
    const recHomeDir = os.homedir();
    for (const [id] of Object.entries(PROVIDERS)) {
      const binary = PROVIDERS[id]?.binary ?? id;
      const authSig = getAuthSignature(id, recHomeDir);
      const binSig = getResolvedBinarySignature(binary);
      const cacheKey = getCacheKey(id, recHomeDir, `${binary}:${binSig}`, authSig);
      const cached = cache[cacheKey];
      if (cached && !isCacheStale(cached)) {
        inventorySnapshot[id] = cached;
      }
    }

    const recommendOpts = {
      preset: presetArg ?? undefined,
      includeAdvisor: Boolean(flags.advisor),
      maxLocalRamGb: maxLocalRamArg ?? config.maxLocalRamGb ?? undefined,
      quotaState: config.quotaState ?? {},
    };
    const result = recommendRoles(inventorySnapshot, config, recommendOpts);

    // AC7: --reset-to-recommended strips source:"auto" tags so all roles can be overwritten.
    // Uses isRolePinned to preserve legacy-manual pins (chains with no source provenance).
    const effectiveConfig = resetToRecommended
      ? { ...config, roles: Object.fromEntries(Object.entries(config.roles ?? {}).map(([k, v]) => [k, isRolePinned(v) ? v : { ...v, source: "auto" }])) }
      : config;

    // Apply when --apply, --mode auto, or --reset-to-recommended.
    const shouldApply = Boolean(flags.apply) || autoMode || resetToRecommended;
    if (shouldApply) {
      const toApply = result.recommendations.filter(r => !r.skipped && !r.pinnedOverride && r.chain);
      if (toApply.length === 0) {
        if (!flags.json) console.warn("Nothing to apply — no eligible routes found. Run `clawsub models --probe` to refresh inventory.");
      } else {
        const updatedRoles = applyRecommendations(effectiveConfig, result.recommendations, { markAuto: true });
        const updatedConfig = { ...effectiveConfig, roles: updatedRoles };
        if (maxLocalRamArg != null) updatedConfig.maxLocalRamGb = maxLocalRamArg;
        saveConfig(updatedConfig, stateDir);
        // AC7: Write policy-versioned audit entry.
        appendAuditEntry(stateDir, {
          trigger: resetToRecommended ? "reset-to-recommended" : (autoMode ? "mode:auto" : "apply"),
          preset: presetArg ?? null,
          appliedRoles: toApply.map(r => ({ role: r.role, chain: r.chain, reason: r.reason })),
          preservedPins: result.recommendations.filter(r => r.pinnedOverride).map(r => r.role),
          warning: result.warning ?? null,
        });
        if (!flags.json) {
          console.log(`Applied ${toApply.length} role(s): ${toApply.map(r => r.role).join(", ")}.`);
          const pinned = result.recommendations.filter(r => r.pinnedOverride);
          if (pinned.length > 0) console.log(`  Preserved pinned: ${pinned.map(r => r.role).join(", ")}.`);
          if (resetToRecommended) console.log("  Roles reset to recommended (manual pins preserved).");
        }
      }
    }

    // AC7: "why each choice won" — effective config summary.
    const showEffectiveConfig = !flags.json && (flags.apply || autoMode || resetToRecommended);

    if (flags.json) {
      console.log(JSON.stringify({
        ...result,
        effectiveConfig: {
          preset: presetArg ?? null,
          mode: effectiveMode,
          maxLocalRamGb: maxLocalRamArg ?? config.maxLocalRamGb ?? null,
          policyVersion: POLICY_VERSION,
          roles: Object.fromEntries(
            result.recommendations
              .filter(r => r.chain || r.pinnedChain)
              .map(r => [r.role, { chain: r.chain ?? r.pinnedChain, source: r.pinnedOverride ? "pinned" : "auto" }])
          ),
        },
      }, null, 2));
      process.exit(0);
    }

    console.log("clawsub recommend\n");
    if (presetArg) console.log(`Preset: ${presetArg}`);
    if (effectiveMode !== "manual") console.log(`Mode: ${effectiveMode}`);
    if (maxLocalRamArg != null) console.log(`Max local RAM: ${maxLocalRamArg}GB`);
    console.log(`Policy version: ${POLICY_VERSION}\n`);
    console.log(formatRecommendationsHuman(result, { brief: false }));
    process.exit(0);
  }

  if (subcmd === "telegram") {
    const telegramSubcmd = positional[1];
    if (telegramSubcmd === "setup") {
      cmdTelegramSetup(flags).catch((e) => { console.error(e.message); process.exit(1); });
    } else if (telegramSubcmd === "test") {
      cmdTelegramTest(flags).catch((e) => { console.error(e.message); process.exit(1); });
    } else {
      console.error(`Unknown telegram subcommand: ${telegramSubcmd || "(none)"}. Use: telegram setup, telegram test`);
      process.exit(1);
    }
    return;
  }

  if (subcmd === "notify") {
    cmdNotify(flags).catch((e) => { console.error(e.message); process.exit(1); });
    return;
  }

  console.error(`Unknown command: ${subcmd}`);
  printHelp();
  process.exit(1);
}

async function askHidden(prompt) {
  process.stderr.write(prompt);
  const res = spawnSync("bash", ["-c", "read -rs t && printf '%s' \"$t\""], { stdio: ["inherit", "pipe", "inherit"], timeout: 120000 });
  process.stderr.write("\n");
  return res.stdout?.toString().trim() ?? "";
}

async function cmdTelegramSetup(flags) {
  const homeDir = flags._homeDir ?? os.homedir();
  const json = !!flags.json;
  const nonInteractive = !!flags["non-interactive"];
  const wireOpenclaw = !!flags["wire-openclaw"];

  const tokenFromFlag = typeof flags.token === "string" ? flags.token : null;
  const envToken = process.env.TELEGRAM_BOT_TOKEN ?? "";
  let token = tokenFromFlag ?? envToken;
  let chatId = typeof flags["chat-id"] === "string" ? flags["chat-id"] : process.env.TELEGRAM_CHAT_ID ?? "";

  if (!token || !chatId) {
    if (nonInteractive) {
      const msg = "token and chat-id required (pass --token/--chat-id or set TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID)";
      if (json) { console.log(JSON.stringify({ ok: false, error: msg })); } else { console.error(`Error: ${msg}`); }
      process.exit(1);
    }
    if (!token) token = await askHidden("Telegram bot token: ");
    if (!chatId) {
      const readline = await import("node:readline");
      const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
      chatId = await new Promise((resolve) => rl.question("Telegram chat ID: ", (a) => { rl.close(); resolve(a.trim()); }));
    }
  }

  let verify;
  try {
    verify = await verifyTelegramBot(token);
  } catch (err) {
    const msg = `Bot verification error: ${err.message}`;
    if (json) { console.log(JSON.stringify({ ok: false, error: msg })); } else { console.error(msg); }
    process.exit(1);
  }
  if (!verify.ok) {
    const msg = `Bot verification failed: ${verify.description}`;
    if (json) { console.log(JSON.stringify({ ok: false, error: msg })); } else { console.error(msg); }
    process.exit(1);
  }

  saveTelegramConfig({ chatId, tokenRef: "TELEGRAM_BOT_TOKEN" }, homeDir);

  // If token came from --token flag or interactive input (not matching env), store it securely so
  // subsequent commands can use it without requiring TELEGRAM_BOT_TOKEN to be set.
  if (token && token !== envToken) {
    saveStoredToken(token, homeDir);
  }

  if (wireOpenclaw) {
    try {
      const openClawHome = path.join(homeDir, ".openclaw");
      patchOpenClawTelegram(openClawHome, { chatId, tokenRef: "TELEGRAM_BOT_TOKEN" });
    } catch (err) {
      const msg = `OpenClaw wiring failed: ${err.message}`;
      if (json) { console.log(JSON.stringify({ ok: false, error: msg })); } else { console.error(msg); }
      process.exit(1);
    }
  }

  if (json) {
    console.log(JSON.stringify({ ok: true, bot: { username: verify.bot?.username }, chatId, wireOpenclaw }));
  } else {
    console.log(`✓ Telegram bot @${verify.bot?.username ?? "unknown"} verified.`);
    console.log(`✓ Config saved (chatId: ${chatId}).`);
    if (token !== envToken) console.log("✓ Token stored securely in ~/.clawsub/telegram-token (set TELEGRAM_BOT_TOKEN to override).");
    if (wireOpenclaw) console.log("✓ OpenClaw Telegram channel wired.");
  }
}

async function cmdTelegramTest(flags) {
  const homeDir = flags._homeDir ?? os.homedir();
  const json = !!flags.json;
  const strict = !!flags.strict;

  const cfg = getTelegramConfig(homeDir);
  const token = process.env.TELEGRAM_BOT_TOKEN || getStoredToken(homeDir) || "";

  if (!cfg || !token) {
    if (strict) {
      if (json) { console.log(JSON.stringify({ ok: false, error: "Telegram not configured" })); } else { console.error("Error: Telegram not configured. Run `clawsub telegram setup` first."); }
      process.exit(1);
    }
    if (json) { console.log(JSON.stringify({ ok: true, skipped: true, reason: "not configured" })); } else { console.log("Telegram not configured — skipping test (use --strict to require it)."); }
    return;
  }

  const result = await sendTelegramMessage(token, cfg.chatId, "clawsub Telegram test ping");
  if (!result.ok) {
    if (json) { console.log(JSON.stringify({ ok: false, deliveryUnknown: result.deliveryUnknown ?? false, error: result.description })); } else { console.error(`Error: ${result.description}`); }
    process.exit(1);
  }
  if (json) {
    console.log(JSON.stringify({ ok: true, messageId: result.messageId }));
  } else {
    console.log(`✓ Test message sent (id: ${result.messageId}).`);
  }
}

async function callOllamaProvider(model, prompt, signal) {
  const res = await fetch("http://127.0.0.1:11434/api/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, prompt, stream: false }),
    signal,
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}: ${await res.text().catch(() => "")}`);
  const json = await res.json();
  return json.response ?? "";
}

async function callLocalOpenaiProvider(model, prompt, signal) {
  const base = process.env.CLAWSUB_LOCAL_OPENAI_URL ?? "http://127.0.0.1:1234";
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], stream: false }),
    signal,
  });
  if (!res.ok) throw new Error(`local-openai HTTP ${res.status}: ${await res.text().catch(() => "")}`);
  const json = await res.json();
  return json.choices?.[0]?.message?.content ?? "";
}

function getCliBenchArgs(provider, modelPart, prompt) {
  if (provider === "codex") {
    // codex uses exec subcommand; -q for quiet/noninteractive; -m for model
    return modelPart ? ["exec", "-m", modelPart, "-q", prompt] : ["exec", "-q", prompt];
  }
  // claude, agy, gemini: -p <prompt> with optional --model
  return modelPart ? ["--model", modelPart, "-p", prompt] : ["-p", prompt];
}

function resolveWindowsBinary(name) {
  const pathDirs = (process.env.PATH || "").split(path.delimiter);
  const exts = (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM").toUpperCase().split(";");
  for (const dir of pathDirs) {
    for (const ext of exts) {
      const full = path.join(dir.trim(), name + ext.toLowerCase());
      try { fs.accessSync(full); return full; } catch {}
    }
  }
  return name;
}

async function callCliBenchProvider(binary, provider, modelPart, prompt, signal) {
  const { spawn } = await import("node:child_process");
  const resolved = process.platform === "win32" ? resolveWindowsBinary(binary) : binary;
  const args = getCliBenchArgs(provider, modelPart, prompt);
  return new Promise((resolve, reject) => {
    const proc = spawn(resolved, args, { stdio: ["ignore", "pipe", "pipe"] });
    if (signal?.aborted) { proc.kill(); reject(new Error(`${binary} unavailable: aborted`)); return; }
    const onAbort = () => { proc.kill(); reject(new Error(`${binary} unavailable: aborted`)); };
    signal?.addEventListener("abort", onAbort, { once: true });
    let out = "";
    let err = "";
    proc.stdout.on("data", (d) => { out += d; });
    proc.stderr.on("data", (d) => { err += d; });
    proc.on("error", (e) => { signal?.removeEventListener("abort", onAbort); reject(new Error(`${binary} not installed: ${e.message}`)); });
    proc.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (code !== 0) reject(new Error(`${binary} exited ${code}: ${err.slice(0, 200)}`));
      else resolve(out.trim());
    });
  });
}

function makeBenchCliProvider() {
  return async (modelId, prompt, signal) => {
    const slash = modelId.indexOf("/");
    const provider = slash !== -1 ? modelId.slice(0, slash) : modelId;
    const modelPart = slash !== -1 ? modelId.slice(slash + 1) : "";
    if (provider === "ollama") {
      return callOllamaProvider(modelPart, prompt, signal).catch((e) => {
        throw new Error(`Ollama provider unavailable for "${modelId}": ${e.message}`);
      });
    }
    if (provider === "local-openai") {
      return callLocalOpenaiProvider(modelPart, prompt, signal).catch((e) => {
        throw new Error(`local-openai provider unavailable for "${modelId}": ${e.message}`);
      });
    }
    if (provider === "claude") {
      return callCliBenchProvider("claude", "claude", modelPart, prompt, signal).catch((e) => {
        throw new Error(`claude provider unavailable for "${modelId}": ${e.message}`);
      });
    }
    if (provider === "codex") {
      return callCliBenchProvider("codex", "codex", modelPart, prompt, signal).catch((e) => {
        throw new Error(`codex provider unavailable for "${modelId}": ${e.message}`);
      });
    }
    if (provider === "agy" || provider === "gemini") {
      return callCliBenchProvider(provider, provider, modelPart, prompt, signal).catch((e) => {
        throw new Error(`${provider} provider unavailable for "${modelId}": ${e.message}`);
      });
    }
    throw new Error(
      `Provider "${provider}" is not configured for benchmarking. Supported: ollama, local-openai, claude, codex, agy, gemini.`
    );
  };
}

async function cmdBench(flags, benchSubcmd, homeDir) {
  homeDir = homeDir ?? (flags._homeDir ?? process.env.CLAWSUB_HOME ?? os.homedir());
  const json = !!flags.json;

  if (benchSubcmd === "compare") {
    if (json && flags.markdown) {
      throw new Error("--json and --markdown cannot be combined");
    }
    const rows = compareBench(homeDir);
    if (flags.markdown) {
      if (rows.length === 0) {
        console.log("No benchmark results found. Run `clawsub bench` first.");
        return;
      }
      console.log(formatBenchCompareMarkdown(rows));
      return;
    }
    if (json) {
      console.log(JSON.stringify(rows, null, 2));
      return;
    }
    if (rows.length === 0) {
      console.log("No benchmark results found. Run `clawsub bench` first.");
      return;
    }
    console.log("clawsub bench compare\n");
    console.log("Rank  Suite      Model                            Pass      Latency    Tier");
    console.log("----  ---------  -------------------------------  --------  ---------  --------------");
    for (const r of rows) {
      const tier = r.isLocal ? `local/${r.hardwareTier ?? "unknown"}` : "cloud";
      const passStr = `${r.passCount}/${r.totalTasks} (${Math.round(r.passRate * 100)}%)`;
      console.log(
        `${String(r.rank).padStart(4)}  ${(r.suite ?? "").slice(0, 9).padEnd(9)}  ${r.model.slice(0, 31).padEnd(31)}  ${passStr.padEnd(8)}  ${(r.totalLatencyMs + "ms").padEnd(9)}  ${tier}`
      );
    }
    return;
  }

  const modelsArg = typeof flags.models === "string" ? flags.models : "";
  const rawModels = modelsArg ? modelsArg.split(",").map((m) => m.trim()).filter(Boolean) : ["ollama/llama3.2"];

  for (const m of rawModels) {
    const slash = m.indexOf("/");
    if (slash === -1 || slash === 0 || slash === m.length - 1) {
      console.error(`Error: invalid model identifier "${m}". Must be provider/model (e.g. ollama/llama3.2).`);
      process.exit(1);
    }
  }

  const suite = typeof flags.suite === "string" ? flags.suite : "all";

  let timeoutMs = 30000;
  if (flags.timeout !== undefined) {
    const raw = String(flags.timeout);
    if (!/^\d+$/.test(raw)) {
      console.error(`Error: --timeout must be a positive integer (milliseconds), got "${raw}".`);
      process.exit(1);
    }
    timeoutMs = parseInt(raw, 10);
    if (timeoutMs <= 0) {
      console.error(`Error: --timeout must be greater than 0, got ${timeoutMs}.`);
      process.exit(1);
    }
  }

  const models = rawModels;
  const provider = makeBenchCliProvider();

  if (!json) console.log(`Running bench: suite=${suite} models=${models.join(",")} timeout=${timeoutMs}ms\n`);

  const results = await runBench({ models, suite, timeoutMs, homeDir, provider });

  const unavailable = results.filter((r) => r.providerUnavailable);
  const scored = results.filter((r) => !r.providerUnavailable);

  if (unavailable.length > 0) {
    for (const r of unavailable) {
      console.error(`Error: provider unavailable for "${r.model}": ${r.providerError ?? "unreachable"}`);
    }
    if (scored.length === 0) {
      process.exit(1);
    }
  }

  appendBenchResults(scored, homeDir);

  if (json) {
    console.log(JSON.stringify(scored, null, 2));
  } else {
    for (const r of scored) {
      console.log(`Model: ${r.model}  ${r.passCount}/${r.totalTasks} passed (${Math.round(r.passRate * 100)}%)  latency=${r.totalLatencyMs}ms`);
      for (const t of r.tasks) {
        const icon = t.passed ? "✓" : "✗";
        const detail = t.passed ? "" : ` (${t.reason ?? t.error ?? "fail"})`;
        console.log(`  ${icon} ${t.taskId} ${t.latencyMs}ms${detail}`);
      }
    }
    console.log(`\nResults appended to ${path.join(homeDir, "benchmarks.jsonl")}`);
  }
}

const VALID_EVENTS = new Set(["quota-warning", "quota-critical", "failover", "recovery", "pr", "custom"]);

async function cmdNotify(flags) {
  const homeDir = flags._homeDir ?? os.homedir();
  const json = !!flags.json;
  const strict = !!flags.strict;
  const event = typeof flags.event === "string" ? flags.event : "";
  const message = typeof flags.message === "string" ? flags.message : "";
  const dedupeKey = typeof flags["dedupe-key"] === "string" ? flags["dedupe-key"] : undefined;

  if (!event || !VALID_EVENTS.has(event)) {
    const msg = `--event is required. Valid: ${[...VALID_EVENTS].join(", ")}`;
    if (json) { console.log(JSON.stringify({ ok: false, error: msg })); } else { console.error(`Error: ${msg}`); }
    process.exit(1);
  }
  if (!message) {
    const msg = "--message is required";
    if (json) { console.log(JSON.stringify({ ok: false, error: msg })); } else { console.error(`Error: ${msg}`); }
    process.exit(1);
  }

  const cfg = getTelegramConfig(homeDir);
  const token = process.env.TELEGRAM_BOT_TOKEN || getStoredToken(homeDir) || "";

  if (!cfg || !token) {
    if (strict) {
      if (json) { console.log(JSON.stringify({ ok: false, error: "Telegram not configured" })); } else { console.error("Error: Telegram not configured."); }
      process.exit(1);
    }
    if (json) { console.log(JSON.stringify({ ok: true, skipped: true, reason: "not configured" })); }
    return;
  }

  const baseUrl = process.env.TELEGRAM_BASE_URL || undefined;
  const text = `[${event}] ${message}`;
  const result = await sendTelegramMessage(token, cfg.chatId, text, { dedupeKey, homeDir, baseUrl });
  if (!result.ok) {
    if (json) { console.log(JSON.stringify({ ok: false, deduped: false, deliveryUnknown: result.deliveryUnknown ?? false, error: result.description })); } else if (result.deliveryUnknown) { console.error(`Error: delivery unknown — message may already have been delivered: ${result.description}`); } else { console.error(`Error: ${result.description}`); }
    process.exit(1);
  }
  if (json) {
    console.log(JSON.stringify({ ok: true, deduped: result.deduped ?? false, messageId: result.messageId }));
  }
}

main();
