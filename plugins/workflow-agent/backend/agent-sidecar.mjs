import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const PLUGIN_DIR = process.env.VEXEL_PLUGIN_DIR || process.cwd();
const DATA_DIR = path.join(PLUGIN_DIR, ".data");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const LOCK_FILE = path.join(DATA_DIR, "state.lock");
const IS_WIN = process.platform === "win32";
const OWNER_ID = `${process.pid}:${crypto.randomUUID()}`;
const LOCK_TTL_MS = 30_000;
const PLUGIN_VERSION = "2.1.0";

const AGY_HEADLESS_SETTINGS = '{"title":null,"statusLine":null}';

const TOOLS_META = {
  agy: { tool: "agy", displayName: "Antigravity (agy)", binaries: ["agy"], supportsWorkspaceMode: true, streamMode: "agy_stream_json" },
  codex: { tool: "codex", displayName: "Codex CLI", binaries: ["codex"], supportsWorkspaceMode: true, streamMode: "codex_jsonl" },
  claude: { tool: "claude", displayName: "Claude Code", binaries: ["claude"], supportsWorkspaceMode: true, streamMode: "claude_stream_json" },
  omp: { tool: "omp", displayName: "OMP (Oh-My-Pi)", binaries: ["omp"], supportsWorkspaceMode: false, streamMode: "plain_text" },
  pi: { tool: "pi", displayName: "Pi Agent", binaries: ["pi"], supportsWorkspaceMode: false, streamMode: "plain_text" },
};
const TOOL_ORDER = ["agy", "codex", "claude", "omp", "pi"];
const DIRECT_STAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "bmp", "tga", "gif"]);

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Persistent JSON state with cross-process advisory lock
// ---------------------------------------------------------------------------

function defaultConfig() {
  return {
    activeTool: "agy",
    timeoutSecs: 240,
    writebackMode: "advisory",
    customPrompt: "",
    profiles: {},
  };
}

function emptyState() {
  return {
    schemaVersion: 1,
    config: defaultConfig(),
    itemReviews: [],
    dirReviews: [],
  };
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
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
          throw new Error("AI 审图状态文件正被另一进程占用，请稍后重试");
        }
        sleepSync(30);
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

function normalizeConfig(raw) {
  const base = defaultConfig();
  if (!raw || typeof raw !== "object") return base;
  const activeTool = parseToolKindSafe(raw.activeTool) || "agy";
  const timeoutSecs = Math.min(1800, Math.max(30, Number(raw.timeoutSecs) || 240));
  const writebackMode = ["advisory", "mark_rejected", "auto_approve_low_risk"].includes(raw.writebackMode)
    ? raw.writebackMode
    : "advisory";
  const customPrompt = typeof raw.customPrompt === "string" ? raw.customPrompt : "";
  const profiles = {};
  if (raw.profiles && typeof raw.profiles === "object") {
    for (const [k, v] of Object.entries(raw.profiles)) {
      if (v && typeof v === "object") {
        profiles[k] = {
          executablePath: typeof v.executablePath === "string" ? v.executablePath : "",
          model: typeof v.model === "string" ? v.model : "",
          reasoningEffort: typeof v.reasoningEffort === "string" ? v.reasoningEffort : "",
          extraArgs: typeof v.extraArgs === "string" ? v.extraArgs : "",
        };
      }
    }
  }
  return { activeTool, timeoutSecs, writebackMode, customPrompt, profiles };
}

function loadState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return {
      schemaVersion: Number(parsed.schemaVersion || 1),
      config: normalizeConfig(parsed.config),
      itemReviews: Array.isArray(parsed.itemReviews) ? parsed.itemReviews : [],
      dirReviews: Array.isArray(parsed.dirReviews) ? parsed.dirReviews : [],
    };
  } catch {
    return emptyState();
  }
}

function saveState(st) {
  const tmp = `${STATE_FILE}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2), "utf8");
  fs.renameSync(tmp, STATE_FILE);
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

// ---------------------------------------------------------------------------
// Tool resolution, npm .cmd shim unwrapping, and model discovery
// ---------------------------------------------------------------------------

function parseToolKindSafe(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "omp") return "omp";
  if (s === "codex") return "codex";
  if (s === "claude" || s === "claude-code") return "claude";
  if (s === "pi") return "pi";
  if (s === "agy" || s === "antigravity") return "agy";
  return null;
}

function parseToolKind(raw) {
  const t = parseToolKindSafe(raw);
  if (!t) {
    throw new Error(`不支持的 Agent CLI '${raw}'（可选：agy / codex / claude / omp / pi）`);
  }
  return t;
}

function isFileSafe(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function findInPath(bin) {
  const pathVar = process.env.PATH || process.env.Path || "";
  const sep = IS_WIN ? ";" : ":";
  const dirs = pathVar.split(sep).filter(Boolean);

  if (IS_WIN) {
    const pushUniqueDir = (d) => {
      if (d && !dirs.some((x) => x.toLowerCase() === d.toLowerCase())) dirs.push(d);
    };
    if (process.env.APPDATA) pushUniqueDir(path.join(process.env.APPDATA, "npm"));
    if (process.env.LOCALAPPDATA) {
      pushUniqueDir(path.join(process.env.LOCALAPPDATA, "Programs", "Antigravity", "bin"));
    }
    if (process.env.USERPROFILE) {
      pushUniqueDir(path.join(process.env.USERPROFILE, ".local", "bin"));
      pushUniqueDir(path.join(process.env.USERPROFILE, ".cargo", "bin"));
    }
    const hasExt = path.extname(bin) !== "";
    const exts = [".exe", ".cmd", ".bat", ".com", ""];
    for (const dir of dirs) {
      if (hasExt) {
        const cand = path.join(dir, bin);
        if (isFileSafe(cand)) return cand;
      } else {
        for (const ext of exts) {
          const cand = path.join(dir, `${bin}${ext}`);
          if (isFileSafe(cand)) return cand;
        }
      }
    }
    return null;
  }

  for (const dir of dirs) {
    const cand = path.join(dir, bin);
    if (isFileSafe(cand)) return cand;
  }
  return null;
}

function resolveExecutable(tool, customPath) {
  const trimmed = String(customPath || "").trim();
  if (trimmed && isFileSafe(trimmed)) return trimmed;
  const meta = TOOLS_META[tool];
  if (!meta) return null;
  for (const bin of meta.binaries) {
    const found = findInPath(bin);
    if (found) return found;
  }
  return null;
}

/**
 * Unwraps Windows npm `.cmd` shims (`"%dp0%\node.exe" "%dp0%\node_modules\...\cli.js" %*`)
 * so `node.exe` spawns directly with `windowsHide: true` and zero cmd.exe escaping issues.
 */
function resolveNpmCmdShim(cmdPath) {
  if (!IS_WIN) return null;
  let content;
  try {
    content = fs.readFileSync(cmdPath, "utf8");
  } catch {
    return null;
  }
  const parent = path.dirname(cmdPath);
  const lines = content.split(/\r?\n/).reverse();
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if ((!line.includes("%dp0%") && !line.includes("%~dp0")) || !line.includes("node_modules")) {
      continue;
    }
    const tokens = [];
    const re = /"([^"]+)"/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      tokens.push(m[1]);
    }
    for (const tok of tokens) {
      if (tok.includes("node_modules") && /\.(js|mjs|cjs)$/i.test(tok)) {
        const rel = tok
          .replace(/%dp0%[\\/]/gi, "")
          .replace(/%~dp0[\\/]/gi, "");
        const script = path.join(parent, rel);
        if (isFileSafe(script)) {
          const localNode = path.join(parent, "node.exe");
          const nodeBin = isFileSafe(localNode) ? localNode : (findInPath("node") || process.execPath);
          return { bin: nodeBin, script };
        }
      }
    }
  }
  return null;
}

function buildSpawnSpec(exePath, args) {
  const env = {
    ...process.env,
    RUST_LOG: "off",
    RUST_BACKTRACE: "0",
    NO_COLOR: "1",
  };
  if (IS_WIN) {
    const ext = path.extname(exePath).toLowerCase();
    if (ext === ".cmd" || ext === ".bat") {
      const unwrapped = resolveNpmCmdShim(exePath);
      if (unwrapped) {
        return { cmd: unwrapped.bin, args: [unwrapped.script, ...args], env };
      }
      return { cmd: "cmd.exe", args: ["/C", exePath, ...args], env };
    }
  }
  return { cmd: exePath, args: [...args], env };
}

function detectTools(cfg) {
  return TOOL_ORDER.map((tool) => {
    const meta = TOOLS_META[tool];
    const custom = cfg.profiles?.[tool]?.executablePath || "";
    const resolved = resolveExecutable(tool, custom);
    return {
      tool,
      displayName: meta.displayName,
      installed: Boolean(resolved),
      resolvedPath: resolved,
      supportsWorkspaceMode: meta.supportsWorkspaceMode,
    };
  });
}

function pushUniqueModel(out, id, label, reasoningLevels = [], defaultReasoningLevel = null) {
  const cleanId = String(id || "").trim();
  if (!cleanId) return;
  const finalLabel = String(label || "").trim() || cleanId;
  const existing = out.find((m) => m.id === cleanId);
  if (existing) {
    if (existing.reasoningLevels.length === 0 && reasoningLevels.length > 0) {
      existing.reasoningLevels = reasoningLevels;
    }
    if (!existing.defaultReasoningLevel && defaultReasoningLevel) {
      existing.defaultReasoningLevel = defaultReasoningLevel;
    }
    return;
  }
  out.push({ id: cleanId, label: finalLabel, reasoningLevels, defaultReasoningLevel });
}

function runSyncCommand(exePath, args, opts = {}) {
  const spec = buildSpawnSpec(exePath, args);
  const started = Date.now();
  const res = spawnSync(spec.cmd, spec.args, {
    cwd: opts.cwd || undefined,
    input: opts.stdinText ?? undefined,
    env: spec.env,
    encoding: "utf8",
    timeout: (opts.timeoutSecs || 15) * 1000,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  const durationMs = Date.now() - started;
  if (res.error) {
    throw new Error(`执行失败 (${path.basename(exePath)}): ${res.error.message}`);
  }
  return {
    ok: res.status === 0,
    stdout: String(res.stdout || ""),
    stderr: String(res.stderr || ""),
    durationMs,
  };
}

function fetchModels(tool, customPath) {
  const home = os.homedir();
  const out = [];
  if (tool === "codex") {
    const codexDir = path.join(home, ".codex");
    try {
      const val = JSON.parse(fs.readFileSync(path.join(codexDir, "models_cache.json"), "utf8"));
      for (const item of val.models || []) {
        if (String(item.visibility || "").toLowerCase() === "hide") continue;
        const slug = item.slug || item.id;
        if (!slug) continue;
        const label = item.display_name || item.name || slug;
        const levels = Array.isArray(item.supported_reasoning_levels)
          ? item.supported_reasoning_levels
              .map((x) => (typeof x === "string" ? x : x?.effort))
              .filter(Boolean)
          : [];
        pushUniqueModel(out, slug, label, levels, item.default_reasoning_level || null);
      }
    } catch {}
    try {
      const raw = fs.readFileSync(path.join(codexDir, "config.toml"), "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const t = line.trim();
        if (t.startsWith("model")) {
          const idx = t.indexOf("=");
          if (idx > 0) {
            const clean = t.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
            if (clean) pushUniqueModel(out, clean, clean);
          }
        }
      }
    } catch {}
    return out;
  }

  if (tool === "claude") {
    try {
      const val = JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"));
      if (typeof val.model === "string") pushUniqueModel(out, val.model, val.model);
      if (val.env && typeof val.env === "object") {
        for (const k of [
          "ANTHROPIC_MODEL",
          "ANTHROPIC_DEFAULT_SONNET_MODEL",
          "ANTHROPIC_DEFAULT_OPUS_MODEL",
          "ANTHROPIC_DEFAULT_HAIKU_MODEL",
        ]) {
          if (typeof val.env[k] === "string") pushUniqueModel(out, val.env[k], val.env[k]);
        }
      }
    } catch {}
    return out;
  }

  if (tool === "omp") {
    try {
      const raw = fs.readFileSync(path.join(home, ".omp", "agent", "models.yml"), "utf8");
      let currentProvider = "";
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const indent = line.length - line.trimStart().length;
        if (indent === 2 && trimmed.endsWith(":")) {
          currentProvider = trimmed.slice(0, -1);
        } else if (trimmed.startsWith("- id:")) {
          const id = trimmed.slice(5).trim().replace(/^["']|["']$/g, "");
          if (id) {
            const full = currentProvider ? `${currentProvider}/${id}` : id;
            pushUniqueModel(out, full, full);
          }
        }
      }
    } catch {}
    return out;
  }

  const exe = resolveExecutable(tool, customPath);
  if (!exe) return out;

  if (tool === "agy") {
    let stdout = "";
    try {
      const r1 = runSyncCommand(exe, ["--settings", AGY_HEADLESS_SETTINGS, "models"], { timeoutSecs: 15 });
      if (r1.ok) stdout = r1.stdout;
    } catch {}
    if (!stdout) {
      try {
        const r2 = runSyncCommand(exe, ["models"], { timeoutSecs: 15 });
        if (r2.ok) stdout = r2.stdout;
      } catch {}
    }
    for (const line of stdout.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("Fetching")) continue;
      const tabIdx = t.indexOf("\t");
      if (tabIdx > 0) {
        pushUniqueModel(out, t.slice(0, tabIdx), t.slice(tabIdx + 1));
      } else if (!t.includes(" ")) {
        pushUniqueModel(out, t, t);
      }
    }
    return out;
  }

  if (tool === "pi") {
    try {
      const r = runSyncCommand(exe, ["--list-models"], { timeoutSecs: 15 });
      if (r.ok) {
        for (const line of r.stdout.split(/\r?\n/)) {
          const t = line.trim();
          if (!t || t.startsWith("provider") || t.startsWith("---")) continue;
          const cols = t.split(/\s+/);
          if (cols.length >= 2) {
            const id = `${cols[0]}/${cols[1]}`;
            pushUniqueModel(out, id, id);
          }
        }
      }
    } catch {}
    return out;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Invocation builder & output parsers (1:1 with vexel-plugin-agent)
// ---------------------------------------------------------------------------

function splitExtraArgs(raw) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (const ch of String(raw || "")) {
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if ((ch === " " || ch === "\t") && !inQuotes) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function normalizeEffort(tool, raw) {
  const eff = String(raw || "").trim().toLowerCase();
  if (!eff || eff === "default" || eff === "auto") return null;
  if (tool === "codex") return eff === "off" ? "none" : eff;
  if (tool === "claude") {
    if (eff === "off" || eff === "none" || eff === "minimal") return "low";
    if (eff === "ultra" || eff === "persistent") return "max";
    return eff;
  }
  if (tool === "agy") {
    if (eff === "off") return "none";
    if (eff === "minimal") return "low";
    if (eff === "ultra" || eff === "persistent") return "max";
    return eff;
  }
  if (eff === "none") return "off";
  if (eff === "ultra" || eff === "persistent") return "max";
  return eff;
}

function buildAgentInvocation(tool, profile, stagingDir, prompt, stagedImages, streaming) {
  const model = String(profile?.model || "").trim();
  const extras = splitExtraArgs(profile?.extraArgs || "");
  const effort = normalizeEffort(tool, profile?.reasoningEffort || "");
  const args = [];

  if (tool === "omp") {
    args.push("-p", "--no-session", "--no-tools", "--mode=text");
    if (model) args.push(`--model=${model}`);
    if (effort) args.push(`--thinking=${effort}`);
    args.push(...extras);
    fs.writeFileSync(path.join(stagingDir, "prompt.md"), prompt, "utf8");
    for (const img of stagedImages) args.push(`@${img}`);
    args.push("@prompt.md", "请严格按照 @prompt.md 中的要求完成审核，仅输出 JSON 结果。");
    return { args, stdinText: null };
  }

  if (tool === "pi") {
    args.push("-p", "--no-session", "--no-tools", "--mode", "text");
    if (model) args.push("--model", model);
    if (effort) args.push("--thinking", effort);
    args.push(...extras);
    fs.writeFileSync(path.join(stagingDir, "prompt.md"), prompt, "utf8");
    for (const img of stagedImages) args.push(`@${img}`);
    args.push("@prompt.md", "请严格按照 @prompt.md 中的要求完成审核，仅输出 JSON 结果。");
    return { args, stdinText: null };
  }

  if (tool === "codex") {
    args.push("exec", "-c", 'approval_policy="never"', "-c", "mcp_servers={}");
    if (effort) args.push("-c", `model_reasoning_effort="${effort}"`);
    args.push("--skip-git-repo-check", "--ephemeral", "--color", "never");
    if (streaming) args.push("--json");
    args.push("-s", "read-only");
    if (model) args.push("-m", model);
    for (const img of stagedImages) args.push("-i", path.join(stagingDir, img));
    args.push(...extras, "--", "-");
    return { args, stdinText: prompt };
  }

  if (tool === "claude") {
    args.push("-p", "--no-session-persistence", "--output-format");
    if (streaming) args.push("stream-json", "--verbose", "--include-partial-messages");
    else args.push("text");
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort);
    if (stagedImages.length > 0) {
      args.push("--add-dir", stagingDir, "--allowed-tools", "Read,Glob");
    } else {
      args.push("--tools", "");
    }
    args.push(...extras);
    return { args, stdinText: prompt };
  }

  // agy
  args.push(
    "--settings",
    AGY_HEADLESS_SETTINGS,
    "--output-format",
    streaming ? "stream-json" : "text",
    "--disable-slash-commands",
    "--dangerously-skip-permissions",
  );
  if (model) args.push("--model", model);
  if (effort) args.push("--effort", effort);
  const usePromptFile = prompt.length > 2000 || stagedImages.length > 0;
  if (usePromptFile) {
    const promptFile = path.join(stagingDir, "prompt.md");
    fs.writeFileSync(promptFile, prompt, "utf8");
    args.push("--add-dir", stagingDir, ...extras, "-p");
    args.push(
      `请先使用读文件工具完整阅读 ${promptFile} 中的审核任务说明与图片路径（不要修改任何文件），严格按照要求审阅后仅输出规定的 JSON 结果。`,
    );
  } else {
    args.push(...extras, "-p", prompt);
  }
  return { args, stdinText: null };
}

function truncateChars(s, maxChars) {
  const chars = Array.from(String(s || ""));
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join("")}…` : chars.join("");
}

function parseVerdict(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "approve" || s === "approved" || s === "pass" || s === "ok") return "approve";
  if (s === "reject" || s === "rejected" || s === "fail" || s === "failed") return "reject";
  return "needs_review";
}

function parseRisk(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "low" || s === "info") return "low";
  if (s === "high" || s === "critical" || s === "error") return "high";
  return "medium";
}

function extractJsonCandidates(raw) {
  const trimmed = String(raw || "").trim();
  const candidates = [];
  let search = trimmed;
  while (true) {
    const start = search.indexOf("```");
    if (start < 0) break;
    let body = search.slice(start + 3);
    if (body.startsWith("json") || body.startsWith("JSON")) body = body.slice(4);
    const end = body.indexOf("```");
    if (end < 0) break;
    candidates.push(body.slice(0, end).trim());
    search = body.slice(end + 3);
  }
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first >= 0 && last > first) {
    candidates.push(trimmed.slice(first, last + 1));
  }
  return candidates;
}

function parseSingleReviewOutput(raw) {
  const cands = extractJsonCandidates(raw).reverse();
  for (const cand of cands) {
    try {
      const p = JSON.parse(cand);
      if (p && typeof p === "object" && !Array.isArray(p)) {
        const verdict = parseVerdict(p.verdict);
        const risk = String(p.risk || "").trim()
          ? parseRisk(p.risk)
          : verdict === "approve"
            ? "low"
            : "medium";
        const summary = String(p.summary || "").trim() || "已完成 AI 审核";
        const findings = Array.isArray(p.findings) ? p.findings.map((x) => String(x)) : [];
        const suggestedNote = String(p.suggested_note ?? p.suggestedNote ?? "").trim();
        return { verdict, risk, summary, findings, suggestedNote };
      }
    } catch {}
  }
  const fallback = String(raw || "")
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(" ");
  return {
    verdict: "needs_review",
    risk: "medium",
    summary: fallback ? truncateChars(fallback, 240) : "Agent 返回为空，请检查 CLI 登录状态或模型配置",
    findings: [],
    suggestedNote: "",
  };
}

function parseDirectoryReviewOutput(raw) {
  const cands = extractJsonCandidates(raw).reverse();
  for (const cand of cands) {
    try {
      const p = JSON.parse(cand);
      if (p && typeof p === "object" && !Array.isArray(p)) {
        const verdict = parseVerdict(p.verdict);
        const risk = String(p.risk || "").trim()
          ? parseRisk(p.risk)
          : verdict === "approve"
            ? "low"
            : "medium";
        const summary = String(p.summary || "").trim() || "已完成整包目录联合审核";
        const issues = Array.isArray(p.issues)
          ? p.issues.map((i) => ({
              relPath: String(i.rel_path ?? i.relPath ?? ""),
              severity: String(i.severity || "warning").trim().toLowerCase() || "warning",
              category: String(i.category || "visual").trim() || "visual",
              message: String(i.message || ""),
              suggestion: String(i.suggestion || ""),
            }))
          : [];
        const itemVerdicts = Array.isArray(p.items)
          ? p.items
              .filter((it) => String(it.rel_path ?? it.relPath ?? "").trim())
              .map((it) => ({
                relPath: String(it.rel_path ?? it.relPath ?? ""),
                verdict: parseVerdict(it.verdict),
                summary: String(it.summary || ""),
              }))
          : [];
        return { verdict, risk, summary, issues, itemVerdicts };
      }
    } catch {}
  }
  const single = parseSingleReviewOutput(raw);
  return {
    verdict: single.verdict,
    risk: single.risk,
    summary: single.summary,
    issues: [],
    itemVerdicts: [],
  };
}

// ---------------------------------------------------------------------------
// Stream parsers (agy / claude / codex / plain_text)
// ---------------------------------------------------------------------------

function makeEvent(runId, kind, text, toolName = null, tokens = null) {
  return { runId, kind, text, toolName, tokens, timestampMs: Date.now() };
}

function parseStreamLine(streamMode, runId, line, st, pushTrace, emit) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let val;
  try {
    val = JSON.parse(trimmed);
  } catch {
    st.fallbackLines.push(line);
    emit(makeEvent(runId, "text_delta", line));
    return;
  }

  const type = String(val.type || "");
  if (streamMode === "agy_stream_json") {
    if (type === "session_start" || type === "init") {
      const model = val.session?.model || val.model || "default";
      const msg = `agy 会话已就绪（模型：${model}）`;
      pushTrace(msg);
      emit(makeEvent(runId, "status", msg));
    } else if (type === "step_update" && val.step_update) {
      const su = val.step_update;
      if (su.step_type === "tool") {
        const tname = su.tool_name || su.tool_info?.name || "tool";
        if (su.state === "ACTIVE") {
          const msg = `调用工具 ${tname}`;
          pushTrace(`TOOL START: ${msg}`);
          emit(makeEvent(runId, "tool_start", msg, tname));
        } else if (su.state === "DONE") {
          const msg = `工具完成 ${tname}`;
          pushTrace(`TOOL DONE: ${msg}`);
          emit(makeEvent(runId, "tool_done", msg, tname));
        }
      } else if (su.step_type === "agent_response") {
        if (typeof su.text_delta === "string" && su.text_delta) {
          st.accumulatedText += su.text_delta;
          emit(makeEvent(runId, "text_delta", su.text_delta));
        }
        const total = su.usage?.total_tokens;
        if (typeof total === "number") {
          const msg = `累计 Token：${total}`;
          pushTrace(msg);
          emit(makeEvent(runId, "usage", msg, null, total));
        }
      }
    } else if (type === "result" && val.result) {
      if (typeof val.result.response === "string" && val.result.response) {
        st.finalResponse = val.result.response;
      }
      if (typeof val.result.error === "string" && val.result.error.trim()) {
        st.resultError = val.result.error.trim();
        emit(makeEvent(runId, "warning", truncateChars(st.resultError, 200)));
      }
      const total = val.result.usage?.total_tokens;
      if (typeof total === "number") {
        const msg = `推理完成 · 共消耗 ${total} tokens`;
        pushTrace(msg);
        emit(makeEvent(runId, "usage", msg, null, total));
      }
    }
    return;
  }

  if (streamMode === "claude_stream_json") {
    if (type === "system") {
      const model = val.model || "claude";
      const msg = `Claude Code 会话已就绪（模型：${model}）`;
      pushTrace(msg);
      emit(makeEvent(runId, "status", msg));
    } else if (type === "stream_event") {
      const delta = val.event?.delta?.text;
      if (typeof delta === "string" && delta) {
        st.accumulatedText += delta;
        emit(makeEvent(runId, "text_delta", delta));
      } else if (val.event?.content_block?.type === "tool_use") {
        const tname = val.event.content_block.name || "tool";
        const msg = `调用工具 ${tname}`;
        pushTrace(`TOOL START: ${msg}`);
        emit(makeEvent(runId, "tool_start", msg, tname));
      }
    } else if (type === "assistant") {
      const arr = val.message?.content;
      if (Array.isArray(arr) && !st.accumulatedText) {
        for (const block of arr) {
          if (block?.type === "text" && typeof block.text === "string" && block.text) {
            st.accumulatedText += block.text;
            emit(makeEvent(runId, "text_delta", block.text));
          }
        }
      }
    } else if (type === "result") {
      if (typeof val.result === "string" && val.result) st.finalResponse = val.result;
      if (val.is_error === true && typeof val.result === "string") {
        st.resultError = val.result;
        emit(makeEvent(runId, "warning", truncateChars(val.result, 200)));
      }
      const inp = Number(val.usage?.input_tokens || 0);
      const out = Number(val.usage?.output_tokens || 0);
      if (inp + out > 0) {
        const msg = `完成 · 输入 ${inp} · 输出 ${out} tokens`;
        pushTrace(msg);
        emit(makeEvent(runId, "usage", msg, null, inp + out));
      }
    }
    return;
  }

  if (streamMode === "codex_jsonl") {
    if (type === "thread.started") {
      const msg = "Codex 会话已就绪";
      pushTrace(msg);
      emit(makeEvent(runId, "status", msg));
    } else if (type === "item.started" || type === "item.updated" || type === "item.completed") {
      const item = val.item;
      if (!item) return;
      if (item.type === "view_image" || item.type === "image_view" || item.type === "read_image") {
        const kind = type === "item.completed" ? "tool_done" : "tool_start";
        const p = item.path || item.file_path || "image";
        const short = String(p).split(/[\\/]/).pop() || p;
        const msg = `查看图片: ${short}`;
        pushTrace(msg);
        emit(makeEvent(runId, kind, msg, "view_image"));
      } else if (item.type === "agent_message" && typeof item.text === "string" && item.text) {
        const txt = item.text;
        if (type === "item.completed") st.finalResponse = txt;
        if (txt.length > st.accumulatedText.length && txt.startsWith(st.accumulatedText)) {
          const delta = txt.slice(st.accumulatedText.length);
          st.accumulatedText = txt;
          emit(makeEvent(runId, "text_delta", delta));
        } else if (type === "item.completed" && st.accumulatedText !== txt) {
          st.accumulatedText = txt;
          emit(makeEvent(runId, "text_delta", txt));
        }
      }
    } else if (type === "turn.completed") {
      const inp = Number(val.usage?.input_tokens || 0);
      const out = Number(val.usage?.output_tokens || 0);
      if (inp + out > 0) {
        const msg = `完成 · 输入 ${inp} · 输出 ${out} tokens`;
        pushTrace(msg);
        emit(makeEvent(runId, "usage", msg, null, inp + out));
      }
    } else if (type === "error" || type === "turn.failed") {
      const err = val.message || val.error?.message || "Codex 执行异常";
      st.resultError = err;
      emit(makeEvent(runId, "warning", truncateChars(err, 200)));
    }
  }
}

// ---------------------------------------------------------------------------
// Image staging & prompts
// ---------------------------------------------------------------------------

function stripExtendedPrefix(p) {
  let s = String(p || "").trim();
  if (IS_WIN) {
    if (s.startsWith("\\\\?\\UNC\\")) return "\\\\" + s.slice(8);
    if (s.startsWith("\\\\?\\")) return s.slice(4);
  }
  return s;
}

function resolveCandidateFilePath(target, dataDir) {
  const sha = String(target.sha256 || "").trim();
  if (sha && !sha.startsWith("meta:") && dataDir) {
    const casPath = path.join(stripExtendedPrefix(dataDir), "snapshots", "objects", sha.slice(0, 2), sha);
    if (isFileSafe(casPath)) return casPath;
  }
  const src = stripExtendedPrefix(target.sourcePath || "");
  if (src && isFileSafe(src)) return src;
  return null;
}

function stageImage(target, stagingDir, baseName, dataDir) {
  if (typeof target.previewBase64 === "string" && target.previewBase64.length > 0) {
    const ext = target.previewExt || "png";
    const fname = `${baseName}.${ext}`;
    fs.writeFileSync(path.join(stagingDir, fname), Buffer.from(target.previewBase64, "base64"));
    return fname;
  }
  const srcPath = resolveCandidateFilePath(target, dataDir);
  if (!srcPath) return null;
  const ext = path.extname(target.relPath || srcPath).replace(/^\./, "").toLowerCase();
  if (!DIRECT_STAGE_EXTS.has(ext)) return null;
  const fname = `${baseName}.${ext}`;
  try {
    fs.copyFileSync(srcPath, path.join(stagingDir, fname));
    return fname;
  } catch {
    return null;
  }
}

function buildSinglePrompt(target, customPrompt, staged) {
  const dims = target.width && target.height ? `${target.width}×${target.height}` : "未知";
  const lintBlock = Array.isArray(target.lintHints) && target.lintHints.length > 0
    ? target.lintHints.join("；")
    : "无静态规范告警";
  const customBlock = String(customPrompt || "").trim()
    ? `\n### 项目自定义审图规范\n${String(customPrompt).trim()}\n`
    : "";
  const filesBlock = staged.length > 0
    ? staged.map((f) => `- \`${f}\``).join("\n")
    : "（无图片附件，请基于元数据评估）";

  return `你是游戏与数字美术技术美术（TA）审核专家。请审阅以下美术资产并给出严谨、可执行的验收意见。

### 资产信息
- 相对路径：\`${target.relPath}\`
- 变更类型：\`${target.change || "current"}\`
- 分辨率：${dims} · 体积：${Number(target.sizeBytes || 0)} bytes
- 已有备注：${String(target.existingNote || "").trim() || "无"}
- 静态 Lint 检查：${lintBlock}

### 暂存图片文件（位于当前工作目录）
${filesBlock}
${customBlock}
### 审阅维度
1. 边缘抠图、杂边、锯齿、透明通道异常或错误裁切
2. 文字清晰度、错别字、对齐与排版留白
3. 风格一致性、分辨率与压缩适配（如存在对比旧版，重点评估改动是否符合预期）

### 输出要求（严格只输出一个 JSON 对象，可用 \`\`\`json\`\`\` 包裹）
\`\`\`json
{
  "verdict": "approve | needs_review | reject",
  "risk": "low | medium | high",
  "summary": "一句简洁中文结论（<= 60字）",
  "findings": ["发现点 1", "发现点 2"],
  "suggested_note": "可直接回写给美术的中文返修或放行备注"
}
\`\`\``;
}

function buildDirectoryPrompt(dirPrefix, targets, stagedPairs, customPrompt) {
  let manifest = "";
  targets.forEach((t, idx) => {
    const dims = t.width && t.height ? `${t.width}×${t.height}` : "—";
    const hit = stagedPairs.find(([rel]) => rel === t.relPath);
    const stagedHint = hit ? ` -> 暂存图 \`${hit[1]}\`` : "";
    manifest += `${idx + 1}. \`${t.relPath}\` (${dims}, ${Number(t.sizeBytes || 0)} B, change=${t.change || "current"})${stagedHint}\n`;
  });
  const customBlock = String(customPrompt || "").trim()
    ? `\n### 项目自定义审图规范\n${String(customPrompt).trim()}\n`
    : "";

  return `你是游戏与数字美术技术美术（TA）联合审核专家。请对目录 \`${dirPrefix || "(工作区根目录)"}\` 下的整包资产（共 ${targets.length} 项）进行横向联合审阅：重点检查切图命名一致性、风格/色调/描边统一性、尺寸规格、透明边缘质量与明显返修项。

### 资产清单
${manifest}${customBlock}
### 输出要求（严格只输出一个 JSON 对象，可用 \`\`\`json\`\`\` 包裹）
\`\`\`json
{
  "verdict": "approve | needs_review | reject",
  "risk": "low | medium | high",
  "summary": "整包综合验收结论（<= 80字）",
  "issues": [
    {
      "rel_path": "问题资产相对路径（全局问题可填目录路径）",
      "severity": "error | warning | info",
      "category": "naming | alignment | edge | style | resolution | text",
      "message": "问题描述",
      "suggestion": "可执行修改建议"
    }
  ],
  "items": [
    {
      "rel_path": "资产相对路径",
      "verdict": "approve | needs_review | reject",
      "summary": "单文件简评"
    }
  ]
}
\`\`\``;
}

// ---------------------------------------------------------------------------
// Async streaming job manager (non-blocking RPCs + immediate cancel)
// ---------------------------------------------------------------------------

const activeJobs = new Map();
const MAX_KEPT_JOBS = 20;

function pruneOldJobs() {
  if (activeJobs.size <= MAX_KEPT_JOBS) return;
  const finished = [...activeJobs.values()]
    .filter((j) => j.status !== "running")
    .sort((a, b) => a.startedMs - b.startedMs);
  while (activeJobs.size > MAX_KEPT_JOBS && finished.length > 0) {
    activeJobs.delete(finished.shift().runId);
  }
}

function killProcessTree(child) {
  if (!child || child.killed) return;
  try {
    if (IS_WIN && child.pid) {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      }).unref();
    }
    child.kill();
  } catch {}
}

function launchAsyncCliJob({ runId, tool, profile, timeoutSecs, stagingDir, prompt, stagedImages, onComplete }) {
  const meta = TOOLS_META[tool];
  const exe = resolveExecutable(tool, profile.executablePath);
  if (!exe) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw new Error(`未检测到 ${meta.displayName} 可执行文件，请在配置中指定路径或安装 CLI`);
  }

  const { args, stdinText } = buildAgentInvocation(tool, profile, stagingDir, prompt, stagedImages, true);
  const spec = buildSpawnSpec(exe, args);
  const startedMs = Date.now();

  const job = {
    runId,
    tool,
    status: "running",
    startedMs,
    lastActivityMs: startedMs,
    events: [],
    traceLines: [],
    record: null,
    error: null,
    child: null,
    timer: null,
    cancelled: false,
    stagingDir,
  };

  const emit = (ev) => {
    job.events.push(ev);
    if (job.events.length > 600) {
      job.events.splice(0, job.events.length - 600);
    }
  };
  const pushTrace = (line) => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    job.traceLines.push(`[${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}] ${line}`);
  };

  emit(makeEvent(runId, "status", `正在使用 ${meta.displayName} 启动审图进程…`, tool));

  const child = spawn(spec.cmd, spec.args, {
    cwd: stagingDir,
    env: spec.env,
    stdio: [stdinText !== null ? "pipe" : "ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  job.child = child;
  activeJobs.set(runId, job);
  pruneOldJobs();

  if (stdinText !== null && child.stdin) {
    child.stdin.write(stdinText, "utf8");
    child.stdin.end();
  }

  const parseState = {
    accumulatedText: "",
    finalResponse: "",
    fallbackLines: [],
    resultError: null,
  };
  let plainStdout = "";
  let stderrAll = "";
  let stderrEmitted = 0;

  if (meta.streamMode === "plain_text") {
    child.stdout.on("data", (chunk) => {
      const txt = chunk.toString("utf8");
      plainStdout += txt;
      job.lastActivityMs = Date.now();
      if (txt) emit(makeEvent(runId, "text_delta", txt));
    });
  } else {
    let stdoutBuf = "";
    child.stdout.on("data", (chunk) => {
      job.lastActivityMs = Date.now();
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        parseStreamLine(meta.streamMode, runId, line, parseState, pushTrace, emit);
      }
    });
    child.stdout.on("end", () => {
      if (stdoutBuf.trim()) {
        parseStreamLine(meta.streamMode, runId, stdoutBuf, parseState, pushTrace, emit);
      }
    });
  }

  let stderrBuf = "";
  child.stderr.on("data", (chunk) => {
    const raw = chunk.toString("utf8");
    stderrAll += raw;
    stderrBuf += raw;
    const lines = stderrBuf.split(/\r?\n/);
    stderrBuf = lines.pop() ?? "";
    for (const line of lines) {
      const t = line.trim();
      if (t && !t.includes("Z  INFO ") && !t.includes("codex_otel::") && stderrEmitted < 120) {
        stderrEmitted++;
        job.lastActivityMs = Date.now();
        const compact = truncateChars(t, 260);
        pushTrace(`STDERR: ${compact}`);
        emit(makeEvent(runId, "stderr", compact));
      }
    }
  });

  const idleLimitMs = Math.max(timeoutSecs, 120) * 1000;
  const hardCapMs = Math.max(timeoutSecs * 3, 900) * 1000;

  job.timer = setInterval(() => {
    if (job.status !== "running") return;
    const now = Date.now();
    const elapsed = now - job.startedMs;
    const idle = now - job.lastActivityMs;
    if (elapsed >= hardCapMs || idle >= idleLimitMs) {
      const msg = idle >= idleLimitMs && elapsed < hardCapMs
        ? `Agent 连续 ${Math.round(idleLimitMs / 1000)} 秒无输出响应，已超时中止`
        : `Agent 执行超过 ${Math.round(hardCapMs / 1000)} 秒上限，已超时中止`;
      pushTrace(`TIMEOUT: ${msg}`);
      emit(makeEvent(runId, "warning", msg));
      job.status = "error";
      job.error = msg;
      clearInterval(job.timer);
      killProcessTree(child);
    }
  }, 500);

  const finalize = (exitCode, spawnErr) => {
    if (job.timer) clearInterval(job.timer);
    try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}

    if (job.cancelled) {
      job.status = "cancelled";
      job.error = "已取消 AI 审核任务";
      return;
    }
    if (job.status === "error") return;

    if (spawnErr) {
      job.status = "error";
      job.error = `无法启动 Agent CLI (${path.basename(exe)}): ${spawnErr.message}`;
      return;
    }

    const durationMs = Date.now() - job.startedMs;
    const stdoutText = meta.streamMode === "plain_text"
      ? plainStdout
      : (parseState.finalResponse.trim() || parseState.accumulatedText.trim() || parseState.fallbackLines.join(""));
    const stderrText = stderrAll.trim() || parseState.resultError || "";

    if (exitCode !== 0 && !stdoutText.trim()) {
      job.status = "error";
      job.error = `${meta.displayName} 执行失败：${truncateChars(stderrText || `exit ${exitCode}`, 400)}`;
      return;
    }

    try {
      const rec = onComplete({
        stdoutText,
        trace: job.traceLines.join("\n"),
        durationMs,
      });
      job.record = rec;
      job.status = "done";
    } catch (err) {
      job.status = "error";
      job.error = String(err?.message || err);
    }
  };

  child.on("error", (err) => finalize(1, err));
  child.on("close", (code) => finalize(code ?? 1, null));

  return { runId };
}

function startSingleJob(params) {
  const st0 = loadState();
  const cfg = st0.config;
  const tool = params.tool ? parseToolKind(params.tool) : cfg.activeTool;
  const profile = cfg.profiles?.[tool] || { executablePath: "", model: "", reasoningEffort: "", extraArgs: "" };
  const runId = String(params.runId || "").trim() || `single-${crypto.randomUUID().slice(0, 8)}`;
  const workspaceId = String(params.workspaceId || "");
  const relPath = String(params.relPath || "");
  if (!workspaceId || !relPath) throw new Error("缺少 workspaceId 或 relPath");

  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "vexel-agent-item-"));
  const stagedImages = [];
  if (params.compareSourcePath || params.compareSha256 || params.comparePreviewBase64) {
    const oldName = stageImage(
      {
        relPath,
        sourcePath: params.compareSourcePath,
        sha256: params.compareSha256,
        previewBase64: params.comparePreviewBase64,
        previewExt: params.comparePreviewExt,
      },
      stagingDir,
      "old",
      params.dataDir,
    );
    if (oldName) stagedImages.push(oldName);
  }
  const targetName = stageImage(
    {
      relPath,
      sourcePath: params.sourcePath,
      sha256: params.sha256,
      previewBase64: params.previewBase64,
      previewExt: params.previewExt,
    },
    stagingDir,
    "target",
    params.dataDir,
  );
  if (targetName) stagedImages.push(targetName);

  const target = {
    workspaceId,
    relPath,
    contentHash: String(params.contentHash || params.sha256 || `live:${Number(params.sizeBytes || 0)}`),
    width: params.width || null,
    height: params.height || null,
    sizeBytes: Number(params.sizeBytes || 0),
    change: String(params.change || "current"),
    existingNote: String(params.existingNote || ""),
    lintHints: Array.isArray(params.lintHints) ? params.lintHints : [],
  };
  const prompt = buildSinglePrompt(target, cfg.customPrompt, stagedImages);
  const modelLabel = String(profile.model || "").trim() || "default";

  return launchAsyncCliJob({
    runId,
    tool,
    profile,
    timeoutSecs: cfg.timeoutSecs,
    stagingDir,
    prompt,
    stagedImages,
    onComplete: ({ stdoutText, trace, durationMs }) => {
      const parsed = parseSingleReviewOutput(stdoutText);
      const rec = {
        id: crypto.randomUUID(),
        workspaceId,
        relPath,
        contentHash: target.contentHash,
        tool,
        model: modelLabel,
        verdict: parsed.verdict,
        risk: parsed.risk,
        summary: parsed.summary,
        findings: parsed.findings,
        suggestedNote: parsed.suggestedNote,
        rawOutput: stdoutText,
        trace,
        durationMs,
        createdMs: Date.now(),
      };
      withState((st) => {
        st.itemReviews.unshift(rec);
        if (st.itemReviews.length > 500) st.itemReviews.length = 500;
      });
      return rec;
    },
  });
}

function startDirectoryJob(params) {
  const st0 = loadState();
  const cfg = st0.config;
  const tool = params.tool ? parseToolKind(params.tool) : cfg.activeTool;
  const profile = cfg.profiles?.[tool] || { executablePath: "", model: "", reasoningEffort: "", extraArgs: "" };
  const runId = String(params.runId || "").trim() || `dir-${crypto.randomUUID().slice(0, 8)}`;
  const workspaceId = String(params.workspaceId || "");
  const dirPrefix = String(params.dirPrefix || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const targets = Array.isArray(params.targets) ? params.targets : [];
  if (!workspaceId) throw new Error("缺少 workspaceId");
  if (targets.length === 0) throw new Error("该目录下没有可审阅的资产");

  const maxImages = Math.min(24, Math.max(1, Number(params.maxImages) || 12));
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "vexel-agent-dir-"));
  const stagedImages = [];
  const stagedPairs = [];
  for (let i = 0; i < targets.length && stagedImages.length < maxImages; i++) {
    const t = targets[i];
    const fname = stageImage(t, stagingDir, `asset_${String(stagedImages.length + 1).padStart(2, "0")}`, params.dataDir);
    if (fname) {
      stagedImages.push(fname);
      stagedPairs.push([t.relPath, fname]);
    }
  }

  const prompt = buildDirectoryPrompt(dirPrefix, targets, stagedPairs, cfg.customPrompt);
  const modelLabel = String(profile.model || "").trim() || "default";

  return launchAsyncCliJob({
    runId,
    tool,
    profile,
    timeoutSecs: cfg.timeoutSecs,
    stagingDir,
    prompt,
    stagedImages,
    onComplete: ({ stdoutText, trace, durationMs }) => {
      const parsed = parseDirectoryReviewOutput(stdoutText);
      const rec = {
        id: crypto.randomUUID(),
        workspaceId,
        dirPrefix,
        assetCount: targets.length,
        tool,
        model: modelLabel,
        verdict: parsed.verdict,
        risk: parsed.risk,
        summary: parsed.summary,
        issues: parsed.issues,
        itemVerdicts: parsed.itemVerdicts,
        rawOutput: stdoutText,
        trace,
        durationMs,
        createdMs: Date.now(),
      };
      withState((st) => {
        st.dirReviews.unshift(rec);
        if (st.dirReviews.length > 200) st.dirReviews.length = 200;
      });
      return rec;
    },
  });
}

function testTool(tool) {
  const cfg = loadState().config;
  const profile = cfg.profiles?.[tool] || { executablePath: "", model: "", reasoningEffort: "", extraArgs: "" };
  const modelLabel = String(profile.model || "").trim() || "(默认模型)";
  const meta = TOOLS_META[tool];
  const exe = resolveExecutable(tool, profile.executablePath);
  if (!exe) {
    return {
      ok: false,
      tool,
      model: modelLabel,
      durationMs: 0,
      output: "",
      error: `未找到 ${meta.displayName} 可执行文件，请检查 PATH 或手动填写路径`,
    };
  }
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "vexel-agent-ping-"));
  try {
    const { args, stdinText } = buildAgentInvocation(tool, profile, stagingDir, "Reply with exactly: VEXEL_OK", [], false);
    const res = runSyncCommand(exe, args, {
      cwd: stagingDir,
      stdinText,
      timeoutSecs: Math.min(cfg.timeoutSecs, 60),
    });
    return {
      ok: res.ok,
      tool,
      model: modelLabel,
      durationMs: res.durationMs,
      output: truncateChars(res.stdout.trim(), 400),
      error: res.ok ? null : truncateChars(res.stderr.trim() || res.stdout.trim() || "进程退出非 0", 400),
    };
  } catch (err) {
    return {
      ok: false,
      tool,
      model: modelLabel,
      durationMs: 0,
      output: "",
      error: String(err?.message || err),
    };
  } finally {
    try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
  }
}

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 dispatcher
// ---------------------------------------------------------------------------

function handleMethod(method, params = {}) {
  switch (method) {
    case "agent.ping":
      return { ok: true, pid: process.pid, version: PLUGIN_VERSION, dataDir: DATA_DIR };
    case "agent.getConfig":
      return loadState().config;
    case "agent.setConfig": {
      const next = normalizeConfig(params);
      return withState((st) => {
        st.config = next;
        return st.config;
      });
    }
    case "agent.detectTools":
      return detectTools(loadState().config);
    case "agent.fetchModels": {
      const tool = parseToolKind(params.tool);
      const cfg = loadState().config;
      return fetchModels(tool, cfg.profiles?.[tool]?.executablePath || "");
    }
    case "agent.testTool":
      return testTool(parseToolKind(params.tool));
    case "agent.startSingle":
      return startSingleJob(params);
    case "agent.startDirectory":
      return startDirectoryJob(params);
    case "agent.pollRun": {
      const runId = String(params.runId || "");
      const cursor = Math.max(0, Number(params.cursor) || 0);
      const job = activeJobs.get(runId);
      if (!job) throw new Error(`未找到进行中的审图任务: ${runId}`);
      const slice = job.events.slice(cursor);
      return {
        runId: job.runId,
        status: job.status,
        events: slice,
        nextCursor: job.events.length,
        record: job.record,
        error: job.error,
      };
    }
    case "agent.cancel": {
      const runId = String(params.runId || "").trim();
      let cancelled = false;
      const targets = !runId || runId === "*"
        ? [...activeJobs.values()].filter((j) => j.status === "running")
        : [activeJobs.get(runId)].filter((j) => j && j.status === "running");
      for (const job of targets) {
        job.cancelled = true;
        job.status = "cancelled";
        job.error = "已取消 AI 审核任务";
        job.events.push(makeEvent(job.runId, "status", "已中止当前 Agent 进程"));
        killProcessTree(job.child);
        cancelled = true;
      }
      return { cancelled };
    }
    case "agent.listItemReviews": {
      const wsId = String(params.workspaceId || "");
      const relPath = params.relPath ? String(params.relPath) : null;
      const limit = Math.min(Math.max(Number(params.limit) || 50, 1), 200);
      return loadState()
        .itemReviews
        .filter((r) => (!wsId || r.workspaceId === wsId) && (!relPath || r.relPath === relPath))
        .slice(0, limit);
    }
    case "agent.listDirectoryReviews": {
      const wsId = String(params.workspaceId || "");
      const limit = Math.min(Math.max(Number(params.limit) || 20, 1), 100);
      return loadState()
        .dirReviews
        .filter((r) => !wsId || r.workspaceId === wsId)
        .slice(0, limit);
    }
    case "agent.clearHistory": {
      const wsId = params.workspaceId ? String(params.workspaceId) : null;
      return withState((st) => {
        const beforeItems = st.itemReviews.length;
        const beforeDirs = st.dirReviews.length;
        if (wsId) {
          st.itemReviews = st.itemReviews.filter((r) => r.workspaceId !== wsId);
          st.dirReviews = st.dirReviews.filter((r) => r.workspaceId !== wsId);
        } else {
          st.itemReviews = [];
          st.dirReviews = [];
        }
        return {
          removedItems: beforeItems - st.itemReviews.length,
          removedDirs: beforeDirs - st.dirReviews.length,
        };
      });
    }
    default:
      throw new Error(`unknown workflow-agent RPC method: ${method}`);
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
