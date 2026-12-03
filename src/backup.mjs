import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const AGENT_FILES = ["AGENTS.md", "SOUL.md", "USER.md", "MEMORY.md", "HEARTBEAT.md"];
const AGENT_DIRS = ["memory", "skills", path.join(".agents", "skills")];
const PROVIDER_CRED_DIRS = [".claude", ".codex", ".gemini", ".openai", ".anthropic"];
const SECRET_KEYS_RE = /^(token|api_?key|password|secret|credential|auth_?token|access_?token|refresh_?token|private_?key|client_?secret|authorization)$/i;

function redactJsonSecrets(buf) {
  try {
    return Buffer.from(JSON.stringify(redactObj(JSON.parse(buf.toString("utf8"))), null, 2) + "\n", "utf8");
  } catch {
    return Buffer.from("{}\n", "utf8");
  }
}

function redactObj(val) {
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(redactObj);
  return Object.fromEntries(
    Object.entries(val).map(([k, v]) => [
      k,
      SECRET_KEYS_RE.test(k) ? "[REDACTED]" : redactObj(v),
    ])
  );
}

function mergeExistingSecrets(existingBuf, restoredBuf) {
  let existing, restored;
  try {
    existing = JSON.parse(existingBuf.toString("utf8"));
    restored = JSON.parse(restoredBuf.toString("utf8"));
  } catch {
    return restoredBuf;
  }
  return Buffer.from(JSON.stringify(mergeSecretsDeep(existing, restored), null, 2) + "\n", "utf8");
}

function mergeSecretsDeep(src, dst) {
  if (!src || typeof src !== "object" || Array.isArray(src)) return dst;
  if (!dst || typeof dst !== "object" || Array.isArray(dst)) return dst;
  const result = { ...dst };
  for (const [k, v] of Object.entries(src)) {
    if (SECRET_KEYS_RE.test(k) && v != null && v !== "[REDACTED]") {
      result[k] = v;
    } else if (k in result && v && typeof v === "object" && !Array.isArray(v)) {
      result[k] = mergeSecretsDeep(v, result[k]);
    }
  }
  return result;
}

function safeRealpath(p) {
  try { return fs.realpathSync(p); } catch { return null; }
}

function isInsideProviderCredDir(resolvedPath, homeDir) {
  for (const d of PROVIDER_CRED_DIRS) {
    const credPath = path.join(homeDir, d);
    const realCredPath = safeRealpath(credPath) || credPath;
    for (const cp of [credPath, realCredPath]) {
      if (resolvedPath === cp || resolvedPath.startsWith(cp + path.sep)) return true;
    }
  }
  return false;
}

function collectDirEntries(srcDir, destDir, entries, homeDir) {
  for (const item of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, item.name);
    const destPath = path.join(destDir, item.name);
    if (item.isSymbolicLink()) continue;
    if (item.isDirectory()) {
      collectDirEntries(srcPath, destPath, entries, homeDir);
    } else if (item.isFile()) {
      const real = safeRealpath(srcPath);
      if (!real || isInsideProviderCredDir(real, homeDir)) continue;
      entries.push({ src: srcPath, dest: destPath });
    }
  }
}

function collectFiles({ stateDir, workspace, homeDir }) {
  const entries = [];

  const configMap = {
    [path.join(stateDir, "clawsub.json")]: "config/clawsub-config.json",
    [path.join(stateDir, "clawsub-state.json")]: "config/clawsub-state.json",
    [path.join(stateDir, "clawsub-baton.json")]: "config/clawsub-baton.json",
    [path.join(homeDir, ".openclaw", "openclaw.json")]: "openclaw/openclaw.json",
  };

  for (const [src, dest] of Object.entries(configMap)) {
    if (!fs.existsSync(src)) continue;
    const real = safeRealpath(src);
    if (!real || isInsideProviderCredDir(real, homeDir)) continue;
    entries.push({ src, dest });
  }

  for (const file of AGENT_FILES) {
    const src = path.join(workspace, file);
    if (!fs.existsSync(src)) continue;
    const real = safeRealpath(src);
    if (!real || isInsideProviderCredDir(real, homeDir)) continue;
    entries.push({ src, dest: path.join("workspace", file) });
  }

  for (const dir of AGENT_DIRS) {
    const src = path.join(workspace, dir);
    if (!fs.existsSync(src)) continue;
    if (fs.lstatSync(src).isSymbolicLink()) continue;
    const realSrc = safeRealpath(src);
    if (!realSrc || isInsideProviderCredDir(realSrc, homeDir)) continue;
    collectDirEntries(src, path.join("workspace", dir), entries, homeDir);
  }

  return entries;
}

export function createBackup({
  stateDir,
  workspace,
  outputPath,
  includeSecrets = false,
  homeDir = os.homedir(),
}) {
  const entries = collectFiles({ stateDir, workspace, homeDir });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-backup-"));

  try {
    const manifest = {
      version: 1,
      createdAt: new Date().toISOString(),
      includeSecrets,
      workspace,
      stateDir,
      files: [],
    };

    for (const { src, dest } of entries) {
      const destPath = path.join(tmpDir, dest);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });

      let content = fs.readFileSync(src);
      if (!includeSecrets && src.endsWith(".json")) {
        content = redactJsonSecrets(content);
      }

      fs.writeFileSync(destPath, content, { mode: 0o600 });
      manifest.files.push({
        path: dest,
        sha256: crypto.createHash("sha256").update(content).digest("hex"),
      });
    }

    fs.writeFileSync(
      path.join(tmpDir, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
      { encoding: "utf8", mode: 0o600 }
    );

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const tmpOutput = outputPath + ".tmp-" + process.pid;
    try {
      const result = spawnSync("tar", ["-czf", tmpOutput, "-C", tmpDir, "."], { encoding: "utf8" });
      if (result.status !== 0) throw new Error(`tar failed: ${result.stderr || result.error}`);
      fs.chmodSync(tmpOutput, 0o600);
      fs.renameSync(tmpOutput, outputPath);
    } catch (e) {
      try { fs.unlinkSync(tmpOutput); } catch {}
      throw e;
    }

    return { outputPath, fileCount: manifest.files.length, manifest };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function readBackupManifest({ archivePath }) {
  const result = spawnSync("tar", ["-xOf", archivePath, "./manifest.json"], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Cannot read manifest: ${result.stderr || result.error}`);
  return JSON.parse(result.stdout);
}

export function listBackupContents({ archivePath }) {
  const result = spawnSync("tar", ["-tzf", archivePath], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Cannot list archive: ${result.stderr || result.error}`);
  return result.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
}

const ALLOWED_DEST_PREFIXES = ["config/", "openclaw/", "workspace/"];

function validateManifestPath(destPath) {
  if (path.isAbsolute(destPath)) return false;
  const normalized = path.normalize(destPath);
  if (normalized.startsWith("..")) return false;
  return ALLOWED_DEST_PREFIXES.some((p) => normalized.startsWith(p));
}

function mapDestToAbsolute({ destPath, stateDir, workspace, homeDir }) {
  if (destPath === "manifest.json") return null;
  if (!validateManifestPath(destPath)) return null;
  const normalized = path.normalize(destPath);
  if (normalized.startsWith("config/")) {
    const filename = path.basename(normalized);
    const nameMap = {
      "clawsub-config.json": "clawsub.json",
      "clawsub-state.json": "clawsub-state.json",
      "clawsub-baton.json": "clawsub-baton.json",
    };
    return path.join(stateDir, nameMap[filename] || filename);
  }
  if (normalized.startsWith("openclaw/")) {
    return path.join(homeDir, ".openclaw", path.basename(normalized));
  }
  if (normalized.startsWith("workspace/")) {
    return path.join(workspace, normalized.slice("workspace/".length));
  }
  return null;
}

function checkDestForSymlinks(absPath, root) {
  // Stop at `root` (trusted caller-supplied dir) to avoid false positives from
  // system-level symlinks like macOS /tmp -> /private/tmp.
  const stopAt = path.resolve(root);
  let p = absPath;
  while (p !== stopAt && p !== path.dirname(p)) {
    try {
      if (fs.lstatSync(p).isSymbolicLink()) {
        throw new Error(`Destination path contains a symlink: ${p}`);
      }
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    p = path.dirname(p);
  }
}

function validateArchiveMembers(archivePath) {
  const result = spawnSync("tar", ["-tvf", archivePath], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Cannot inspect archive: ${result.stderr}`);
  for (const line of result.stdout.split("\n").filter(Boolean)) {
    const mode = line[0];
    if (mode !== "-" && mode !== "d") {
      throw new Error(`Archive contains non-regular-file entry: ${line.trim()}`);
    }
  }
}

export function planRestore({ archivePath, stateDir, workspace, homeDir = os.homedir() }) {
  const manifest = readBackupManifest({ archivePath });
  if (!manifest || !Array.isArray(manifest.files)) {
    throw new Error("Malformed manifest: missing files array");
  }

  validateArchiveMembers(archivePath);

  const memberList = listBackupContents({ archivePath }).map((m) => m.replace(/^\.\//, ""));
  const memberDupCheck = new Map();
  for (const m of memberList) {
    if (memberDupCheck.has(m)) throw new Error(`Duplicate archive member: ${m}`);
    memberDupCheck.set(m, true);
  }
  const memberSet = new Set(memberList);

  const seen = new Set();
  for (const { path: destPath, sha256 } of manifest.files) {
    if (!validateManifestPath(destPath)) throw new Error(`Invalid manifest path: ${destPath}`);
    if (seen.has(destPath)) throw new Error(`Duplicate manifest entry: ${destPath}`);
    if (!sha256) throw new Error(`Missing sha256 for ${destPath}`);
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`Invalid sha256 format for ${destPath}`);
    seen.add(destPath);
  }

  for (const { path: destPath } of manifest.files) {
    if (!memberSet.has(destPath)) {
      throw new Error(`Manifest references missing archive member: ${destPath}`);
    }
  }

  const seenAbs = new Set();
  return manifest.files.map(({ path: destPath, sha256: archiveSha }) => {
    const absPath = mapDestToAbsolute({ destPath, stateDir, workspace, homeDir });
    if (!absPath) return null;

    if (seenAbs.has(absPath)) throw new Error(`Duplicate destination: ${absPath}`);
    seenAbs.add(absPath);

    const root = destPath.startsWith("workspace/") ? workspace
      : destPath.startsWith("openclaw/") ? path.join(homeDir, ".openclaw")
      : stateDir;
    checkDestForSymlinks(absPath, root);

    let currentSha = null;
    let status;
    if (fs.existsSync(absPath)) {
      currentSha = crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
      status = currentSha === archiveSha ? "unchanged" : "overwrite";
    } else {
      status = "new";
    }
    return { archivePath: destPath, absPath, status, archiveSha, currentSha };
  }).filter(Boolean);
}

export function restoreBackup({
  archivePath,
  stateDir,
  workspace,
  dryRun = false,
  homeDir = os.homedir(),
}) {
  const plan = planRestore({ archivePath, stateDir, workspace, homeDir });
  const manifest = readBackupManifest({ archivePath });

  if (dryRun) return { dryRun: true, plan };

  const safetyPath = path.join(
    path.dirname(archivePath),
    `clawsub-pre-restore-${Date.now()}.tar.gz`
  );
  const safety = createBackup({ stateDir, workspace, outputPath: safetyPath, includeSecrets: true, homeDir });

  const toWrite = plan.filter((e) => e.status !== "unchanged");

  for (const { archivePath: destPath, absPath } of toWrite) {
    if (!fs.existsSync(absPath)) continue;
    const currentSha = crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
    const safetyEntry = safety.manifest.files.find((f) => f.path === destPath);
    if (safetyEntry && safetyEntry.sha256 !== currentSha) {
      throw new Error(`File modified between safety snapshot and restore: ${absPath}`);
    }
  }

  if (toWrite.length === 0) {
    return { dryRun: false, plan, restored: [], safetyBackupPath: safety.outputPath };
  }

  const extractPaths = toWrite.map((e) => `./${e.archivePath}`);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-restore-"));
  try {
    const result = spawnSync("tar", ["-xzf", archivePath, "-C", tmpDir, ...extractPaths], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`tar extract failed: ${result.stderr || result.error}`);

    const errors = [];
    for (const { archivePath: destPath, archiveSha: expectedSha } of toWrite) {
      const srcPath = path.join(tmpDir, destPath);
      if (!fs.existsSync(srcPath)) {
        errors.push(`Missing archive member after extraction: ${destPath}`);
        continue;
      }
      const actualSha = crypto.createHash("sha256").update(fs.readFileSync(srcPath)).digest("hex");
      if (actualSha !== expectedSha) {
        errors.push(`Checksum mismatch for ${destPath}: expected ${expectedSha}, got ${actualSha}`);
      }
    }
    if (errors.length > 0) throw new Error(`Archive integrity check failed:\n${errors.join("\n")}`);

    const restored = [];
    for (const { archivePath: destPath, absPath } of toWrite) {
      const srcPath = path.join(tmpDir, destPath);
      if (!fs.existsSync(srcPath)) continue;

      let content = fs.readFileSync(srcPath);
      if (!manifest.includeSecrets && absPath.endsWith(".json") && fs.existsSync(absPath)) {
        content = mergeExistingSecrets(fs.readFileSync(absPath), content);
      }

      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      const tmpWrite = absPath + ".clawsub-tmp";
      try {
        fs.writeFileSync(tmpWrite, content, { mode: 0o600 });
        fs.renameSync(tmpWrite, absPath);
      } catch (e) {
        try { fs.unlinkSync(tmpWrite); } catch {}
        throw e;
      }
      restored.push(absPath);
    }

    return { dryRun: false, plan, restored, safetyBackupPath: safety.outputPath };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
