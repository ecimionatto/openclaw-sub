import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeOpenClawJson, patchSessionCatalogNative, formatPatchNativeTimeoutOutput } from "../src/openclaw-config.mjs";

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "../..");

function makeTmpHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-init-merge-"));
  fs.mkdirSync(path.join(dir, ".openclaw"), { recursive: true });
  return dir;
}

test("writeOpenClawJson: absent file returns warning, does not create file", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  const result = writeOpenClawJson(homeDir);
  assert.equal(result.changed, false, "changed is false when file absent");
  assert.ok(result.warning, "warning is set when file absent");
  assert.equal(fs.existsSync(jsonPath), false, "file must not be created when absent");
});

test("writeOpenClawJson: preserves user keys while fixing sessionCatalog", () => {
  const homeDir = makeTmpHome();
  const existing = {
    userSetting: "keep-me",
    plugins: {
      entries: {
        anthropic: { config: { sessionCatalog: { enabled: true }, otherKey: "preserve" } },
        codex: { config: { sessionCatalog: { enabled: true } } },
        customProvider: { config: { someKey: "user-value" } },
      },
      load: { paths: ["/some/user/plugin"] },
    },
  };
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  fs.writeFileSync(jsonPath, JSON.stringify(existing, null, 2) + "\n", "utf8");

  const result = writeOpenClawJson(homeDir);
  assert.equal(result.changed, true);
  assert.ok(result.backupPath, "backup should be written when file changed");
  assert.ok(fs.existsSync(result.backupPath), "backup file must exist on disk");

  const written = JSON.parse(fs.readFileSync(result.jsonPath, "utf8"));
  assert.equal(written.userSetting, "keep-me", "top-level user key preserved");
  assert.equal(written.plugins.entries.anthropic.config.sessionCatalog.enabled, false);
  assert.equal(written.plugins.entries.anthropic.config.otherKey, "preserve", "other provider config preserved");
  assert.equal(written.plugins.entries.codex.config.sessionCatalog.enabled, false);
  assert.equal(written.plugins.entries.customProvider.config.someKey, "user-value", "user provider preserved");
  assert.deepEqual(written.plugins.load.paths, ["/some/user/plugin"], "load paths preserved");
});

test("writeOpenClawJson: second run is a no-op (file unchanged, no backup)", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  fs.writeFileSync(jsonPath, JSON.stringify({ userKey: "keep" }, null, 2) + "\n", "utf8");

  const result1 = writeOpenClawJson(homeDir);
  assert.equal(result1.changed, true, "first run merges keys");

  const statBefore = fs.statSync(result1.jsonPath);
  const result2 = writeOpenClawJson(homeDir);
  assert.equal(result2.changed, false, "second run is no-op");
  assert.equal(result2.backupPath, null, "no backup on no-op");
  const statAfter = fs.statSync(result1.jsonPath);
  assert.equal(statBefore.mtimeMs, statAfter.mtimeMs, "file not touched on second run");
});

test("writeOpenClawJson: does not overwrite malformed openclaw.json", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  fs.writeFileSync(jsonPath, "{ invalid json !!!", "utf8");

  assert.throws(
    () => writeOpenClawJson(homeDir),
    /parse|JSON/i,
    "should throw on malformed JSON"
  );
  assert.equal(fs.readFileSync(jsonPath, "utf8"), "{ invalid json !!!", "malformed file not overwritten");
});

test("writeOpenClawJson: backup filename contains timestamp and is in .openclaw dir", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  fs.writeFileSync(jsonPath, JSON.stringify({ old: "data" }, null, 2) + "\n", "utf8");

  const result = writeOpenClawJson(homeDir);
  assert.ok(result.backupPath.startsWith(path.join(homeDir, ".openclaw")), "backup in .openclaw dir");
  assert.match(result.backupPath, /openclaw\.json\.clawsub-backup-/, "backup has clawsub-backup suffix");
});

test("writeOpenClawJson: backup preserves source file mode (0600)", () => {
  if (process.platform === "win32") { return; }
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  fs.writeFileSync(jsonPath, JSON.stringify({ tok: "secret" }, null, 2) + "\n", { mode: 0o600 });

  const result = writeOpenClawJson(homeDir);
  assert.ok(result.backupPath, "backup should exist");
  const backupMode = fs.statSync(result.backupPath).mode & 0o777;
  assert.equal(backupMode, 0o600, "backup must preserve 0600 permissions");
});

test("writeOpenClawJson: non-standard formatting returns warning, file untouched", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  const original = JSON.stringify({ custom: "fmt" }, null, 4) + "\n";
  fs.writeFileSync(jsonPath, original, "utf8");

  const result = writeOpenClawJson(homeDir);
  assert.equal(result.changed, false, "changed is false for non-standard formatting");
  assert.ok(result.warning, "warning is set for non-standard formatting");
  assert.match(result.warning, /non-standard formatting/, "warning mentions non-standard formatting");
  assert.equal(fs.readFileSync(jsonPath, "utf8"), original, "file not modified");
});

test("writeOpenClawJson: large integer (non-round-trippable) returns warning, file untouched", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  const original = '{\n  "id": 99999999999999999\n}\n';
  fs.writeFileSync(jsonPath, original, "utf8");

  const result = writeOpenClawJson(homeDir);
  assert.equal(result.changed, false, "changed is false for large integer");
  assert.ok(result.warning, "warning is set for large integer");
  assert.equal(fs.readFileSync(jsonPath, "utf8"), original, "file not modified");
});

test("writeOpenClawJson: throws when owned-path parent is a non-plain-object", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  const badData = { plugins: ["not", "an", "object"] };
  fs.writeFileSync(jsonPath, JSON.stringify(badData, null, 2) + "\n", "utf8");

  assert.throws(
    () => writeOpenClawJson(homeDir),
    /plain object/,
    "should throw when plugins is an array"
  );
  assert.deepEqual(
    JSON.parse(fs.readFileSync(jsonPath, "utf8")),
    badData,
    "file not modified on throw"
  );
});

test("writeOpenClawJson: throws when root is not a plain object (array root)", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  fs.writeFileSync(jsonPath, '[\n  "not",\n  "an",\n  "object"\n]\n', "utf8");

  assert.throws(
    () => writeOpenClawJson(homeDir),
    /root must be an object/,
    "should throw when root is an array"
  );
  assert.equal(fs.readFileSync(jsonPath, "utf8"), '[\n  "not",\n  "an",\n  "object"\n]\n', "file not modified on throw");
});

test("writeOpenClawJson: no-op when file has correct values but non-standard formatting", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  const alreadyCorrect = {
    plugins: {
      entries: {
        anthropic: { config: { sessionCatalog: { enabled: false } } },
        codex: { config: { sessionCatalog: { enabled: false } } },
      },
    },
  };
  fs.writeFileSync(jsonPath, JSON.stringify(alreadyCorrect, null, 4) + "\n", "utf8");

  const result = writeOpenClawJson(homeDir);
  assert.equal(result.changed, false, "must be a no-op when values are already correct");
  assert.equal(result.backupPath, null, "no backup on no-op");
  assert.equal(
    fs.readFileSync(jsonPath, "utf8"),
    JSON.stringify(alreadyCorrect, null, 4) + "\n",
    "file content must be byte-identical (not reformatted)"
  );
});

test("cmdInit: running init twice with pre-seeded openclaw.json preserves user keys and creates one backup", () => {
  if (process.platform === "win32") { return; }
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  const existing = {
    userSetting: "keep-me",
    plugins: {
      entries: {
        anthropic: { config: { sessionCatalog: { enabled: true }, otherKey: "preserve" } },
      },
    },
  };
  fs.writeFileSync(jsonPath, JSON.stringify(existing, null, 2) + "\n", "utf8");

  const env = { ...process.env, HOME: homeDir, CLAWSUB_HOME: path.join(homeDir, ".clawsub") };
  const clawsubBin = path.join(REPO_ROOT, "bin", "clawsub.mjs");

  execFileSync(process.execPath, [clawsubBin, "init", "--chain", "claude"], { env, stdio: "pipe" });

  const written1 = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  assert.equal(written1.userSetting, "keep-me", "user top-level key preserved after first init");
  assert.equal(written1.plugins.entries.anthropic.config.sessionCatalog.enabled, false, "clawsub key set");
  assert.equal(written1.plugins.entries.anthropic.config.otherKey, "preserve", "user provider config key preserved");

  const ocDir = path.join(homeDir, ".openclaw");
  const backupsAfterFirst = fs.readdirSync(ocDir).filter((f) => f.includes(".clawsub-backup-"));
  assert.equal(backupsAfterFirst.length, 1, "exactly one backup after first init");

  const contentsAfterFirst = fs.readFileSync(jsonPath, "utf8");

  execFileSync(process.execPath, [clawsubBin, "init", "--chain", "claude"], { env, stdio: "pipe" });

  const backupsAfterSecond = fs.readdirSync(ocDir).filter((f) => f.includes(".clawsub-backup-"));
  assert.equal(backupsAfterSecond.length, 1, "no new backup on second init (no-op)");

  const contentsAfterSecond = fs.readFileSync(jsonPath, "utf8");
  assert.equal(contentsAfterSecond, contentsAfterFirst, "second init leaves openclaw.json byte-identical");
});

test("writeOpenClawJson: non-standard formatting returns warning, does not fail", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  const fourSpaceIndent = JSON.stringify(
    { userKey: "keep" },
    null,
    4
  ) + "\n";
  fs.writeFileSync(jsonPath, fourSpaceIndent, "utf8");

  const result = writeOpenClawJson(homeDir);
  assert.equal(result.changed, false, "changed is false for non-standard formatting");
  assert.ok(result.warning, "warning is set for non-standard formatting");
  assert.equal(fs.readFileSync(jsonPath, "utf8"), fourSpaceIndent, "file is left untouched");
});

test("writeOpenClawJson: absent file returns warning, does not create file", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");

  const result = writeOpenClawJson(homeDir);
  assert.equal(result.changed, false, "changed is false when file absent");
  assert.ok(result.warning, "warning is set when file absent");
  assert.equal(fs.existsSync(jsonPath), false, "openclaw.json not created");
});

test("writeOpenClawJson: null root throws, file unchanged", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  fs.writeFileSync(jsonPath, "null\n", "utf8");

  assert.throws(() => writeOpenClawJson(homeDir), /root must be an object/, "throws for null root");
  assert.equal(fs.readFileSync(jsonPath, "utf8"), "null\n", "file unchanged");
});

test("writeOpenClawJson: primitive root throws, file unchanged", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  fs.writeFileSync(jsonPath, '"a string"\n', "utf8");

  assert.throws(() => writeOpenClawJson(homeDir), /root must be an object/, "throws for primitive root");
  assert.equal(fs.readFileSync(jsonPath, "utf8"), '"a string"\n', "file unchanged");
});

test("writeOpenClawJson: rewritten openclaw.json preserves 0600 mode", () => {
  if (process.platform === "win32") { return; }
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  fs.writeFileSync(jsonPath, JSON.stringify({ tok: "secret" }, null, 2) + "\n", { mode: 0o600 });

  const result = writeOpenClawJson(homeDir);
  assert.equal(result.changed, true, "file changed");
  const writtenMode = fs.statSync(result.jsonPath).mode & 0o777;
  assert.equal(writtenMode, 0o600, "rewritten openclaw.json must stay 0600");
});

test("writeOpenClawJson: symlinked openclaw.json stays a symlink, target gets merged content", () => {
  const homeDir = makeTmpHome();
  const ocDir = path.join(homeDir, ".openclaw");
  const realTarget = path.join(homeDir, "dotfiles-openclaw.json");
  const symlink = path.join(ocDir, "openclaw.json");

  const existing = {
    userSetting: "keep",
    plugins: { entries: { anthropic: { config: { sessionCatalog: { enabled: true } } } } },
  };
  fs.writeFileSync(realTarget, JSON.stringify(existing, null, 2) + "\n", "utf8");
  fs.symlinkSync(realTarget, symlink);

  const result = writeOpenClawJson(homeDir);
  assert.equal(result.changed, true, "file changed");

  const symlinkStat = fs.lstatSync(symlink);
  assert.ok(symlinkStat.isSymbolicLink(), "openclaw.json must still be a symlink");
  assert.equal(fs.readlinkSync(symlink), realTarget, "symlink still points to original target");

  const written = JSON.parse(fs.readFileSync(realTarget, "utf8"));
  assert.equal(written.userSetting, "keep", "user key preserved in target");
  assert.equal(written.plugins.entries.anthropic.config.sessionCatalog.enabled, false, "clawsub key set in target");
});


test("patchSessionCatalogNative: uses gateway RPC and returns noop when all correct", () => {
  const calls = [];
  const mockSpawn = (bin, args) => {
    calls.push(args);
    return {
      status: 0,
      stdout: JSON.stringify({
        hash: "abc123",
        resolved: {
          plugins: {
            entries: {
              anthropic: { config: { sessionCatalog: { enabled: false } } },
              codex: { config: { sessionCatalog: { enabled: false } } },
              unrelated: { config: { otherKey: true } },
            },
          },
        },
      }),
      stderr: "",
      error: null,
    };
  };
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.deepEqual(calls[0], ["gateway", "call", "config.get", "--json"], "uses gateway RPC");
  assert.equal(calls.length, 1, "no patch call when noop");
  assert.equal(result.result, "noop");
});

test("patchSessionCatalogNative: returns noop when provider entries absent from config", () => {
  const mockSpawn = () => ({
    status: 0,
    stdout: JSON.stringify({ hash: "abc123", resolved: { plugins: { entries: {} } } }),
    stderr: "",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "noop", "no present entries to patch means noop");
});

test("patchSessionCatalogNative: returns noop for provider entry without sessionCatalog.enabled key", () => {
  const mockSpawn = () => ({
    status: 0,
    stdout: JSON.stringify({
      hash: "abc123",
      resolved: {
        plugins: {
          entries: {
            anthropic: { config: { otherSetting: true } },
            codex: { config: { sessionCatalog: {} } },
          },
        },
      },
    }),
    stderr: "",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "noop", "entries without enabled key are skipped");
});

test("patchSessionCatalogNative: single patch call covers both providers, preserves unrelated entries", () => {
  const calls = [];
  const mockSpawn = (bin, args) => {
    calls.push(args);
    if (calls.length === 1) {
      return {
        status: 0,
        stdout: JSON.stringify({
          hash: "hash1",
          resolved: {
            plugins: {
              entries: {
                anthropic: { config: { sessionCatalog: { enabled: true } } },
                codex: { config: { sessionCatalog: { enabled: true } } },
                unrelated: { config: { someKey: "keepme" } },
              },
            },
          },
        }),
        stderr: "",
        error: null,
      };
    }
    return { status: 0, stdout: JSON.stringify({ success: true }), stderr: "", error: null };
  };
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "ok");
  assert.equal(calls.length, 2, "get + single patch, not one per provider");
  assert.deepEqual(calls[1].slice(0, 5), ["gateway", "call", "config.patch", "--json", "--params"], "patch uses --params flag");
  const payload = JSON.parse(calls[1][calls[1].length - 1]);
  assert.equal(typeof payload.raw, "string", "raw is a JSON string");
  const rawObj = JSON.parse(payload.raw);
  assert.ok("anthropic" in rawObj.plugins.entries, "anthropic in patch");
  assert.ok("codex" in rawObj.plugins.entries, "codex in patch");
  assert.ok(!("unrelated" in rawObj.plugins.entries), "unrelated entry not in patch");
  assert.equal(payload.baseHash, "hash1", "baseHash matches fetched hash");
  assert.ok(Array.isArray(result.patches), "patches is an array");
  assert.equal(result.patches.length, 2, "two providers listed");
  assert.ok(result.patches.some((p) => p.includes("anthropic")));
  assert.ok(result.patches.some((p) => p.includes("codex")));
});

test("patchSessionCatalogNative: skips absent provider, patches only present one needing change", () => {
  const calls = [];
  const mockSpawn = (bin, args) => {
    calls.push(args);
    if (calls.length === 1) {
      return {
        status: 0,
        stdout: JSON.stringify({
          hash: "h2",
          resolved: {
            plugins: {
              entries: {
                anthropic: { config: { sessionCatalog: { enabled: true } } },
              },
            },
          },
        }),
        stderr: "",
        error: null,
      };
    }
    return { status: 0, stdout: JSON.stringify({ success: true }), stderr: "", error: null };
  };
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "ok");
  assert.equal(result.patches.length, 1, "only anthropic patched");
  assert.ok(result.patches[0].includes("anthropic"));
  const payload = JSON.parse(calls[1][calls[1].length - 1]);
  assert.equal(typeof payload.raw, "string", "raw is a JSON string");
  const rawObj = JSON.parse(payload.raw);
  assert.ok("anthropic" in rawObj.plugins.entries, "anthropic in patch");
  assert.ok(!("codex" in rawObj.plugins.entries), "codex absent from config not patched");
});

test("patchSessionCatalogNative: stateful gateway — applies patch, stale hash returns conflict", () => {
  function deepMerge(target, source) {
    const result = { ...target };
    for (const [key, val] of Object.entries(source)) {
      if (val && typeof val === "object" && !Array.isArray(val) && result[key] && typeof result[key] === "object") {
        result[key] = deepMerge(result[key], val);
      } else {
        result[key] = val;
      }
    }
    return result;
  }

  const state = {
    hash: "v1",
    resolved: {
      plugins: {
        entries: {
          anthropic: { config: { sessionCatalog: { enabled: true }, apiKey: "sk-test" } },
          codex: { config: { sessionCatalog: {} } },
          gemini: { config: { model: "gemini-pro" } },
          unrelated: { config: { keepMe: "yes" } },
        },
      },
    },
  };
  const calls = [];
  const mockSpawn = (bin, args) => {
    calls.push(args);
    if (args[2] === "config.get") {
      return { status: 0, stdout: JSON.stringify({ hash: state.hash, resolved: state.resolved }), stderr: "", error: null };
    }
    assert.ok(args.includes("--params"), "patch must pass --params");
    const paramIdx = args.indexOf("--params");
    const params = JSON.parse(args[paramIdx + 1]);
    assert.equal(typeof params.raw, "string", "raw must be a JSON string");
    assert.equal(typeof params.baseHash, "string", "baseHash must be a string");
    if (params.baseHash !== state.hash) {
      return { status: 1, stdout: "", stderr: "stale revision: expected v2 got v1", error: null };
    }
    const rawObj = JSON.parse(params.raw);
    state.hash = "v2";
    for (const [id, val] of Object.entries(rawObj.plugins.entries)) {
      state.resolved.plugins.entries[id] = deepMerge(state.resolved.plugins.entries[id], val);
    }
    return { status: 0, stdout: JSON.stringify({ success: true }), stderr: "", error: null };
  };

  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "ok");
  assert.equal(state.hash, "v2", "state updated after patch");
  assert.equal(state.resolved.plugins.entries.anthropic.config.sessionCatalog.enabled, false, "anthropic patched");
  assert.equal(state.resolved.plugins.entries.anthropic.config.apiKey, "sk-test", "anthropic sibling apiKey preserved");
  assert.equal(state.resolved.plugins.entries.unrelated.config.keepMe, "yes", "unrelated provider untouched");
  assert.ok(!("enabled" in (state.resolved.plugins.entries.codex.config.sessionCatalog ?? {})), "codex sessionCatalog.enabled absent");

  const staleState = {
    hash: "v1",
    resolved: {
      plugins: {
        entries: {
          anthropic: { config: { sessionCatalog: { enabled: true } } },
          codex: { config: { sessionCatalog: { enabled: true } } },
        },
      },
    },
  };
  const staleSpawn = (bin, args) => {
    if (args[2] === "config.get") {
      assert.deepStrictEqual(args, ["gateway", "call", "config.get", "--json"], "config.get full args");
      const returnedHash = staleState.hash;
      staleState.hash = "v2";
      return { status: 0, stdout: JSON.stringify({ hash: returnedHash, resolved: staleState.resolved }), stderr: "", error: null };
    }
    assert.deepStrictEqual(args, ["gateway", "call", "config.patch", "--json", "--params", args[5]], "config.patch full args");
    const params = JSON.parse(args[5]);
    assert.equal(typeof params.raw, "string", "raw must be a JSON string");
    assert.equal(typeof params.baseHash, "string", "baseHash must be a string");
    assert.equal(params.baseHash, "v1", "stale attempt uses fetched hash");
    if (params.baseHash !== staleState.hash) {
      return { status: 1, stdout: "", stderr: "config changed since last load; re-run config.get and retry", error: null };
    }
    const rawObj = JSON.parse(params.raw);
    staleState.hash = "v3";
    for (const [id, val] of Object.entries(rawObj.plugins.entries)) {
      staleState.resolved.plugins.entries[id] = deepMerge(staleState.resolved.plugins.entries[id], val);
    }
    return { status: 0, stdout: JSON.stringify({ success: true }), stderr: "", error: null };
  };
  const staleResult = patchSessionCatalogNative({ _spawnSync: staleSpawn });
  assert.equal(staleResult.result, "conflict", "stale hash returns conflict");
  assert.equal(staleState.resolved.plugins.entries.anthropic.config.sessionCatalog.enabled, true, "no mutation on conflict");
  assert.equal(staleState.resolved.plugins.entries.codex.config.sessionCatalog.enabled, true, "no mutation on conflict");
});

test("patchSessionCatalogNative: returns conflict on INVALID_REQUEST stale revision", () => {
  let call = 0;
  const mockSpawn = () => {
    call++;
    if (call === 1) {
      return {
        status: 0,
        stdout: JSON.stringify({
          hash: "abc123",
          resolved: {
            plugins: {
              entries: {
                anthropic: { config: { sessionCatalog: { enabled: true } } },
                codex: { config: { sessionCatalog: { enabled: true } } },
              },
            },
          },
        }),
        stderr: "",
        error: null,
      };
    }
    return {
      status: 1,
      stdout: JSON.stringify({ error: { code: "INVALID_REQUEST", message: "stale revision: expected v1 got v0" } }),
      stderr: "",
      error: null,
    };
  };
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "conflict");
});

test("patchSessionCatalogNative: returns unsupported when gateway not available", () => {
  const mockSpawn = () => ({ status: 1, stdout: "", stderr: "unknown command: gateway", error: null });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "unsupported");
});

test("patchSessionCatalogNative: returns timeout when subprocess times out", () => {
  const mockSpawn = () => ({ status: null, stdout: "", stderr: "", error: { code: "ETIMEDOUT" } });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "timeout");
});

test("patchSessionCatalogNative: returns unsupported when config.get returns JSON null", () => {
  const mockSpawn = () => ({
    status: 0,
    stdout: "null",
    stderr: "",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "unsupported", "JSON null response treated as unsupported");
});

test("patchSessionCatalogNative: returns unsupported when config.get response has no hash field", () => {
  const mockSpawn = () => ({
    status: 0,
    stdout: JSON.stringify({ resolved: { plugins: { entries: {} } } }),
    stderr: "",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "unsupported", "no hash field means unsupported interface");
});

function makePatchTimeoutSpawn(readbackResult) {
  let call = 0;
  return (bin, args) => {
    call++;
    if (call === 1) {
      return {
        status: 0,
        stdout: JSON.stringify({
          hash: "h1",
          resolved: {
            plugins: {
              entries: {
                anthropic: { config: { sessionCatalog: { enabled: true } } },
                codex: { config: { sessionCatalog: { enabled: true } } },
              },
            },
          },
        }),
        stderr: "",
        error: null,
      };
    }
    if (call === 2) {
      return { status: null, stdout: "", stderr: "", error: { code: "ETIMEDOUT" } };
    }
    return readbackResult;
  };
}

test("patchSessionCatalogNative: timeout on PATCH, readback shows committed — verifyResult committed", () => {
  const mockSpawn = makePatchTimeoutSpawn({
    status: 0,
    stdout: JSON.stringify({
      hash: "h2",
      resolved: {
        plugins: {
          entries: {
            anthropic: { config: { sessionCatalog: { enabled: false } } },
            codex: { config: { sessionCatalog: { enabled: false } } },
          },
        },
      },
    }),
    stderr: "",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "timeout");
  assert.equal(result.verifyResult, "committed");
  assert.ok(Array.isArray(result.verifiedKeys), "verifiedKeys is an array");
  assert.equal(result.verifiedKeys.length, 2);
  assert.ok(result.verifiedKeys.some((k) => k.includes("anthropic")));
  assert.ok(result.verifiedKeys.some((k) => k.includes("codex")));
  assert.ok(!result.unchangedKeys || result.unchangedKeys.length === 0, "no unchangedKeys on full commit");
});

test("patchSessionCatalogNative: timeout on PATCH, readback shows unchanged — verifyResult unchanged", () => {
  const mockSpawn = makePatchTimeoutSpawn({
    status: 0,
    stdout: JSON.stringify({
      hash: "h2",
      resolved: {
        plugins: {
          entries: {
            anthropic: { config: { sessionCatalog: { enabled: true } } },
            codex: { config: { sessionCatalog: { enabled: true } } },
          },
        },
      },
    }),
    stderr: "",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "timeout");
  assert.equal(result.verifyResult, "unchanged");
  assert.ok(Array.isArray(result.unchangedKeys), "unchangedKeys is an array");
  assert.equal(result.unchangedKeys.length, 2);
  assert.ok(!result.verifiedKeys || result.verifiedKeys.length === 0, "no verifiedKeys when unchanged");
});

test("patchSessionCatalogNative: timeout on PATCH, readback also fails — verifyResult unknown", () => {
  const mockSpawn = makePatchTimeoutSpawn({
    status: 1,
    stdout: "",
    stderr: "gateway error",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "timeout");
  assert.equal(result.verifyResult, "unknown");
});

test("patchSessionCatalogNative: timeout on PATCH, readback returns malformed JSON — verifyResult unknown", () => {
  const mockSpawn = makePatchTimeoutSpawn({
    status: 0,
    stdout: "{ not valid json {{",
    stderr: "",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "timeout");
  assert.equal(result.verifyResult, "unknown");
});

test("patchSessionCatalogNative: timeout on PATCH, readback has unrelated keys but target keys missing — verifyResult unknown", () => {
  const mockSpawn = makePatchTimeoutSpawn({
    status: 0,
    stdout: JSON.stringify({
      hash: "h2",
      resolved: {
        plugins: {
          entries: {
            unrelated: { config: { someKey: "value" } },
          },
        },
      },
    }),
    stderr: "",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "timeout");
  assert.equal(result.verifyResult, "unknown", "target keys missing from readback cannot be classified as unchanged");
});

test("patchSessionCatalogNative: timeout on PATCH, no duplicate write in readback", () => {
  const calls = [];
  const mockSpawn = (bin, args) => {
    calls.push(args[2]);
    if (calls.length === 1) {
      return {
        status: 0,
        stdout: JSON.stringify({
          hash: "h1",
          resolved: {
            plugins: {
              entries: {
                anthropic: { config: { sessionCatalog: { enabled: true } } },
              },
            },
          },
        }),
        stderr: "",
        error: null,
      };
    }
    if (calls.length === 2) {
      return { status: null, stdout: "", stderr: "", error: { code: "ETIMEDOUT" } };
    }
    return {
      status: 0,
      stdout: JSON.stringify({
        hash: "h2",
        resolved: {
          plugins: {
            entries: {
              anthropic: { config: { sessionCatalog: { enabled: false } } },
            },
          },
        },
      }),
      stderr: "",
      error: null,
    };
  };
  patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(calls.length, 3, "exactly 3 calls: get + patch + readback");
  assert.equal(calls[0], "config.get", "first call is config.get");
  assert.equal(calls[1], "config.patch", "second call is config.patch");
  assert.equal(calls[2], "config.get", "third call is readback config.get — not another patch");
});

test("patchSessionCatalogNative: timeout on PATCH, partial commit (one committed one unchanged) — verifyResult unknown", () => {
  const mockSpawn = makePatchTimeoutSpawn({
    status: 0,
    stdout: JSON.stringify({
      hash: "h2",
      resolved: {
        plugins: {
          entries: {
            anthropic: { config: { sessionCatalog: { enabled: false } } },
            codex: { config: { sessionCatalog: { enabled: true } } },
          },
        },
      },
    }),
    stderr: "",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "timeout");
  assert.equal(result.verifyResult, "unknown", "partial commit cannot be classified as committed");
});

test("patchSessionCatalogNative: timeout on PATCH, readback target has malformed sessionCatalog value — verifyResult unknown", () => {
  const mockSpawn = makePatchTimeoutSpawn({
    status: 0,
    stdout: JSON.stringify({
      hash: "h2",
      resolved: {
        plugins: {
          entries: {
            anthropic: { config: { sessionCatalog: "corrupted" } },
            codex: { config: { sessionCatalog: { enabled: false } } },
          },
        },
      },
    }),
    stderr: "",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "timeout");
  assert.equal(result.verifyResult, "unknown", "malformed sessionCatalog value must report unknown");
});

test("patchSessionCatalogNative: timeout on PATCH, readback target has concurrent change (enabled changed to null) — verifyResult unknown", () => {
  const mockSpawn = makePatchTimeoutSpawn({
    status: 0,
    stdout: JSON.stringify({
      hash: "h2",
      resolved: {
        plugins: {
          entries: {
            anthropic: { config: { sessionCatalog: { enabled: null } } },
            codex: { config: { sessionCatalog: { enabled: true } } },
          },
        },
      },
    }),
    stderr: "",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "timeout");
  assert.equal(result.verifyResult, "unknown", "concurrent change to unexpected value must report unknown");
});

test("formatPatchNativeTimeoutOutput: committed — human message mentions saved values and unverified runtime; json has verifiedKeys", () => {
  const patchResult = {
    result: "timeout",
    verifyResult: "committed",
    verifiedKeys: ["plugins.entries.anthropic.config.sessionCatalog.enabled"],
  };
  const { human, json } = formatPatchNativeTimeoutOutput(patchResult);
  assert.ok(typeof human === "string" && human.length > 0, "human message is non-empty string");
  assert.ok(human.toLowerCase().includes("saved") || human.toLowerCase().includes("commit"), "human message describes persisted state");
  assert.ok(human.toLowerCase().includes("unverified") || human.toLowerCase().includes("restart"), "human message notes runtime is unverified");
  assert.equal(json.result, "timeout");
  assert.equal(json.verifyResult, "committed");
  assert.ok(Array.isArray(json.verifiedKeys), "json includes verifiedKeys");
  assert.ok(!("unchangedKeys" in json), "json does not expose unchangedKeys when committed");
});

test("formatPatchNativeTimeoutOutput: unchanged — human message mentions patch did not commit; json has unchangedKeys", () => {
  const patchResult = {
    result: "timeout",
    verifyResult: "unchanged",
    unchangedKeys: ["plugins.entries.anthropic.config.sessionCatalog.enabled"],
  };
  const { human, json } = formatPatchNativeTimeoutOutput(patchResult);
  assert.ok(typeof human === "string" && human.length > 0, "human message is non-empty string");
  assert.ok(human.toLowerCase().includes("unchanged") || human.toLowerCase().includes("did not commit"), "human message describes unchanged state");
  assert.equal(json.result, "timeout");
  assert.equal(json.verifyResult, "unchanged");
  assert.ok(Array.isArray(json.unchangedKeys), "json includes unchangedKeys");
  assert.ok(!("verifiedKeys" in json), "json does not expose verifiedKeys when unchanged");
});

test("formatPatchNativeTimeoutOutput: unknown — human message advises inspect before retry; json omits keys", () => {
  const patchResult = { result: "timeout", verifyResult: "unknown" };
  const { human, json } = formatPatchNativeTimeoutOutput(patchResult);
  assert.ok(typeof human === "string" && human.length > 0, "human message is non-empty string");
  assert.ok(human.toLowerCase().includes("inspect") || human.toLowerCase().includes("indeterminate") || human.toLowerCase().includes("could not"), "human message advises inspection");
  assert.equal(json.result, "timeout");
  assert.equal(json.verifyResult, "unknown");
  assert.ok(!("verifiedKeys" in json), "json does not expose verifiedKeys for unknown");
  assert.ok(!("unchangedKeys" in json), "json does not expose unchangedKeys for unknown");
});

test("formatPatchNativeTimeoutOutput: human and json output never expose raw config (resolved, plugin entries, secrets)", () => {
  const sensitiveResolved = {
    resolved: {
      plugins: {
        entries: {
          anthropic: { config: { sessionCatalog: { enabled: true }, apiKey: "sk-secret" } },
          codex: { config: { sessionCatalog: { enabled: true } } },
        },
      },
    },
    hash: "abc123",
    otherPluginKey: "sensitive-value",
  };
  for (const verifyResult of ["committed", "unchanged", "unknown"]) {
    const patchResult = { result: "timeout", verifyResult, ...sensitiveResolved };
    const { human, json } = formatPatchNativeTimeoutOutput(patchResult);
    assert.ok(!human.includes("sk-secret"), `human must not expose apiKey for ${verifyResult}`);
    assert.ok(!human.includes("abc123"), `human must not expose hash for ${verifyResult}`);
    assert.ok(!human.includes("sensitive-value"), `human must not expose otherPluginKey for ${verifyResult}`);
    assert.ok(!("resolved" in json), `json must not include resolved for ${verifyResult}`);
    assert.ok(!("hash" in json), `json must not include hash for ${verifyResult}`);
    assert.ok(!("otherPluginKey" in json), `json must not include otherPluginKey for ${verifyResult}`);
    const jsonStr = JSON.stringify(json);
    assert.ok(!jsonStr.includes("sk-secret"), `json string must not expose apiKey for ${verifyResult}`);
    assert.ok(!jsonStr.includes("abc123"), `json string must not expose hash for ${verifyResult}`);
  }
});

test("cmdInit: patchSessionCatalogNative timeout prints human warning to stderr; --json emits timeout JSON to stdout", () => {
  if (process.platform === "win32") { return; }

  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-stub-"));
  const stubBin = path.join(stubDir, "openclaw");
  fs.writeFileSync(stubBin, [
    "#!/bin/sh",
    'if [ "$3" = "config.patch" ]; then',
    "  sleep 2",
    "else",
    '  printf \'{"hash":"testhash","resolved":{"plugins":{"entries":{"anthropic":{"config":{"sessionCatalog":{"enabled":true}}}}}}}\n\'',
    "fi",
  ].join("\n"), "utf8");
  fs.chmodSync(stubBin, 0o755);

  const clawsubBin = path.join(REPO_ROOT, "bin", "clawsub.mjs");

  // Non-JSON mode: human warning on stderr
  const homeDir = makeTmpHome();
  const env = {
    ...process.env,
    HOME: homeDir,
    CLAWSUB_HOME: path.join(homeDir, ".clawsub"),
    CLAWSUB_OPENCLAW_BIN: stubBin,
    CLAWSUB_NATIVE_TIMEOUT_MS: "100",
  };
  const run = spawnSync(process.execPath, [clawsubBin, "init", "--chain", "claude"], {
    env,
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(run.status, 0, `init must exit 0 on PATCH timeout; stderr: ${run.stderr}`);
  assert.ok(
    run.stderr.includes("timed out") || run.stderr.includes("timeout"),
    `stderr must contain human timeout warning; got: ${run.stderr}`
  );

  // --json mode: stdout is a single parseable JSON object with timeout verification metadata
  const homeDir2 = makeTmpHome();
  const env2 = { ...env, HOME: homeDir2, CLAWSUB_HOME: path.join(homeDir2, ".clawsub") };
  const jsonRun = spawnSync(process.execPath, [clawsubBin, "init", "--chain", "claude", "--json"], {
    env: env2,
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(jsonRun.status, 0, `init --json must exit 0 on PATCH timeout; stderr: ${jsonRun.stderr}`);
  let timeoutOut;
  assert.doesNotThrow(
    () => { timeoutOut = JSON.parse(jsonRun.stdout.trim()); },
    `stdout must be parseable JSON; got: ${jsonRun.stdout}`
  );
  assert.equal(timeoutOut.result, "timeout", "stdout JSON must have result: timeout");
  assert.ok(
    ["committed", "unchanged", "unknown"].includes(timeoutOut.verifyResult),
    `verifyResult must be a known value; got: ${timeoutOut.verifyResult}`
  );
});

test("cmdInit: 4-space openclaw.json that needs changes exits 0, warns on stderr, file byte-identical", () => {
  if (process.platform === "win32") { return; }
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  const original = JSON.stringify({ userKey: "keep" }, null, 4) + "\n";
  fs.writeFileSync(jsonPath, original, "utf8");

  const env = { ...process.env, HOME: homeDir, CLAWSUB_HOME: path.join(homeDir, ".clawsub") };
  const clawsubBin = path.join(REPO_ROOT, "bin", "clawsub.mjs");

  const { status, stderr } = spawnSync(process.execPath, [clawsubBin, "init", "--chain", "claude"], {
    env,
    encoding: "utf8",
  });

  assert.equal(status, 0, "init must exit 0 even with 4-space-indented openclaw.json");
  assert.ok(stderr.includes("non-standard"), "stderr must warn about non-standard formatting");
  assert.ok(
    stderr.includes("sessionCatalog") || stderr.includes("plugins.entries"),
    "warning must name the keys to set"
  );
  assert.equal(fs.readFileSync(jsonPath, "utf8"), original, "file must be byte-identical after init");
});
