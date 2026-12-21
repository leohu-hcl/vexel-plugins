import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";
import { vexelSharedPlugin } from "../../scripts/esbuild-vexel-shared.mjs";
import { buildPluginTailwindCss } from "../../scripts/build-plugin-css.mjs";

const dir = import.meta.dirname;
const srcDir = path.join(dir, "src");
const outDir = path.join(dir, "frontend");

fs.rmSync(path.join(outDir, "index.mjs"), { force: true });
fs.rmSync(path.join(outDir, "style.css"), { force: true });
fs.mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(srcDir, "index.tsx")],
  bundle: true,
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  minify: true,
  outfile: path.join(outDir, "index.mjs"),
  plugins: [vexelSharedPlugin({ srcDir })],
  logLevel: "info",
});

buildPluginTailwindCss({
  srcDir,
  outFile: path.join(outDir, "style.css"),
});
