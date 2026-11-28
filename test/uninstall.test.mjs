import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CLAWSUB_BACKUP_SUFFIX,
  findOldestOpenClawBackup,
  uninstall,
} from "../src/uninstall.mjs";
import { writeOpenClawJson } from "../src/openclaw-config.mjs";

const CLAWSUB_SKILL_CONTENT = "---\nname: clawsub\nversion: \"0.1.0\"\n---\n# test skill\n";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-uninstall-test-"));
}

test("findOldestOpenClawBackup returns null when no backups exist", () => {
  const dir = tmpDir();
  try {
    assert.equal(findOldestOpenClawBackup(dir), null);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("findOldestOpenClawBackup returns null for nonexistent directory", () => {
  assert.equal(findOldestOpenClawBackup("/tmp/does-not-exist-clawsub-xyz"), null);
});

test("findOldestOpenClawBackup returns the alphabetically oldest backup", () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, `openclaw.json${CLAWSUB_BACKUP_SUFFIX}2026-01-02T10`), '{"newer":true}');
    fs.writeFileSync(path.join(dir, `openclaw.json${CLAWSUB_BACKUP_SUFFIX}2026-01-01T08`), '{"oldest":true}');
    fs.writeFileSync(path.join(dir, `openclaw.json${CLAWSUB_BACKUP_SUFFIX}2026-01-03T12`), '{"newest":true}');
    const result = findOldestOpenClawBackup(dir);
    assert.ok(result !== null);
    assert.ok(result.endsWith(`2026-01-01T08`));
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall --dry-run reports restored/removed without changing filesystem", () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, "clawsub.json"), "{}");
    const ocDir = path.join(dir, ".openclaw");
    fs.mkdirSync(ocDir, { recursive: true });
    fs.writeFileSync(
      path.join(ocDir, `openclaw.json${CLAWSUB_BACKUP_SUFFIX}2026-01-01`),
      '{"original":true}'
    );

    const result = uninstall({ stateDir: dir, homeDir: dir, workspace: dir, dryRun: true });
    assert.equal(result.dryRun, true);
    assert.equal(result.restored.length, 1);
    assert.ok(!fs.existsSync(path.join(ocDir, "openclaw.json")), "openclaw.json not written in dry-run");
    assert.ok(fs.existsSync(path.join(dir, "clawsub.json")), "clawsub.json not removed in dry-run");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall restores oldest backup to openclaw.json", () => {
  const dir = tmpDir();
  try {
    const originalContent = JSON.stringify({ original: true });
    const ocDir = path.join(dir, ".openclaw");
    fs.mkdirSync(ocDir, { recursive: true });
    fs.writeFileSync(path.join(ocDir, `openclaw.json${CLAWSUB_BACKUP_SUFFIX}2026-01-01`), originalContent);
    fs.writeFileSync(path.join(ocDir, `openclaw.json${CLAWSUB_BACKUP_SUFFIX}2026-02-01`), '{"newer":true}');

    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    const restored = JSON.parse(fs.readFileSync(path.join(ocDir, "openclaw.json"), "utf8"));
    assert.deepEqual(restored, { original: true });
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall removes all clawsub-owned files", () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, "clawsub.json"), "{}");
    fs.writeFileSync(path.join(dir, "clawsub-state.json"), "{}");
    fs.writeFileSync(path.join(dir, "clawsub-versions.json"), "{}");
    fs.writeFileSync(path.join(dir, "openclaw-sub-profile.json"), "{}");
    fs.writeFileSync(path.join(dir, "clawsub-baton.json"), "{}");
    fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bin", "clawsub-router"), "#!/bin/bash");

    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    assert.ok(!fs.existsSync(path.join(dir, "clawsub.json")));
    assert.ok(!fs.existsSync(path.join(dir, "clawsub-state.json")));
    assert.ok(!fs.existsSync(path.join(dir, "clawsub-versions.json")));
    assert.ok(!fs.existsSync(path.join(dir, "openclaw-sub-profile.json")));
    assert.ok(!fs.existsSync(path.join(dir, "clawsub-baton.json")));
    assert.ok(!fs.existsSync(path.join(dir, "bin", "clawsub-router")));
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall removes SKILL.md copies in workspace subdirs", () => {
  const dir = tmpDir();
  try {
    const workspace = path.join(dir, "workspace");
    for (const sub of [".claude/skills/clawsub", "skills/clawsub", ".agents/skills/clawsub"]) {
      const skillDir = path.join(workspace, sub);
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(path.join(skillDir, "SKILL.md"), CLAWSUB_SKILL_CONTENT);
    }

    uninstall({ stateDir: dir, homeDir: dir, workspace });

    for (const sub of [".claude/skills/clawsub", "skills/clawsub", ".agents/skills/clawsub"]) {
      assert.ok(!fs.existsSync(path.join(workspace, sub)), `${sub} should be removed`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall removes global skill dir under homeDir", () => {
  const dir = tmpDir();
  try {
    const globalSkillDir = path.join(dir, ".openclaw", "skills", "clawsub");
    fs.mkdirSync(globalSkillDir, { recursive: true });
    fs.writeFileSync(path.join(globalSkillDir, "SKILL.md"), CLAWSUB_SKILL_CONTENT);

    uninstall({ stateDir: path.join(dir, ".openclaw"), homeDir: dir, workspace: dir });

    assert.ok(!fs.existsSync(globalSkillDir));
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall is idempotent when run twice on empty stateDir", () => {
  const dir = tmpDir();
  try {
    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });
    assert.doesNotThrow(() => uninstall({ stateDir: dir, homeDir: dir, workspace: dir }));
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall does not touch openclaw.json when no backup exists and no clawsub paths present", () => {
  const dir = tmpDir();
  try {
    const ocDir = path.join(dir, ".openclaw");
    fs.mkdirSync(ocDir, { recursive: true });
    const oc = { original: true, notClawsub: "value" };
    fs.writeFileSync(path.join(ocDir, "openclaw.json"), JSON.stringify(oc));

    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    const content = JSON.parse(fs.readFileSync(path.join(ocDir, "openclaw.json"), "utf8"));
    assert.deepEqual(content, oc);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall removes backup files after restoring", () => {
  const dir = tmpDir();
  try {
    const ocDir = path.join(dir, ".openclaw");
    fs.mkdirSync(ocDir, { recursive: true });
    fs.writeFileSync(
      path.join(ocDir, `openclaw.json${CLAWSUB_BACKUP_SUFFIX}2026-01-01`),
      '{"original":true}'
    );

    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    const remaining = fs.readdirSync(ocDir).filter((f) =>
      f.startsWith(`openclaw.json${CLAWSUB_BACKUP_SUFFIX}`)
    );
    assert.equal(remaining.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall leaves openclaw.json fully untouched when no backup exists (even with sessionCatalog keys)", () => {
  const dir = tmpDir();
  try {
    const ocDir = path.join(dir, ".openclaw");
    fs.mkdirSync(ocDir, { recursive: true });
    const userContent = {
      userSetting: "preserved",
      plugins: {
        entries: {
          anthropic: { config: { sessionCatalog: { enabled: true } } },
          codex: { config: { sessionCatalog: { enabled: true } } },
        },
      },
    };
    const original = JSON.stringify(userContent);
    fs.writeFileSync(path.join(ocDir, "openclaw.json"), original);

    const result = uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    assert.ok(result.noBackupMessage, "noBackupMessage should be set");
    const after = fs.readFileSync(path.join(ocDir, "openclaw.json"), "utf8");
    assert.equal(after, original, "file must be byte-identical to what was written");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("second uninstall after restore leaves openclaw.json byte-identical", () => {
  const dir = tmpDir();
  try {
    const ocDir = path.join(dir, ".openclaw");
    fs.mkdirSync(ocDir, { recursive: true });
    const original = JSON.stringify({ userSetting: "preserved" }, null, 2) + "\n";
    fs.writeFileSync(path.join(ocDir, "openclaw.json"), original);

    writeOpenClawJson(dir);
    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    const afterFirst = fs.readFileSync(path.join(ocDir, "openclaw.json"), "utf8");
    assert.equal(afterFirst, original, "first uninstall should restore original");

    // Second uninstall: no backup exists now — file must be unchanged
    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    const afterSecond = fs.readFileSync(path.join(ocDir, "openclaw.json"), "utf8");
    assert.equal(afterSecond, afterFirst, "second uninstall must not modify the restored file");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall skips workspace skill dirs when workspace is not configured", () => {
  const dir = tmpDir();
  const origCwd = process.cwd();
  try {
    // Decoy at <tmp>/skills/clawsub — if cwd fallback existed it would match process.cwd()
    const decoySkillDir = path.join(dir, "skills", "clawsub");
    fs.mkdirSync(decoySkillDir, { recursive: true });
    fs.writeFileSync(path.join(decoySkillDir, "SKILL.md"), CLAWSUB_SKILL_CONTENT);
    fs.writeFileSync(path.join(decoySkillDir, "extra.txt"), "user file");

    process.chdir(dir);

    // No clawsub.json and no opts.workspace — workspace must remain unknown
    uninstall({ stateDir: dir, homeDir: dir });

    assert.ok(fs.existsSync(decoySkillDir), "decoy skill dir should not be touched");
    assert.ok(fs.existsSync(path.join(decoySkillDir, "SKILL.md")), "SKILL.md should survive");
  } finally {
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall leaves unrelated files in skill dir and does not remove the directory", () => {
  const dir = tmpDir();
  try {
    const workspace = path.join(dir, "workspace");
    const skillDir = path.join(workspace, ".claude", "skills", "clawsub");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), CLAWSUB_SKILL_CONTENT);
    fs.writeFileSync(path.join(skillDir, "user-notes.md"), "# my notes");

    uninstall({ stateDir: dir, homeDir: dir, workspace });

    assert.ok(!fs.existsSync(path.join(skillDir, "SKILL.md")), "SKILL.md should be removed");
    assert.ok(fs.existsSync(path.join(skillDir, "user-notes.md")), "user file should survive");
    assert.ok(fs.existsSync(skillDir), "dir should stay because it has remaining files");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall skips SKILL.md that is not clawsub's", () => {
  const dir = tmpDir();
  try {
    const workspace = path.join(dir, "workspace");
    const skillDir = path.join(workspace, "skills", "clawsub");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# some other skill\n");

    uninstall({ stateDir: dir, homeDir: dir, workspace });

    assert.ok(fs.existsSync(skillDir), "dir should not be removed");
    assert.ok(fs.existsSync(path.join(skillDir, "SKILL.md")), "SKILL.md should survive");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall does not delete the package own skills/clawsub when workspace is the repo root", () => {
  const dir = tmpDir();
  try {
    const pkgRoot = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
    const pkgSkillMd = path.join(pkgRoot, "skills", "clawsub", "SKILL.md");
    const existed = fs.existsSync(pkgSkillMd);

    uninstall({ stateDir: dir, homeDir: dir, workspace: pkgRoot });

    if (existed) {
      assert.ok(fs.existsSync(pkgSkillMd), "package's own SKILL.md must not be deleted");
    }
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall reads workspace from clawsub.json when opts.workspace is omitted", () => {
  const dir = tmpDir();
  try {
    const workspace = path.join(dir, "workspace");
    const skillDir = path.join(workspace, ".claude", "skills", "clawsub");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), CLAWSUB_SKILL_CONTENT);

    // Write clawsub.json (getConfigPath returns stateDir/clawsub.json)
    fs.writeFileSync(path.join(dir, "clawsub.json"), JSON.stringify({ workspace }));

    uninstall({ stateDir: dir, homeDir: dir });  // no opts.workspace

    assert.ok(!fs.existsSync(path.join(skillDir, "SKILL.md")), "configured workspace skill should be removed");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall preserves non-clawsub files in bin dir", () => {
  const dir = tmpDir();
  try {
    fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bin", "clawsub-router"), "#!/bin/bash");
    fs.writeFileSync(path.join(dir, "bin", "clawsub-claude"), "#!/bin/bash");
    fs.writeFileSync(path.join(dir, "bin", "other-tool"), "#!/bin/bash");

    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    assert.ok(!fs.existsSync(path.join(dir, "bin", "clawsub-router")), "clawsub-router removed");
    assert.ok(!fs.existsSync(path.join(dir, "bin", "clawsub-claude")), "clawsub-claude removed");
    assert.ok(fs.existsSync(path.join(dir, "bin", "other-tool")), "non-clawsub file preserved");
    assert.ok(fs.existsSync(path.join(dir, "bin")), "bin dir kept because other-tool remains");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("writeOpenClawJson creates clawsub-backup; uninstall restores original", () => {
  const dir = tmpDir();
  try {
    const ocDir = path.join(dir, ".openclaw");
    fs.mkdirSync(ocDir, { recursive: true });
    const original = { userSetting: "preserved" };
    fs.writeFileSync(path.join(ocDir, "openclaw.json"), JSON.stringify(original, null, 2) + "\n");

    const ocWrite = writeOpenClawJson(dir);
    assert.ok(ocWrite.changed, "writeOpenClawJson should merge clawsub patch");
    assert.ok(ocWrite.backupPath !== null, "backup should be created");
    assert.ok(fs.existsSync(ocWrite.backupPath), "backup file should exist");
    assert.ok(ocWrite.backupPath.includes(CLAWSUB_BACKUP_SUFFIX), "backup uses clawsub suffix");

    // Uninstall should restore original
    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    const restored = JSON.parse(fs.readFileSync(path.join(ocDir, "openclaw.json"), "utf8"));
    assert.deepEqual(restored, original, "original content should be restored");

    // Backup file should be cleaned up
    const remaining = fs.readdirSync(ocDir).filter((f) =>
      f.startsWith(`openclaw.json${CLAWSUB_BACKUP_SUFFIX}`)
    );
    assert.equal(remaining.length, 0, "backup should be removed after uninstall");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
