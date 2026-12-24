#!/usr/bin/env node
/**
 * Builds the static Vexel plugin marketplace (`dist/`):
 *   - Packs pure-JS / Node Sidecar `plugins/<dir>/` into `dist/packages/<dir>-<ver>.vpkg`
 *   - Merges multi-platform Rust Sidecar `.meta.json` artifacts from `--native-manifests <dir>`
 *     (pointing to GitHub Release `--release-base-url <url>`), OR auto-packs locally compiled
 *     release binaries from `sidecars/target/release/` for local testing
 *   - Merges validated external entries from `external-plugins.json`
 *   - Generates `dist/marketplace-index.json` (with `platformDownloads`) and `dist/index.html`
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import zlib from "node:zlib";

const ROOT = path.resolve(import.meta.dirname, "..");
const PLUGINS_DIR = path.join(ROOT, "plugins");
const DIST_DIR = path.join(ROOT, "dist");
const PACKAGES_DIR = path.join(DIST_DIR, "packages");

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      args[argv[i].slice(2)] = argv[i + 1];
      i++;
    }
  }
  return args;
}

function currentPlatformKey() {
  if (process.platform === "win32" && process.arch === "x64") return "windows-x86_64";
  if (process.platform === "win32" && process.arch === "arm64") return "windows-aarch64";
  if (process.platform === "darwin" && process.arch === "arm64") return "macos-aarch64";
  if (process.platform === "darwin" && process.arch === "x64") return "macos-x86_64";
  if (process.platform === "linux" && process.arch === "x64") return "linux-x86_64";
  return "any";
}

function isNativeBinaryManifest(manifest) {
  if (manifest.tier !== "external_bridge" || !manifest.backend?.entry) return false;
  const entries = Object.values(manifest.backend.entry);
  if (entries.length === 0) return false;
  return entries.every((rel) => !/\.(mjs|js|cjs|py)$/i.test(String(rel)));
}

const VALID_CAPS = new Set([
  "assets:read",
  "fs:workspace-read",
  "fs:workspace-write",
  "storage:plugin-kv",
  "image:primitives",
  "clipboard:write",
  "http:fetch",
  "process:sidecar",
  "ui:toast",
]);

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const EXCLUDED_TOP_LEVEL = new Set([
  "src",
  "build.mjs",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "README.md",
]);

function collectFiles(rootDir, curDir = rootDir, out = []) {
  for (const entry of fs.readdirSync(curDir, { withFileTypes: true })) {
    if (
      entry.name === ".cache" ||
      entry.name === ".data" ||
      entry.name === "node_modules" ||
      entry.name === ".git"
    ) {
      continue;
    }
    if (curDir === rootDir && EXCLUDED_TOP_LEVEL.has(entry.name)) {
      continue;
    }
    const full = path.join(curDir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(rootDir, full, out);
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, full).replace(/\\/g, "/");
      out.push({ rel, full });
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

function buildZipArchive(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { rel, full } of files) {
    const nameBuf = Buffer.from(rel, "utf8");
    const raw = fs.readFileSync(full);
    const compressed = zlib.deflateRawSync(raw);
    const crc = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function validateExternalManifest(manifest, sourceLabel) {
  const errs = [];
  for (const field of ["id", "name", "version", "apiVersion", "tier", "capabilities"]) {
    if (!(field in manifest)) errs.push(`${sourceLabel}: missing '${field}'`);
  }
  if (!/^[a-z0-9][a-z0-9._-]{0,94}[a-z0-9]$/.test(manifest.id || "") || manifest.id.includes("..")) {
    errs.push(`${sourceLabel}: invalid plugin id '${manifest.id}'`);
  }
  if (manifest.apiVersion !== "1.0") {
    errs.push(`${sourceLabel}: apiVersion must be "1.0", got "${manifest.apiVersion}"`);
  }
  if (manifest.tier !== "external_esm" && manifest.tier !== "external_bridge") {
    errs.push(
      `${sourceLabel}: marketplace .vpkg tier must be "external_esm" or "external_bridge" (got "${manifest.tier}")`,
    );
  }
  if (!Array.isArray(manifest.capabilities)) {
    errs.push(`${sourceLabel}: capabilities must be an array`);
  } else {
    for (const cap of manifest.capabilities) {
      if (!VALID_CAPS.has(cap)) errs.push(`${sourceLabel}: unknown capability '${cap}'`);
    }
  }
  if (errs.length > 0) {
    throw new Error(errs.join("\n"));
  }
}

function collectMetaJsonFiles(dir, out = []) {
  if (!dir || !fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) collectMetaJsonFiles(full, out);
    else if (e.isFile() && e.name.endsWith(".meta.json")) out.push(full);
  }
  return out;
}

function flattenLocaleObj(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const next = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out[next] = v;
    else if (v && typeof v === "object" && !Array.isArray(v)) flattenLocaleObj(v, next, out);
  }
  return out;
}

function extractPlaceholders(str) {
  const found = new Set();
  for (const m of String(str).matchAll(/\{([a-zA-Z0-9_.-]+)\}/g)) found.add(m[1]);
  return [...found].sort();
}

const PLURAL_SUFFIX_RE = /_(zero|one|two|few|many|other)$/;

function validateAndExtractPluginI18n(dirPath, manifest, dirName) {
  if (!manifest.locales) return {};
  const baseLocale = manifest.locales.default || "zh-CN";
  const supported = Array.isArray(manifest.locales.supported)
    ? manifest.locales.supported
    : [baseLocale];
  const locDir = path.join(dirPath, manifest.locales.dir || "locales");
  const basePath = path.join(locDir, `${baseLocale}.json`);
  if (!fs.existsSync(basePath)) {
    throw new Error(`plugins/${dirName}: missing base locale file '${baseLocale}.json'`);
  }
  const baseRaw = JSON.parse(fs.readFileSync(basePath, "utf8"));
  const baseFlat = flattenLocaleObj(baseRaw);

  const i18n = {};
  for (const loc of supported) {
    const locPath = path.join(locDir, `${loc}.json`);
    if (!fs.existsSync(locPath)) {
      throw new Error(`plugins/${dirName}: declared locale '${loc}' missing file '${loc}.json'`);
    }
    const parsed = JSON.parse(fs.readFileSync(locPath, "utf8"));
    const flat = flattenLocaleObj(parsed);

    if (loc !== baseLocale) {
      for (const [key, baseVal] of Object.entries(baseFlat)) {
        if (!(key in flat)) {
          throw new Error(`plugins/${dirName}/locales/${loc}.json: missing key '${key}'`);
        }
        const bp = extractPlaceholders(baseVal);
        const lp = extractPlaceholders(flat[key]);
        if (bp.join(",") !== lp.join(",")) {
          throw new Error(
            `plugins/${dirName}/locales/${loc}.json: key '${key}' placeholder mismatch ({${bp.join(", ")}} vs {${lp.join(", ")}})`,
          );
        }
      }
      for (const key of Object.keys(flat)) {
        if (key in baseFlat) continue;
        const stem = key.replace(PLURAL_SUFFIX_RE, "");
        if (stem !== key && stem in baseFlat) {
          const bp = extractPlaceholders(baseFlat[stem]);
          const lp = extractPlaceholders(flat[key]);
          if (bp.join(",") !== lp.join(",")) {
            throw new Error(
              `plugins/${dirName}/locales/${loc}.json: plural key '${key}' placeholder mismatch`,
            );
          }
          continue;
        }
        throw new Error(
          `plugins/${dirName}/locales/${loc}.json: stale/extra key '${key}' absent from ${baseLocale}.json`,
        );
      }
    }

    const m = parsed.$manifest;
    if (m && typeof m === "object") {
      const entry = {};
      if (typeof m.name === "string" && m.name.trim()) entry.name = m.name;
      if (typeof m.description === "string" && m.description.trim()) entry.description = m.description;
      if (Array.isArray(m.tags) && m.tags.length > 0) entry.tags = m.tags.map(String);
      if (Object.keys(entry).length > 0) i18n[loc] = entry;
    }
  }
  return i18n;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const args = parseArgs(process.argv.slice(2));
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "catalog.json"), "utf8"));
const baseUrl = String(catalog.baseUrl || "https://leohu-hcl.github.io/vexel-plugins").replace(/\/+$/, "");
const nativeManifestsDir = args["native-manifests"]
  ? path.resolve(ROOT, args["native-manifests"])
  : null;
const releaseBaseUrl = args["release-base-url"]
  ? String(args["release-base-url"]).replace(/\/+$/, "")
  : `${baseUrl}/packages`;

fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(PACKAGES_DIR, { recursive: true });

const seenIds = new Set();
const marketplacePlugins = [];

// 0. Collect CI-built multi-platform native sidecar metadata (grouped by plugin id)
const nativeMetaByPlugin = new Map();
if (nativeManifestsDir) {
  for (const file of collectMetaJsonFiles(nativeManifestsDir)) {
    const meta = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!nativeMetaByPlugin.has(meta.id)) {
      nativeMetaByPlugin.set(meta.id, []);
    }
    nativeMetaByPlugin.get(meta.id).push(meta);
  }
}

// 1. Pack in-repo `.vpkg` plugins from `plugins/*/`
if (fs.existsSync(PLUGINS_DIR)) {
  const dirs = fs
    .readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const localPlat = currentPlatformKey();

  for (const dirName of dirs) {
    const dirPath = path.join(PLUGINS_DIR, dirName);
    const manifestPath = path.join(dirPath, "manifest.json");
    if (!fs.existsSync(manifestPath)) continue;

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    validateExternalManifest(manifest, `plugins/${dirName}/manifest.json`);
    const marketplaceI18n = validateAndExtractPluginI18n(dirPath, manifest, dirName);
    const i18nField = Object.keys(marketplaceI18n).length > 0 ? { i18n: marketplaceI18n } : {};

    if (isNativeBinaryManifest(manifest)) {
      const ciMetas = nativeMetaByPlugin.get(manifest.id);
      if (ciMetas && ciMetas.length > 0) {
        const platformDownloads = {};
        for (const m of ciMetas.sort((a, b) => a.platform.localeCompare(b.platform))) {
          platformDownloads[m.platform] = {
            downloadUrl: `${releaseBaseUrl}/${m.fileName}`,
            sha256: m.sha256,
          };
        }
        const primary =
          platformDownloads["windows-x86_64"] ||
          platformDownloads[localPlat] ||
          Object.values(platformDownloads)[0];
        if (seenIds.has(manifest.id)) throw new Error(`Duplicate plugin id: ${manifest.id}`);
        seenIds.add(manifest.id);
        marketplacePlugins.push({
          id: manifest.id,
          name: manifest.name,
          version: manifest.version,
          tier: manifest.tier,
          author: manifest.author || "Vexel",
          description: manifest.description || "",
          capabilities: manifest.capabilities || [],
          downloadUrl: primary.downloadUrl,
          sha256: primary.sha256,
          platformDownloads,
          tags: Array.isArray(manifest.tags) ? manifest.tags : ["Tier 2 Sidecar"],
          ...i18nField,
        });
        console.log(
          `[indexed-native] ${manifest.id} v${manifest.version} (${Object.keys(platformDownloads).join(", ")})`,
        );
        continue;
      }

      // Local fallback: if release binary exists in `sidecars/target/release/`, pack for current platform
      const backendRel = manifest.backend?.entry?.[localPlat];
      const binBase = backendRel ? path.basename(backendRel) : "";
      const localBin = binBase ? path.join(ROOT, "sidecars", "target", "release", binBase) : "";
      if (localBin && fs.existsSync(localBin)) {
        execFileSync(
          process.execPath,
          [
            path.join(ROOT, "scripts", "pack-native-plugin.mjs"),
            "--plugin",
            dirName,
            "--platform",
            localPlat,
            "--binary",
            localBin,
            "--out-dir",
            PACKAGES_DIR,
          ],
          { cwd: ROOT, stdio: "inherit" },
        );
        const safeVer = String(manifest.version).replace(/[^A-Za-z0-9._-]/g, "_");
        const metaFile = path.join(PACKAGES_DIR, `${dirName}-${safeVer}-${localPlat}.meta.json`);
        const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
        fs.rmSync(metaFile, { force: true });
        if (seenIds.has(manifest.id)) throw new Error(`Duplicate plugin id: ${manifest.id}`);
        seenIds.add(manifest.id);
        marketplacePlugins.push({
          id: manifest.id,
          name: manifest.name,
          version: manifest.version,
          tier: manifest.tier,
          author: manifest.author || "Vexel",
          description: manifest.description || "",
          capabilities: manifest.capabilities || [],
          downloadUrl: `${baseUrl}/packages/${meta.fileName}`,
          sha256: meta.sha256,
          platformDownloads: {
            [localPlat]: {
              downloadUrl: `${baseUrl}/packages/${meta.fileName}`,
              sha256: meta.sha256,
            },
          },
          tags: Array.isArray(manifest.tags) ? manifest.tags : ["Tier 2 Sidecar"],
          ...i18nField,
        });
        continue;
      }

      console.log(
        `[skip-native] plugins/${dirName} (${manifest.id}): no compiled binary in sidecars/target/release/${binBase} and no --native-manifests provided`,
      );
      continue;
    }

    const buildScript = path.join(dirPath, "build.mjs");
    if (fs.existsSync(buildScript)) {
      console.log(`[build] plugins/${dirName}/build.mjs`);
      execFileSync(process.execPath, [buildScript], { cwd: dirPath, stdio: "inherit" });
    }

    if (manifest.frontend?.entry) {
      const entryPath = path.join(dirPath, manifest.frontend.entry);
      if (!fs.existsSync(entryPath)) {
        throw new Error(`plugins/${dirName}: frontend.entry not found: ${manifest.frontend.entry}`);
      }
    }
    if (manifest.frontend?.style) {
      const stylePath = path.join(dirPath, manifest.frontend.style);
      if (!fs.existsSync(stylePath)) {
        throw new Error(`plugins/${dirName}: frontend.style not found: ${manifest.frontend.style}`);
      }
    }
    if (seenIds.has(manifest.id)) {
      throw new Error(`Duplicate plugin id: ${manifest.id}`);
    }
    seenIds.add(manifest.id);

    const files = collectFiles(dirPath);
    const archiveBuf = buildZipArchive(files);
    const safeVer = String(manifest.version).replace(/[^A-Za-z0-9._-]/g, "_");
    const vpkgName = `${dirName}-${safeVer}.vpkg`;
    fs.writeFileSync(path.join(PACKAGES_DIR, vpkgName), archiveBuf);

    const sha256 = crypto.createHash("sha256").update(archiveBuf).digest("hex");
    marketplacePlugins.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      tier: manifest.tier,
      author: manifest.author || "leohu-hcl",
      description: manifest.description || "",
      capabilities: manifest.capabilities || [],
      downloadUrl: `${baseUrl}/packages/${vpkgName}`,
      sha256,
      tags: Array.isArray(manifest.tags)
        ? manifest.tags
        : [manifest.tier === "external_bridge" ? "Tier 2 Sidecar" : "Tier 1 ESM"],
      ...i18nField,
    });
    console.log(`[packed] ${vpkgName} (${archiveBuf.length} bytes, sha256=${sha256.slice(0, 12)}…)`);
  }
}

// 2. Merge external repository entries from `external-plugins.json`
const extFile = path.join(ROOT, "external-plugins.json");
if (fs.existsSync(extFile)) {
  const extData = JSON.parse(fs.readFileSync(extFile, "utf8"));
  for (const item of extData.plugins || []) {
    validateExternalManifest(
      { ...item, apiVersion: item.apiVersion || "1.0" },
      `external-plugins.json (${item.id || "unknown"})`,
    );
    if (!/^https:\/\/.+/.test(String(item.downloadUrl || ""))) {
      throw new Error(`external-plugins.json (${item.id}): downloadUrl must be an absolute https:// URL`);
    }
    if (seenIds.has(item.id)) {
      throw new Error(`Duplicate plugin id: ${item.id}`);
    }
    seenIds.add(item.id);
    marketplacePlugins.push({
      id: item.id,
      name: item.name,
      version: item.version,
      tier: item.tier,
      author: item.author || "leohu-hcl",
      description: item.description || "",
      capabilities: item.capabilities || [],
      downloadUrl: item.downloadUrl,
      sha256: item.sha256 || null,
      ...(item.platformDownloads ? { platformDownloads: item.platformDownloads } : {}),
      ...(item.i18n ? { i18n: item.i18n } : {}),
      tags: Array.isArray(item.tags) ? item.tags : [],
    });
  }
}

const updatedAt = new Date().toISOString();
const indexObj = {
  name: catalog.name || "Vexel Plugin Index",
  updatedAt,
  plugins: marketplacePlugins,
};

fs.writeFileSync(
  path.join(DIST_DIR, "marketplace-index.json"),
  JSON.stringify(indexObj, null, 2) + "\n",
  "utf8",
);

// Also emit a sibling local-disk index using relative `packages/<file>.vpkg` paths
// so developers can upgrade/install directly from `dist/` without pulling from GitHub Pages.
const toLocalDownloadUrl = (url) => {
  const prefix = `${baseUrl}/packages/`;
  if (typeof url === "string" && url.startsWith(prefix)) {
    const rel = `packages/${url.slice(prefix.length)}`;
    if (fs.existsSync(path.join(DIST_DIR, rel))) {
      return rel;
    }
  }
  return url;
};
const localIndexObj = {
  ...indexObj,
  name: `${indexObj.name} (Local)`,
  plugins: marketplacePlugins.map((p) => ({
    ...p,
    downloadUrl: toLocalDownloadUrl(p.downloadUrl),
    ...(p.platformDownloads
      ? {
          platformDownloads: Object.fromEntries(
            Object.entries(p.platformDownloads).map(([plat, info]) => [
              plat,
              { ...info, downloadUrl: toLocalDownloadUrl(info.downloadUrl) },
            ]),
          ),
        }
      : {}),
  })),
};
fs.writeFileSync(
  path.join(DIST_DIR, "marketplace-index.local.json"),
  JSON.stringify(localIndexObj, null, 2) + "\n",
  "utf8",
);

const indexUrl = `${baseUrl}/marketplace-index.json`;
const pluginCards =
  marketplacePlugins.length === 0
    ? `<div class="empty">当前尚未发布可热安装的 <code>.vpkg</code> 外部插件。将插件目录放入 <code>plugins/</code> 或登记到 <code>external-plugins.json</code> 后推送到 <code>main</code>，即可自动构建并发布到此源。</div>`
    : marketplacePlugins
        .map((p) => {
          const platLinks = p.platformDownloads
            ? Object.entries(p.platformDownloads)
                .map(([plat, info]) => `<a href="${escapeHtml(info.downloadUrl)}">${escapeHtml(plat)}</a>`)
                .join(" · ")
            : `<a href="${escapeHtml(p.downloadUrl)}">下载 .vpkg</a>`;
          const langs = p.i18n ? Object.keys(p.i18n).join(" / ") : "zh-CN";
          return `<div class="card">
  <div class="row"><strong>${escapeHtml(p.name)}</strong><span class="mono">v${escapeHtml(p.version)} · ${escapeHtml(p.id)} · ${escapeHtml(langs)}</span></div>
  <p>${escapeHtml(p.description)}</p>
  <div class="row meta"><span class="mono">${escapeHtml(p.tier)}</span><span class="mono">${platLinks}</span></div>
</div>`;
        })
        .join("\n");

const sourceCards = (catalog.sourceOnlyPlugins || [])
  .map(
    (p) => `<div class="card">
  <div class="row"><strong>${escapeHtml(p.name)}</strong><span class="mono">v${escapeHtml(p.version)} · ${escapeHtml(p.id)}</span></div>
  <p>${escapeHtml(p.description)}</p>
  <div class="row meta"><span class="mono">Tier 0 内置源码（需随宿主编译）</span><a href="${escapeHtml(p.repoUrl)}" target="_blank" rel="noreferrer">查看 GitHub 仓库 →</a></div>
</div>`,
  )
  .join("\n");

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(catalog.name || "Vexel Plugin Index")}</title>
  <style>
    :root { color-scheme: dark; --bg: #0f1115; --surface: #171a21; --line: #282d38; --ink: #e8ecf3; --muted: #98a2b3; --accent: #38bdf8; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--ink); line-height: 1.5; }
    main { max-width: 820px; margin: 48px auto; padding: 0 20px; }
    h1 { font-size: 22px; margin: 0 0 8px; }
    h2 { font-size: 14px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; margin: 28px 0 12px; }
    p { margin: 6px 0; color: var(--muted); font-size: 13px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; color: var(--muted); }
    .box { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; margin: 16px 0; overflow-x: auto; }
    .box code { color: var(--accent); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }
    .card { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; margin-bottom: 10px; }
    .row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; }
    .meta { margin-top: 8px; font-size: 12px; }
    .empty { border: 1px dashed var(--line); border-radius: 8px; padding: 18px; color: var(--muted); font-size: 13px; }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    footer { margin-top: 36px; font-size: 12px; color: var(--muted); }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(catalog.name || "Vexel Plugin Index")}</h1>
    <p>${escapeHtml(catalog.description || "")}</p>
    <div class="box">
      <div class="mono" style="margin-bottom:4px;">在 Vexel「插件管理器 → 插件市场索引」中填入以下地址：</div>
      <code>${escapeHtml(indexUrl)}</code>
    </div>
    <h2>可热安装插件（.vpkg · ${marketplacePlugins.length}）</h2>
    ${pluginCards}
    ${sourceCards ? `<h2>内置源码插件（非 .vpkg 热装）</h2>\n${sourceCards}` : ""}
    <footer>Updated at <span class="mono">${escapeHtml(updatedAt)}</span> · <a href="./marketplace-index.json">marketplace-index.json</a></footer>
  </main>
</body>
</html>
`;

fs.writeFileSync(path.join(DIST_DIR, "index.html"), html, "utf8");
console.log(`[index] ${path.join(DIST_DIR, "marketplace-index.json")} (${marketplacePlugins.length} .vpkg plugins)`);
