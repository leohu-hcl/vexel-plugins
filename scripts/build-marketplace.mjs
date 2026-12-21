#!/usr/bin/env node
/**
 * Builds the static Vexel plugin marketplace (`dist/`):
 *   - Packs any `plugins/<dir>/` containing `manifest.json` into `dist/packages/<dir>-<ver>.vpkg`
 *   - Merges validated external plugin entries from `external-plugins.json`
 *   - Generates `dist/marketplace-index.json` with absolute HTTPS download URLs
 *   - Generates a static landing page `dist/index.html` for GitHub Pages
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

// IEEE 802.3 CRC32 (zero external dependencies)
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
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

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "catalog.json"), "utf8"));
const baseUrl = String(catalog.baseUrl || "https://leohu-hcl.github.io/vexel-plugins").replace(/\/+$/, "");

fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(PACKAGES_DIR, { recursive: true });

const seenIds = new Set();
const marketplacePlugins = [];

// 1. Pack in-repo external `.vpkg` plugins from `plugins/*/`
if (fs.existsSync(PLUGINS_DIR)) {
  const dirs = fs
    .readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  for (const dirName of dirs) {
    const dirPath = path.join(PLUGINS_DIR, dirName);
    const manifestPath = path.join(dirPath, "manifest.json");
    if (!fs.existsSync(manifestPath)) continue;

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    validateExternalManifest(manifest, `plugins/${dirName}/manifest.json`);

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

const indexUrl = `${baseUrl}/marketplace-index.json`;
const pluginCards =
  marketplacePlugins.length === 0
    ? `<div class="empty">当前尚未发布可热安装的 <code>.vpkg</code> 外部插件。将插件目录放入 <code>plugins/</code> 或登记到 <code>external-plugins.json</code> 后推送到 <code>main</code>，即可自动构建并发布到此源。</div>`
    : marketplacePlugins
        .map(
          (p) => `<div class="card">
  <div class="row"><strong>${escapeHtml(p.name)}</strong><span class="mono">v${escapeHtml(p.version)} · ${escapeHtml(p.id)}</span></div>
  <p>${escapeHtml(p.description)}</p>
  <div class="row meta"><span class="mono">${escapeHtml(p.tier)}</span><a href="${escapeHtml(p.downloadUrl)}">下载 .vpkg</a></div>
</div>`,
        )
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
    ${sourceCards ? `<h2>官方/内置源码插件（非 .vpkg 热装）</h2>\n${sourceCards}` : ""}
    <footer>Updated at <span class="mono">${escapeHtml(updatedAt)}</span> · <a href="./marketplace-index.json">marketplace-index.json</a></footer>
  </main>
</body>
</html>
`;

fs.writeFileSync(path.join(DIST_DIR, "index.html"), html, "utf8");
console.log(`[index] ${path.join(DIST_DIR, "marketplace-index.json")} (${marketplacePlugins.length} .vpkg plugins)`);
