const shared = window.__VEXEL_SHARED__;
const { react: React, uiKit, loadIcons } = shared;
const { createElement: h, useState } = React;
const { Button, StatusPill } = uiKit;

function makeDiagnosticsView(ctx, icons) {
  const Bug = icons?.Bug;
  const KeyRound = icons?.KeyRound;
  const ShieldAlert = icons?.ShieldAlert;
  const Sparkles = icons?.Sparkles;

  return function DiagnosticsView() {
    const [shouldCrash, setShouldCrash] = useState(false);
    const [log, setLog] = useState([
      "准备就绪：可实时验证 ErrorBoundary 容错与 Rust CapabilityGatekeeper 越权拦截。",
    ]);

    if (shouldCrash) {
      throw new Error("Simulated plugin render panic inside vexel.tools.diagnostics!");
    }

    const append = (line) => setLog((prev) => [...prev.slice(-7), line]);

    const testAuthorizedKv = async () => {
      try {
        const ts = new Date().toLocaleTimeString();
        await ctx.host.call("kv", "set", { key: "last_ping", value: ts });
        const got = await ctx.host.call("kv", "get", { key: "last_ping" });
        append(`[OK] storage:plugin-kv 读写成功 → last_ping = "${got}"`);
        ctx.host.toast("success", `KV 原语读写成功: ${got}`);
      } catch (err) {
        append(`[ERR] KV 调用失败: ${String(err)}`);
      }
    };

    const testUnauthorizedFs = async () => {
      try {
        await ctx.host.call("fs", "readText", { workspaceId: "any", relPath: "secret.txt" });
        append("[UNEXPECTED] 未授权 fs.readText 竟然通过了！");
      } catch (err) {
        append(`[BLOCKED ✓] 越权 fs.readText 已被权限网关拦截 → ${String(err)}`);
        ctx.host.toast("info", "权限网关成功拦截未授权的 fs:workspace-read 调用");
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
            h("h2", { className: "vx-display text-[14px] font-semibold tracking-[-0.015em] text-vx-ink" }, "L3 插件安全与容错实时验证台"),
          ),
          h(StatusPill, { tone: "approved" }, "权限网关在线"),
        ),
        h(
          "p",
          { className: "text-[12px] text-vx-ink-soft leading-relaxed" },
          "本插件只声明了 ",
          h("code", { className: "vx-mono text-vx-ink" }, "storage:plugin-kv"),
          " 与 ",
          h("code", { className: "vx-mono text-vx-ink" }, "ui:toast"),
          "，刻意未声明 ",
          h("code", { className: "vx-mono text-vx-ink" }, "fs:workspace-read"),
          "。",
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
            "测试已授权 KV 读写",
          ),
          h(
            Button,
            {
              variant: "secondary",
              icon: ShieldAlert ? h(ShieldAlert, { className: "w-3.5 h-3.5 text-vx-warn" }) : undefined,
              onClick: () => void testUnauthorizedFs(),
            },
            "测试越权 fs.readText（应拦截）",
          ),
          h(
            Button,
            {
              variant: "danger",
              icon: Bug ? h(Bug, { className: "w-3.5 h-3.5" }) : undefined,
              onClick: () => setShouldCrash(true),
            },
            "模拟插件渲染崩溃（验证局部降级）",
          ),
        ),
        h(
          "div",
          { className: "rounded-[6px] border border-vx-line bg-vx-ground p-3 vx-mono text-[11px] text-vx-ink-soft flex flex-col gap-1.5 min-h-[112px]" },
          log.map((line, i) =>
            h(
              "div",
              {
                key: i,
                className: line.startsWith("[OK]")
                  ? "text-[#6ee7b7]"
                  : line.startsWith("[BLOCKED")
                    ? "text-[#fcd34d]"
                    : "",
              },
              line,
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

    ctx.registerActivityRail({
      id: "diagnostics",
      title: "沙箱自检",
      shortLabel: "自检",
      hiddenInRail: true,
      icon: Bug ? h(Bug, { className: "w-4 h-4" }) : h("span", { className: "vx-mono text-[10px]" }, "DIAG"),
      order: 90,
      renderView: makeDiagnosticsView(ctx, icons),
    });

    ctx.registerCommand({
      id: "diagnostics.pingKv",
      title: "自检：验证插件隔离 KV 存储",
      category: "Diagnostics",
      run: async () => {
        await ctx.host.call("kv", "set", { key: "cmd_ping", value: Date.now() });
        ctx.host.toast("success", "插件隔离 KV 写入成功");
      },
    });
  },
};
