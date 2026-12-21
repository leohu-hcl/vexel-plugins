import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

/**
 * Generates a self-contained, preflight-free Tailwind v4 utility stylesheet (`frontend/style.css`)
 * scanned strictly from `srcDir` using Vexel's `--vx-*` semantic tokens.
 */
export function buildPluginTailwindCss({ srcDir, outFile, extraCss = "" }) {
  const cliJs = path.join(REPO_ROOT, "node_modules", "@tailwindcss", "cli", "dist", "index.mjs");
  if (!fs.existsSync(cliJs)) {
    throw new Error(`Missing @tailwindcss/cli at ${cliJs}. Run npm install in vexel-plugins.`);
  }

  const normalizedSrc = path.resolve(srcDir).replace(/\\/g, "/");
  const entryCss = `
@import "tailwindcss/theme.css" reference;
@theme inline {
  --color-vx-ground: var(--vx-ground);
  --color-vx-rail: var(--vx-rail);
  --color-vx-surface: var(--vx-surface);
  --color-vx-canvas: var(--vx-canvas);
  --color-vx-hud: var(--vx-hud);
  --color-vx-elevated: var(--vx-elevated);
  --color-vx-ink: var(--vx-ink);
  --color-vx-ink-soft: var(--vx-ink-soft);
  --color-vx-ink-muted: var(--vx-ink-muted);
  --color-vx-line: var(--vx-line);
  --color-vx-line-strong: var(--vx-line-strong);
  --color-vx-accent: var(--vx-accent);
  --color-vx-studio: var(--vx-studio);
  --color-vx-guide: var(--vx-guide);
  --color-vx-ok: var(--vx-ok);
  --color-vx-warn: var(--vx-warn);
  --color-vx-danger: var(--vx-danger);
}
@import "tailwindcss/utilities.css" source("${normalizedSrc}");
${extraCss}
`.trim();

  const tmpFile = path.join(
    REPO_ROOT,
    `.tmp-tw-${path.basename(path.dirname(path.dirname(outFile)))}-${process.pid}.css`,
  );
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(tmpFile, entryCss, "utf8");
  try {
    execFileSync(process.execPath, [cliJs, "-i", tmpFile, "-o", outFile, "--minify"], {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}
