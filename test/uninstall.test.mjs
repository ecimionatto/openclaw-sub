import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CLAWSUB_BACKUP_SUFFIX,
  CLAWSUB_OPENCLAW_KEYS,
  findOldestOpenClawBackup,
  uninstall,
} from "../src/uninstall.mjs";
import { patchOpenClawJson } from "../src/openclaw-config.mjs";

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
    fs.writeFileSync(
      path.join(dir, `openclaw.json${CLAWSUB_BACKUP_SUFFIX}2026-01-01`),
      '{"original":true}'
    );

    const result = uninstall({ stateDir: dir, homeDir: dir, workspace: dir, dryRun: true });
    assert.equal(result.dryRun, true);
    assert.equal(result.restored.length, 1);
    assert.ok(!fs.existsSync(path.join(dir, "openclaw.json")), "openclaw.json not written in dry-run");
    assert.ok(fs.existsSync(path.join(dir, "clawsub.json")), "clawsub.json not removed in dry-run");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall restores oldest backup to openclaw.json", () => {
  const dir = tmpDir();
  try {
    const originalContent = JSON.stringify({ original: true });
    fs.writeFileSync(path.join(dir, `openclaw.json${CLAWSUB_BACKUP_SUFFIX}2026-01-01`), originalContent);
    fs.writeFileSync(path.join(dir, `openclaw.json${CLAWSUB_BACKUP_SUFFIX}2026-02-01`), '{"newer":true}');

    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    const restored = JSON.parse(fs.readFileSync(path.join(dir, "openclaw.json"), "utf8"));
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
    assert.ok(!fs.existsSync(path.join(dir, "bin")));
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

test("uninstall does not touch openclaw.json when no backup exists", () => {
  const dir = tmpDir();
  try {
    const oc = { original: true, notClawsub: "value" };
    fs.writeFileSync(path.join(dir, "openclaw.json"), JSON.stringify(oc));

    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    const content = JSON.parse(fs.readFileSync(path.join(dir, "openclaw.json"), "utf8"));
    assert.deepEqual(content, oc);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall removes backup files after restoring", () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(
      path.join(dir, `openclaw.json${CLAWSUB_BACKUP_SUFFIX}2026-01-01`),
      '{"original":true}'
    );

    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    const remaining = fs.readdirSync(dir).filter((f) =>
      f.startsWith(`openclaw.json${CLAWSUB_BACKUP_SUFFIX}`)
    );
    assert.equal(remaining.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall removes only clawsub-owned keys from openclaw.json when no backup exists", () => {
  const dir = tmpDir();
  try {
    const userKeys = { userSetting: "preserved", plugins: { load: { paths: ["/some/path"] } } };
    const clawsubKeys = Object.fromEntries(CLAWSUB_OPENCLAW_KEYS.map((k) => [k, { enabled: true }]));
    fs.writeFileSync(path.join(dir, "openclaw.json"), JSON.stringify({ ...userKeys, ...clawsubKeys }));

    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    const result = JSON.parse(fs.readFileSync(path.join(dir, "openclaw.json"), "utf8"));
    assert.deepEqual(result, userKeys);
    for (const k of CLAWSUB_OPENCLAW_KEYS) {
      assert.ok(!(k in result), `clawsub key "${k}" should be removed`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("uninstall skips workspace skill dirs when workspace is not configured", () => {
  const dir = tmpDir();
  try {
    // Create a skill dir that looks like workspace/skills/clawsub — should NOT be touched
    const decoySkillDir = path.join(dir, "decoy", "skills", "clawsub");
    fs.mkdirSync(decoySkillDir, { recursive: true });
    fs.writeFileSync(path.join(decoySkillDir, "SKILL.md"), CLAWSUB_SKILL_CONTENT);
    fs.writeFileSync(path.join(decoySkillDir, "extra.txt"), "user file");

    // No clawsub.json in stateDir, no opts.workspace → workspace is undefined
    uninstall({ stateDir: dir, homeDir: dir });

    assert.ok(fs.existsSync(decoySkillDir), "decoy skill dir should not be touched");
    assert.ok(fs.existsSync(path.join(decoySkillDir, "SKILL.md")), "SKILL.md should survive");
  } finally {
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

test("patchOpenClawJson creates a backup and adds clawsub key; uninstall restores it", () => {
  const dir = tmpDir();
  try {
    const original = { userSetting: "value" };
    fs.writeFileSync(path.join(dir, "openclaw.json"), JSON.stringify(original));

    const { backupPath } = patchOpenClawJson({ stateDir: dir, integration: { routerPath: "/bin/clawsub-router" } });
    assert.ok(backupPath !== null, "backup should be created");
    assert.ok(fs.existsSync(backupPath), "backup file should exist");

    const patched = JSON.parse(fs.readFileSync(path.join(dir, "openclaw.json"), "utf8"));
    assert.ok("clawsub" in patched, "clawsub key should be added");
    assert.deepEqual(patched.userSetting, "value", "user key should be preserved");

    // Second patch call should NOT create another backup (idempotent)
    const before = fs.readdirSync(dir).filter((f) => f.includes(CLAWSUB_BACKUP_SUFFIX)).length;
    patchOpenClawJson({ stateDir: dir });
    const after = fs.readdirSync(dir).filter((f) => f.includes(CLAWSUB_BACKUP_SUFFIX)).length;
    assert.equal(before, after, "no additional backup on second patch");

    // Uninstall should restore the original content
    uninstall({ stateDir: dir, homeDir: dir, workspace: dir });

    const restored = JSON.parse(fs.readFileSync(path.join(dir, "openclaw.json"), "utf8"));
    assert.deepEqual(restored, original, "original content should be restored");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("patchOpenClawJson dry-run does not write any files", () => {
  const dir = tmpDir();
  try {
    const original = { userSetting: "value" };
    fs.writeFileSync(path.join(dir, "openclaw.json"), JSON.stringify(original));

    const result = patchOpenClawJson({ stateDir: dir, dryRun: true });
    assert.equal(result.dryRun, true);
    assert.ok(result.backupPath !== null, "backup path reported");
    assert.ok(!fs.existsSync(result.backupPath), "backup file not written in dry-run");

    const unchanged = JSON.parse(fs.readFileSync(path.join(dir, "openclaw.json"), "utf8"));
    assert.deepEqual(unchanged, original, "openclaw.json not modified in dry-run");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
