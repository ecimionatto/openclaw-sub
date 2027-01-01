#!/usr/bin/env node
/**
 * Pre-release QA gate: packs the npm tarball, installs into an isolated temp
 * prefix, and asserts invariants that must hold before every release.
 *
 * Run: node scripts/release-qa-gate.mjs
 * Exit 0 = all checks pass; non-zero = at least one assertion failed.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runWizard } from "../src/onboarding.mjs";
import { loadConfig } from "../src/state.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const VERSION = PKG.version;
const isLinux = process.platform === "linux";

const _qaArgs = process.argv.slice(2);
const pkgRootArg = (() => { const i = _qaArgs.indexOf("--pkg-root"); return i !== -1 ? _qaArgs[i + 1] : null; })();
const binArg = (() => { const i = _qaArgs.indexOf("--bin"); return i !== -1 ? _qaArgs[i + 1] : null; })();
let packDir = null, prefix = null, pkgRoot, clawsubBin;

let failed = false;
function pass(msg) { console.log(`  ✓ ${msg}`); }
function fail(msg) { console.error(`  ✗ ${msg}`); failed = true; }
function section(title) { console.log(`\n── ${title}`); }

if (pkgRootArg) {
  pkgRoot = pkgRootArg;
  clawsubBin = binArg ?? path.join(ROOT, "bin", "clawsub.mjs");
  section("Skip pack/install (--pkg-root mode)");
  pass(`Using pkg-root: ${pkgRoot}`);
} else {
  // ── 1. Pack tarball ───────────────────────────────────────────────────────────
  section("Pack tarball");
  packDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-qa-pack-"));
  const packResult = spawnSync("npm", ["pack", "--pack-destination", packDir], {
    cwd: ROOT,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (packResult.status !== 0) {
    fail(`npm pack failed: ${packResult.error?.message ?? ""}\n${packResult.stderr}`);
    process.exit(1);
  }
  const tarballs = fs.readdirSync(packDir).filter((f) => f.endsWith(".tgz"));
  if (tarballs.length !== 1) {
    fail(`Expected 1 tarball, got: ${tarballs.join(", ")}`);
    process.exit(1);
  }
  const tgz = path.join(packDir, tarballs[0]);
  pass(`Packed ${tarballs[0]}`);

  // ── 2. Install into isolated prefix ──────────────────────────────────────────
  section("Clean-room install");
  prefix = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-qa-prefix-"));
  const installResult = spawnSync("npm", ["install", "--global", "--prefix", prefix, tgz], {
    cwd: ROOT,
    encoding: "utf8",
    shell: process.platform === "win32",
    env: { ...process.env, npm_config_global: "true" },
  });
  if (installResult.status !== 0) {
    fail(`npm install failed: ${installResult.error?.message ?? ""}\n${installResult.stderr}`);
    process.exit(1);
  }
  pass(`Installed to ${prefix}`);

  // Resolve the package root inside the prefix
  pkgRoot = process.platform === "win32"
    ? path.join(prefix, "node_modules", "openclaw-sub")
    : path.join(prefix, "lib", "node_modules", "openclaw-sub");
  if (!fs.existsSync(pkgRoot)) {
    fail(`Package root not found at ${pkgRoot}`);
    process.exit(1);
  }

  // clawsub binary path
  if (process.platform === "win32") {
    const cmdShim = path.join(prefix, "clawsub.cmd");
    if (!fs.existsSync(cmdShim)) {
      fail(`clawsub.cmd shim not found at ${cmdShim}`);
      process.exit(1);
    }
    clawsubBin = path.join(pkgRoot, "bin", "clawsub.mjs");
  } else {
    clawsubBin = path.join(prefix, "bin", "clawsub");
  }
}

// ── 3. Required package files ─────────────────────────────────────────────────
section("Required package files");
const REQUIRED = [
  "SKILL.md",
  "llms.txt",
  "llms-full.txt",
  "openclaw.plugin.json",
  "README.md",
  "docs/CODE-FACTORY.md",
  "docs/SOCIALIZATION.md",
  "scripts/install-ubuntu.sh",
  "loop-pack/SKILL.md",
  ".claude-plugin",
];
for (const rel of REQUIRED) {
  const full = path.join(pkgRoot, rel);
  if (fs.existsSync(full)) {
    pass(`${rel}`);
  } else {
    fail(`Missing: ${rel}`);
  }
}

// ── 4. Version check ──────────────────────────────────────────────────────────
section("Version check");
const versionResult = spawnSync("node", [clawsubBin, "--version"], { encoding: "utf8" });
const reportedVersion = versionResult.stdout.trim();
if (versionResult.status !== 0) {
  fail(`Version check: CLI exited ${versionResult.status} — expected exit 0`);
} else if (reportedVersion === VERSION) {
  pass(`clawsub --version = ${reportedVersion}`);
} else {
  fail(`Version mismatch: got "${reportedVersion}", expected "${VERSION}"`);
}

// ── 5. Bare clawsub exits 0 (non-TTY, isolated CLAWSUB_HOME) ─────────────────
section("Bare clawsub exit 0 (unconfigured)");
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-qa-home-"));
const bareResult = spawnSync("node", [clawsubBin], {
  encoding: "utf8",
  env: { ...process.env, HOME: tmpHome, CLAWSUB_HOME: tmpHome },
});
if (bareResult.status === 0) {
  pass("bare clawsub exits 0 (unconfigured)");
} else {
  fail(`bare clawsub exited ${bareResult.status}\nstdout: ${bareResult.stdout}\nstderr: ${bareResult.stderr}`);
}

// ── 6. Bare clawsub exits 0 (configured) and reports chain ───────────────────
section("Bare clawsub exit 0 (configured)");
const configuredHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-qa-home-cfg-"));
const configDir = path.join(configuredHome, ".openclaw");
fs.mkdirSync(configDir, { recursive: true });
const writeConfigResult = spawnSync("node", [clawsubBin, "init",
  "--chain", "claude",
  "--workspace", configuredHome,
], {
  encoding: "utf8",
  env: { ...process.env, HOME: configuredHome, CLAWSUB_HOME: configuredHome },
});
if (writeConfigResult.status !== 0) {
  fail(`clawsub init --chain claude failed (exit ${writeConfigResult.status}) — gate requires CLI configuration to succeed\n${writeConfigResult.stderr}`);
} else {
  const bareConfigResult = spawnSync("node", [clawsubBin], {
    encoding: "utf8",
    env: { ...process.env, HOME: configuredHome, CLAWSUB_HOME: configuredHome },
  });
  if (bareConfigResult.status !== 0) {
    fail(`bare clawsub (configured) exited ${bareConfigResult.status}\n${bareConfigResult.stderr}`);
  } else {
    const combinedOut = bareConfigResult.stdout + bareConfigResult.stderr;
    if (combinedOut.includes("Chain:")) {
      pass("bare clawsub exits 0 and reaches configured status path (Chain: line present)");
    } else {
      fail(`bare clawsub exited 0 but did not reach configured status path — output:\n${combinedOut.slice(0, 400)}`);
    }
  }
}

// ── 7. clawsub loop init scaffolds all 6 .clawsub-loop/ files ────────────────
section("clawsub loop init");
const loopWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-qa-loop-"));
const loopResult = spawnSync("node", [clawsubBin, "loop", "init", "--workspace", loopWorkspace, "--force"], {
  encoding: "utf8",
  env: { ...process.env, HOME: tmpHome, CLAWSUB_HOME: tmpHome },
});
if (loopResult.status !== 0) {
  fail(`clawsub loop init exited ${loopResult.status}\n${loopResult.stderr}`);
} else {
  const LOOP_FILES = [
    "SKILL.md",
    "templates/BACKLOG.md",
    "templates/worker-prompt.md",
    "templates/fix-prompt.md",
    "templates/review-prompt.md",
    "templates/standup.md",
  ];
  const loopDir = path.join(loopWorkspace, ".clawsub-loop");
  for (const f of LOOP_FILES) {
    const full = path.join(loopDir, f);
    if (fs.existsSync(full)) {
      pass(`loop-pack: ${f}`);
    } else {
      fail(`loop-pack missing: ${f}`);
    }
  }
}

// ── 8. clawsub backup + restore --dry-run ────────────────────────────────────
section("backup + restore --dry-run");
const backupHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-qa-backup-"));
const backupConfigDir = path.join(backupHome, ".openclaw");
fs.mkdirSync(backupConfigDir, { recursive: true });
fs.writeFileSync(path.join(backupConfigDir, "clawsub.json"), JSON.stringify({ chain: [], roles: {} }));
const backupFile = path.join(backupHome, "qa-gate-backup.tar.gz");
const backupResult = spawnSync("node", [clawsubBin, "backup", "--output", backupFile], {
  encoding: "utf8",
  env: { ...process.env, HOME: backupHome, CLAWSUB_HOME: backupHome },
});
if (backupResult.status !== 0) {
  fail(`clawsub backup exited ${backupResult.status}\n${backupResult.stderr}`);
} else {
  pass("clawsub backup succeeded");
  const restoreResult = spawnSync("node", [clawsubBin, "restore", backupFile, "--dry-run"], {
    encoding: "utf8",
    env: { ...process.env, HOME: backupHome, CLAWSUB_HOME: backupHome },
  });
  if (restoreResult.status === 0) {
    pass("clawsub restore --dry-run succeeded");
  } else {
    fail(`clawsub restore --dry-run exited ${restoreResult.status}\n${restoreResult.stderr}`);
  }
}

// ── 9. DRY_RUN=1 bash scripts/install-ubuntu.sh (Linux only) ─────────────────
section("DRY_RUN=1 bash scripts/install-ubuntu.sh");
if (isLinux) {
  const ubuntuTmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-qa-ubuntu-home-"));
  const installShResult = spawnSync("bash", [path.join(pkgRoot, "scripts", "install-ubuntu.sh")], {
    encoding: "utf8",
    env: { ...process.env, DRY_RUN: "1", HOME: ubuntuTmpHome, CLAWSUB_HOME: ubuntuTmpHome },
  });
  if (installShResult.status === 0) {
    pass("install-ubuntu.sh exits 0 (DRY_RUN=1)");
  } else {
    fail(`install-ubuntu.sh exited ${installShResult.status}\n${installShResult.stderr}`);
  }
  try { fs.rmSync(ubuntuTmpHome, { recursive: true, force: true }); } catch { /* ignore */ }
} else {
  pass(`install-ubuntu.sh (skipped on non-Linux: ${process.platform} — darwin/win32)`);
}

// ── CS-90: Wizard config round-trip ──────────────────────────────────────────
section("Wizard config round-trip (programmatic)");
const wizardHome = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-qa-wizard-"));
const wizRound = runWizard({
  homeDir: wizardHome,
  workspaceDir: null,
  stateDir: wizardHome,
  dryRun: false,
  providers: ["claude"],
  probeResults: [{ id: "claude", ok: true, model: undefined }],
  interactive: false,
});
if (!wizRound.ok) {
  fail(`programmatic runWizard failed: ${wizRound.error}`);
} else {
  pass("programmatic runWizard writes config");
  const loaded = loadConfig(wizardHome);
  const roles = loaded.roles;
  const REQUIRED_ROLES = ["worker", "reviewer", "pm", "research", "heartbeat"];
  const missingRoles = REQUIRED_ROLES.filter((r) => !roles?.[r]);
  if (missingRoles.length > 0) {
    fail(`loadConfig missing required roles after wizard round-trip: ${missingRoles.join(", ")}`);
  } else {
    const badRoles = REQUIRED_ROLES.filter(
      (r) => !Array.isArray(roles[r]?.chain) || roles[r].chain.length === 0
    );
    if (badRoles.length > 0) {
      fail(`wizard wrote invalid roles (missing chain): ${badRoles.join(", ")}`);
    } else {
      pass("loadConfig round-trip: all 5 required roles have valid chain arrays");
    }
  }

  for (const sub of ["models --json", "recommend --json"]) {
    const subArgs = sub.split(" ");
    const subResult = spawnSync("node", [clawsubBin, ...subArgs], {
      encoding: "utf8",
      env: { ...process.env, CLAWSUB_HOME: wizardHome },
      timeout: 15_000,
    });
    if (subResult.status !== 0) {
      fail(`clawsub ${sub} failed after wizard init (exit ${subResult.status})\n${subResult.stderr}`);
    } else {
      try {
        JSON.parse(subResult.stdout.trim());
        pass(`clawsub ${sub} succeeds after wizard init`);
      } catch {
        fail(`clawsub ${sub} did not emit valid JSON\n${subResult.stdout.slice(0, 200)}`);
      }
    }
  }

  const doctorResult = spawnSync("node", [clawsubBin, "doctor", "--capabilities", "--json"], {
    encoding: "utf8",
    env: { ...process.env, CLAWSUB_HOME: wizardHome },
    timeout: 15_000,
  });
  if (doctorResult.error || (doctorResult.status !== 0 && doctorResult.status !== 1)) {
    fail(`clawsub doctor --capabilities --json failed: exit ${doctorResult.status}${doctorResult.error ? " — " + doctorResult.error.message : ""}\n${doctorResult.stderr?.slice(0, 200)}`);
  } else {
    try {
      const doc = JSON.parse(doctorResult.stdout.trim());
      if (!Object.prototype.hasOwnProperty.call(doc, "codexCapabilities")) {
        fail(`doctor --capabilities --json missing codexCapabilities key (exit ${doctorResult.status})\n${doctorResult.stdout.slice(0, 200)}`);
      } else {
        pass(`doctor --capabilities --json returns capabilities response (exit ${doctorResult.status})`);
      }
    } catch {
      fail(`doctor --capabilities --json did not emit valid JSON (exit ${doctorResult.status})\n${doctorResult.stdout.slice(0, 200)}`);
    }
  }
}
try { fs.rmSync(wizardHome, { recursive: true, force: true }); } catch { /* ignore */ }

// ── Cleanup ───────────────────────────────────────────────────────────────────
for (const dir of [packDir, prefix, tmpHome, configuredHome, loopWorkspace, backupHome].filter(Boolean)) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

// ── Windows portability static check ─────────────────────────────────────────
section("Windows portability static check");
const portabilityResult = spawnSync(
  process.execPath,
  [path.join(ROOT, "scripts", "check-windows-portability.mjs")],
  { encoding: "utf8" },
);
if (portabilityResult.status === 0) {
  pass("check-windows-portability.mjs: no violations");
} else {
  fail(`Windows portability violations found:\n${portabilityResult.stderr}`);
}

// ── Summary ───────────────────────────────────────────────────────────────────
console.log("");
if (failed) {
  console.error("QA gate FAILED — one or more checks failed above.");
  process.exit(1);
} else {
  console.log("QA gate PASSED — all checks green.");
  process.exit(0);
}
