import { Bell } from "lucide-react";
import { bindPluginText } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import {
  WebhookSettingsSection,
  type WebhookConfig,
  type WebhookSendResult,
} from "./WebhookSettingsSection";

interface NotifySendPayload {
  workspaceId?: string;
  title: string;
  markdown: string;
  source?: string;
  configOverride?: WebhookConfig;
  force?: boolean;
}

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

const toolsWebhookPlugin = {
  async activate(ctx: any) {
    await ensureSharedIcons();

    ctx.registerSettingsSection({
      id: "tools-webhook.settings",
      title: bindPluginText(ctx, "settings.sectionTitle", zhFallback),
      scope: "general",
      order: 40,
      Component: ({ busy, setBusy }: any) => (
        <WebhookSettingsSection ctx={ctx} busy={busy} setBusy={setBusy} />
      ),
    });

    ctx.registerIntent?.("notify.send", async (raw: unknown): Promise<WebhookSendResult> => {
      const payload = raw as NotifySendPayload | undefined;
      if (!payload?.title && !payload?.markdown) {
        return {
          ok: false,
          skipped: true,
          statusCode: 0,
          responseBody: "",
          error: "empty notification payload",
        };
      }
      return (await ctx.host.call("rpc", "webhook.send", {
        workspaceId: payload.workspaceId,
        title: payload.title,
        markdown: payload.markdown,
        source: payload.source ?? "plugin",
        ...(payload.configOverride ? { configOverride: payload.configOverride } : {}),
        ...(payload.force ? { force: true } : {}),
      })) as WebhookSendResult;
    });

    ctx.registerIntent?.("notify.isConfigured", async (raw: unknown) => {
      const payload = raw as { workspaceId?: string } | undefined;
      const res = await ctx.host.call("rpc", "webhook.getConfig", {
        ...(payload?.workspaceId ? { workspaceId: payload.workspaceId } : {}),
      });
      const eff = res?.effective;
      return {
        enabled: Boolean(eff?.enabled && eff?.url),
        kind: eff?.kind ?? "feishu",
        hasUrl: Boolean(eff?.url),
      };
    });

    ctx.registerCommand({
      id: "tools-webhook.configure",
      title: bindPluginText(ctx, "command.configure", zhFallback),
      category: bindPluginText(ctx, "command.category", zhFallback),
      run: () => ctx.host.openSettings("general"),
    });

    ctx.registerMenuItem?.({
      id: "tools-webhook.menu.configure",
      menu: "plugins",
      group: "tools-webhook",
      order: 70,
      label: bindPluginText(ctx, "command.configure", zhFallback),
      icon: <Bell className="w-3.5 h-3.5 text-vx-studio" />,
      run: () => ctx.host.openSettings("general"),
    });
  },
};

export default toolsWebhookPlugin;
