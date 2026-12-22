import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const PLUGIN_DIR = process.env.VEXEL_PLUGIN_DIR || process.cwd();
const DATA_DIR = path.join(PLUGIN_DIR, ".data");
const BACKUPS_DIR = path.join(DATA_DIR, "backups");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const LOCK_FILE = path.join(DATA_DIR, "state.lock");
const COMPARE_DIR = path.join(PLUGIN_DIR, ".cache", "compare");
const BACKUP_MARKER_FILE = ".vexel-backup-run.json";

const STREAM_BUF_SIZE = 256 * 1024;
const LOCK_TTL_MS = 30_000;
const MAX_COMPARE_FILES = 64;
const MAX_WINDOWS_BACKUP_ROOT_CHARS = 200;
const PLUGIN_VERSION = "2.1.0";
const IS_WIN = process.platform === "win32";
const OWNER_ID = `${process.pid}:${crypto.randomUUID()}`;

const DEFAULT_IGNORE_GLOBS = [
  "**/.git/**",
  "**/.svn/**",
  "**/.DS_Store",
  "**/Thumbs.db",
  "**/desktop.ini",
  "**/*.tmp",
  "**/*.crdownload",
  "**/*.part",
  "**/~$*",
  "**/node_modules/**",
  "**/.vscode/**",
  "**/.idea/**",
  "**/.hg/**",
  "**/__pycache__/**",
];

const VISUAL_EXTS = new Set([
  "png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "tga", "tif", "tiff", "exr", "psd", "psb",
]);

const MIME_BY_EXT = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  tga: "image/x-tga",
  tif: "image/tiff",
  tiff: "image/tiff",
  exr: "image/x-exr",
  psd: "image/vnd.adobe.photoshop",
  psb: "image/vnd.adobe.photoshop",
};

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BACKUPS_DIR, { recursive: true });
fs.mkdirSync(COMPARE_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Path safety, normalization, symlink guards, and case-folding helpers
// ---------------------------------------------------------------------------

function stripExtendedPrefix(p) {
  let s = String(p ?? "");
  if (IS_WIN) {
    if (s.startsWith("\\\\?\\UNC\\")) return "\\\\" + s.slice(8);
    if (s.startsWith("\\\\?\\")) return s.slice(4);
  }
  return s;
}

function normalizeOsPath(raw) {
  const trimmed = String(raw ?? "").trim().replace(/^"+|"+$/g, "");
  if (!IS_WIN) return trimmed;
  const replaced = trimmed.replace(/\//g, "\\");
  if (replaced.startsWith("\\\\?\\")) return replaced;
  if (replaced.startsWith("\\\\")) return `\\\\?\\UNC\\${replaced.slice(2)}`;
  if (replaced.length >= 2 && replaced[1] === ":" && replaced.length > 220) {
    return `\\\\?\\${replaced}`;
  }
  return replaced;
}

function displayCleanPath(p) {
  return stripExtendedPrefix(p);
}

function joinNormalized(root, rel) {
  const cleanRoot = displayCleanPath(root).replace(/[\\/]+$/, "");
  const cleanRel = String(rel ?? "")
    .replace(/^[\\/]+/, "")
    .replace(/[\\/]+/g, IS_WIN ? "\\" : "/");
  if (!cleanRel) return normalizeOsPath(cleanRoot);
  return normalizeOsPath(`${cleanRoot}${IS_WIN ? "\\" : "/"}${cleanRel}`);
}

function targetRootKey(raw) {
  const clean = displayCleanPath(normalizeOsPath(raw));
  if (IS_WIN) return clean.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  return clean.replace(/\/+$/, "");
}

function extractFolderBaseName(raw) {
  const clean = displayCleanPath(raw).trim().replace(/[\\/]+$/, "");
  if (!clean) return "";
  const parts = clean.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function defaultRuleName(localRoot, targetRoot, subpathFilter) {
  const l = extractFolderBaseName(localRoot) || "本地目录";
  const t = extractFolderBaseName(targetRoot) || "NAS";
  const base = l === t ? l : `${l} → ${t}`;
  return subpathFilter ? `${base} (${subpathFilter})` : base;
}

function sanitizeRelSubpath(rel) {
  const norm = String(rel ?? "").replace(/\\/g, "/");
  const out = [];
  for (const seg of norm.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === ".." || seg.includes("\0") || seg.includes(":")) {
      throw new Error(`unsafe relative path '${rel}'`);
    }
    out.push(seg);
  }
  if (out.length === 0) throw new Error("empty relative path");
  return out.join("/");
}

function normalizeSubpathFilter(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || trimmed === "." || trimmed === "/" || trimmed === "\\") return "";
  return sanitizeRelSubpath(trimmed);
}

function lexicalValidateAbsPath(raw, forbidUnc, label) {
  const trimmed = String(raw ?? "").trim().replace(/^"+|"+$/g, "");
  if (!trimmed) throw new Error(`${label}不能为空`);
  if (trimmed.includes("\0")) throw new Error(`${label}包含非法空字符`);

  if (IS_WIN) {
    let s = trimmed.replace(/\//g, "\\");
    if (s.startsWith("\\\\.\\")) throw new Error(`${label}不能使用 Windows 设备路径`);
    if (s.startsWith("\\\\?\\UNC\\")) s = "\\\\" + s.slice(8);
    else if (s.startsWith("\\\\?\\")) s = s.slice(4);

    if (s.startsWith("\\\\")) {
      if (forbidUnc) throw new Error(`${label}不能使用 UNC 网络路径，请选择本地磁盘目录`);
      const segs = s.slice(2).split("\\").filter(Boolean);
      if (segs.length < 2) throw new Error(`${label}必须包含完整的共享名（例如 \\\\Server\\Share）`);
      for (const seg of segs) {
        if (seg === "." || seg === "..") throw new Error(`${label}不允许包含 '.' 或 '..' 路径段`);
      }
      return `\\\\${segs.join("\\")}`;
    }

    if (!/^[A-Za-z]:\\/.test(s)) {
      throw new Error(`${label}必须是绝对路径（例如 D:\\ArtDelivery 或 \\\\Server\\Share\\UI）`);
    }
    const drive = s.slice(0, 2);
    const segs = s.slice(3).split("\\").filter(Boolean);
    if (segs.length === 0) throw new Error(`${label}不能直接设置为磁盘根目录（如 ${drive}\\）`);
    for (const seg of segs) {
      if (seg === "." || seg === "..") throw new Error(`${label}不允许包含 '.' 或 '..' 路径段`);
    }
    return `${drive}\\${segs.join("\\")}`;
  }

  if (!trimmed.startsWith("/")) throw new Error(`${label}必须是绝对路径`);
  const segs = trimmed.split("/").filter(Boolean);
  if (segs.length === 0) throw new Error(`${label}不能直接设置为根目录 '/'`);
  for (const seg of segs) {
    if (seg === "." || seg === "..") throw new Error(`${label}不允许包含 '.' 或 '..' 路径段`);
  }
  return `/${segs.join("/")}`;
}

function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return null;
    throw err;
  }
}

function canonicalizeWithExistingAncestor(p) {
  let cur = p;
  const tail = [];
  for (;;) {
    try {
      fs.lstatSync(cur);
      let canon = fs.realpathSync(cur);
      for (let i = tail.length - 1; i >= 0; i--) {
        canon = joinNormalized(canon, tail[i]);
      }
      return canon;
    } catch (err) {
      if (err && err.code === "ENOENT") {
        const parent = path.dirname(cur);
        const name = path.basename(cur);
        if (!parent || parent === cur || !name) {
          throw new Error(`路径不可访问或不存在: ${displayCleanPath(p)}`);
        }
        tail.push(name);
        cur = parent;
        continue;
      }
      throw err;
    }
  }
}

function comparablePath(p) {
  let resolved;
  try {
    resolved = canonicalizeWithExistingAncestor(p);
  } catch {
    resolved = p;
  }
  const clean = displayCleanPath(resolved);
  return IS_WIN
    ? clean.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase()
    : clean.replace(/\/+$/, "");
}

function pathsOverlap(a, b) {
  const ac = comparablePath(a);
  const bc = comparablePath(b);
  if (!ac || !bc) return false;
  const sep = IS_WIN ? "\\" : "/";
  return ac === bc || ac.startsWith(`${bc}${sep}`) || bc.startsWith(`${ac}${sep}`);
}

function verifyNoSymlinkComponents(p) {
  const clean = displayCleanPath(p);
  const sep = IS_WIN ? "\\" : "/";
  let acc = "";
  let parts = [];

  if (IS_WIN) {
    const win = clean.replace(/\//g, "\\");
    if (win.startsWith("\\\\")) {
      const segs = win.slice(2).split("\\").filter(Boolean);
      if (segs.length < 2) return;
      acc = `\\\\${segs[0]}\\${segs[1]}`;
      parts = segs.slice(2);
    } else if (/^[A-Za-z]:\\/.test(win)) {
      acc = win.slice(0, 3);
      parts = win.slice(3).split("\\").filter(Boolean);
    } else {
      return;
    }
  } else {
    acc = "/";
    parts = clean.split("/").filter(Boolean);
  }

  for (const seg of parts) {
    acc = acc.endsWith(sep) ? `${acc}${seg}` : `${acc}${sep}${seg}`;
    const normAcc = normalizeOsPath(acc);
    let st;
    try {
      st = fs.lstatSync(normAcc);
    } catch (err) {
      if (err && err.code === "ENOENT") break;
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw new Error(`路径包含符号链接或目录联接点，已拒绝访问: ${displayCleanPath(acc)}`);
    }
  }
}

function verifyScopedNoSymlink(root, target) {
  verifyNoSymlinkComponents(root);
  verifyNoSymlinkComponents(target);
}

function createDirAllSafe(root, dir) {
  verifyNoSymlinkComponents(root);
  const cleanRoot = displayCleanPath(root).replace(/[\\/]+$/, "");
  const cleanDir = displayCleanPath(dir).replace(/[\\/]+$/, "");
  const sep = IS_WIN ? "\\" : "/";

  let relSuffix = "";
  if (IS_WIN) {
    const rLow = cleanRoot.replace(/\//g, "\\").toLowerCase();
    const dNorm = cleanDir.replace(/\//g, "\\");
    const dLow = dNorm.toLowerCase();
    if (dLow === rLow) relSuffix = "";
    else if (dLow.startsWith(`${rLow}\\`)) relSuffix = dNorm.slice(rLow.length + 1);
    else throw new Error(`待创建目录不在受控根目录之内: ${cleanDir}`);
  } else {
    if (cleanDir === cleanRoot) relSuffix = "";
    else if (cleanDir.startsWith(`${cleanRoot}/`)) relSuffix = cleanDir.slice(cleanRoot.length + 1);
    else throw new Error(`待创建目录不在受控根目录之内: ${cleanDir}`);
  }

  const normRoot = normalizeOsPath(cleanRoot);
  if (!fs.existsSync(normRoot)) fs.mkdirSync(normRoot, { recursive: true });
  const rootSt = fs.lstatSync(normRoot);
  if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) {
    throw new Error(`受控根目录非法或为符号链接: ${cleanRoot}`);
  }
  if (!relSuffix) return;

  let cur = normRoot;
  for (const seg of relSuffix.split(/[\\/]/).filter(Boolean)) {
    if (seg === "." || seg === "..") throw new Error(`非法目录段 '${seg}': ${cleanDir}`);
    cur = joinNormalized(cur, seg);
    const st = lstatOrNull(cur);
    if (st) {
      if (st.isSymbolicLink()) {
        throw new Error(`目标目录含符号链接或目录联接点，已拒绝: ${displayCleanPath(cur)}`);
      }
      if (!st.isDirectory()) throw new Error(`路径组件不是目录: ${displayCleanPath(cur)}`);
      continue;
    }
    try {
      fs.mkdirSync(cur);
    } catch (err) {
      if (!err || err.code !== "EEXIST") throw err;
    }
    const post = fs.lstatSync(cur);
    if (post.isSymbolicLink() || !post.isDirectory()) {
      throw new Error(`新建目录异常或被替换为符号链接: ${displayCleanPath(cur)}`);
    }
  }
}

function validateLocalRoot(raw) {
  const clean = lexicalValidateAbsPath(raw, true, "本地源目录");
  const norm = normalizeOsPath(clean);
  verifyNoSymlinkComponents(norm);
  const st = lstatOrNull(norm);
  if (!st) throw new Error(`本地源目录不存在: ${clean}`);
  if (st.isSymbolicLink()) throw new Error("本地源目录是符号链接或目录联接点，已拒绝");
  if (!st.isDirectory()) throw new Error(`本地源路径不是目录: ${clean}`);
  if (pathsOverlap(norm, DATA_DIR)) {
    throw new Error("本地源目录不能与插件本地数据目录相同或互相嵌套");
  }
  return { clean, norm };
}

function validateTargetRoot(raw, wsRoot) {
  const clean = lexicalValidateAbsPath(raw, false, "目标 NAS 目录");
  const norm = normalizeOsPath(clean);
  verifyNoSymlinkComponents(norm);
  if (pathsOverlap(norm, wsRoot)) {
    throw new Error("目标 NAS 目录不能与本地源工作区目录相同或互相嵌套");
  }
  if (pathsOverlap(norm, DATA_DIR)) {
    throw new Error("目标 NAS 目录不能与插件本地数据目录相同或互相嵌套");
  }
  return { clean, norm };
}

function validateBackupDir(raw, wsRoot, targetRoot) {
  const clean = lexicalValidateAbsPath(raw, true, "自定义备份目录");
  if (IS_WIN && clean.length > MAX_WINDOWS_BACKUP_ROOT_CHARS) {
    throw new Error(`自定义备份目录路径过长（>${MAX_WINDOWS_BACKUP_ROOT_CHARS} 字符），请选用更短的本地目录`);
  }
  const norm = normalizeOsPath(clean);
  verifyNoSymlinkComponents(norm);
  if (pathsOverlap(norm, wsRoot)) {
    throw new Error("自定义备份目录不能与本地源工作区目录相同或互相嵌套");
  }
  if (pathsOverlap(norm, targetRoot)) {
    throw new Error("自定义备份目录不能与目标 NAS 目录相同或互相嵌套");
  }
  if (pathsOverlap(norm, DATA_DIR)) {
    throw new Error("自定义备份目录不能与插件本地数据目录相同或互相嵌套");
  }
  return { clean, norm };
}

function safeWorkspaceDirName(workspaceId) {
  const raw = String(workspaceId ?? "");
  const prefix = raw
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .slice(0, 32)
    .replace(/^_+|_+$/g, "") || "ws";
  const digest = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 12);
  return `${prefix}_${digest}`;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isTransientLockErr(err) {
  return Boolean(IS_WIN && err && (err.code === "EBUSY" || err.code === "EPERM" || err.code === "EACCES"));
}

function renameWithRetry(from, to) {
  const delays = [50, 150, 300];
  let lastErr;
  for (let i = 0; i <= delays.length; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (i < delays.length && isTransientLockErr(err)) {
        lastErr = err;
        sleepSync(delays[i]);
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error("rename failed");
}

function syncDataIgnoreUnsupported(fd) {
  try {
    fs.fsyncSync(fd);
  } catch (err) {
    if (err && (err.code === "EINVAL" || err.code === "ENOTSUP" || err.code === "EPERM")) return;
    throw err;
  }
}

function sha256FileStream(filePath) {
  const fd = fs.openSync(filePath, "r");
  const hash = crypto.createHash("sha256");
  const buf = Buffer.allocUnsafe(STREAM_BUF_SIZE);
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, STREAM_BUF_SIZE, null);
      if (n === 0) break;
      hash.update(n === STREAM_BUF_SIZE ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function isVisualRel(rel) {
  const ext = path.extname(rel).replace(/^\./, "").toLowerCase();
  return VISUAL_EXTS.has(ext);
}

function foldRelPath(rel) {
  return rel.split("/").map((s) => s.toLowerCase()).join("/");
}

function classifyCaseMismatch(localRel, remoteRel) {
  const l = localRel.split("/");
  const r = remoteRel.split("/");
  if (l.length !== r.length || l.length === 0) return "directory";
  for (let i = 0; i < l.length - 1; i++) {
    if (l[i] !== r[i]) return "directory";
  }
  return "filename";
}

function globToRegExp(pattern) {
  let re = "^";
  const p = pattern.replace(/\\/g, "/");
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === "*") {
      if (p[i + 1] === "*") {
        if (p[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      re += "\\" + ch;
    } else {
      re += ch;
    }
  }
  re += "$";
  return new RegExp(re, IS_WIN ? "i" : "");
}

function buildIgnoreMatcher(globs) {
  const list = Array.isArray(globs) && globs.length > 0 ? globs : DEFAULT_IGNORE_GLOBS;
  const regexes = list
    .map((s) => String(s ?? "").trim())
    .filter(Boolean)
    .map(globToRegExp);
  const matchesAny = (s) => regexes.some((rx) => rx.test(s));
  return {
    isIgnoredDir(relDir) {
      return matchesAny(relDir) || matchesAny(`${relDir}/__probe__`);
    },
    isIgnoredRel(relPath) {
      if (matchesAny(relPath)) return true;
      const parts = relPath.split("/");
      let acc = "";
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        if (this.isIgnoredDir(acc)) return true;
      }
      return false;
    },
  };
}

function inSubpathFilter(rel, filter) {
  if (!filter) return true;
  return rel === filter || rel.startsWith(`${filter}/`);
}

function makeTmpRelPath(relPath, shortId, suffix) {
  const pos = relPath.lastIndexOf("/");
  if (pos >= 0) {
    return `${relPath.slice(0, pos)}/.${relPath.slice(pos + 1)}.${shortId}${suffix}`;
  }
  return `.${relPath}.${shortId}${suffix}`;
}

function isReadOnlyStat(st) {
  // Windows and POSIX readonly bit check (owner write bit clear)
  return (st.mode & 0o200) === 0;
}

// ---------------------------------------------------------------------------
// Persistent JSON state with cross-process advisory lock
// ---------------------------------------------------------------------------

function emptyState() {
  return {
    schemaVersion: 2,
    rules: [],
    targets: {},
    baselines: {},
    runs: [],
    runItems: {},
    journal: {},
  };
}

function acquireStateLock() {
  const deadline = Date.now() + 5000;
  for (;;) {
    const now = Date.now();
    try {
      const fd = fs.openSync(LOCK_FILE, "wx");
      fs.writeFileSync(
        fd,
        JSON.stringify({ ownerId: OWNER_ID, pid: process.pid, expiresMs: now + LOCK_TTL_MS }),
      );
      fs.closeSync(fd);
      return;
    } catch (err) {
      if (err && err.code === "EEXIST") {
        try {
          const info = JSON.parse(fs.readFileSync(LOCK_FILE, "utf8"));
          if (!info.expiresMs || info.expiresMs <= now) {
            fs.rmSync(LOCK_FILE, { force: true });
            continue;
          }
        } catch {
          fs.rmSync(LOCK_FILE, { force: true });
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error("NAS 推送状态文件正被另一进程占用，请稍后重试");
        }
        sleepSync(40);
        continue;
      }
      throw err;
    }
  }
}

function releaseStateLock() {
  try {
    const info = JSON.parse(fs.readFileSync(LOCK_FILE, "utf8"));
    if (info.ownerId === OWNER_ID) fs.rmSync(LOCK_FILE, { force: true });
  } catch {
    // ignore
  }
}

function loadState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return {
      schemaVersion: Number(parsed.schemaVersion || 1),
      rules: Array.isArray(parsed.rules) ? parsed.rules : [],
      targets: parsed.targets || {},
      baselines: parsed.baselines || {},
      runs: Array.isArray(parsed.runs) ? parsed.runs : [],
      runItems: parsed.runItems || {},
      journal: parsed.journal || {},
    };
  } catch {
    return emptyState();
  }
}

function saveState(state) {
  const tmp = `${STATE_FILE}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, JSON.stringify(state, null, 2));
    syncDataIgnoreUnsupported(fd);
  } finally {
    fs.closeSync(fd);
  }
  renameWithRetry(tmp, STATE_FILE);
}

function withState(fn) {
  acquireStateLock();
  try {
    const st = loadState();
    const res = fn(st);
    saveState(st);
    return res;
  } finally {
    releaseStateLock();
  }
}

function readState() {
  return loadState();
}

function baselineBucketKey(scopeId, tkey) {
  return `${scopeId}::${tkey}`;
}

function journalKey(runId, relPath) {
  return `${runId}::${relPath}`;
}

function migrateLegacyTargetsInState(st, workspacesHint) {
  const wsMap = new Map();
  if (Array.isArray(workspacesHint)) {
    for (const w of workspacesHint) {
      if (w && w.id) wsMap.set(String(w.id), w);
    }
  }
  let changed = false;
  if (!Array.isArray(st.rules)) {
    st.rules = [];
    changed = true;
  }

  for (const [wsId, t] of Object.entries(st.targets || {})) {
    if (!t || !t.targetRoot) {
      delete st.targets[wsId];
      changed = true;
      continue;
    }
    const ruleId = `rule_${wsId}`;
    const ws = wsMap.get(wsId);
    const prevRun = (st.runs || []).find((r) => r.workspaceId === wsId);
    const localRoot = ws?.rootPath ? displayCleanPath(ws.rootPath) : "";
    const localLabel = ws?.name || extractFolderBaseName(localRoot) || prevRun?.workspaceName || wsId;
    const targetLabel = extractFolderBaseName(t.targetRoot) || "NAS";
    const subpath = t.subpathFilter || "";
    const baseName = localLabel === targetLabel ? localLabel : `${localLabel} → ${targetLabel}`;
    const ruleName = subpath ? `${baseName} (${subpath})` : baseName;

    if (!st.rules.some((r) => r.id === ruleId)) {
      st.rules.push({
        id: ruleId,
        name: ruleName,
        workspaceId: wsId,
        localRoot,
        targetRoot: t.targetRoot,
        subpathFilter: subpath,
        backupBeforeOverwrite: t.backupBeforeOverwrite !== false,
        customBackupDir: t.customBackupDir || "",
        ignoreGlobs: Array.isArray(t.ignoreGlobs) ? t.ignoreGlobs : [],
        createdMs: t.updatedMs || Date.now(),
        updatedMs: t.updatedMs || Date.now(),
      });
    }

    const legacyPrefix = `${wsId}::`;
    for (const k of Object.keys(st.baselines || {})) {
      if (k.startsWith(legacyPrefix)) {
        const suffix = k.slice(legacyPrefix.length);
        const nextKey = baselineBucketKey(ruleId, suffix);
        st.baselines[nextKey] = { ...(st.baselines[nextKey] || {}), ...(st.baselines[k] || {}) };
        delete st.baselines[k];
      }
    }

    for (const run of st.runs || []) {
      if (!run.ruleId && run.workspaceId === wsId) {
        run.ruleId = ruleId;
        if (!run.ruleName) run.ruleName = ruleName;
        if (!run.localRoot && localRoot) run.localRoot = localRoot;
      }
    }

    for (const j of Object.values(st.journal || {})) {
      if (!j.ruleId && j.workspaceId === wsId) {
        j.ruleId = ruleId;
      }
    }

    delete st.targets[wsId];
    changed = true;
  }

  for (const rule of st.rules) {
    if (!rule.localRoot && rule.workspaceId && wsMap.has(rule.workspaceId)) {
      const ws = wsMap.get(rule.workspaceId);
      if (ws?.rootPath) {
        rule.localRoot = displayCleanPath(ws.rootPath);
        changed = true;
      }
    }
  }

  if (st.schemaVersion !== 2) {
    st.schemaVersion = 2;
    changed = true;
  }
  return changed;
}

function resolveRuleFromState(st, params) {
  const ruleId = String(params.ruleId || "").trim();
  const wsId = String(params.workspaceId || "").trim();
  if (ruleId) {
    const found = (st.rules || []).find((r) => r.id === ruleId);
    if (!found) throw new Error(`未找到推送规则: ${ruleId}`);
    return { ...found, baselineScopeId: found.id };
  }
  if (wsId) {
    const found = (st.rules || []).find((r) => r.workspaceId === wsId);
    if (found) return { ...found, baselineScopeId: found.id };
    const legacy = (st.targets || {})[wsId];
    if (legacy) {
      return {
        id: `rule_${wsId}`,
        name: defaultRuleName(params.workspaceRoot || wsId, legacy.targetRoot, legacy.subpathFilter),
        workspaceId: wsId,
        localRoot: displayCleanPath(params.workspaceRoot || ""),
        targetRoot: legacy.targetRoot,
        subpathFilter: legacy.subpathFilter || "",
        backupBeforeOverwrite: legacy.backupBeforeOverwrite !== false,
        customBackupDir: legacy.customBackupDir || "",
        ignoreGlobs: Array.isArray(legacy.ignoreGlobs) ? legacy.ignoreGlobs : [],
        baselineScopeId: wsId,
      };
    }
  }
  throw new Error("尚未选择或绑定 NAS 推送规则");
}

function enrichRuleWithLastRun(rule, runs) {
  const latest = (runs || []).find(
    (r) => r.ruleId === rule.id || (!r.ruleId && rule.workspaceId && r.workspaceId === rule.workspaceId),
  );
  return {
    ...rule,
    lastRun: latest
      ? {
          id: latest.id,
          status: latest.status,
          createdMs: latest.createdMs,
          addedCount: latest.addedCount,
          updatedCount: latest.updatedCount,
          conflictBlockedCount: latest.conflictBlockedCount,
          failedCount: latest.failedCount,
          totalBytesTransferred: latest.totalBytesTransferred,
          durationMs: latest.durationMs,
        }
      : null,
  };
}

// ---------------------------------------------------------------------------
// Writable & reachability probes
// ---------------------------------------------------------------------------

function runDualWriteProbe(dir) {
  const uid = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const probeA = joinNormalized(dir, `.vexel_write_probe_${uid}_a.tmp`);
  const probeB = joinNormalized(dir, `.vexel_write_probe_${uid}_b.tmp`);
  try {
    let fd = fs.openSync(probeA, "w");
    try {
      fs.writeFileSync(fd, "1");
      syncDataIgnoreUnsupported(fd);
    } finally {
      fs.closeSync(fd);
    }
    fd = fs.openSync(probeB, "w");
    try {
      fs.writeFileSync(fd, "0");
    } finally {
      fs.closeSync(fd);
    }
    renameWithRetry(probeA, probeB);
    fs.unlinkSync(probeB);
  } catch (err) {
    try { fs.unlinkSync(probeA); } catch {}
    try { fs.unlinkSync(probeB); } catch {}
    throw err;
  }
}

function probeCaseInsensitive(dir) {
  if (IS_WIN) return true;
  const uid = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const lower = joinNormalized(dir, `.vexel_case_probe_${uid}.tmp`);
  const upper = joinNormalized(dir, `.VEXEL_CASE_PROBE_${uid}.tmp`);
  try {
    fs.writeFileSync(lower, "1");
    const hit = lstatOrNull(upper) !== null;
    fs.unlinkSync(lower);
    return hit;
  } catch {
    try { fs.unlinkSync(lower); } catch {}
    return false;
  }
}

function checkNasWritable(rawPath) {
  const started = Date.now();
  const fail = (norm, online, exists, isDir, error) => ({
    online,
    exists,
    canCreateDir: false,
    writable: false,
    caseInsensitive: IS_WIN,
    isDir,
    latencyMs: Date.now() - started,
    normalizedPath: norm,
    error,
  });

  let clean;
  try {
    clean = lexicalValidateAbsPath(rawPath, false, "目标 NAS 目录");
  } catch (err) {
    return fail(String(rawPath ?? "").trim(), false, false, false, String(err.message || err));
  }
  const norm = normalizeOsPath(clean);
  try {
    verifyNoSymlinkComponents(norm);
  } catch (err) {
    return fail(clean, true, true, false, String(err.message || err));
  }

  let st;
  try {
    st = fs.lstatSync(norm);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      let ancestor = path.dirname(norm);
      while (ancestor && ancestor !== path.dirname(ancestor)) {
        const ast = lstatOrNull(ancestor);
        if (ast) {
          if (ast.isSymbolicLink() || !ast.isDirectory()) {
            return fail(clean, false, false, false, `祖先路径不是有效目录: ${displayCleanPath(ancestor)}`);
          }
          try {
            fs.readdirSync(ancestor);
          } catch (re) {
            return fail(clean, false, false, false, `目标目录尚未创建，且祖先不可读: ${re.message}`);
          }
          try {
            runDualWriteProbe(ancestor);
            return {
              online: true,
              exists: false,
              canCreateDir: true,
              writable: true,
              caseInsensitive: probeCaseInsensitive(ancestor),
              isDir: false,
              latencyMs: Date.now() - started,
              normalizedPath: clean,
              error: null,
            };
          } catch (we) {
            return fail(clean, true, false, false, `目标目录尚未创建，且最近祖先不可写: ${we.message}`);
          }
        }
        ancestor = path.dirname(ancestor);
      }
      return fail(clean, false, false, false, "目标 NAS 共享离线、凭据失效或不可达");
    }
    return fail(clean, false, false, false, `目标 NAS 目录离线或不可达: ${err.message}`);
  }

  if (st.isSymbolicLink()) return fail(clean, true, true, false, "目标路径是符号链接或目录联接点，已拒绝");
  if (!st.isDirectory()) return fail(clean, true, true, false, "目标路径不是目录");
  try {
    fs.readdirSync(norm);
  } catch (err) {
    return fail(clean, false, true, true, `目标目录不可读: ${err.message}`);
  }
  try {
    runDualWriteProbe(norm);
    return {
      online: true,
      exists: true,
      canCreateDir: false,
      writable: true,
      caseInsensitive: probeCaseInsensitive(norm),
      isDir: true,
      latencyMs: Date.now() - started,
      normalizedPath: clean,
      error: null,
    };
  } catch (err) {
    return fail(clean, true, true, true, `原子覆盖可写性校验失败（请检查创建/写入/重命名/删除权限）: ${err.message}`);
  }
}

function ensureTargetReachable(normTarget) {
  verifyNoSymlinkComponents(normTarget);
  const st = lstatOrNull(normTarget);
  if (st) {
    if (st.isSymbolicLink()) throw new Error("目标 NAS 目录是符号链接或目录联接点，已拒绝");
    if (!st.isDirectory()) throw new Error("目标 NAS 路径不是目录");
    fs.readdirSync(normTarget);
    return { targetExists: true, caseInsensitive: probeCaseInsensitive(normTarget) };
  }
  let ancestor = path.dirname(normTarget);
  while (ancestor && ancestor !== path.dirname(ancestor)) {
    const ast = lstatOrNull(ancestor);
    if (ast) {
      if (ast.isSymbolicLink() || !ast.isDirectory()) {
        throw new Error(`目标 NAS 祖先路径非法: ${displayCleanPath(ancestor)}`);
      }
      fs.readdirSync(ancestor);
      runDualWriteProbe(ancestor);
      return { targetExists: false, caseInsensitive: probeCaseInsensitive(ancestor) };
    }
    ancestor = path.dirname(ancestor);
  }
  throw new Error("目标 NAS 共享离线、凭据失效或不可达");
}

// ---------------------------------------------------------------------------
// Journal recovery
// ---------------------------------------------------------------------------

function recoverJournalsForTarget(scopeId, normTarget, tkey) {
  const snapshot = readState();
  const entries = Object.values(snapshot.journal).filter(
    (j) => (j.ruleId || j.workspaceId) === scopeId && j.targetRootKey === tkey,
  );
  if (entries.length === 0) return 0;
  try {
    ensureTargetReachable(normTarget);
  } catch {
    return 0;
  }

  let recovered = 0;
  withState((st) => {
    const bkey = baselineBucketKey(scopeId, tkey);
    for (const j of entries) {
      const jk = journalKey(j.runId, j.relPath);
      let safeTmp, safeRel, safeRemote;
      try {
        safeTmp = sanitizeRelSubpath(j.tmpRelPath);
        safeRel = sanitizeRelSubpath(j.relPath);
        safeRemote = sanitizeRelSubpath(j.remoteTargetRel);
      } catch {
        delete st.journal[jk];
        continue;
      }

      const tmpPath = joinNormalized(normTarget, safeTmp);
      const desiredPath = joinNormalized(normTarget, safeRel);
      const remoteOldPath = joinNormalized(normTarget, safeRemote);
      const oldTmpPath = j.oldTmpRelPath
        ? joinNormalized(normTarget, sanitizeRelSubpath(j.oldTmpRelPath))
        : null;

      const tmpSt = lstatOrNull(tmpPath);
      if (tmpSt && !tmpSt.isSymbolicLink() && tmpSt.isFile()) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          continue;
        }
      }

      const dSt = lstatOrNull(desiredPath);
      if (dSt && !dSt.isSymbolicLink() && dSt.isFile()) {
        const sha = sha256FileStream(desiredPath);
        if (sha === j.expectedNewSha256) {
          if (oldTmpPath) {
            try { fs.unlinkSync(oldTmpPath); } catch {}
          }
          if (!st.baselines[bkey]) st.baselines[bkey] = {};
          st.baselines[bkey][j.relPath] = {
            syncedHash: sha,
            localSize: j.localSize,
            localMtimeMs: j.localMtimeMs,
            remoteSize: dSt.size,
            remoteMtimeMs: Math.trunc(dSt.mtimeMs),
            syncedMs: Date.now(),
          };
          delete st.journal[jk];
          recovered++;
          continue;
        }
      }

      if (j.stage === "old_parked" && !lstatOrNull(desiredPath) && !lstatOrNull(remoteOldPath) && oldTmpPath) {
        if (lstatOrNull(oldTmpPath)) {
          try {
            renameWithRetry(oldTmpPath, remoteOldPath);
          } catch {
            continue;
          }
        }
      } else if (oldTmpPath && (lstatOrNull(desiredPath) || lstatOrNull(remoteOldPath))) {
        try { fs.unlinkSync(oldTmpPath); } catch {}
      }

      delete st.journal[jk];
      recovered++;
    }
  });
  return recovered;
}

// ---------------------------------------------------------------------------
// Directory scan & 3-way baseline planner
// ---------------------------------------------------------------------------

function scanTree(baseRoot, subpathFilter, matcher) {
  const files = new Map();
  let skippedSymlinks = 0;

  const scanRoot = subpathFilter ? joinNormalized(baseRoot, subpathFilter) : baseRoot;
  const rootSt = lstatOrNull(scanRoot);
  if (!rootSt) return { files, skippedSymlinks };
  if (rootSt.isSymbolicLink()) return { files, skippedSymlinks: 1 };
  if (!rootSt.isDirectory()) return { files, skippedSymlinks };

  const stack = [{ abs: scanRoot, rel: subpathFilter }];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const childRel = cur.rel ? `${cur.rel}/${ent.name}` : ent.name;
      const childAbs = joinNormalized(baseRoot, childRel);
      const st = lstatOrNull(childAbs);
      if (!st) continue;
      if (st.isSymbolicLink()) {
        skippedSymlinks++;
        continue;
      }
      if (st.isDirectory()) {
        if (!matcher.isIgnoredDir(childRel)) {
          stack.push({ abs: childAbs, rel: childRel });
        }
        continue;
      }
      if (!st.isFile()) continue;
      if (matcher.isIgnoredRel(childRel)) continue;
      files.set(childRel, {
        absPath: childAbs,
        size: st.size,
        mtimeMs: Math.trunc(st.mtimeMs),
      });
    }
  }
  return { files, skippedSymlinks };
}

function resolveActualCasing(root, segs) {
  let cur = root;
  const matched = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const want = seg.toLowerCase();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch (err) {
      if (err && err.code === "ENOENT") return null;
      throw err;
    }
    let exact = null;
    let fold = null;
    for (const ent of entries) {
      if (ent.name === seg) {
        if (ent.isSymbolicLink()) throw new Error(`路径包含符号链接或目录联接点，已拒绝: ${ent.name}`);
        exact = ent.name;
        break;
      }
      if (!fold && ent.name.toLowerCase() === want) {
        if (ent.isSymbolicLink()) throw new Error(`路径包含符号链接或目录联接点，已拒绝: ${ent.name}`);
        fold = ent.name;
      }
    }
    const chosen = exact || fold;
    if (!chosen) return null;
    cur = joinNormalized(cur, chosen);
    if (i + 1 < segs.length) {
      const st = lstatOrNull(cur);
      if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
    }
    matched.push(chosen);
  }
  return matched.join("/");
}

function findRemoteCaseMatchSingleLayer(root, relPath, caseInsensitive) {
  const segs = relPath.split("/").filter(Boolean);
  if (segs.length === 0) return null;
  const exactAbs = joinNormalized(root, relPath);
  const st = lstatOrNull(exactAbs);
  if (st) {
    if (st.isSymbolicLink()) throw new Error(`远端目标路径为符号链接或目录联接点，已拒绝: ${relPath}`);
    if (!st.isFile()) return null;
    if (!caseInsensitive) {
      return { rel: relPath, stat: { absPath: exactAbs, size: st.size, mtimeMs: Math.trunc(st.mtimeMs) } };
    }
    const actualRel = resolveActualCasing(root, segs) || relPath;
    return {
      rel: actualRel,
      stat: { absPath: joinNormalized(root, actualRel), size: st.size, mtimeMs: Math.trunc(st.mtimeMs) },
    };
  }
  if (!caseInsensitive) return null;
  const actualRel = resolveActualCasing(root, segs);
  if (!actualRel) return null;
  const actualAbs = joinNormalized(root, actualRel);
  const ast = lstatOrNull(actualAbs);
  if (!ast || ast.isSymbolicLink() || !ast.isFile()) return null;
  return {
    rel: actualRel,
    stat: { absPath: actualAbs, size: ast.size, mtimeMs: Math.trunc(ast.mtimeMs) },
  };
}

function findLocalSelfCollision(wsRoot, relPath, caseInsensitive) {
  if (!caseInsensitive) return null;
  const segs = relPath.split("/").filter(Boolean);
  let cur = wsRoot;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const want = seg.toLowerCase();
    let entries;
    try {
      entries = fs.readdirSync(cur);
    } catch {
      return null;
    }
    const hits = entries.filter((n) => n.toLowerCase() === want);
    if (hits.length > 1) {
      const other = hits.find((n) => n !== seg);
      if (other) {
        return [...segs.slice(0, i), other, ...segs.slice(i + 1)].join("/");
      }
    }
    cur = joinNormalized(cur, seg);
  }
  return null;
}

function classifyBothExist(lstat, rstat, base, strictHash) {
  if (strictHash) {
    const lsha = sha256FileStream(lstat.absPath);
    const rsha = sha256FileStream(rstat.absPath);
    if (lsha === rsha) {
      return { status: "identical", defaultSelected: false, lsha, rsha, verifiedHash: lsha };
    }
    if (!base) return { status: "conflict_untracked", defaultSelected: false, lsha, rsha, verifiedHash: null };
    const lc = lsha !== base.syncedHash;
    const rc = rsha !== base.syncedHash;
    if (lc && !rc) return { status: "modified", defaultSelected: true, lsha, rsha, verifiedHash: null };
    if (!lc && rc) return { status: "remote_ahead", defaultSelected: false, lsha, rsha, verifiedHash: null };
    return { status: "conflict", defaultSelected: false, lsha, rsha, verifiedHash: null };
  }

  if (!base) {
    if (lstat.size !== rstat.size) {
      return { status: "conflict_untracked", defaultSelected: false, lsha: null, rsha: null, verifiedHash: null };
    }
    const lsha = sha256FileStream(lstat.absPath);
    const rsha = sha256FileStream(rstat.absPath);
    if (lsha === rsha) {
      return { status: "identical", defaultSelected: false, lsha, rsha, verifiedHash: lsha };
    }
    return { status: "conflict_untracked", defaultSelected: false, lsha, rsha, verifiedHash: null };
  }

  const localUnchanged = lstat.size === base.localSize && lstat.mtimeMs === base.localMtimeMs;
  const remoteUnchanged = rstat.size === base.remoteSize && rstat.mtimeMs === base.remoteMtimeMs;

  if (localUnchanged && remoteUnchanged) {
    return { status: "identical", defaultSelected: false, lsha: null, rsha: null, verifiedHash: null };
  }
  if (!localUnchanged && remoteUnchanged) {
    const lsha = sha256FileStream(lstat.absPath);
    if (lsha === base.syncedHash) {
      return { status: "identical", defaultSelected: false, lsha, rsha: null, verifiedHash: null };
    }
    return { status: "modified", defaultSelected: true, lsha, rsha: null, verifiedHash: null };
  }

  const lshaOpt = localUnchanged ? null : sha256FileStream(lstat.absPath);
  const localChanged = lshaOpt !== null && lshaOpt !== base.syncedHash;
  if (lstat.size !== rstat.size) {
    return {
      status: localChanged ? "conflict" : "remote_ahead",
      defaultSelected: false,
      lsha: lshaOpt,
      rsha: null,
      verifiedHash: null,
    };
  }
  const rsha = sha256FileStream(rstat.absPath);
  const lsha = lshaOpt ?? base.syncedHash;
  if (lsha === rsha) {
    return { status: "identical", defaultSelected: false, lsha, rsha, verifiedHash: lsha };
  }
  const lc = lsha !== base.syncedHash;
  const rc = rsha !== base.syncedHash;
  if (lc && !rc) return { status: "modified", defaultSelected: true, lsha, rsha, verifiedHash: null };
  if (!lc && rc) return { status: "remote_ahead", defaultSelected: false, lsha, rsha, verifiedHash: null };
  return { status: "conflict", defaultSelected: false, lsha, rsha, verifiedHash: null };
}

const STATUS_RANK = {
  conflict: 0,
  conflict_untracked: 1,
  remote_ahead: 2,
  remote_deleted_conflict: 3,
  modified: 4,
  added: 5,
  remote_only: 6,
  identical: 7,
};

function previewPush(params) {
  const strictHash = Boolean(params.strictHash);
  const relPaths = Array.isArray(params.relPaths) && params.relPaths.length > 0 ? params.relPaths : null;

  const st0 = readState();
  const rule = resolveRuleFromState(st0, params);
  const rawLocal = rule.localRoot || String(params.workspaceRoot || "");
  if (!rawLocal) throw new Error("该推送规则尚未设置本地源目录，请先编辑补充本地目录");
  const { clean: localDisplay, norm: wsRoot } = validateLocalRoot(rawLocal);
  const { clean: targetDisplay, norm: normTarget } = validateTargetRoot(rule.targetRoot, wsRoot);
  const scopeId = rule.baselineScopeId || rule.id;
  const tkey = targetRootKey(targetDisplay);
  const recoveredJournalCount = recoverJournalsForTarget(scopeId, normTarget, tkey);
  const { targetExists, caseInsensitive } = ensureTargetReachable(normTarget);
  const matcher = buildIgnoreMatcher(rule.ignoreGlobs);
  const baselines = st0.baselines[baselineBucketKey(scopeId, tkey)] || {};

  let localMap = new Map();
  let remoteMap = new Map();
  let skippedSymlinkCount = 0;
  const subsetKeys = new Set();

  if (relPaths) {
    for (const raw of relPaths) {
      const rel = sanitizeRelSubpath(raw);
      if (!inSubpathFilter(rel, rule.subpathFilter)) {
        throw new Error(`文件 '${rel}' 不在当前推送子目录作用域 '${rule.subpathFilter}' 内`);
      }
      if (matcher.isIgnoredRel(rel)) {
        throw new Error(`文件 '${rel}' 命中忽略规则，不会参与推送`);
      }
      subsetKeys.add(rel);
      const localAbs = joinNormalized(wsRoot, rel);
      verifyScopedNoSymlink(wsRoot, localAbs);
      const lst = lstatOrNull(localAbs);
      if (lst) {
        if (lst.isSymbolicLink()) skippedSymlinkCount++;
        else if (lst.isFile()) {
          localMap.set(rel, { absPath: localAbs, size: lst.size, mtimeMs: Math.trunc(lst.mtimeMs) });
        }
      }
      if (targetExists) {
        const hit = findRemoteCaseMatchSingleLayer(normTarget, rel, caseInsensitive);
        if (hit) remoteMap.set(hit.rel, hit.stat);
      }
    }
  } else {
    const lres = scanTree(wsRoot, rule.subpathFilter, matcher);
    localMap = lres.files;
    skippedSymlinkCount += lres.skippedSymlinks;
    if (targetExists) {
      const rres = scanTree(normTarget, rule.subpathFilter, matcher);
      remoteMap = rres.files;
      skippedSymlinkCount += rres.skippedSymlinks;
    }
  }

  const localCollisions = new Map();
  const remoteFoldIndex = new Map();
  if (caseInsensitive) {
    const groups = new Map();
    for (const rel of localMap.keys()) {
      const f = foldRelPath(rel);
      if (!groups.has(f)) groups.set(f, []);
      groups.get(f).push(rel);
    }
    for (const grp of groups.values()) {
      if (grp.length > 1) {
        for (const rel of grp) {
          localCollisions.set(rel, grp.find((x) => x !== rel));
        }
      }
    }
    if (relPaths) {
      for (const rel of localMap.keys()) {
        if (!localCollisions.has(rel)) {
          const sib = findLocalSelfCollision(wsRoot, rel, true);
          if (sib) localCollisions.set(rel, sib);
        }
      }
    }
    for (const rel of remoteMap.keys()) {
      const f = foldRelPath(rel);
      if (!remoteFoldIndex.has(f)) remoteFoldIndex.set(f, []);
      remoteFoldIndex.get(f).push(rel);
    }
  }

  const nowMs = Date.now();
  const items = [];
  const verifiedBaselines = [];
  const matchedRemote = new Set();

  for (const [rel, lstat] of localMap.entries()) {
    const base = baselines[rel] || null;
    const isVisualAsset = isVisualRel(rel);

    if (localCollisions.has(rel)) {
      items.push({
        relPath: rel,
        status: base ? "conflict" : "conflict_untracked",
        defaultSelected: false,
        localExists: true,
        localSizeBytes: lstat.size,
        localModifiedMs: lstat.mtimeMs,
        remoteExists: false,
        remoteSizeBytes: 0,
        remoteModifiedMs: 0,
        caseMismatchRemotePath: localCollisions.get(rel),
        caseMismatchKind: "directory",
        expectedRemoteExists: false,
        expectedRemoteSize: null,
        expectedRemoteModifiedMs: null,
        expectedRemoteHash: null,
        localSha256: null,
        baselineSyncedMs: base?.syncedMs ?? null,
        isVisualAsset,
      });
      continue;
    }

    if (remoteMap.has(rel)) {
      matchedRemote.add(rel);
      const rstat = remoteMap.get(rel);
      const cls = classifyBothExist(lstat, rstat, base, strictHash);
      if (cls.verifiedHash) {
        verifiedBaselines.push([
          rel,
          {
            syncedHash: cls.verifiedHash,
            localSize: lstat.size,
            localMtimeMs: lstat.mtimeMs,
            remoteSize: rstat.size,
            remoteMtimeMs: rstat.mtimeMs,
            syncedMs: nowMs,
          },
        ]);
      }
      items.push({
        relPath: rel,
        status: cls.status,
        defaultSelected: cls.defaultSelected,
        localExists: true,
        localSizeBytes: lstat.size,
        localModifiedMs: lstat.mtimeMs,
        remoteExists: true,
        remoteSizeBytes: rstat.size,
        remoteModifiedMs: rstat.mtimeMs,
        caseMismatchRemotePath: null,
        caseMismatchKind: null,
        expectedRemoteExists: true,
        expectedRemoteSize: rstat.size,
        expectedRemoteModifiedMs: rstat.mtimeMs,
        expectedRemoteHash: cls.rsha,
        localSha256: cls.lsha,
        baselineSyncedMs: base?.syncedMs ?? null,
        isVisualAsset,
      });
      continue;
    }

    if (caseInsensitive) {
      const cands = remoteFoldIndex.get(foldRelPath(rel)) || [];
      const remoteRel = cands.find((r) => r !== rel);
      if (remoteRel) {
        matchedRemote.add(remoteRel);
        const rstat = remoteMap.get(remoteRel);
        const kind = classifyCaseMismatch(rel, remoteRel);
        items.push({
          relPath: rel,
          status: base ? "conflict" : "conflict_untracked",
          defaultSelected: false,
          localExists: true,
          localSizeBytes: lstat.size,
          localModifiedMs: lstat.mtimeMs,
          remoteExists: true,
          remoteSizeBytes: rstat.size,
          remoteModifiedMs: rstat.mtimeMs,
          caseMismatchRemotePath: remoteRel,
          caseMismatchKind: kind,
          expectedRemoteExists: true,
          expectedRemoteSize: rstat.size,
          expectedRemoteModifiedMs: rstat.mtimeMs,
          expectedRemoteHash: strictHash ? sha256FileStream(rstat.absPath) : null,
          localSha256: strictHash ? sha256FileStream(lstat.absPath) : null,
          baselineSyncedMs: base?.syncedMs ?? null,
          isVisualAsset,
        });
        continue;
      }
    }

    items.push({
      relPath: rel,
      status: base ? "remote_deleted_conflict" : "added",
      defaultSelected: !base,
      localExists: true,
      localSizeBytes: lstat.size,
      localModifiedMs: lstat.mtimeMs,
      remoteExists: false,
      remoteSizeBytes: 0,
      remoteModifiedMs: 0,
      caseMismatchRemotePath: null,
      caseMismatchKind: null,
      expectedRemoteExists: false,
      expectedRemoteSize: null,
      expectedRemoteModifiedMs: null,
      expectedRemoteHash: null,
      localSha256: strictHash ? sha256FileStream(lstat.absPath) : null,
      baselineSyncedMs: base?.syncedMs ?? null,
      isVisualAsset,
    });
  }

  for (const [remoteRel, rstat] of remoteMap.entries()) {
    if (matchedRemote.has(remoteRel)) continue;
    if (relPaths && !subsetKeys.has(remoteRel)) continue;
    items.push({
      relPath: remoteRel,
      status: "remote_only",
      defaultSelected: false,
      localExists: false,
      localSizeBytes: 0,
      localModifiedMs: 0,
      remoteExists: true,
      remoteSizeBytes: rstat.size,
      remoteModifiedMs: rstat.mtimeMs,
      caseMismatchRemotePath: null,
      caseMismatchKind: null,
      expectedRemoteExists: true,
      expectedRemoteSize: rstat.size,
      expectedRemoteModifiedMs: rstat.mtimeMs,
      expectedRemoteHash: null,
      localSha256: null,
      baselineSyncedMs: baselines[remoteRel]?.syncedMs ?? null,
      isVisualAsset: isVisualRel(remoteRel),
    });
  }

  items.sort((a, b) => (STATUS_RANK[a.status] - STATUS_RANK[b.status]) || a.relPath.localeCompare(b.relPath));

  if (verifiedBaselines.length > 0) {
    withState((st) => {
      const bkey = baselineBucketKey(scopeId, tkey);
      if (!st.baselines[bkey]) st.baselines[bkey] = {};
      for (const [rel, entry] of verifiedBaselines) {
        st.baselines[bkey][rel] = entry;
      }
    });
  }

  let addedCount = 0, modifiedCount = 0, identicalCount = 0, remoteAheadCount = 0;
  let conflictCount = 0, conflictUntrackedCount = 0, remoteDeletedConflictCount = 0, remoteOnlyCount = 0;
  let selectedBytesEstimate = 0;
  for (const it of items) {
    if (it.status === "added") addedCount++;
    else if (it.status === "modified") modifiedCount++;
    else if (it.status === "identical") identicalCount++;
    else if (it.status === "remote_ahead") remoteAheadCount++;
    else if (it.status === "conflict") conflictCount++;
    else if (it.status === "conflict_untracked") conflictUntrackedCount++;
    else if (it.status === "remote_deleted_conflict") remoteDeletedConflictCount++;
    else if (it.status === "remote_only") remoteOnlyCount++;
    if (it.defaultSelected) selectedBytesEstimate += it.localSizeBytes;
  }

  return {
    ruleId: rule.id,
    ruleName: rule.name,
    workspaceId: rule.workspaceId || null,
    localRoot: localDisplay,
    targetRoot: targetDisplay,
    scannedMs: nowMs,
    hashMode: strictHash ? "strict_hash" : "fast_metadata",
    recoveredJournalCount,
    addedCount,
    modifiedCount,
    identicalCount,
    remoteAheadCount,
    conflictCount,
    conflictUntrackedCount,
    remoteDeletedConflictCount,
    remoteOnlyCount,
    skippedSymlinkCount,
    selectedBytesEstimate,
    items,
  };
}

// ---------------------------------------------------------------------------
// Execution (per-file RPC so UI can show live progress & cancel cleanly)
// ---------------------------------------------------------------------------

function makeTimestampTag() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}_${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

function beginRun(params) {
  const triggerKind = String(params.triggerKind || "manual_batch");

  const st0 = readState();
  const rule = resolveRuleFromState(st0, params);
  const rawLocal = rule.localRoot || String(params.workspaceRoot || "");
  if (!rawLocal) throw new Error("该推送规则尚未设置本地源目录");
  const { clean: localDisplay, norm: wsRoot } = validateLocalRoot(rawLocal);
  const { clean: targetDisplay, norm: normTarget } = validateTargetRoot(rule.targetRoot, wsRoot);
  const scopeId = rule.baselineScopeId || rule.id;
  const tkey = targetRootKey(targetDisplay);
  ensureTargetReachable(normTarget);
  recoverJournalsForTarget(scopeId, normTarget, tkey);

  const backupEnabled = typeof params.backupBeforeOverwrite === "boolean"
    ? params.backupBeforeOverwrite
    : Boolean(rule.backupBeforeOverwrite);
  const backupScope = rule.customBackupDir ? "custom" : "default";
  if (backupScope === "custom") {
    validateBackupDir(rule.customBackupDir, wsRoot, normTarget);
  }

  const runId = crypto.randomUUID();
  const createdMs = Date.now();
  const run = {
    id: runId,
    ruleId: rule.id,
    ruleName: rule.name,
    localRoot: localDisplay,
    workspaceId: rule.workspaceId || null,
    workspaceName: String(params.workspaceName || rule.name),
    targetRoot: targetDisplay,
    targetRootKey: tkey,
    triggerKind,
    status: "running",
    backupEnabled,
    backupScope: null,
    backupDir: null,
    tsTag: makeTimestampTag(),
    shortRun: runId.replace(/-/g, "").slice(0, 6),
    addedCount: 0,
    updatedCount: 0,
    skippedIdenticalCount: 0,
    conflictBlockedCount: 0,
    failedCount: 0,
    cancelledCount: 0,
    totalBytesTransferred: 0,
    durationMs: 0,
    createdMs,
  };

  withState((st) => {
    st.runs.unshift(run);
    if (st.runs.length > 500) st.runs.length = 500;
    st.runItems[runId] = [];
  });

  return { runId, ruleId: rule.id, targetRoot: targetDisplay, backupEnabled, backupScope };
}

function ensureBackupBatch(runId, scopeId, wsRoot, normTarget, cfg) {
  const st0 = readState();
  const run = st0.runs.find((r) => r.id === runId);
  if (!run) throw new Error(`未知推送批次: ${runId}`);

  const scope = cfg.customBackupDir ? "custom" : "default";
  const rootDir = scope === "custom"
    ? validateBackupDir(cfg.customBackupDir, wsRoot, normTarget).norm
    : normalizeOsPath(BACKUPS_DIR);

  if (run.backupDir) {
    const existing = scope === "default" ? joinNormalized(BACKUPS_DIR, run.backupDir) : normalizeOsPath(run.backupDir);
    verifyScopedNoSymlink(rootDir, existing);
    return existing;
  }

  const safeWs = safeWorkspaceDirName(scopeId);
  const rel = `${safeWs}/${run.tsTag}_${run.shortRun}`;
  const batchDir = joinNormalized(rootDir, rel);
  createDirAllSafe(rootDir, batchDir);
  fs.writeFileSync(
    joinNormalized(batchDir, BACKUP_MARKER_FILE),
    JSON.stringify({ runId, ruleId: cfg.id || scopeId, workspaceId: cfg.workspaceId || null, createdMs: Date.now() }, null, 2),
  );
  const persisted = scope === "default" ? rel : displayCleanPath(batchDir);
  withState((st) => {
    const targetRun = st.runs.find((r) => r.id === runId);
    if (targetRun) {
      targetRun.backupScope = scope;
      targetRun.backupDir = persisted;
    }
  });
  return batchDir;
}

function streamCopyAndHash(srcPath, dstPath) {
  const srcFd = fs.openSync(srcPath, "r");
  let dstFd = null;
  const hash = crypto.createHash("sha256");
  const buf = Buffer.allocUnsafe(STREAM_BUF_SIZE);
  try {
    if (dstPath) dstFd = fs.openSync(dstPath, "w");
    for (;;) {
      const n = fs.readSync(srcFd, buf, 0, STREAM_BUF_SIZE, null);
      if (n === 0) break;
      const chunk = n === STREAM_BUF_SIZE ? buf : buf.subarray(0, n);
      hash.update(chunk);
      if (dstFd !== null) fs.writeSync(dstFd, chunk, 0, n);
    }
    if (dstFd !== null) syncDataIgnoreUnsupported(dstFd);
  } finally {
    fs.closeSync(srcFd);
    if (dstFd !== null) fs.closeSync(dstFd);
  }
  return hash.digest("hex");
}

function recordRunItemOutcome(runId, outcome, baselineUpdate, journalToDelete) {
  withState((st) => {
    if (!st.runItems[runId]) st.runItems[runId] = [];
    st.runItems[runId].push({
      id: st.runItems[runId].length + 1,
      runId,
      relPath: outcome.relPath,
      status: outcome.status,
      sizeBytes: outcome.sizeBytes,
      backedUp: outcome.backedUp,
      error: outcome.error || null,
    });
    const run = st.runs.find((r) => r.id === runId);
    if (run) {
      if (outcome.status === "added") { run.addedCount++; run.totalBytesTransferred += outcome.sizeBytes; }
      else if (outcome.status === "updated") { run.updatedCount++; run.totalBytesTransferred += outcome.sizeBytes; }
      else if (outcome.status === "skipped_identical") run.skippedIdenticalCount++;
      else if (outcome.status === "local_changed" || outcome.status === "conflict_changed" || outcome.status === "conflict_blocked") run.conflictBlockedCount++;
      else if (outcome.status === "cancelled") run.cancelledCount++;
      else run.failedCount++;
    }
    if (baselineUpdate) {
      const bkey = baselineBucketKey(baselineUpdate.scopeId, baselineUpdate.tkey);
      if (!st.baselines[bkey]) st.baselines[bkey] = {};
      st.baselines[bkey][baselineUpdate.relPath] = baselineUpdate.entry;
    }
    if (journalToDelete) {
      delete st.journal[journalKey(runId, journalToDelete)];
    }
  });
}

function pushOneFile(params) {
  const runId = String(params.runId || "");
  const item = params.item || {};
  const fail = (status, sizeBytes, backedUp, error) => {
    const out = { relPath: String(item.relPath || ""), status, sizeBytes, backedUp, error };
    recordRunItemOutcome(runId, out, null, null);
    return out;
  };

  let rel;
  try {
    rel = sanitizeRelSubpath(item.relPath);
  } catch (err) {
    return fail("failed", 0, false, String(err.message || err));
  }

  const st0 = readState();
  const run = st0.runs.find((r) => r.id === runId);
  if (!run) return fail("failed", 0, false, "无效推送批次");

  let rule;
  try {
    rule = resolveRuleFromState(st0, {
      ruleId: params.ruleId || run.ruleId,
      workspaceId: params.workspaceId || run.workspaceId,
      workspaceRoot: params.workspaceRoot || run.localRoot,
    });
  } catch (err) {
    return fail("failed", 0, false, String(err.message || err));
  }

  let wsRoot, targetDisplay, normTarget, caseInsensitive;
  const scopeId = rule.baselineScopeId || rule.id;
  try {
    wsRoot = validateLocalRoot(rule.localRoot || params.workspaceRoot || run.localRoot).norm;
    const t = validateTargetRoot(rule.targetRoot, wsRoot);
    targetDisplay = t.clean;
    normTarget = t.norm;
    caseInsensitive = ensureTargetReachable(normTarget).caseInsensitive;
  } catch (err) {
    return fail("failed", 0, false, String(err.message || err));
  }
  const tkey = targetRootKey(targetDisplay);

  // Step 1: Local symlink + TOCTOU
  const localAbs = joinNormalized(wsRoot, rel);
  try {
    verifyScopedNoSymlink(wsRoot, localAbs);
  } catch (err) {
    return fail("failed", 0, false, String(err.message || err));
  }
  const lBefore = lstatOrNull(localAbs);
  if (!lBefore || lBefore.isSymbolicLink() || !lBefore.isFile()) {
    return fail("local_changed", 0, false, "本地源文件不存在、不是普通文件或为符号链接");
  }
  const localSize = lBefore.size;
  const localMtimeMs = Math.trunc(lBefore.mtimeMs);
  if (typeof item.expectedLocalSize === "number" && localSize !== item.expectedLocalSize) {
    return fail("local_changed", localSize, false, "预检后本地文件大小已变化，请重新预检");
  }
  if (typeof item.expectedLocalModifiedMs === "number" && localMtimeMs !== item.expectedLocalModifiedMs) {
    return fail("local_changed", localSize, false, "预检后本地文件修改时间已变化，请重新预检");
  }
  if (item.caseMismatchKind === "directory") {
    return fail("conflict_blocked", localSize, false, "存在父目录大小写差异或本地同名大小写碰撞，V1 强制阻断推送");
  }
  const selfSib = findLocalSelfCollision(wsRoot, rel, caseInsensitive);
  if (selfSib) {
    return fail("conflict_blocked", localSize, false, `本地目录存在大小写碰撞文件 '${selfSib}'，无法推送至大小写不敏感目标卷`);
  }

  // Step 2: Remote symlink + TOCTOU
  const desiredPath = joinNormalized(normTarget, rel);
  try {
    verifyScopedNoSymlink(normTarget, desiredPath);
  } catch (err) {
    return fail("failed", localSize, false, String(err.message || err));
  }
  let rHit;
  try {
    rHit = findRemoteCaseMatchSingleLayer(normTarget, rel, caseInsensitive);
  } catch (err) {
    return fail("failed", localSize, false, String(err.message || err));
  }
  const actualRemoteExists = rHit !== null;
  const actualRemoteRel = rHit ? rHit.rel : rel;
  const actualRemotePath = rHit ? rHit.stat.absPath : desiredPath;
  const actualRemoteSize = rHit ? rHit.stat.size : 0;
  const actualRemoteMtimeMs = rHit ? rHit.stat.mtimeMs : 0;

  if (actualRemoteExists !== Boolean(item.expectedRemoteExists)) {
    return fail("conflict_changed", localSize, false, "预检后远端文件存在状态已变化，请重新预检");
  }
  if (actualRemoteExists) {
    if (typeof item.expectedRemoteSize === "number" && actualRemoteSize !== item.expectedRemoteSize) {
      return fail("conflict_changed", localSize, false, "预检后远端文件大小已变化，请重新预检");
    }
    if (typeof item.expectedRemoteModifiedMs === "number" && actualRemoteMtimeMs !== item.expectedRemoteModifiedMs) {
      return fail("conflict_changed", localSize, false, "预检后远端文件修改时间已变化，请重新预检");
    }
  }

  // Step 3: Server-side independent baseline guard
  const detectedCaseKind = actualRemoteExists && actualRemoteRel !== rel
    ? classifyCaseMismatch(rel, actualRemoteRel)
    : null;
  if (detectedCaseKind === "directory") {
    return fail("conflict_blocked", localSize, false, `远端父目录大小写不一致（远端: '${actualRemoteRel}'），V1 禁止自动重命名目录`);
  }
  const base = (st0.baselines[baselineBucketKey(scopeId, tkey)] || {})[rel] || null;
  const allowOverwriteConflict = Boolean(item.allowOverwriteConflict);
  if (!allowOverwriteConflict) {
    if (detectedCaseKind === "filename") {
      return fail("conflict_blocked", localSize, false, `检测到文件名大小写碰撞（远端: '${actualRemoteRel}'），未授权覆盖已阻断`);
    }
    if (!base && actualRemoteExists) {
      return fail("conflict_blocked", localSize, false, "首次推送但远端已存在同名文件（无同步基线），未授权覆盖已阻断");
    }
    if (base && !actualRemoteExists) {
      return fail("conflict_blocked", localSize, false, "远端文件已被删除（remote_deleted_conflict），未授权重传已阻断");
    }
    if (base && actualRemoteExists && (actualRemoteSize !== base.remoteSize || actualRemoteMtimeMs !== base.remoteMtimeMs)) {
      return fail("conflict_blocked", localSize, false, "远端文件已偏离同步基线，未授权覆盖已阻断");
    }
  }

  // Step 4: Mandatory remote SHA-256 verification (even when backup is OFF) + local backup
  let backedUp = false;
  if (actualRemoteExists) {
    let partPath = null;
    let finalBackupPath = null;
    let batchDir = null;
    try {
      if (run.backupEnabled) {
        batchDir = ensureBackupBatch(runId, scopeId, wsRoot, normTarget, rule);
        finalBackupPath = joinNormalized(batchDir, actualRemoteRel);
        createDirAllSafe(batchDir, path.dirname(finalBackupPath));
        verifyScopedNoSymlink(batchDir, finalBackupPath);
        partPath = joinNormalized(batchDir, `${actualRemoteRel}.part`);
      }
      const actualRemoteSha = streamCopyAndHash(actualRemotePath, partPath);
      const drift = item.expectedRemoteHash
        ? actualRemoteSha !== item.expectedRemoteHash
        : (!allowOverwriteConflict && base && actualRemoteSha !== base.syncedHash);
      if (drift) {
        if (partPath) { try { fs.unlinkSync(partPath); } catch {} }
        return fail("conflict_changed", localSize, false, "覆盖前远端内容 SHA-256 已变化（可能存在同大小同时间戳篡改），已中止覆盖");
      }
      if (partPath && finalBackupPath) {
        renameWithRetry(partPath, finalBackupPath);
        backedUp = true;
      }
    } catch (err) {
      if (partPath) { try { fs.unlinkSync(partPath); } catch {} }
      return fail("failed", localSize, false, `覆盖前备份/校验失败: ${err.message || err}`);
    }
  }

  // Step 5: Stream local -> .vexel.tmp & re-check local stat
  const parentDir = path.dirname(desiredPath);
  try {
    createDirAllSafe(normTarget, parentDir);
  } catch (err) {
    return fail("failed", localSize, backedUp, String(err.message || err));
  }
  const shortUid = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const tmpRel = makeTmpRelPath(rel, shortUid, ".vexel.tmp");
  const tmpPath = joinNormalized(normTarget, tmpRel);
  let localSha;
  try {
    localSha = streamCopyAndHash(localAbs, tmpPath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch {}
    return fail("failed", localSize, backedUp, `写入远端临时文件失败: ${err.message || err}`);
  }

  const lAfter = lstatOrNull(localAbs);
  if (!lAfter || lAfter.size !== localSize || Math.trunc(lAfter.mtimeMs) !== localMtimeMs) {
    try { fs.unlinkSync(tmpPath); } catch {}
    return fail("local_changed", localSize, backedUp, "传输过程中本地源文件被修改，已丢弃临时文件");
  }

  if (actualRemoteExists) {
    const rPerm = lstatOrNull(actualRemotePath);
    if (rPerm && isReadOnlyStat(rPerm)) {
      try { fs.unlinkSync(tmpPath); } catch {}
      return fail("failed", localSize, backedUp, "远端目标文件为只读属性，请先确认权限或签出状态后再推送");
    }
  }

  // Step 6: Journal -> millisecond final metadata re-check -> atomic rename
  const jk = journalKey(runId, rel);
  withState((st) => {
    st.journal[jk] = {
      runId,
      ruleId: scopeId,
      workspaceId: rule.workspaceId || null,
      targetRootKey: tkey,
      targetRoot: targetDisplay,
      relPath: rel,
      remoteTargetRel: actualRemoteRel,
      tmpRelPath: tmpRel,
      oldTmpRelPath: null,
      expectedNewSha256: localSha,
      localSize,
      localMtimeMs,
      stage: "staged",
      updatedMs: Date.now(),
    };
  });

  const finalCheckOk = actualRemoteExists
    ? (() => {
        const m = lstatOrNull(actualRemotePath);
        return Boolean(m && !m.isSymbolicLink() && m.isFile() && m.size === actualRemoteSize && Math.trunc(m.mtimeMs) === actualRemoteMtimeMs);
      })()
    : lstatOrNull(desiredPath) === null;

  if (!finalCheckOk) {
    try { fs.unlinkSync(tmpPath); } catch {}
    withState((st) => { delete st.journal[jk]; });
    return fail("conflict_changed", localSize, backedUp, "上传完成瞬间检测到远端文件已被他人改动/抢建/删除，已丢弃临时文件");
  }

  let oldTmpToClean = null;
  try {
    if (detectedCaseKind === "filename") {
      const oldTmpRel = makeTmpRelPath(actualRemoteRel, shortUid, ".old.vexel.tmp");
      const oldTmpPath = joinNormalized(normTarget, oldTmpRel);
      withState((st) => {
        if (st.journal[jk]) {
          st.journal[jk].stage = "old_parked";
          st.journal[jk].oldTmpRelPath = oldTmpRel;
        }
      });
      renameWithRetry(actualRemotePath, oldTmpPath);
      try {
        renameWithRetry(tmpPath, desiredPath);
      } catch (err) {
        try { renameWithRetry(oldTmpPath, actualRemotePath); } catch {}
        throw err;
      }
      withState((st) => {
        if (st.journal[jk]) st.journal[jk].stage = "renamed";
      });
      oldTmpToClean = oldTmpPath;
    } else {
      renameWithRetry(tmpPath, desiredPath);
      withState((st) => {
        if (st.journal[jk]) st.journal[jk].stage = "renamed";
      });
    }
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch {}
    withState((st) => { delete st.journal[jk]; });
    return fail("failed", localSize, backedUp, `原子重命名失败: ${err.message || err}`);
  }

  if (oldTmpToClean) {
    try { fs.unlinkSync(oldTmpToClean); } catch {}
  }

  // Step 7: Re-read NAS metadata & commit baseline + run item + remove journal
  const finalMeta = lstatOrNull(desiredPath);
  const outcome = {
    relPath: rel,
    status: actualRemoteExists ? "updated" : "added",
    sizeBytes: localSize,
    backedUp,
    error: null,
  };
  recordRunItemOutcome(
    runId,
    outcome,
    {
      scopeId,
      tkey,
      relPath: rel,
      entry: {
        syncedHash: localSha,
        localSize,
        localMtimeMs,
        remoteSize: finalMeta ? finalMeta.size : localSize,
        remoteMtimeMs: finalMeta ? Math.trunc(finalMeta.mtimeMs) : 0,
        syncedMs: Date.now(),
      },
    },
    rel,
  );
  return outcome;
}

function finishRun(params) {
  const runId = String(params.runId || "");
  const cancelled = Boolean(params.cancelled);
  const durationMs = Number(params.durationMs || 0);
  const cancelledRemaining = Number(params.cancelledCount || 0);
  return withState((st) => {
    const run = st.runs.find((r) => r.id === runId);
    if (!run) throw new Error(`未知推送批次: ${runId}`);
    run.cancelledCount += cancelledRemaining;
    run.durationMs = durationMs;
    run.status = run.failedCount > 0 ? "partial_failed" : (cancelled || run.cancelledCount > 0 ? "cancelled" : "completed");
    return {
      ...run,
      commitGuarantee: "best_effort_smb_rename",
      backupDir: resolveRunBackupAbs(run),
    };
  });
}

// ---------------------------------------------------------------------------
// Compare cache (zero Base64 via vexel://asset/preview/__ext/<plugin_id>/.cache/...)
// ---------------------------------------------------------------------------

function pruneCompareCache() {
  let entries;
  try {
    entries = fs.readdirSync(COMPARE_DIR).map((name) => {
      const p = path.join(COMPARE_DIR, name);
      const st = lstatOrNull(p);
      return st && st.isFile() ? { p, mtime: st.mtimeMs } : null;
    }).filter(Boolean);
  } catch {
    return;
  }
  if (entries.length <= MAX_COMPARE_FILES) return;
  entries.sort((a, b) => a.mtime - b.mtime);
  for (const item of entries.slice(0, entries.length - MAX_COMPARE_FILES)) {
    try { fs.unlinkSync(item.p); } catch {}
  }
}

function prepareCompare(params) {
  const rel = sanitizeRelSubpath(params.relPath);
  const remoteRel = params.remoteRelPath ? sanitizeRelSubpath(params.remoteRelPath) : rel;
  const st0 = readState();
  const rule = resolveRuleFromState(st0, params);
  const { norm: wsRoot } = validateLocalRoot(rule.localRoot || params.workspaceRoot);
  const { norm: normTarget } = validateTargetRoot(rule.targetRoot, wsRoot);

  const localAbs = joinNormalized(wsRoot, rel);
  const remoteAbs = joinNormalized(normTarget, remoteRel);
  verifyScopedNoSymlink(wsRoot, localAbs);
  verifyScopedNoSymlink(normTarget, remoteAbs);

  const lst = lstatOrNull(localAbs);
  const rst = lstatOrNull(remoteAbs);
  if (!rst || !rst.isFile()) throw new Error(`远端 NAS 文件不存在: ${remoteRel}`);
  if (!lst || !lst.isFile()) throw new Error(`本地文件不存在: ${rel}`);

  if (!isVisualRel(rel)) {
    return {
      visualSupported: false,
      relPath: rel,
      left: null,
      right: null,
      metaDiff: {
        localSizeBytes: lst.size,
        localModifiedMs: Math.trunc(lst.mtimeMs),
        localSha256Prefix: sha256FileStream(localAbs).slice(0, 12),
        remoteSizeBytes: rst.size,
        remoteModifiedMs: Math.trunc(rst.mtimeMs),
        remoteSha256Prefix: sha256FileStream(remoteAbs).slice(0, 12),
      },
      message: "该文件类型为非视觉资产，不支持像素 Diff；已展示基础元信息对比。",
    };
  }

  fs.mkdirSync(COMPARE_DIR, { recursive: true });
  const ext = path.extname(remoteRel).replace(/^\./, "").toLowerCase() || "png";
  const cacheName = `remote_${crypto.randomUUID().slice(0, 12)}.${ext}`;
  const cacheRel = `.cache/compare/${cacheName}`;
  const dstAbs = path.join(COMPARE_DIR, cacheName);
  const tmpAbs = `${dstAbs}.tmp`;
  fs.copyFileSync(remoteAbs, tmpAbs);
  renameWithRetry(tmpAbs, dstAbs);

  const pluginId = process.env.VEXEL_PLUGIN_ID || "com.leohu.nas-push";
  const mimeType = MIME_BY_EXT[ext] || "application/octet-stream";
  const kind = ext === "psd" || ext === "psb" ? "psd" : "image";

  const registeredWorkspaceId = String(params.registeredWorkspaceId || "").trim();
  let rightAssetRef;
  if (registeredWorkspaceId) {
    rightAssetRef = {
      workspaceId: registeredWorkspaceId,
      relPath: rel,
      locator: { kind: "disk", absPath: displayCleanPath(localAbs) },
    };
  } else {
    const localExt = path.extname(rel).replace(/^\./, "").toLowerCase() || ext;
    const localCacheName = `local_${crypto.randomUUID().slice(0, 12)}.${localExt}`;
    const localCacheRel = `.cache/compare/${localCacheName}`;
    const localDstAbs = path.join(COMPARE_DIR, localCacheName);
    const localTmpAbs = `${localDstAbs}.tmp`;
    fs.copyFileSync(localAbs, localTmpAbs);
    renameWithRetry(localTmpAbs, localDstAbs);
    rightAssetRef = {
      workspaceId: `__ext:${pluginId}`,
      relPath: localCacheRel,
      locator: { kind: "virtual", pluginId, uri: localCacheRel },
    };
  }
  pruneCompareCache();

  return {
    visualSupported: true,
    relPath: rel,
    left: {
      assetRef: {
        workspaceId: `__ext:${pluginId}`,
        relPath: cacheRel,
        locator: { kind: "virtual", pluginId, uri: cacheRel },
      },
      kind,
      mimeType,
      sizeBytes: rst.size,
      modifiedMs: Math.trunc(rst.mtimeMs),
      metadataOnly: false,
    },
    right: {
      assetRef: rightAssetRef,
      kind,
      mimeType,
      sizeBytes: lst.size,
      modifiedMs: Math.trunc(lst.mtimeMs),
      metadataOnly: false,
    },
    metaDiff: null,
    message: null,
  };
}

// ---------------------------------------------------------------------------
// Backup stats, cleanup, and reveal
// ---------------------------------------------------------------------------

function resolveRunBackupAbs(run) {
  if (!run.backupDir || !run.backupScope) return null;
  if (run.backupScope === "default") {
    return displayCleanPath(joinNormalized(BACKUPS_DIR, run.backupDir));
  }
  return displayCleanPath(normalizeOsPath(run.backupDir));
}

function dirStatsNoSymlink(root) {
  const st = lstatOrNull(root);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return { files: 0, bytes: 0 };
  let files = 0;
  let bytes = 0;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      const est = lstatOrNull(p);
      if (!est || est.isSymbolicLink()) continue;
      if (est.isDirectory()) stack.push(p);
      else if (est.isFile() && ent.name !== BACKUP_MARKER_FILE) {
        files++;
        bytes += est.size;
      }
    }
  }
  return { files, bytes };
}

function getBackupStats() {
  let defaultBackupRuns = 0, defaultBackupFiles = 0, defaultBackupBytes = 0;
  if (fs.existsSync(BACKUPS_DIR)) {
    for (const wsName of fs.readdirSync(BACKUPS_DIR)) {
      const wsDir = path.join(BACKUPS_DIR, wsName);
      const wsSt = lstatOrNull(wsDir);
      if (!wsSt || wsSt.isSymbolicLink() || !wsSt.isDirectory()) continue;
      for (const batchName of fs.readdirSync(wsDir)) {
        const bDir = path.join(wsDir, batchName);
        const bSt = lstatOrNull(bDir);
        if (!bSt || bSt.isSymbolicLink() || !bSt.isDirectory()) continue;
        const ds = dirStatsNoSymlink(bDir);
        defaultBackupRuns++;
        defaultBackupFiles += ds.files;
        defaultBackupBytes += ds.bytes;
      }
    }
  }

  let customBackupRuns = 0, customBackupFiles = 0, customBackupBytes = 0;
  const seenCustom = new Set();
  for (const r of readState().runs) {
    if (r.backupScope === "custom" && r.backupDir && !seenCustom.has(r.backupDir)) {
      seenCustom.add(r.backupDir);
      const p = normalizeOsPath(r.backupDir);
      if (lstatOrNull(joinNormalized(p, BACKUP_MARKER_FILE))?.isFile()) {
        const ds = dirStatsNoSymlink(p);
        customBackupRuns++;
        customBackupFiles += ds.files;
        customBackupBytes += ds.bytes;
      }
    }
  }

  return {
    defaultBackupDir: displayCleanPath(BACKUPS_DIR),
    defaultBackupRuns,
    defaultBackupFiles,
    defaultBackupBytes,
    customBackupRuns,
    customBackupFiles,
    customBackupBytes,
  };
}

function cleanBackups(params) {
  const olderThanDays = typeof params.olderThanDays === "number" ? params.olderThanDays : null;
  const includeCustomDirs = Boolean(params.includeCustomDirs);
  const cutoffMs = olderThanDays !== null ? Date.now() - olderThanDays * 86_400_000 : null;

  let removedRuns = 0, removedFiles = 0, reclaimedBytes = 0, skippedActiveRuns = 0;
  withState((st) => {
    for (const run of st.runs) {
      if (!run.backupDir || !run.backupScope) continue;
      if (cutoffMs !== null && run.createdMs > cutoffMs) continue;
      if (run.status === "running") { skippedActiveRuns++; continue; }
      if (run.backupScope === "custom" && !includeCustomDirs) continue;

      const batchAbs = resolveRunBackupAbs(run);
      if (!batchAbs) continue;
      const normBatch = normalizeOsPath(batchAbs);
      if (run.backupScope === "default") {
        if (!pathsOverlap(normBatch, BACKUPS_DIR)) continue;
        try { verifyScopedNoSymlink(BACKUPS_DIR, normBatch); } catch { continue; }
      } else {
        if (!lstatOrNull(joinNormalized(normBatch, BACKUP_MARKER_FILE))?.isFile()) continue;
        try { verifyNoSymlinkComponents(normBatch); } catch { continue; }
      }
      if (lstatOrNull(normBatch)?.isDirectory()) {
        const ds = dirStatsNoSymlink(normBatch);
        fs.rmSync(normBatch, { recursive: true, force: true });
        removedRuns++;
        removedFiles += ds.files;
        reclaimedBytes += ds.bytes;
        if (run.backupScope === "default") {
          const parent = path.dirname(normBatch);
          if (parent !== BACKUPS_DIR) {
            try { fs.rmdirSync(parent); } catch {}
          }
        }
      }
      run.backupScope = null;
      run.backupDir = null;
    }
  });
  return { removedRuns, removedFiles, reclaimedBytes, skippedActiveRuns };
}

function openBackupDir(params) {
  const runId = String(params.runId || "");
  const run = readState().runs.find((r) => r.id === runId);
  if (!run) throw new Error(`未找到推送记录: ${runId}`);
  const abs = resolveRunBackupAbs(run);
  if (!abs || !fs.existsSync(abs)) throw new Error("该批次备份目录不存在");
  const clean = displayCleanPath(abs);
  if (IS_WIN) {
    spawn("explorer.exe", [clean], { detached: true, stdio: "ignore", windowsHide: false }).unref();
  } else if (process.platform === "darwin") {
    spawn("open", [clean], { detached: true, stdio: "ignore" }).unref();
  } else {
    spawn("xdg-open", [clean], { detached: true, stdio: "ignore" }).unref();
  }
  return { ok: true, path: clean };
}

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 dispatcher
// ---------------------------------------------------------------------------

function handleMethod(method, params = {}) {
  switch (method) {
    case "nasPush.ping":
      return {
        ok: true,
        pid: process.pid,
        version: PLUGIN_VERSION,
        dataDir: displayCleanPath(DATA_DIR),
        protocol: "jsonrpc-stdio",
      };
    case "nasPush.listRules": {
      const workspacesHint = Array.isArray(params.workspaces) ? params.workspaces : [];
      let st = readState();
      const needsMigration =
        Object.keys(st.targets || {}).length > 0 ||
        st.schemaVersion !== 2 ||
        (st.rules || []).some((r) => !r.localRoot && r.workspaceId);
      if (needsMigration) {
        st = withState((draft) => {
          migrateLegacyTargetsInState(draft, workspacesHint);
          return draft;
        });
      }
      return {
        rules: (st.rules || []).map((r) => enrichRuleWithLastRun(r, st.runs)),
        defaultBackupDir: displayCleanPath(BACKUPS_DIR),
      };
    }
    case "nasPush.saveRule": {
      const rawId = String(params.id || "").trim();
      const { clean: localRoot, norm: normLocal } = validateLocalRoot(params.localRoot);
      const { clean: targetRoot, norm: normTarget } = validateTargetRoot(params.targetRoot, normLocal);
      const subpathFilter = normalizeSubpathFilter(params.subpathFilter);
      const backupBeforeOverwrite = params.backupBeforeOverwrite !== false;
      const customRaw = String(params.customBackupDir || "").trim();
      const customBackupDir = customRaw ? validateBackupDir(customRaw, normLocal, normTarget).clean : "";
      const ignoreGlobs = Array.isArray(params.ignoreGlobs)
        ? params.ignoreGlobs.map((s) => String(s || "").trim()).filter(Boolean)
        : [];
      const workspaceId = params.workspaceId ? String(params.workspaceId).trim() : null;
      const name = String(params.name || "").trim() || defaultRuleName(localRoot, targetRoot, subpathFilter);
      const now = Date.now();

      const saved = withState((st) => {
        if (!Array.isArray(st.rules)) st.rules = [];
        st.schemaVersion = 2;
        const idx = rawId ? st.rules.findIndex((r) => r.id === rawId) : -1;
        if (idx >= 0) {
          const prev = st.rules[idx];
          const updated = {
            ...prev,
            name,
            workspaceId,
            localRoot,
            targetRoot,
            subpathFilter,
            backupBeforeOverwrite,
            customBackupDir,
            ignoreGlobs,
            updatedMs: now,
          };
          st.rules[idx] = updated;
          return enrichRuleWithLastRun(updated, st.runs);
        }
        const created = {
          id: rawId || `rule_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`,
          name,
          workspaceId,
          localRoot,
          targetRoot,
          subpathFilter,
          backupBeforeOverwrite,
          customBackupDir,
          ignoreGlobs,
          createdMs: now,
          updatedMs: now,
        };
        st.rules.push(created);
        return enrichRuleWithLastRun(created, st.runs);
      });
      return { rule: saved, defaultBackupDir: displayCleanPath(BACKUPS_DIR) };
    }
    case "nasPush.removeRule": {
      const ruleId = String(params.ruleId || "").trim();
      if (!ruleId) throw new Error("缺少 ruleId");
      const clearBaseline = Boolean(params.clearBaseline);
      withState((st) => {
        const target = (st.rules || []).find((r) => r.id === ruleId);
        st.rules = (st.rules || []).filter((r) => r.id !== ruleId);
        if (target?.workspaceId && st.targets?.[target.workspaceId]) {
          delete st.targets[target.workspaceId];
        }
        if (clearBaseline) {
          for (const k of Object.keys(st.baselines || {})) {
            if (k.startsWith(`${ruleId}::`)) delete st.baselines[k];
          }
        }
      });
      return { ok: true };
    }
    case "nasPush.getTarget": {
      const wsId = String(params.workspaceId || "");
      const st = readState();
      const rule = (st.rules || []).find((r) => r.workspaceId === wsId) || st.targets[wsId] || null;
      return {
        target: rule,
        defaultBackupDir: displayCleanPath(BACKUPS_DIR),
      };
    }
    case "nasPush.saveTarget": {
      const wsId = String(params.workspaceId || "");
      const wsRoot = String(params.workspaceRoot || "");
      if (!wsId || !wsRoot) throw new Error("缺少 workspaceId 或 workspaceRoot");
      const existing = (readState().rules || []).find((r) => r.workspaceId === wsId);
      const res = handleMethod("nasPush.saveRule", {
        id: existing?.id || `rule_${wsId}`,
        name: existing?.name || "",
        workspaceId: wsId,
        localRoot: wsRoot,
        targetRoot: params.targetRoot,
        subpathFilter: params.subpathFilter,
        backupBeforeOverwrite: params.backupBeforeOverwrite,
        customBackupDir: params.customBackupDir,
        ignoreGlobs: params.ignoreGlobs,
      });
      return res.rule;
    }
    case "nasPush.removeTarget": {
      const wsId = String(params.workspaceId || "");
      const clearBaseline = Boolean(params.clearBaseline);
      const st0 = readState();
      const existing = (st0.rules || []).find((r) => r.workspaceId === wsId);
      if (existing) {
        return handleMethod("nasPush.removeRule", { ruleId: existing.id, clearBaseline });
      }
      withState((st) => {
        delete st.targets[wsId];
        if (clearBaseline) {
          for (const k of Object.keys(st.baselines)) {
            if (k.startsWith(`${wsId}::`)) delete st.baselines[k];
          }
        }
      });
      return { ok: true };
    }
    case "nasPush.checkWritable":
      return checkNasWritable(params.path);
    case "nasPush.previewPush":
      return previewPush(params);
    case "nasPush.beginRun":
      return beginRun(params);
    case "nasPush.pushOneFile":
      return pushOneFile(params);
    case "nasPush.finishRun":
      return finishRun(params);
    case "nasPush.prepareCompare":
      return prepareCompare(params);
    case "nasPush.listRuns": {
      const ruleId = params.ruleId ? String(params.ruleId) : null;
      const wsId = params.workspaceId ? String(params.workspaceId) : null;
      const limit = Math.min(Math.max(Number(params.limit) || 50, 1), 500);
      return readState()
        .runs
        .filter((r) => {
          if (ruleId) {
            return r.ruleId === ruleId || (!r.ruleId && ruleId.startsWith("rule_") && r.workspaceId === ruleId.slice(5));
          }
          if (wsId) return r.workspaceId === wsId;
          return true;
        })
        .slice(0, limit)
        .map((r) => {
          const abs = resolveRunBackupAbs(r);
          return {
            ...r,
            backupDir: abs,
            backupExists: Boolean(abs && fs.existsSync(abs)),
          };
        });
    }
    case "nasPush.getRunItems": {
      const runId = String(params.runId || "");
      return readState().runItems[runId] || [];
    }
    case "nasPush.getBackupStats":
      return getBackupStats();
    case "nasPush.cleanBackups":
      return cleanBackups(params);
    case "nasPush.openBackupDir":
      return openBackupDir(params);
    default:
      throw new Error(`unknown nas-push RPC method: ${method}`);
  }
}

let currentLocale = process.env.VEXEL_LOCALE || "zh-CN";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }
  const id = req.id;
  if (id === undefined || id === null) {
    if (req.method === "vexel/localeChanged" && typeof req.params?.locale === "string") {
      currentLocale = req.params.locale;
      process.env.VEXEL_LOCALE = currentLocale;
    }
    return;
  }
  try {
    const result = handleMethod(req.method, req.params || {});
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: String(err?.message || err) },
      }) + "\n",
    );
  }
});
