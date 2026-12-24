import { bindPluginText } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import { makeAgentInspectorPanel } from "./AgentInspectorPanel";
import { makeAgentWorkflowView } from "./AgentWorkflowView";
import type { AgentIcons } from "./types";

declare global {
  interface Window {
    __VEXEL_SHARED__?: {
      loadIcons: () => Promise<AgentIcons>;
    };
  }
}

const workflowAgentPlugin = {
  async activate(ctx: any) {
    let icons: AgentIcons = {};
    try {
      const loaded = await window.__VEXEL_SHARED__?.loadIcons();
      if (loaded) icons = loaded;
    } catch {
      // Fallback gracefully if icon chunk fails
    }

    const Bot = icons.Bot;
    ctx.registerActivityRail({
      id: "workflow-agent",
      title: bindPluginText(ctx, "view.title", zhFallback),
      shortLabel: bindPluginText(ctx, "view.shortLabel", zhFallback),
      roles: ["agent"],
      handlesIntents: ["agent.openReview"],
      icon: Bot ? <Bot className="w-4 h-4" /> : <span className="vx-mono text-[10px] font-bold">AI</span>,
      order: 35,
      renderView: makeAgentWorkflowView(ctx, icons),
    });

    ctx.registerInspectorPanel({
      id: "workflow-agent.inspect",
      title: bindPluginText(ctx, "inspector.title", zhFallback),
      icon: Bot ? <Bot className="w-3.5 h-3.5 text-vx-studio" /> : undefined,
      order: 30,
      when: (asset: any, workspace: any) => Boolean(asset && workspace),
      emptyHint: bindPluginText(ctx, "inspector.emptyHint", zhFallback),
      Component: makeAgentInspectorPanel(ctx, icons),
    });

    ctx.registerCommand({
      id: "workflow-agent.open",
      title: bindPluginText(ctx, "command.open", zhFallback),
      category: bindPluginText(ctx, "command.category", zhFallback),
      run: () => ctx.host.focusView("workflow-agent"),
    });

    ctx.registerMenuItem?.({
      id: "workflow-agent.menu.open",
      menu: "plugins",
      group: "workflow-agent",
      order: 35,
      label: bindPluginText(ctx, "command.open", zhFallback),
      icon: Bot ? <Bot className="w-3.5 h-3.5 text-vx-studio" /> : undefined,
      run: () => ctx.host.focusView("workflow-agent"),
    });
  },
};

export default workflowAgentPlugin;
