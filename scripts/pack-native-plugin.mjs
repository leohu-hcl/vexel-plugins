#!/usr/bin/env node
/**
 * Packs a native Tier 2 Rust Sidecar plugin (`tools-ocr` / `workflow-review`) for a specific platform:
 *   node scripts/pack-native-plugin.mjs \
 *     --plugin tools-ocr \
 *     --platform windows-x86_64 \
 *     --binary sidecars/target/release/vexel-ocr-sidecar.exe \
 *     --out-dir dist/native
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import zlib from "node:zlib";

const ROOT = path.resolve(import.meta.dirname, "..");

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const k = argv[i].slice(2);
      const v = argv[i + 1];
      args[k] = v;
      i++;
    }
  }
  return args;
}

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

function buildZipArchive(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { rel, full, executable } of files) {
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
    // Version made by: Unix (3 << 8) | 20 so external attributes carry Unix mode bits
    centralHeader.writeUInt16LE((3 << 8) | 20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    const unixMode = executable ? 0o100755 : 0o100644;
    centralHeader.writeUInt32LE((unixMode << 16) >>> 0, 38);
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

const args = parseArgs(process.argv.slice(2));
const pluginDirName = args.plugin;
const platformKey = args.platform;
const binaryPath = args.binary ? path.resolve(ROOT, args.binary) : "";
const outDir = path.resolve(ROOT, args["out-dir"] || "dist/native");

if (!pluginDirName || !platformKey || !binaryPath) {
  console.error("Usage: node scripts/pack-native-plugin.mjs --plugin <dir> --platform <key> --binary <path> [--out-dir <dir>]");
  process.exit(1);
}

const pluginDir = path.join(ROOT, "plugins", pluginDirName);
const manifestPath = path.join(pluginDir, "manifest.json");
if (!fs.existsSync(manifestPath)) {
  throw new Error(`Missing manifest: ${manifestPath}`);
}
if (!fs.existsSync(binaryPath)) {
  throw new Error(`Missing compiled binary: ${binaryPath}`);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const buildScript = path.join(pluginDir, "build.mjs");
if (fs.existsSync(buildScript)) {
  console.log(`[build] plugins/${pluginDirName}/build.mjs`);
  execFileSync(process.execPath, [buildScript], { cwd: pluginDir, stdio: "inherit" });
}

const backendRel = manifest.backend?.entry?.[platformKey];
if (!backendRel) {
  throw new Error(`plugins/${pluginDirName}/manifest.json missing backend.entry["${platformKey}"]`);
}

const files = [];
files.push({ rel: "manifest.json", full: manifestPath, executable: false });

const frontendDir = path.join(pluginDir, "frontend");
if (fs.existsSync(frontendDir)) {
  const stack = [frontendDir];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) {
        files.push({
          rel: path.relative(pluginDir, full).replace(/\\/g, "/"),
          full,
          executable: false,
        });
      }
    }
  }
}

const localesSubdir = String(manifest.locales?.dir || "locales").replace(/^\/+|\/+$/g, "");
const localesDir = path.join(pluginDir, localesSubdir);
if (fs.existsSync(localesDir) && fs.statSync(localesDir).isDirectory()) {
  const stack = [localesDir];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) {
        files.push({
          rel: path.relative(pluginDir, full).replace(/\\/g, "/"),
          full,
          executable: false,
        });
      }
    }
  }
}

files.push({
  rel: backendRel.replace(/\\/g, "/"),
  full: binaryPath,
  executable: true,
});
files.sort((a, b) => a.rel.localeCompare(b.rel));

fs.mkdirSync(outDir, { recursive: true });
const safeVer = String(manifest.version).replace(/[^A-Za-z0-9._-]/g, "_");
const vpkgName = `${pluginDirName}-${safeVer}-${platformKey}.vpkg`;
const vpkgPath = path.join(outDir, vpkgName);
const archiveBuf = buildZipArchive(files);
fs.writeFileSync(vpkgPath, archiveBuf);

const sha256 = crypto.createHash("sha256").update(archiveBuf).digest("hex");
const meta = {
  id: manifest.id,
  dirName: pluginDirName,
  name: manifest.name,
  version: manifest.version,
  tier: manifest.tier,
  author: manifest.author || "Vexel",
  description: manifest.description || "",
  capabilities: manifest.capabilities || [],
  tags: Array.isArray(manifest.tags) ? manifest.tags : ["Tier 2 Sidecar"],
  platform: platformKey,
  fileName: vpkgName,
  sha256,
  bytes: archiveBuf.length,
};
fs.writeFileSync(
  path.join(outDir, `${pluginDirName}-${safeVer}-${platformKey}.meta.json`),
  JSON.stringify(meta, null, 2) + "\n",
  "utf8",
);
console.log(`[packed-native] ${vpkgName} (${archiveBuf.length} bytes, sha256=${sha256.slice(0, 12)}…)`);
