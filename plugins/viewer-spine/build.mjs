import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";
import { vexelSharedPlugin } from "../../scripts/esbuild-vexel-shared.mjs";

const dir = import.meta.dirname;
const outDir = path.join(dir, "frontend");
const chunksDir = path.join(outDir, "chunks");

fs.rmSync(chunksDir, { recursive: true, force: true });
fs.rmSync(path.join(outDir, "index.mjs"), { force: true });
fs.mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(dir, "src", "index.tsx")],
  bundle: true,
  splitting: true,
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  minify: true,
  outdir: outDir,
  entryNames: "index",
  chunkNames: "chunks/[name]-[hash]",
  outExtension: { ".js": ".mjs" },
  plugins: [vexelSharedPlugin()],
  logLevel: "info",
});
