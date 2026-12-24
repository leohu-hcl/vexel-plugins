import { ShieldCheck } from "lucide-react";
import { bindPluginText } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type { PluginContext } from "./types";
import { getLastLintReport } from "./lintStore";
import { makeLintGovernanceView } from "./LintGovernanceView";
import { makeLintInspectorPanel } from "./LintInspectorPanel";

async function ensureSharedIcons() {
  const win = window as any;
  if (!win.__VEXEL_SHARED_ICONS__ && win.__VEXEL_SHARED__?.loadIcons) {
    try {
      win.__VEXEL_SHARED_ICONS__ = await win.__VEXEL_SHARED__.loadIcons();
    } catch {
      // ignore
    }
  }
}

const toolsLintPlugin = {
  async activate(ctx: PluginContext) {
    await ensureSharedIcons();

    ctx.registerActivityRail({
      id: "tools-lint",
      title: bindPluginText(ctx, "view.title", zhFallback),
      shortLabel: bindPluginText(ctx, "view.shortLabel", zhFallback),
      roles: ["lint"],
      handlesIntents: ["lint.open"],
      icon: <ShieldCheck className="w-4 h-4" />,
      order: 32,
      renderView: makeLintGovernanceView(ctx),
    });

    ctx.registerInspectorPanel({
      id: "tools-lint.asset",
      title: bindPluginText(ctx, "inspector.title", zhFallback),
      icon: <ShieldCheck className="w-3.5 h-3.5 text-vx-studio" />,
      order: 28,
      when: (asset: any, workspace: any) => Boolean(asset && workspace),
      emptyHint: bindPluginText(ctx, "inspector.emptyHint", zhFallback),
      Component: makeLintInspectorPanel(ctx),
    });

    ctx.registerIntent?.("lint.queryLastReport", (raw: unknown) => {
      const payload = raw as { workspaceId?: string } | undefined;
      if (!payload?.workspaceId) return null;
      return getLastLintReport(payload.workspaceId);
    });

    ctx.registerCommand({
      id: "tools-lint.open",
      title: bindPluginText(ctx, "command.open", zhFallback),
      category: bindPluginText(ctx, "command.category", zhFallback),
      run: () => ctx.host.focusView("tools-lint"),
    });

    ctx.registerMenuItem?.({
      id: "tools-lint.menu.open",
      menu: "plugins",
      group: "tools-lint",
      order: 32,
      label: bindPluginText(ctx, "command.open", zhFallback),
      icon: <ShieldCheck className="w-3.5 h-3.5 text-vx-studio" />,
      run: () => ctx.host.focusView("tools-lint"),
    });
  },
};

export default toolsLintPlugin;
