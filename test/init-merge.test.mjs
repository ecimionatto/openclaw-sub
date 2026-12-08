import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeOpenClawJson, computeOpenClawJsonHash, patchSessionCatalogNative } from "../src/openclaw-config.mjs";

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

test("writeOpenClawJson: returns conflict when baseHash is stale (file modified since caller read)", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  fs.writeFileSync(jsonPath, JSON.stringify({ old: "data" }, null, 2) + "\n", "utf8");
  const staleHash = computeOpenClawJsonHash(homeDir);

  fs.writeFileSync(jsonPath, JSON.stringify({ new: "data" }, null, 2) + "\n", "utf8");

  const result = writeOpenClawJson(homeDir, { baseHash: staleHash });
  assert.equal(result.changed, false, "changed is false on conflict");
  assert.equal(result.conflict, true, "conflict is true when hash is stale");
  assert.equal(result.backupPath, null, "no backup created on conflict");
  assert.deepEqual(JSON.parse(fs.readFileSync(jsonPath, "utf8")), { new: "data" }, "file not overwritten on conflict");
});

test("writeOpenClawJson: conflict preserves unrelated keys (file left byte-identical)", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  const staleContent = JSON.stringify({ initial: "content" }, null, 2) + "\n";
  fs.writeFileSync(jsonPath, staleContent, "utf8");
  const staleHash = computeOpenClawJsonHash(homeDir);

  const current = {
    preserve: "this",
    plugins: { entries: { anthropic: { config: { sessionCatalog: { enabled: true } } } } },
  };
  fs.writeFileSync(jsonPath, JSON.stringify(current, null, 2) + "\n", "utf8");

  const result = writeOpenClawJson(homeDir, { baseHash: staleHash });
  assert.equal(result.conflict, true, "conflict detected");
  const written = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  assert.equal(written.preserve, "this", "unrelated key preserved on conflict");
  assert.equal(written.plugins.entries.anthropic.config.sessionCatalog.enabled, true, "session catalog not modified");
});

test("writeOpenClawJson: succeeds when baseHash matches current content", () => {
  const homeDir = makeTmpHome();
  const jsonPath = path.join(homeDir, ".openclaw", "openclaw.json");
  fs.writeFileSync(jsonPath, JSON.stringify({ userKey: "keep" }, null, 2) + "\n", "utf8");
  const currentHash = computeOpenClawJsonHash(homeDir);

  const result = writeOpenClawJson(homeDir, { baseHash: currentHash });
  assert.equal(result.changed, true, "file changed when hash matches");
  assert.equal(result.conflict, undefined, "no conflict when hash matches");
});

test("patchSessionCatalogNative: returns noop when all sessionCatalog settings already correct", () => {
  const mockGet = {
    status: 0,
    stdout: JSON.stringify({
      hash: "abc123",
      plugins: {
        entries: {
          anthropic: { config: { sessionCatalog: { enabled: false } } },
          codex: { config: { sessionCatalog: { enabled: false } } },
        },
      },
    }),
    stderr: "",
    error: null,
  };
  const result = patchSessionCatalogNative({ _spawnSync: () => mockGet });
  assert.equal(result.result, "noop");
});

test("patchSessionCatalogNative: returns conflict when config.patch reports conflict", () => {
  let call = 0;
  const mockSpawn = () => {
    call++;
    if (call === 1) {
      return {
        status: 0,
        stdout: JSON.stringify({
          hash: "abc123",
          plugins: {
            entries: {
              anthropic: { config: { sessionCatalog: { enabled: true } } },
              codex: { config: { sessionCatalog: { enabled: true } } },
            },
          },
        }),
        stderr: "",
        error: null,
      };
    }
    return { status: 409, stdout: "", stderr: "conflict: base-hash mismatch", error: null };
  };
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "conflict");
});

test("patchSessionCatalogNative: returns unsupported when CLI does not support config commands", () => {
  const mockSpawn = () => ({ status: 1, stdout: "", stderr: "unknown command: config", error: null });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "unsupported");
});

test("patchSessionCatalogNative: returns timeout when subprocess times out", () => {
  const mockSpawn = () => ({ status: null, stdout: "", stderr: "", error: { code: "ETIMEDOUT" } });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "timeout");
});

test("patchSessionCatalogNative: returns ok and lists patched keys when successful", () => {
  let call = 0;
  const mockSpawn = () => {
    call++;
    if (call === 1) {
      return {
        status: 0,
        stdout: JSON.stringify({
          hash: "abc123",
          plugins: {
            entries: {
              anthropic: { config: { sessionCatalog: { enabled: true } } },
              codex: { config: { sessionCatalog: { enabled: true } } },
            },
          },
        }),
        stderr: "",
        error: null,
      };
    }
    return { status: 0, stdout: "{}", stderr: "", error: null };
  };
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "ok");
  assert.ok(Array.isArray(result.patches), "patches is an array");
  assert.equal(result.patches.length, 2, "two providers patched");
  assert.ok(result.patches[0].includes("anthropic"), "first patch is for anthropic");
  assert.ok(result.patches[1].includes("codex"), "second patch is for codex");
});

test("patchSessionCatalogNative: unsupported when config.get response has no hash field", () => {
  const mockSpawn = () => ({
    status: 0,
    stdout: JSON.stringify({ plugins: { entries: {} } }),
    stderr: "",
    error: null,
  });
  const result = patchSessionCatalogNative({ _spawnSync: mockSpawn });
  assert.equal(result.result, "unsupported", "no hash field means unsupported interface");
});

test("cmdInit: 4-space openclaw.json that needs changes exits 0, warns on stderr, file byte-identical", () => {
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
