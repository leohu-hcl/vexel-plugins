const shared = window.__VEXEL_SHARED__;
const { react: React, uiKit, loadIcons } = shared;
const { createElement: h, useState } = React;
const { Button, StatusPill } = uiKit;

const FALLBACK_MESSAGES = {
  "view.title": "Sandbox Diagnostics",
  "view.shortLabel": "Diag",
  "command.category": "Diagnostics",
  "command.pingKv": "Diagnostics: Verify Isolated Plugin KV Storage",
  "panel.title": "L3 Plugin Security & Fault-Isolation Console",
  "panel.gatekeeperOnline": "Gatekeeper Online",
  "panel.descPrefix": "This plugin only declares ",
  "panel.descAnd": " and ",
  "panel.descOmitted": ", intentionally omitting ",
  "panel.descSuffix": ".",
  "actions.testKv": "Test Authorized KV Read/Write",
  "actions.testUnauthorizedFs": "Test Unauthorized fs.readText (Should Block)",
  "actions.simulateCrash": "Simulate Render Crash (Test Fault Isolation)",
  "log.ready": "Ready: verify ErrorBoundary fault isolation and Rust CapabilityGatekeeper enforcement in real time.",
  "log.kvOk": "[OK] storage:plugin-kv read/write succeeded → last_ping = \"{value}\"",
  "log.kvErr": "[ERR] KV call failed: {error}",
  "log.fsUnexpected": "[UNEXPECTED] Unauthorized fs.readText unexpectedly succeeded!",
  "log.fsBlocked": "[BLOCKED ✓] Unauthorized fs.readText blocked by CapabilityGatekeeper → {error}",
  "toast.kvOk": "KV primitive read/write succeeded: {value}",
  "toast.fsBlocked": "CapabilityGatekeeper blocked unauthorized fs:workspace-read call",
  "toast.cmdKvOk": "Isolated plugin KV write succeeded",
  "crash.error": "Simulated plugin render panic inside vexel.tools.diagnostics!",
};

function interpolate(tpl, params) {
  if (!params) return tpl;
  return String(tpl).replace(/\{([a-zA-Z0-9_.-]+)\}/g, (m, k) =>
    params[k] === undefined || params[k] === null ? m : String(params[k]),
  );
}

function createI18nHelper(ctx) {
  const fallbackT = (key, params, fb) => interpolate(fb ?? FALLBACK_MESSAGES[key] ?? key, params);
  return {
    t: (key, params, fb) =>
      ctx?.i18n?.t ? ctx.i18n.t(key, params, fb ?? FALLBACK_MESSAGES[key]) : fallbackT(key, params, fb),
    bind: (key, params, fb) =>
      ctx?.i18n?.bind ? ctx.i18n.bind(key, params, fb ?? FALLBACK_MESSAGES[key]) : fallbackT(key, params, fb),
    useTranslation: () => {
      if (ctx?.i18n?.useTranslation) {
        const res = ctx.i18n.useTranslation();
        return { ...res, t: (key, params, fb) => res.t(key, params, fb ?? FALLBACK_MESSAGES[key]) };
      }
      return {
        locale: "en",
        t: fallbackT,
        formatDate: (input, opts) => {
          const d = input instanceof Date ? input : new Date(input);
          try { return new Intl.DateTimeFormat("en", opts).format(d); } catch { return d.toLocaleTimeString(); }
        },
      };
    },
  };
}

function makeDiagnosticsView(ctx, icons, i18n) {
  const Bug = icons?.Bug;
  const KeyRound = icons?.KeyRound;
  const ShieldAlert = icons?.ShieldAlert;
  const Sparkles = icons?.Sparkles;

  return function DiagnosticsView() {
    const { t, formatDate } = i18n.useTranslation();
    const [shouldCrash, setShouldCrash] = useState(false);
    const [log, setLog] = useState([{ tone: "normal", key: "log.ready" }]);

    if (shouldCrash) {
      throw new Error(t("crash.error"));
    }

    const append = (entry) => setLog((prev) => [...prev.slice(-7), entry]);

    const testAuthorizedKv = async () => {
      try {
        const ts = formatDate(new Date(), {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });
        await ctx.host.call("kv", "set", { key: "last_ping", value: ts });
        const got = await ctx.host.call("kv", "get", { key: "last_ping" });
        append({ tone: "ok", key: "log.kvOk", params: { value: got } });
        ctx.host.toast("success", t("toast.kvOk", { value: got }));
      } catch (err) {
        append({ tone: "error", key: "log.kvErr", params: { error: String(err) } });
      }
    };

    const testUnauthorizedFs = async () => {
      try {
        await ctx.host.call("fs", "readText", { workspaceId: "any", relPath: "secret.txt" });
        append({ tone: "normal", key: "log.fsUnexpected" });
      } catch (err) {
        append({ tone: "blocked", key: "log.fsBlocked", params: { error: String(err) } });
        ctx.host.toast("info", t("toast.fsBlocked"));
      }
    };

    return h(
      "div",
      { className: "flex-1 h-full flex items-center justify-center p-8 bg-vx-ground" },
      h(
        "div",
        { className: "w-full max-w-[600px] rounded-[10px] border border-vx-line-strong bg-vx-rail p-5 flex flex-col gap-4" },
        h(
          "div",
          { className: "flex items-center justify-between gap-3" },
          h(
            "div",
            { className: "flex items-center gap-2" },
            Sparkles && h(Sparkles, { className: "w-4 h-4 text-vx-studio" }),
            h("h2", { className: "vx-display text-[14px] font-semibold tracking-[-0.015em] text-vx-ink" }, t("panel.title")),
          ),
          h(StatusPill, { tone: "approved" }, t("panel.gatekeeperOnline")),
        ),
        h(
          "p",
          { className: "text-[12px] text-vx-ink-soft leading-relaxed" },
          t("panel.descPrefix"),
          h("code", { className: "vx-mono text-vx-ink" }, "storage:plugin-kv"),
          t("panel.descAnd"),
          h("code", { className: "vx-mono text-vx-ink" }, "ui:toast"),
          t("panel.descOmitted"),
          h("code", { className: "vx-mono text-vx-ink" }, "fs:workspace-read"),
          t("panel.descSuffix"),
        ),
        h(
          "div",
          { className: "flex flex-wrap gap-2" },
          h(
            Button,
            {
              variant: "primary",
              icon: KeyRound ? h(KeyRound, { className: "w-3.5 h-3.5" }) : undefined,
              onClick: () => void testAuthorizedKv(),
            },
            t("actions.testKv"),
          ),
          h(
            Button,
            {
              variant: "secondary",
              icon: ShieldAlert ? h(ShieldAlert, { className: "w-3.5 h-3.5 text-vx-warn" }) : undefined,
              onClick: () => void testUnauthorizedFs(),
            },
            t("actions.testUnauthorizedFs"),
          ),
          h(
            Button,
            {
              variant: "danger",
              icon: Bug ? h(Bug, { className: "w-3.5 h-3.5" }) : undefined,
              onClick: () => setShouldCrash(true),
            },
            t("actions.simulateCrash"),
          ),
        ),
        h(
          "div",
          { className: "rounded-[6px] border border-vx-line bg-vx-ground p-3 vx-mono text-[11px] text-vx-ink-soft flex flex-col gap-1.5 min-h-[112px]" },
          log.map((entry, i) =>
            h(
              "div",
              {
                key: i,
                className:
                  entry.tone === "ok"
                    ? "text-[#6ee7b7]"
                    : entry.tone === "blocked"
                      ? "text-[#fcd34d]"
                      : "",
              },
              t(entry.key, entry.params),
            ),
          ),
        ),
      ),
    );
  };
}

export default {
  async activate(ctx) {
    let icons = null;
    try {
      icons = await loadIcons();
    } catch {
      // Fallback gracefully if icon chunk fails
    }
    const Bug = icons?.Bug;
    const i18n = createI18nHelper(ctx);

    ctx.registerActivityRail({
      id: "diagnostics",
      title: i18n.bind("view.title"),
      shortLabel: i18n.bind("view.shortLabel"),
      hiddenInRail: true,
      icon: Bug ? h(Bug, { className: "w-4 h-4" }) : h("span", { className: "vx-mono text-[10px]" }, "DIAG"),
      order: 90,
      renderView: makeDiagnosticsView(ctx, icons, i18n),
    });

    ctx.registerCommand({
      id: "diagnostics.pingKv",
      title: i18n.bind("command.pingKv"),
      category: i18n.bind("command.category"),
      run: async () => {
        await ctx.host.call("kv", "set", { key: "cmd_ping", value: Date.now() });
        ctx.host.toast("success", i18n.t("toast.cmdKvOk"));
      },
    });

    ctx.registerMenuItem?.({
      id: "diagnostics.menu.open",
      menu: "help",
      group: "diagnostics",
      order: 90,
      label: i18n.bind("view.title"),
      icon: Bug ? h(Bug, { className: "w-3.5 h-3.5 text-vx-ink-soft" }) : undefined,
      run: () => ctx.host.focusView("diagnostics"),
    });
  },
};
