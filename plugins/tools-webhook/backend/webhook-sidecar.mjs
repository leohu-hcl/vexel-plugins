#!/usr/bin/env node
/**
 * Vexel Tier 2 JSON-RPC 2.0 Team Webhook Notifier Sidecar (`vexel.tools.webhook`).
 * Supports Feishu/Lark interactive cards, WeCom Markdown, DingTalk Markdown, and Generic JSON.
 * Stores global default and per-workspace overrides in `${VEXEL_PLUGIN_DIR}/.data/webhooks.json`.
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";

const PLUGIN_DIR = (process.env.VEXEL_PLUGIN_DIR || process.cwd()).trim();
const DATA_DIR = path.join(PLUGIN_DIR, ".data");
const STORE_PATH = path.join(DATA_DIR, "webhooks.json");
const LOGS_PATH = path.join(DATA_DIR, "delivery_logs.json");
const VALID_KINDS = new Set(["feishu", "we_com", "ding_talk", "generic"]);

let currentLocale = process.env.VEXEL_LOCALE || "zh-CN";

function defaultConfig() {
  return {
    enabled: false,
    kind: "feishu",
    url: "",
  };
}

function normalizeConfig(raw) {
  if (!raw || typeof raw !== "object") return defaultConfig();
  const kind = VALID_KINDS.has(raw.kind) ? raw.kind : "feishu";
  return {
    enabled: Boolean(raw.enabled),
    kind,
    url: typeof raw.url === "string" ? raw.url.trim() : "",
  };
}

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_PATH, "utf8"));
    return {
      global: normalizeConfig(parsed?.global),
      workspaces:
        parsed?.workspaces && typeof parsed.workspaces === "object" ? parsed.workspaces : {},
    };
  } catch {
    return { global: defaultConfig(), workspaces: {} };
  }
}

function saveStore(store) {
  ensureDataDir();
  const tmp = `${STORE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, STORE_PATH);
}

function loadLogs() {
  try {
    const parsed = JSON.parse(fs.readFileSync(LOGS_PATH, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendLog(entry) {
  try {
    ensureDataDir();
    const logs = loadLogs();
    logs.unshift(entry);
    if (logs.length > 100) logs.length = 100;
    const tmp = `${LOGS_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(logs, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, LOGS_PATH);
  } catch {
    // non-fatal
  }
}

function resolveEffectiveConfig(store, workspaceId) {
  if (workspaceId && store.workspaces[workspaceId]) {
    const wsCfg = normalizeConfig(store.workspaces[workspaceId]);
    if (wsCfg.url) {
      return { config: wsCfg, source: "workspace" };
    }
  }
  return { config: normalizeConfig(store.global), source: "global" };
}

function buildWebhookPayload(kind, title, markdown) {
  switch (kind) {
    case "feishu":
      return {
        msg_type: "interactive",
        card: {
          config: { wide_screen_mode: true },
          header: {
            title: { tag: "plain_text", content: title },
            template: "blue",
          },
          elements: [
            {
              tag: "div",
              text: { tag: "lark_md", content: markdown },
            },
          ],
        },
      };
    case "we_com":
      return {
        msgtype: "markdown",
        markdown: {
          content: `## ${title}\n${markdown}`,
        },
      };
    case "ding_talk":
      return {
        msgtype: "markdown",
        markdown: {
          title,
          text: `### ${title}\n\n${markdown}`,
        },
      };
    default:
      return {
        source: "vexel",
        title,
        markdown,
      };
  }
}

async function sendWebhook(cfg, title, markdown, meta = {}) {
  const url = String(cfg?.url || "").trim();
  if (!url) {
    throw new Error(
      currentLocale.startsWith("en") ? "Webhook URL cannot be empty" : "Webhook URL 不能为空",
    );
  }
  if (!(url.startsWith("http://") || url.startsWith("https://"))) {
    throw new Error(
      currentLocale.startsWith("en")
        ? "Webhook URL must start with http:// or https://"
        : "Webhook URL 必须以 http:// 或 https:// 开头",
    );
  }

  const kind = VALID_KINDS.has(cfg.kind) ? cfg.kind : "feishu";
  const payload = buildWebhookPayload(kind, title, markdown);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  let statusCode = 0;
  let responseBody = "";
  let ok = false;
  let error = null;

  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    statusCode = resp.status;
    responseBody = (await resp.text()).trim();
    ok = resp.ok;
    if (!ok) {
      error = `HTTP ${statusCode}: ${responseBody || resp.statusText}`;
    }
  } catch (err) {
    error = err?.name === "AbortError" ? "Webhook request timed out (15s)" : String(err?.message || err);
  } finally {
    clearTimeout(timer);
  }

  appendLog({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    workspaceId: meta.workspaceId || null,
    source: meta.source || "manual",
    kind,
    title,
    ok,
    statusCode,
    error,
    createdMs: Date.now(),
  });

  return {
    ok,
    statusCode,
    responseBody,
    error,
  };
}

async function handleMethod(method, params = {}) {
  switch (method) {
    case "webhook.ping":
    case "ping": {
      const store = loadStore();
      return {
        ok: true,
        name: "vexel-webhook-sidecar",
        version: "1.0.0",
        storePath: STORE_PATH,
        globalEnabled: store.global.enabled && Boolean(store.global.url),
        workspaceOverrideCount: Object.keys(store.workspaces).length,
      };
    }

    case "webhook.getConfig":
    case "getConfig": {
      const store = loadStore();
      const wsId = typeof params.workspaceId === "string" && params.workspaceId.trim() ? params.workspaceId.trim() : null;
      const wsRaw = wsId ? store.workspaces[wsId] : null;
      const resolved = resolveEffectiveConfig(store, wsId);
      return {
        global: store.global,
        workspace: wsRaw ? normalizeConfig(wsRaw) : null,
        effective: resolved.config,
        effectiveSource: resolved.source,
        configured: Boolean(wsRaw || store.global.url),
      };
    }

    case "webhook.setConfig":
    case "setConfig": {
      const store = loadStore();
      const wsId = typeof params.workspaceId === "string" && params.workspaceId.trim() ? params.workspaceId.trim() : null;
      if (params.clearWorkspaceOverride && wsId) {
        delete store.workspaces[wsId];
        saveStore(store);
        return {
          global: store.global,
          workspace: null,
          effective: resolveEffectiveConfig(store, wsId).config,
        };
      }
      const next = normalizeConfig(params.config);
      if (wsId) {
        store.workspaces[wsId] = next;
      } else {
        store.global = next;
      }
      saveStore(store);
      return {
        global: store.global,
        workspace: wsId ? store.workspaces[wsId] : null,
        effective: resolveEffectiveConfig(store, wsId).config,
      };
    }

    case "webhook.send":
    case "send": {
      const store = loadStore();
      const wsId = typeof params.workspaceId === "string" && params.workspaceId.trim() ? params.workspaceId.trim() : null;
      const title = String(params.title || "Vexel Notification");
      const markdown = String(params.markdown || "");
      const hasOverride = Boolean(params.configOverride && typeof params.configOverride === "object");
      const cfg = hasOverride
        ? normalizeConfig(params.configOverride)
        : resolveEffectiveConfig(store, wsId).config;

      if (!hasOverride && !params.force && !cfg.enabled) {
        return {
          ok: false,
          skipped: true,
          statusCode: 0,
          responseBody: "",
          error: currentLocale.startsWith("en")
            ? "Webhook notifications are disabled"
            : "Webhook 通知未启用",
        };
      }

      return await sendWebhook(cfg, title, markdown, {
        workspaceId: wsId,
        source: typeof params.source === "string" ? params.source : "manual",
      });
    }

    case "webhook.listLogs":
    case "listLogs": {
      const limit = Math.max(1, Math.min(100, Number(params.limit) || 20));
      const wsId = typeof params.workspaceId === "string" && params.workspaceId.trim() ? params.workspaceId.trim() : null;
      const logs = loadLogs();
      const filtered = wsId ? logs.filter((l) => l.workspaceId === wsId) : logs;
      return filtered.slice(0, limit);
    }

    case "webhook.deleteWorkspaceData":
    case "deleteWorkspaceData": {
      const wsId = typeof params.workspaceId === "string" ? params.workspaceId.trim() : "";
      if (wsId) {
        const store = loadStore();
        if (wsId in store.workspaces) {
          delete store.workspaces[wsId];
          saveStore(store);
        }
      }
      return { ok: true };
    }

    default:
      throw new Error(`unknown webhook sidecar method '${method}'`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let req;
  try {
    req = JSON.parse(trimmed);
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: `Invalid JSON-RPC request: ${err.message}` },
      }) + "\n",
    );
    return;
  }

  // Handle JSON-RPC 2.0 notifications (no id) silently without replying
  if (req.id === undefined || req.id === null) {
    if (req.method === "vexel/localeChanged" && typeof req.params?.locale === "string") {
      currentLocale = req.params.locale;
    }
    return;
  }

  try {
    const result = await handleMethod(req.method, req.params || {});
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n");
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32000, message: String(err?.message || err) },
      }) + "\n",
    );
  }
});
