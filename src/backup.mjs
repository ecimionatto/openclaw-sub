import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const AGENT_FILES = ["AGENTS.md", "SOUL.md", "USER.md", "MEMORY.md", "HEARTBEAT.md"];
const AGENT_FILES_SET = new Set(AGENT_FILES);
const AGENT_DIRS = ["memory", "skills", path.join(".agents", "skills")];
const AGENT_DIRS_ARCHIVE = ["memory", "skills", ".agents/skills"];
const PROVIDER_CRED_DIRS = [".claude", ".codex", ".gemini", ".openai", ".anthropic"];
const SECRET_KEYS_RE = /^(token|api_?key|password|secret|credential|auth_?token|access_?token|refresh_?token|private_?key|client_?secret|authorization)$/i;
// Match any env var name that CONTAINS a secret keyword anywhere (not just starts-with)
const SECRET_ENV_KEY_RE = /(token|api_?key|password|secret|credential|auth_?token|access_?token|refresh_?token|private_?key|client_?secret|authorization)/i;

const DARWIN_SYSTEM_SYMLINKS = new Map([['/tmp', '/private/tmp'], ['/var', '/private/var'], ['/etc', '/private/etc']]);
const isTrustedSystemSymlink = (p) => process.platform === 'darwin' && DARWIN_SYSTEM_SYMLINKS.has(p) && fs.readlinkSync(p).replace(/^private\//, '/private/') === DARWIN_SYSTEM_SYMLINKS.get(p);

const CANONICAL_CONFIG_PATHS = new Set([
  "config/clawsub-config.json",
  "config/clawsub-state.json",
  "config/clawsub-baton.json",
  "openclaw/openclaw.json",
]);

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

function redactEnvSecrets(buf) {
  return Buffer.from(
    buf.toString("utf8").split("\n").map((line) => {
      // handles optional leading whitespace and optional "export " prefix
      const m = line.match(/^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=)(.*)/);
      if (m && SECRET_ENV_KEY_RE.test(m[2])) return `${m[1]}${m[2]}${m[3]}[REDACTED]`;
      return line;
    }).join("\n"),
    "utf8"
  );
}

function applySecretRedaction(buf, filePath) {
  const base = path.basename(filePath);
  if (base.endsWith(".json")) return redactJsonSecrets(buf);
  if (base === ".env" || base.startsWith(".env.") || base.endsWith(".env")) return redactEnvSecrets(buf);
  return buf;
}

function mergeExistingSecrets(existingBuf, restoredBuf, filePath) {
  const base = path.basename(filePath);
  if (base === ".env" || base.startsWith(".env.") || base.endsWith(".env")) {
    return mergeExistingEnvSecrets(existingBuf, restoredBuf);
  }
  let existing, restored;
  try {
    existing = JSON.parse(existingBuf.toString("utf8"));
    restored = JSON.parse(restoredBuf.toString("utf8"));
  } catch {
    return restoredBuf;
  }
  return Buffer.from(JSON.stringify(mergeSecretsDeep(existing, restored), null, 2) + "\n", "utf8");
}

function mergeExistingEnvSecrets(existingBuf, restoredBuf) {
  const existingMap = new Map();
  for (const line of existingBuf.toString("utf8").split("\n")) {
    const m = line.match(/^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=)(.*)/);
    if (m) existingMap.set(m[2], m[4]);
  }
  return Buffer.from(
    restoredBuf.toString("utf8").split("\n").map((line) => {
      const m = line.match(/^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=)(.*)/);
      if (m && m[4] === "[REDACTED]" && existingMap.has(m[2])) {
        return `${m[1]}${m[2]}${m[3]}${existingMap.get(m[2])}`;
      }
      return line;
    }).join("\n"),
    "utf8"
  );
}

function extractSecretsOnly(val) {
  if (!val || typeof val !== "object") return null;
  if (Array.isArray(val)) {
    const items = val.map(extractSecretsOnly).filter((v) => v !== null);
    return items.length > 0 ? items : null;
  }
  const result = {};
  for (const [k, v] of Object.entries(val)) {
    if (SECRET_KEYS_RE.test(k) && v != null && v !== "[REDACTED]") {
      result[k] = v;
    } else if (typeof v === "object" && v !== null) {
      const sub = extractSecretsOnly(v);
      if (sub !== null) result[k] = sub;
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

function mergeSecretsDeep(src, dst) {
  if (!src || typeof src !== "object") return dst;
  if (!dst || typeof dst !== "object") {
    // dst was replaced with null/scalar — preserve any secrets from src
    const secrets = extractSecretsOnly(src);
    return secrets !== null ? secrets : dst;
  }
  if (Array.isArray(src) && Array.isArray(dst)) {
    // merge element-by-element; preserve secrets from extra src elements
    const len = Math.max(src.length, dst.length);
    const result = [];
    for (let i = 0; i < len; i++) {
      if (i >= dst.length) {
        const secrets = extractSecretsOnly(src[i]);
        if (secrets !== null) result.push(secrets);
      } else if (i >= src.length) {
        result.push(dst[i]);
      } else {
        result.push(mergeSecretsDeep(src[i], dst[i]));
      }
    }
    return result;
  }
  if (Array.isArray(src) || Array.isArray(dst)) return dst;
  const result = { ...dst };
  for (const [k, v] of Object.entries(src)) {
    if (v == null || v === "[REDACTED]") continue;
    if (SECRET_KEYS_RE.test(k)) {
      result[k] = v;
    } else if (k in result && typeof v === "object") {
      if (typeof result[k] === "object") {
        result[k] = mergeSecretsDeep(v, result[k]);
      } else {
        // dst[k] is a non-null scalar; apply scalar-preservation logic to src[k]
        const sub = extractSecretsOnly(v);
        if (sub !== null) result[k] = sub;
      }
    } else if (!(k in result)) {
      const sub = extractSecretsOnly(v);
      if (sub !== null) result[k] = sub;
    }
  }
  return result;
}

function safeRealpath(p) {
  try { return fs.realpathSync(p); } catch { return null; }
}

function scanDirInodes(dir, inodes) {
  let items;
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const item of items) {
    const p = path.join(dir, item.name);
    try {
      const st = fs.lstatSync(p);
      inodes.add(`${st.dev}:${st.ino}`);
      if (item.isDirectory() && !item.isSymbolicLink()) scanDirInodes(p, inodes);
    } catch {}
  }
}

function buildCredDirInodeSet(homeDir) {
  const inodes = new Set();
  for (const d of PROVIDER_CRED_DIRS) {
    const credPath = path.join(homeDir, d);
    if (!fs.existsSync(credPath)) continue;
    scanDirInodes(credPath, inodes);
  }
  return inodes;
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

function collectDirEntries(srcDir, destDir, entries, homeDir, credInodes) {
  for (const item of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, item.name);
    const destPath = path.join(destDir, item.name);
    if (item.isSymbolicLink()) continue;
    if (item.isDirectory()) {
      collectDirEntries(srcPath, destPath, entries, homeDir, credInodes);
    } else if (item.isFile()) {
      if (item.name.startsWith("._")) continue;
      const real = safeRealpath(srcPath);
      if (!real || isInsideProviderCredDir(real, homeDir)) continue;
      try {
        const st = fs.lstatSync(srcPath);
        if (credInodes.has(`${st.dev}:${st.ino}`)) continue;
      } catch { continue; }
      entries.push({ src: srcPath, dest: destPath });
    }
  }
}

function collectFiles({ stateDir, workspace, homeDir }) {
  const entries = [];
  const credInodes = buildCredDirInodeSet(homeDir);

  const configMap = {
    [path.join(stateDir, "clawsub.json")]: "config/clawsub-config.json",
    [path.join(stateDir, "clawsub-state.json")]: "config/clawsub-state.json",
    [path.join(stateDir, "clawsub-baton.json")]: "config/clawsub-baton.json",
    [path.join(homeDir, ".openclaw", "openclaw.json")]: "openclaw/openclaw.json",
  };

  for (const [src, dest] of Object.entries(configMap)) {
    if (!fs.existsSync(src)) continue;
    const lstat = fs.lstatSync(src);
    if (lstat.isSymbolicLink()) continue;
    const real = safeRealpath(src);
    if (!real || isInsideProviderCredDir(real, homeDir)) continue;
    if (credInodes.has(`${lstat.dev}:${lstat.ino}`)) continue;
    // also check the inode via stat (follows hard links — catches aliases into cred dirs)
    try {
      const st = fs.statSync(src);
      if (credInodes.has(`${st.dev}:${st.ino}`)) continue;
    } catch { continue; }
    entries.push({ src, dest });
  }

  for (const file of AGENT_FILES) {
    const src = path.join(workspace, file);
    if (!fs.existsSync(src)) continue;
    const lstat = fs.lstatSync(src);
    if (lstat.isSymbolicLink()) continue;
    const real = safeRealpath(src);
    if (!real || isInsideProviderCredDir(real, homeDir)) continue;
    if (credInodes.has(`${lstat.dev}:${lstat.ino}`)) continue;
    entries.push({ src, dest: path.join("workspace", file) });
  }

  for (const dir of AGENT_DIRS) {
    const src = path.join(workspace, dir);
    if (!fs.existsSync(src)) continue;
    if (fs.lstatSync(src).isSymbolicLink()) continue;
    const realSrc = safeRealpath(src);
    if (!realSrc || isInsideProviderCredDir(realSrc, homeDir)) continue;
    collectDirEntries(src, path.join("workspace", dir), entries, homeDir, credInodes);
  }

  return entries;
}

const TAR_ENV = { ...process.env, COPYFILE_DISABLE: "1" };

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
      if (!includeSecrets) {
        const redacted = applySecretRedaction(content, src);
        if (redacted === null) continue;
        content = redacted;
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
    const parentDir = path.dirname(outputPath);
    const tmpOutDir = fs.mkdtempSync(path.join(parentDir, ".clawsub-backup-"));
    try {
      const tmpOutput = path.join(tmpOutDir, "archive.tar.gz");
      const result = spawnSync("tar", ["-czf", tmpOutput, "-C", tmpDir, "."], { encoding: "utf8", env: TAR_ENV });
      if (result.status !== 0) throw new Error(`tar failed: ${result.stderr || result.error}`);
      fs.chmodSync(tmpOutput, 0o600);
      fs.renameSync(tmpOutput, outputPath);
    } finally {
      fs.rmSync(tmpOutDir, { recursive: true, force: true });
    }

    return { outputPath, fileCount: manifest.files.length, manifest };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function readBackupManifest({ archivePath }) {
  const result = spawnSync("tar", ["-xOf", archivePath, "./manifest.json"], { encoding: "utf8", env: TAR_ENV });
  if (result.status !== 0) throw new Error(`Cannot read manifest: ${result.stderr || result.error}`);
  return JSON.parse(result.stdout);
}

export function listBackupContents({ archivePath }) {
  const result = spawnSync("tar", ["-tzf", archivePath], { encoding: "utf8", env: TAR_ENV });
  if (result.status !== 0) throw new Error(`Cannot list archive: ${result.stderr || result.error}`);
  return result.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
}

function validateManifestPath(destPath) {
  if (path.isAbsolute(destPath)) return false;
  const normalized = path.normalize(destPath);
  if (normalized.startsWith("..")) return false;
  // reject any path with traversal sequences (must already be canonical)
  if (destPath !== normalized) return false;
  if (CANONICAL_CONFIG_PATHS.has(normalized)) return true;
  if (normalized.startsWith("workspace/")) {
    const sub = normalized.slice("workspace/".length);
    if (!sub || sub.startsWith("..")) return false;
    // restrict to supported agent files and directory trees only
    if (AGENT_FILES_SET.has(sub)) return true;
    for (const dir of AGENT_DIRS_ARCHIVE) {
      if (sub.startsWith(dir + "/")) return true;
    }
    return false;
  }
  return false;
}

function mapDestToAbsolute({ destPath, stateDir, workspace, homeDir }) {
  if (destPath === "manifest.json") return null;
  if (!validateManifestPath(destPath)) return null;
  const normalized = path.normalize(destPath);
  if (normalized.startsWith("config/")) {
    const nameMap = {
      "clawsub-config.json": "clawsub.json",
      "clawsub-state.json": "clawsub-state.json",
      "clawsub-baton.json": "clawsub-baton.json",
    };
    const filename = path.basename(normalized);
    const mapped = nameMap[filename];
    if (!mapped) return null;
    return path.join(stateDir, mapped);
  }
  if (normalized === "openclaw/openclaw.json") {
    return path.join(homeDir, ".openclaw", "openclaw.json");
  }
  if (normalized.startsWith("workspace/")) {
    const relPath = normalized.slice("workspace/".length);
    const absPath = path.join(workspace, relPath);
    const normalWorkspace = path.resolve(workspace);
    const normalAbs = path.resolve(absPath);
    if (!normalAbs.startsWith(normalWorkspace + path.sep) && normalAbs !== normalWorkspace) return null;
    return absPath;
  }
  return null;
}

function checkDestForSymlinks(absPath, controlledRoots = []) {
  const targetPath = path.resolve(absPath);
  const resolvedRoots = controlledRoots.map((r) => path.resolve(r));

  function isUnderControlledRoot(p) {
    return resolvedRoots.some((r) => p === r || p.startsWith(r + path.sep));
  }

  let p = targetPath;
  const checked = new Set();
  while (true) {
    if (checked.has(p)) break;
    checked.add(p);
    try {
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) {
        if (p !== targetPath) {
          if (!isUnderControlledRoot(p)) {
            if (!isTrustedSystemSymlink(p)) {
              throw new Error(`Destination ancestor symlink redirects outside controlled roots: ${p}`);
            }
            break; // trusted Darwin OS-level alias (/tmp, /var, /etc)
          }
          throw new Error(`Destination ancestor is a symlink: ${p}`);
        }
        if (isUnderControlledRoot(p)) {
          throw new Error(`Destination path contains a symlink: ${p}`);
        }
        const real = safeRealpath(p);
        if (!real || isUnderControlledRoot(real)) {
          throw new Error(`Destination path contains a symlink leading into controlled directories: ${p}`);
        }
      } else if (st.isFIFO() || st.isCharacterDevice() || st.isBlockDevice() || st.isSocket()) {
        throw new Error(`Destination path contains a special file: ${p}`);
      } else if (p === targetPath && st.isDirectory()) {
        throw new Error(`Destination path is a directory: ${p}`);
      } else if (p !== targetPath && st.isFile()) {
        throw new Error(`Ancestor of destination is a regular file: ${p}`);
      }
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    const parent = path.dirname(p);
    if (parent === p) break;
    p = parent;
  }
}

function extractTarMemberName(line) {
  // GNU tar verbose: "... YYYY-MM-DD HH:MM[:SS] member-name"
  const m = line.match(/\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s+(.*)/);
  if (m) return m[1];
  // BSD tar verbose: "... MMM [D ]D HH:MM member-name"
  const m2 = line.match(/[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}\s+(.*)/);
  if (m2) return m2[1];
  return null;
}

function validateArchiveMembers(archivePath, manifestPaths) {
  const result = spawnSync("tar", ["-tvf", archivePath], { encoding: "utf8", env: TAR_ENV });
  if (result.status !== 0) throw new Error(`Cannot inspect archive: ${result.stderr}`);

  const expectedRegular = new Set(manifestPaths.map((p) => p.replace(/^\.\//, "")));
  expectedRegular.add("manifest.json");

  // Build the exact set of ancestor directories that must exist in the archive
  const expectedDirs = new Set(["."]);
  for (const f of expectedRegular) {
    let d = path.dirname(f);
    while (d && d !== ".") {
      expectedDirs.add(d);
      const parent = path.dirname(d);
      if (parent === d) break;
      d = parent;
    }
  }

  for (const line of result.stdout.split("\n").filter(Boolean)) {
    const mode = line[0];
    const memberRaw = extractTarMemberName(line);
    if (!memberRaw) throw new Error(`Archive listing contains unparseable entry: ${line.trim()}`);
    const member = memberRaw.replace(/^\.\//, "").replace(/\/$/, "");
    if (member === "" || member === ".") {
      if (mode !== "d") throw new Error(`Archive root entry must be a directory: ${line.trim()}`);
      continue;
    }

    const basename = path.basename(member);
    if (basename.startsWith("._")) throw new Error(`Archive contains unexpected extended-attribute file: ${member}`);

    if (mode === "d") {
      if (!expectedDirs.has(member)) {
        throw new Error(`Archive contains unexpected directory: ${member}`);
      }
      continue;
    }

    if (mode !== "-") throw new Error(`Archive contains non-regular-file entry: ${line.trim()}`);

    if (!expectedRegular.has(member)) {
      throw new Error(`Archive contains unlisted member: ${member}`);
    }
  }
}

export function planRestore({ archivePath, stateDir, workspace, homeDir = os.homedir() }) {
  const manifest = readBackupManifest({ archivePath });
  if (!manifest || !Array.isArray(manifest.files)) {
    throw new Error("Malformed manifest: missing files array");
  }
  if (manifest.version !== 1) {
    throw new Error("Malformed manifest: version must be 1");
  }
  if (typeof manifest.includeSecrets !== "boolean") {
    throw new Error("Malformed manifest: includeSecrets must be a boolean");
  }

  const seen = new Set();
  for (const { path: destPath, sha256 } of manifest.files) {
    if (!validateManifestPath(destPath)) throw new Error(`Invalid manifest path: ${destPath}`);
    if (seen.has(destPath)) throw new Error(`Duplicate manifest entry: ${destPath}`);
    if (!sha256) throw new Error(`Missing sha256 for ${destPath}`);
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error(`Invalid sha256 format for ${destPath}`);
    }
    seen.add(destPath);
  }

  validateArchiveMembers(archivePath, manifest.files.map((f) => f.path));

  if (manifest.files.length === 0) {
    return [];
  }

  const memberList = listBackupContents({ archivePath })
    .map((m) => m.replace(/^\.\//, ""))
    .filter((m) => !path.basename(m).startsWith("._"));
  const memberDupCheck = new Map();
  for (const m of memberList) {
    if (memberDupCheck.has(m)) throw new Error(`Duplicate archive member: ${m}`);
    memberDupCheck.set(m, true);
  }
  const memberSet = new Set(memberList);

  for (const { path: destPath } of manifest.files) {
    if (!memberSet.has(destPath)) {
      throw new Error(`Manifest references missing archive member: ${destPath}`);
    }
  }

  // Reject file-vs-directory conflicts across the complete resolved destination set
  const absDestSet = new Set();
  for (const { path: destPath } of manifest.files) {
    const absPath = mapDestToAbsolute({ destPath, stateDir, workspace, homeDir });
    if (!absPath) continue;
    const resolvedPath = path.resolve(absPath);
    for (const existing of absDestSet) {
      if (existing === resolvedPath) throw new Error(`Duplicate destination: ${resolvedPath}`);
      if (existing.startsWith(resolvedPath + path.sep) || resolvedPath.startsWith(existing + path.sep)) {
        throw new Error(`File-vs-directory conflict in destination set: ${existing} and ${resolvedPath}`);
      }
    }
    absDestSet.add(resolvedPath);
  }

  const extractPaths = manifest.files.map((f) => `./${f.path}`);
  const verifyDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-verify-"));
  try {
    const extractResult = spawnSync(
      "tar", ["-xzf", archivePath, "-C", verifyDir, "--no-recursion", ...extractPaths],
      { encoding: "utf8", env: TAR_ENV }
    );
    if (extractResult.status !== 0) {
      throw new Error(`Archive extraction failed: ${extractResult.stderr || extractResult.error}`);
    }

    const seenAbs = new Set();
    return manifest.files.map(({ path: destPath, sha256: archiveSha }) => {
      const srcPath = path.join(verifyDir, destPath);
      if (!fs.existsSync(srcPath)) throw new Error(`Archive member missing after extract: ${destPath}`);
      const srcStat = fs.lstatSync(srcPath);
      if (!srcStat.isFile()) throw new Error(`Archive member is not a regular file: ${destPath}`);

      const actualSha = crypto.createHash("sha256").update(fs.readFileSync(srcPath)).digest("hex");
      if (actualSha !== archiveSha) {
        throw new Error(`Checksum mismatch for ${destPath}: expected ${archiveSha}, got ${actualSha}`);
      }

      const absPath = mapDestToAbsolute({ destPath, stateDir, workspace, homeDir });
      if (!absPath) return null;

      const resolvedAbsPath = path.resolve(absPath);
      if (seenAbs.has(resolvedAbsPath)) throw new Error(`Duplicate destination: ${resolvedAbsPath}`);
      seenAbs.add(resolvedAbsPath);

      checkDestForSymlinks(absPath, [stateDir, workspace, path.join(homeDir, ".openclaw"), homeDir]);

      let archivedContent = fs.readFileSync(srcPath);
      let finalContent = archivedContent;
      if (!manifest.includeSecrets && fs.existsSync(absPath)) {
        const existingStat = fs.lstatSync(absPath);
        if (!existingStat.isFile()) throw new Error(`Destination is not a regular file: ${absPath}`);
        const existing = fs.readFileSync(absPath);
        const base = path.basename(absPath);
        const isJson = base.endsWith(".json");
        const isEnv = base === ".env" || base.startsWith(".env.") || base.endsWith(".env");
        if (isJson || isEnv) {
          finalContent = mergeExistingSecrets(existing, archivedContent, absPath);
        }
      }

      const finalSha = crypto.createHash("sha256").update(finalContent).digest("hex");

      let currentSha = null;
      let status;
      if (fs.existsSync(absPath)) {
        const existingStat = fs.lstatSync(absPath);
        if (!existingStat.isFile()) throw new Error(`Destination is not a regular file: ${absPath}`);
        currentSha = crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
        status = finalSha === currentSha ? "unchanged" : "overwrite";
      } else {
        status = "new";
      }
      return { archivePath: destPath, absPath, status, archiveSha, currentSha, finalContent, finalSha };
    }).filter(Boolean);
  } finally {
    fs.rmSync(verifyDir, { recursive: true, force: true });
  }
}

const BACKUP_FILENAME_RE = /^clawsub-backup-.+\.tar\.gz$/;
export const BACKUP_STALE_DAYS = 7;

export function listManagedBackups({ backupsDir }) {
  if (!fs.existsSync(backupsDir)) return [];
  let items;
  try { items = fs.readdirSync(backupsDir); } catch { return []; }
  return items
    .filter((f) => BACKUP_FILENAME_RE.test(f))
    .map((f) => {
      const p = path.join(backupsDir, f);
      try {
        const stat = fs.lstatSync(p);
        if (!stat.isFile()) return null;
        return { name: f, path: p, mtime: stat.mtime };
      } catch { return null; }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime);
}

export function validateKeep(keep) {
  const n = Number(keep);
  if (!Number.isInteger(n) || n < 1 || n > Number.MAX_SAFE_INTEGER) {
    throw new RangeError(`--keep must be a positive integer, got: ${keep}`);
  }
  return n;
}

export function pruneBackups({ backupsDir, keep = 7 }) {
  const safeKeep = validateKeep(keep);
  const all = listManagedBackups({ backupsDir });
  const toRemove = all.slice(safeKeep);
  const errors = [];
  for (const { path: p } of toRemove) {
    try { fs.rmSync(p); } catch (e) { errors.push({ path: p, error: e.message }); }
  }
  const removed = toRemove.length - errors.length;
  return { kept: all.length - removed, removed, errors };
}

export function getBackupStaleness({ backupsDir, now = new Date() }) {
  const all = listManagedBackups({ backupsDir });
  if (all.length === 0) return { hasBackup: false, ageDays: null };
  const ageMs = now.getTime() - all[0].mtime.getTime();
  return { hasBackup: true, ageDays: ageMs / (1000 * 60 * 60 * 24) };
}

const CRON_MARKER = "# clawsub-managed";

function shellEscape(str) {
  if (/[\r\n]/.test(str)) throw new Error(`Path contains line breaks, cannot encode for cron: ${str}`);
  return ("'" + str.replace(/'/g, "'\\''") + "'").replace(/%/g, "\\%");
}

export function buildCronLine({ schedule, nodePath, clawsubPath, keep, stateDir }) {
  const when = schedule === "weekly" ? "0 2 * * 0" : "0 2 * * *";
  const nodeQ = shellEscape(nodePath);
  const clawsubQ = shellEscape(clawsubPath);
  const stateDirPart = stateDir ? ` CLAWSUB_HOME=${shellEscape(stateDir)}` : "";
  return `${when}${stateDirPart} ${nodeQ} ${clawsubQ} backup --keep ${keep} ${CRON_MARKER}`;
}

export function scheduleBackup({ schedule, keep = 7, nodePath, clawsubPath, stateDir, dryRun = false, _spawnSync = spawnSync }) {
  const safeKeep = validateKeep(keep);
  const cronLine = buildCronLine({ schedule, nodePath, clawsubPath, keep: safeKeep, stateDir });
  if (dryRun) return { dryRun: true, cronLine };

  const listResult = _spawnSync("crontab", ["-l"], { encoding: "utf8" });
  const isNoCrontab = listResult.status !== 0 && /no crontab for/i.test(listResult.stderr || "");
  if (listResult.status !== 0 && !isNoCrontab) {
    throw new Error(`crontab -l failed: ${listResult.stderr || "read error"}`);
  }
  const existing = listResult.status === 0 ? listResult.stdout : "";
  const filtered = existing
    .split("\n")
    .filter((l) => !l.includes(CRON_MARKER))
    .join("\n")
    .trimEnd();
  const newCron = (filtered ? filtered + "\n" : "") + cronLine + "\n";

  const writeResult = _spawnSync("crontab", ["-"], { input: newCron, encoding: "utf8" });
  if (writeResult.status !== 0) throw new Error(`crontab write failed: ${writeResult.stderr || "write failed"}`);
  return { dryRun: false, cronLine };
}

export function restoreBackup({
  archivePath,
  stateDir,
  workspace,
  dryRun = false,
  homeDir = os.homedir(),
}) {
  const plan = planRestore({ archivePath, stateDir, workspace, homeDir });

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
    if (!safetyEntry) {
      throw new Error(`No safety snapshot entry for existing target: ${absPath}`);
    }
    if (safetyEntry.sha256 !== currentSha) {
      throw new Error(`File modified between safety snapshot and restore: ${absPath}`);
    }
  }

  if (toWrite.length === 0) {
    return { dryRun: false, plan, restored: [], safetyBackupPath: safety.outputPath };
  }

  const restored = [];
  for (const { absPath, finalContent } of toWrite) {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const writeDir = path.dirname(absPath);
    const tmpWriteDir = fs.mkdtempSync(path.join(writeDir, ".clawsub-tmp-"));
    try {
      const tmpWrite = path.join(tmpWriteDir, "content");
      fs.writeFileSync(tmpWrite, finalContent, { mode: 0o600 });
      fs.renameSync(tmpWrite, absPath);
    } finally {
      fs.rmSync(tmpWriteDir, { recursive: true, force: true });
    }
    restored.push(absPath);
  }

  return { dryRun: false, plan, restored, safetyBackupPath: safety.outputPath };
}
