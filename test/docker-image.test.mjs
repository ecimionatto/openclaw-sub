import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdtempSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { execSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("Dockerfile", () => {
  it("exists", () => assert.ok(existsSync(join(ROOT, "Dockerfile"))));

  it("uses node:22-bookworm-slim base", () => {
    assert.ok(read("Dockerfile").includes("node:22-bookworm-slim"));
  });

  it("sets CLAWSUB_HOME=/home/node/.clawsub", () => {
    assert.ok(read("Dockerfile").includes("CLAWSUB_HOME=/home/node/.clawsub"));
  });

  it("sets WORKDIR /workspace", () => {
    assert.ok(read("Dockerfile").includes("WORKDIR /workspace"));
  });

  it("runs as non-root node user", () => {
    assert.ok(read("Dockerfile").includes("USER node"));
  });

  it("installs openclaw, claude-code, and codex CLIs", () => {
    const df = read("Dockerfile");
    assert.ok(df.includes("openclaw"), "must install openclaw");
    assert.ok(df.includes("@anthropic-ai/claude-code"), "must install claude-code");
    assert.ok(df.includes("@openai/codex"), "must install codex");
  });

  it("does not bake in hardcoded API keys or tokens", () => {
    const df = read("Dockerfile");
    assert.ok(!/ANTHROPIC_API_KEY\s*=\s*\S+/.test(df), "no hardcoded ANTHROPIC_API_KEY");
    assert.ok(!/OPENAI_API_KEY\s*=\s*\S+/.test(df), "no hardcoded OPENAI_API_KEY");
    assert.ok(!/sk-ant-/.test(df), "no hardcoded Anthropic key prefix");
  });

  it("uses docker-entrypoint.sh as ENTRYPOINT", () => {
    assert.ok(read("Dockerfile").includes("docker-entrypoint.sh"));
  });
});

describe("docker-compose.yml", () => {
  it("exists", () => assert.ok(existsSync(join(ROOT, "docker-compose.yml"))));

  it("defines clawsub-config, clawsub-auth, and ollama-data volumes", () => {
    const dc = read("docker-compose.yml");
    assert.ok(dc.includes("clawsub-config"));
    assert.ok(dc.includes("clawsub-auth"));
    assert.ok(dc.includes("ollama-data"));
  });

  it("sets host.docker.internal:host-gateway extra_hosts", () => {
    assert.ok(read("docker-compose.yml").includes("host.docker.internal:host-gateway"));
  });

  it("includes ollama sidecar with local profile", () => {
    const dc = read("docker-compose.yml");
    assert.ok(dc.includes("ollama"), "ollama service required");
    assert.ok(dc.includes("local"), "ollama must be in 'local' profile");
  });

  it("passes opt-in API keys from env, not hardcoded", () => {
    const dc = read("docker-compose.yml");
    assert.ok(dc.includes("ANTHROPIC_API_KEY: ${ANTHROPIC_API_KEY"), "API key must come from host env");
    assert.ok(!/ANTHROPIC_API_KEY:\s*sk-/.test(dc), "no hardcoded API key values");
  });

  it("includes smollm2:135m as default Ollama model", () => {
    assert.ok(read("docker-compose.yml").includes("smollm2:135m"));
  });
});

describe(".env.example", () => {
  it("exists", () => assert.ok(existsSync(join(ROOT, ".env.example"))));

  it("documents all three config paths", () => {
    const env = read(".env.example");
    assert.ok(env.includes("Subscription CLI"), "must document subscription CLI mode");
    assert.ok(env.includes("Local Ollama"), "must document local Ollama mode");
    assert.ok(env.includes("Metered API"), "must document opt-in metered API mode");
  });

  it("API key lines are commented out by default", () => {
    const env = read(".env.example");
    const keyLines = env.split("\n").filter((l) => /ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY/.test(l));
    assert.ok(keyLines.length > 0, "API key env vars must appear in .env.example");
    for (const line of keyLines) {
      if (/=\S+/.test(line)) {
        assert.ok(line.trimStart().startsWith("#"), `API key line must be commented: ${line}`);
      }
    }
  });

  it("contains metered billing warning", () => {
    assert.ok(read(".env.example").toLowerCase().includes("warn"), "must warn about metered billing");
  });
});

describe("scripts/docker-entrypoint.sh", () => {
  it("exists", () => assert.ok(existsSync(join(ROOT, "scripts/docker-entrypoint.sh"))));

  it("passes bash syntax check", { skip: process.platform === "win32" ? "bash not available on Windows" : false }, () => {
    assert.doesNotThrow(() =>
      execSync("bash -n scripts/docker-entrypoint.sh", { cwd: ROOT, stdio: "pipe" })
    );
  });

  it("checks for ANTHROPIC_API_KEY and warns on metered opt-in", () => {
    const sh = read("scripts/docker-entrypoint.sh");
    assert.ok(sh.includes("ANTHROPIC_API_KEY"), "must check ANTHROPIC_API_KEY");
    assert.ok(sh.includes("warn_metered_api") || sh.toLowerCase().includes("opt-in"), "must warn on API key opt-in");
  });

  it("supports OLLAMA_HOST and CLAWSUB_DEFAULT_LOCAL for local mode", () => {
    const sh = read("scripts/docker-entrypoint.sh");
    assert.ok(sh.includes("OLLAMA_HOST"), "must check OLLAMA_HOST");
    assert.ok(sh.includes("CLAWSUB_DEFAULT_LOCAL"), "must check CLAWSUB_DEFAULT_LOCAL");
  });

  it("bootstraps subscription CLI mode as default (no env)", () => {
    const sh = read("scripts/docker-entrypoint.sh");
    assert.ok(sh.includes("subscription"), "must include subscription CLI default path");
  });

  it("sets smollm2:135m as default CLAWSUB_OLLAMA_MODEL", () => {
    assert.ok(read("scripts/docker-entrypoint.sh").includes("smollm2:135m"));
  });

  it("execs clawsub with passthrough args", () => {
    const sh = read("scripts/docker-entrypoint.sh");
    assert.ok(sh.includes('exec clawsub "$@"'), "must exec clawsub with passthrough args");
  });

  it("strips leading 'clawsub' arg to allow docker run img clawsub --version", () => {
    const sh = read("scripts/docker-entrypoint.sh");
    assert.ok(
      sh.includes('"${1:-}" = "clawsub"') || sh.includes('"$1" = "clawsub"'),
      "must strip leading clawsub arg"
    );
    assert.ok(sh.includes("shift"), "must shift after stripping clawsub arg");
  });

  it("checks for first-run config file absence", () => {
    const sh = read("scripts/docker-entrypoint.sh");
    assert.ok(sh.includes("clawsub.json") || sh.includes("CONFIG"), "must check for config file");
  });
});

describe("scripts/docker-secrets-check.sh", () => {
  it("exists", () => assert.ok(existsSync(join(ROOT, "scripts/docker-secrets-check.sh"))));

  it("passes bash syntax check", { skip: process.platform === "win32" ? "bash not available on Windows" : false }, () => {
    assert.doesNotThrow(() =>
      execSync("bash -n scripts/docker-secrets-check.sh", { cwd: ROOT, stdio: "pipe" })
    );
  });

  it("checks for baked API keys in image env", () => {
    const sh = read("scripts/docker-secrets-check.sh");
    assert.ok(sh.includes("API_KEY"), "must check for API keys");
  });
});

describe("scripts/docker-entrypoint.sh behavioral", { skip: process.platform === "win32" ? "bash not available on Windows — Docker entrypoint is Linux-only" : false }, () => {
  const makeStub = (dir) => {
    const p = join(dir, "clawsub");
    writeFileSync(p, '#!/usr/bin/env bash\necho "stub:$*"\n');
    chmodSync(p, 0o755);
    return p;
  };

  const runEntrypoint = (env = {}, args = ["--version"]) => {
    const tmpHome = mkdtempSync(join(tmpdir(), "clawsub-th-"));
    const tmpCfg = mkdtempSync(join(tmpdir(), "clawsub-tc-"));
    const binDir = mkdtempSync(join(tmpdir(), "clawsub-bin-"));
    makeStub(binDir);
    const result = spawnSync(
      "bash",
      [join(ROOT, "scripts/docker-entrypoint.sh"), ...args],
      { env: { PATH: `${binDir}:/usr/bin:/bin`, HOME: tmpHome, CLAWSUB_HOME: tmpCfg, ...env }, encoding: "utf8" }
    );
    return { ...result, tmpHome, tmpCfg };
  };

  it("subscription mode: writes config and execs clawsub with passthrough args", () => {
    const r = runEntrypoint();
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.ok(existsSync(join(r.tmpCfg, "clawsub.json")), "config file must be written");
    const cfg = JSON.parse(readFileSync(join(r.tmpCfg, "clawsub.json"), "utf8"));
    assert.equal(cfg.mode, "subscription");
    assert.ok(r.stdout.includes("stub:--version"), "must exec clawsub with passthrough args");
  });

  it("local mode: writes config when OLLAMA_HOST set and no subscription auth", () => {
    const r = runEntrypoint({ OLLAMA_HOST: "http://test:11434" });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.ok(existsSync(join(r.tmpCfg, "clawsub.json")));
    const cfg = JSON.parse(readFileSync(join(r.tmpCfg, "clawsub.json"), "utf8"));
    assert.equal(cfg.mode, "local-ollama");
    assert.ok(r.stdout.includes("Local Ollama mode"), "must print local mode message");
  });

  it("api-keys mode: warns about metered billing and writes config", () => {
    const r = runEntrypoint({ ANTHROPIC_API_KEY: "sk-test-fake" });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.ok(existsSync(join(r.tmpCfg, "clawsub.json")));
    const cfg = JSON.parse(readFileSync(join(r.tmpCfg, "clawsub.json"), "utf8"));
    assert.equal(cfg.mode, "api-keys");
    assert.ok(r.stdout.includes("OPT-IN") || r.stdout.includes("Metered"), "must warn about metered billing");
  });

  it("subscription auth credentials file takes precedence over local mode", () => {
    const tmpHome2 = mkdtempSync(join(tmpdir(), "clawsub-th2-"));
    const tmpCfg2 = mkdtempSync(join(tmpdir(), "clawsub-tc2-"));
    const binDir2 = mkdtempSync(join(tmpdir(), "clawsub-bin2-"));
    writeFileSync(join(binDir2, "clawsub"), '#!/usr/bin/env bash\necho "stub:$*"\n');
    chmodSync(join(binDir2, "clawsub"), 0o755);
    mkdirSync(join(tmpHome2, ".claude"), { recursive: true });
    writeFileSync(join(tmpHome2, ".claude", ".credentials.json"), '{"token":"stub"}');
    const r = spawnSync("bash", [join(ROOT, "scripts/docker-entrypoint.sh"), "--version"], {
      env: { PATH: `${binDir2}:/usr/bin:/bin`, HOME: tmpHome2, CLAWSUB_HOME: tmpCfg2, OLLAMA_HOST: "http://test:11434" },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const cfg = JSON.parse(readFileSync(join(tmpCfg2, "clawsub.json"), "utf8"));
    assert.equal(cfg.mode, "subscription", "subscription credentials file must take precedence over local mode");
    const combined = r.stdout + r.stderr;
    assert.ok(!/authenticated/i.test(combined), "must not claim verified authentication");
    assert.ok(!/verified.login/i.test(combined), "must not claim verified login");
    assert.ok(!combined.includes('"token"'), "must not expose credential file contents");
  });

  it("empty mounted .claude dir does not imply auth — local mode wins", () => {
    const tmpHome2 = mkdtempSync(join(tmpdir(), "clawsub-th-empty-claude-"));
    const tmpCfg2 = mkdtempSync(join(tmpdir(), "clawsub-tc-empty-claude-"));
    const binDir2 = mkdtempSync(join(tmpdir(), "clawsub-bin-empty-claude-"));
    writeFileSync(join(binDir2, "clawsub"), '#!/usr/bin/env bash\necho "stub:$*"\n');
    chmodSync(join(binDir2, "clawsub"), 0o755);
    mkdirSync(join(tmpHome2, ".claude"), { recursive: true });
    const r = spawnSync("bash", [join(ROOT, "scripts/docker-entrypoint.sh"), "--version"], {
      env: { PATH: `${binDir2}:/usr/bin:/bin`, HOME: tmpHome2, CLAWSUB_HOME: tmpCfg2, OLLAMA_HOST: "http://test:11434" },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const cfg = JSON.parse(readFileSync(join(tmpCfg2, "clawsub.json"), "utf8"));
    assert.equal(cfg.mode, "local-ollama", "empty .claude dir must not trigger subscription auth");
  });

  it("empty mounted .config/codex dir does not imply auth — local mode wins", () => {
    const tmpHome2 = mkdtempSync(join(tmpdir(), "clawsub-th-empty-codex-"));
    const tmpCfg2 = mkdtempSync(join(tmpdir(), "clawsub-tc-empty-codex-"));
    const binDir2 = mkdtempSync(join(tmpdir(), "clawsub-bin-empty-codex-"));
    writeFileSync(join(binDir2, "clawsub"), '#!/usr/bin/env bash\necho "stub:$*"\n');
    chmodSync(join(binDir2, "clawsub"), 0o755);
    mkdirSync(join(tmpHome2, ".config", "codex"), { recursive: true });
    const r = spawnSync("bash", [join(ROOT, "scripts/docker-entrypoint.sh"), "--version"], {
      env: { PATH: `${binDir2}:/usr/bin:/bin`, HOME: tmpHome2, CLAWSUB_HOME: tmpCfg2, OLLAMA_HOST: "http://test:11434" },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const cfg = JSON.parse(readFileSync(join(tmpCfg2, "clawsub.json"), "utf8"));
    assert.equal(cfg.mode, "local-ollama", "empty .config/codex dir must not trigger subscription auth");
  });

  it("codex auth.json present takes precedence over local mode", () => {
    const tmpHome2 = mkdtempSync(join(tmpdir(), "clawsub-th-codex-auth-"));
    const tmpCfg2 = mkdtempSync(join(tmpdir(), "clawsub-tc-codex-auth-"));
    const binDir2 = mkdtempSync(join(tmpdir(), "clawsub-bin-codex-auth-"));
    writeFileSync(join(binDir2, "clawsub"), '#!/usr/bin/env bash\necho "stub:$*"\n');
    chmodSync(join(binDir2, "clawsub"), 0o755);
    mkdirSync(join(tmpHome2, ".config", "codex"), { recursive: true });
    writeFileSync(join(tmpHome2, ".config", "codex", "auth.json"), '{"token":"stub"}');
    const r = spawnSync("bash", [join(ROOT, "scripts/docker-entrypoint.sh"), "--version"], {
      env: { PATH: `${binDir2}:/usr/bin:/bin`, HOME: tmpHome2, CLAWSUB_HOME: tmpCfg2, OLLAMA_HOST: "http://test:11434" },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const cfg = JSON.parse(readFileSync(join(tmpCfg2, "clawsub.json"), "utf8"));
    assert.equal(cfg.mode, "subscription", "codex auth.json must trigger subscription mode");
  });

  it("CLAWSUB_DEFAULT_LOCAL=1 with empty mounted auth dirs uses local-ollama", () => {
    const tmpHome2 = mkdtempSync(join(tmpdir(), "clawsub-th-local-empty-"));
    const tmpCfg2 = mkdtempSync(join(tmpdir(), "clawsub-tc-local-empty-"));
    const binDir2 = mkdtempSync(join(tmpdir(), "clawsub-bin-local-empty-"));
    writeFileSync(join(binDir2, "clawsub"), '#!/usr/bin/env bash\necho "stub:$*"\n');
    chmodSync(join(binDir2, "clawsub"), 0o755);
    mkdirSync(join(tmpHome2, ".claude"), { recursive: true });
    mkdirSync(join(tmpHome2, ".config", "codex"), { recursive: true });
    const r = spawnSync("bash", [join(ROOT, "scripts/docker-entrypoint.sh"), "--version"], {
      env: { PATH: `${binDir2}:/usr/bin:/bin`, HOME: tmpHome2, CLAWSUB_HOME: tmpCfg2, CLAWSUB_DEFAULT_LOCAL: "1" },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const cfg = JSON.parse(readFileSync(join(tmpCfg2, "clawsub.json"), "utf8"));
    assert.equal(cfg.mode, "local-ollama", "empty mounted dirs with CLAWSUB_DEFAULT_LOCAL=1 must use local-ollama");
  });

  it("strips leading clawsub arg from passthrough", () => {
    const r = runEntrypoint({}, ["clawsub", "--version"]);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.ok(r.stdout.includes("stub:--version"), "clawsub arg must be stripped");
    assert.ok(!r.stdout.includes("stub:clawsub"), "must not pass clawsub as first arg to stub");
  });

  it("subsequent run skips onboarding and execs directly", () => {
    const r1 = runEntrypoint();
    assert.equal(r1.status, 0);
    const binDir2 = mkdtempSync(join(tmpdir(), "clawsub-bin-r2-"));
    writeFileSync(join(binDir2, "clawsub"), '#!/usr/bin/env bash\necho "stub:$*"\n');
    chmodSync(join(binDir2, "clawsub"), 0o755);
    const r2 = spawnSync("bash", [join(ROOT, "scripts/docker-entrypoint.sh"), "--version"], {
      env: { PATH: `${binDir2}:/usr/bin:/bin`, HOME: r1.tmpHome, CLAWSUB_HOME: r1.tmpCfg },
      encoding: "utf8",
    });
    assert.equal(r2.status, 0, `stderr: ${r2.stderr}`);
    assert.ok(!r2.stdout.includes("first run"), "second run must skip onboarding");
    assert.ok(r2.stdout.includes("stub:--version"), "must exec clawsub on second run");
  });

  it("restart with changed credential availability preserves existing config and credential contents", () => {
    const tmpHome3 = mkdtempSync(join(tmpdir(), "clawsub-th-restart-"));
    const tmpCfg3 = mkdtempSync(join(tmpdir(), "clawsub-tc-restart-"));
    const binDir3 = mkdtempSync(join(tmpdir(), "clawsub-bin-restart-"));
    writeFileSync(join(binDir3, "clawsub"), '#!/usr/bin/env bash\necho "stub:$*"\n');
    chmodSync(join(binDir3, "clawsub"), 0o755);

    // Run 1: no credentials — config written as subscription (default)
    const r1 = spawnSync("bash", [join(ROOT, "scripts/docker-entrypoint.sh"), "--version"], {
      env: { PATH: `${binDir3}:/usr/bin:/bin`, HOME: tmpHome3, CLAWSUB_HOME: tmpCfg3 },
      encoding: "utf8",
    });
    assert.equal(r1.status, 0, `run1 stderr: ${r1.stderr}`);
    const cfg1 = readFileSync(join(tmpCfg3, "clawsub.json"), "utf8");
    const parsed1 = JSON.parse(cfg1);

    // Add credential file between runs
    mkdirSync(join(tmpHome3, ".claude"), { recursive: true });
    const credContent = '{"token":"persistent-stub"}';
    writeFileSync(join(tmpHome3, ".claude", ".credentials.json"), credContent);

    // Run 2: credentials present — config already exists so onboarding is skipped
    const r2 = spawnSync("bash", [join(ROOT, "scripts/docker-entrypoint.sh"), "--version"], {
      env: { PATH: `${binDir3}:/usr/bin:/bin`, HOME: tmpHome3, CLAWSUB_HOME: tmpCfg3 },
      encoding: "utf8",
    });
    assert.equal(r2.status, 0, `run2 stderr: ${r2.stderr}`);

    // Config must be identical — second run must not overwrite it
    const cfg2 = readFileSync(join(tmpCfg3, "clawsub.json"), "utf8");
    assert.equal(cfg2, cfg1, "config must not be rewritten on restart");
    assert.equal(JSON.parse(cfg2).mode, parsed1.mode, "config mode must be unchanged on restart");

    // Credential file must be intact and unmodified
    const credAfter = readFileSync(join(tmpHome3, ".claude", ".credentials.json"), "utf8");
    assert.equal(credAfter, credContent, "credential file must not be modified by entrypoint");

    // Credential contents must not appear in stdout or stderr
    const combined2 = r2.stdout + r2.stderr;
    assert.ok(!combined2.includes("persistent-stub"), "credential token must not be echoed to output");
  });
});

describe("Dockerfile npm/apt cache cleanup", () => {
  it("cleans npm cache in the same RUN layer as npm install", () => {
    const df = read("Dockerfile");
    const lines = df.split("\n");
    const runBlocks = [];
    let block = null;
    for (const line of lines) {
      if (/^RUN /.test(line)) {
        block = line;
      } else if (block !== null) {
        block += "\n" + line;
      }
      if (block !== null && !line.trimEnd().endsWith("\\")) {
        runBlocks.push(block);
        block = null;
      }
    }
    const installBlock = runBlocks.find((b) => b.includes("npm install"));
    assert.ok(installBlock, "RUN block with npm install must exist");
    assert.ok(installBlock.includes("npm cache clean --force"), "npm cache clean --force must be in the same RUN block as npm install");
    assert.ok(/(?:^|\s)\/root\/\.npm(?:\s|;|&|$)/.test(installBlock), "rm -rf /root/.npm (exact path, not a prefix like /root/.npm-old) must be in the same RUN block as npm install");
  });

  it("npm install layer removes /tmp/* in the same RUN block", () => {
    const df = read("Dockerfile");
    const lines = df.split("\n");
    let block = null;
    let installBlock = null;
    for (const line of lines) {
      if (/^RUN /.test(line)) {
        block = line;
      } else if (block !== null) {
        block += "\n" + line;
      }
      if (block !== null && !line.trimEnd().endsWith("\\")) {
        if (block.includes("npm install")) installBlock = block;
        block = null;
      }
    }
    assert.ok(installBlock, "RUN block with npm install must exist");
    assert.ok(/(?:^|\s)\/tmp\/\*(?:\s|;|&|$)/.test(installBlock), "rm -rf /tmp/* (exact glob, not a prefix like /tmp/foo) must be in the same RUN block as npm install");
  });

  it("every apt-get install layer removes /var/lib/apt/lists in the same RUN block", () => {
    const df = read("Dockerfile");
    const lines = df.split("\n");
    const runBlocks = [];
    let block = null;
    for (const line of lines) {
      if (/^RUN /.test(line)) {
        block = line;
      } else if (block !== null) {
        block += "\n" + line;
      }
      if (block !== null && !line.trimEnd().endsWith("\\")) {
        runBlocks.push(block);
        block = null;
      }
    }
    const aptBlocks = runBlocks.filter((b) => b.includes("apt-get install"));
    for (const b of aptBlocks) {
      assert.ok(b.includes("/var/lib/apt/lists"), "every apt-get install RUN block must also rm /var/lib/apt/lists/");
    }
  });
});

describe("cd.yml publish-docker version stamping", () => {
  it("stamps package.json with release version before building the Docker image", () => {
    const cd = read(".github/workflows/cd.yml");
    const jobIdx = cd.indexOf("publish-docker:");
    assert.ok(jobIdx >= 0, "publish-docker job must exist");
    const jobSection = cd.slice(jobIdx);
    const steps = jobSection.split(/\n\s*- name:/);
    const stampStep = steps.find((s) => s.includes("npm version") && s.includes("--no-git-tag-version"));
    assert.ok(
      stampStep,
      "publish-docker job must have a step that stamps package.json using npm version --no-git-tag-version"
    );
    assert.ok(
      /npm\s+version\s+"?\$\{\{\s*needs\.release\.outputs\.version\s*\}\}"?[^\n]*--no-git-tag-version/.test(stampStep),
      "npm version must receive ${{ needs.release.outputs.version }} directly as its version argument (not a comment or elsewhere)"
    );
  });

  it("version stamp step appears before build-push-action in publish-docker", () => {
    const cd = read(".github/workflows/cd.yml");
    const jobIdx = cd.indexOf("publish-docker:");
    const jobSection = cd.slice(jobIdx);
    const stampMatch = /npm\s+version\s+"?\$\{\{\s*needs\.release\.outputs\.version\s*\}\}"?[^\n]*--no-git-tag-version/.exec(jobSection);
    const buildPushIdx = jobSection.indexOf("build-push-action");
    assert.ok(stampMatch, "npm version must receive ${{ needs.release.outputs.version }} as version argument in publish-docker");
    assert.ok(buildPushIdx >= 0, "build-push-action must exist in publish-docker");
    assert.ok(stampMatch.index < buildPushIdx, "version stamp step must appear before build-push-action");
  });

  it("docker-image-qa verifies clawsub --version matches package.json version", () => {
    const cd = read(".github/workflows/cd.yml");
    const qaIdx = cd.indexOf("docker-image-qa:");
    assert.ok(qaIdx >= 0, "docker-image-qa job must exist");
    const qaSection = cd.slice(qaIdx);
    const versionCheckEnd = qaSection.indexOf("Smoke test - no baked secrets");
    const versionCheckSection = qaSection.slice(0, versionCheckEnd > 0 ? versionCheckEnd : undefined);
    assert.ok(
      versionCheckSection.includes("clawsub --version"),
      "docker-image-qa must run clawsub --version to retrieve the actual version"
    );
    assert.ok(
      versionCheckSection.includes("exit 1"),
      "docker-image-qa version check must exit 1 on mismatch"
    );
    assert.ok(
      !versionCheckSection.includes("grep -qF"),
      "docker-image-qa must use exact version comparison, not grep -qF substring matching"
    );
    assert.ok(
      /OUTPUT\s*=\s*\$\(docker[^\)]*clawsub --version/.test(versionCheckSection),
      "docker-image-qa must capture clawsub --version docker output into OUTPUT variable"
    );
    assert.ok(
      /EXPECTED=\$\(node\s+-p\s+[^\n]*package\.json[^\n]*\.version/.test(versionCheckSection) &&
      (
        /\[[^\]]*\$OUTPUT[^\]]*(?<!=)=(?!=)[^\]]*\$EXPECTED[^\]]*\]\s*\|\|[^\n]*exit\s+1/.test(versionCheckSection) ||
        /if\s+\[[^\]]*\$OUTPUT[^\]]*!=\s*"?\$EXPECTED[^\]]*\][^;]*;\s*then[\s\S]*?exit\s+1[\s\S]*?fi/.test(versionCheckSection)
      ),
      "docker-image-qa must assign EXPECTED from package.json AND compare OUTPUT=EXPECTED with || exit 1, or OUTPUT!=EXPECTED with then...exit 1...fi (rejecting inverted operators)"
    );
  });
});

