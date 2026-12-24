import { useEffect, useState } from "react";
import { HardDrive, PackageCheck } from "lucide-react";
import { bindPluginText, pluginT, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type { PluginContext } from "./types";
import { makeUnityExportView, PENDING_ASSET_TOPIC } from "./UnityExportView";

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

function formatBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function UnitySyncStorageSection({ ctx }: { ctx: PluginContext }) {
  const { t } = usePluginI18n(ctx, zhFallback);
  const [info, setInfo] = useState<{ backupsDir: string; backupBytes: number } | null>(null);

  useEffect(() => {
    let alive = true;
    ctx.host
      .call("rpc", "unitySync.ping", {})
      .then((res: any) => {
        if (alive && res) {
          setInfo({
            backupsDir: String(res.backupsDir ?? ""),
            backupBytes: Number(res.backupBytes ?? 0),
          });
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [ctx]);

  return (
    <div className="rounded-[8px] border border-vx-line bg-vx-surface p-3.5 flex items-center justify-between gap-3 text-[11.5px]">
      <div className="min-w-0 flex items-center gap-2">
        <HardDrive className="w-3.5 h-3.5 text-vx-studio shrink-0" />
        <div className="min-w-0">
          <div className="text-vx-ink font-medium">{t("storage.backupTitle")}</div>
          <div className="vx-mono text-[10.5px] text-vx-ink-muted truncate">
            {info?.backupsDir || t("storage.loading")}
          </div>
        </div>
      </div>
      <span className="vx-mono text-vx-ink-soft shrink-0">
        {info ? formatBytes(info.backupBytes) : "--"}
      </span>
    </div>
  );
}

const exportUnityPlugin = {
  async activate(ctx: PluginContext) {
    await ensureSharedIcons();

    ctx.registerActivityRail({
      id: "export-unity",
      title: bindPluginText(ctx, "view.title", zhFallback),
      shortLabel: bindPluginText(ctx, "view.shortLabel", zhFallback),
      roles: ["export-unity"],
      handlesIntents: ["unitySync.open"],
      icon: <PackageCheck className="w-4 h-4" />,
      order: 42,
      renderView: makeUnityExportView(ctx),
    });

    ctx.registerAssetAction({
      id: "export-unity.sync-single",
      label: () => pluginT(ctx, "assetAction.syncSingle", undefined, zhFallback),
      icon: <PackageCheck className="w-3.5 h-3.5 text-vx-studio" />,
      order: 35,
      when: (_asset: any, workspace: any) => Boolean(workspace && workspace.sourceKind !== "adhoc"),
      run: ({ asset, workspace }: any) => {
        ctx.host.focusView("export-unity");
        ctx.host.events.emit(PENDING_ASSET_TOPIC, {
          workspaceId: workspace?.id,
          relPaths: [asset.assetRef.relPath],
        });
      },
    });

    ctx.registerIntent?.("unitySync.previewAssets", (raw: unknown) => {
      const payload = raw as { workspaceId?: string; relPaths?: string[] } | undefined;
      ctx.host.focusView("export-unity");
      if (payload?.relPaths?.length) {
        ctx.host.events.emit(PENDING_ASSET_TOPIC, payload);
      }
    });

    ctx.registerSettingsSection({
      id: "export-unity.storage",
      title: bindPluginText(ctx, "storage.sectionTitle", zhFallback),
      scope: "storage",
      order: 48,
      Component: () => <UnitySyncStorageSection ctx={ctx} />,
    });

    ctx.registerCommand({
      id: "export-unity.open",
      title: bindPluginText(ctx, "command.open", zhFallback),
      category: bindPluginText(ctx, "command.category", zhFallback),
      run: () => ctx.host.focusView("export-unity"),
    });

    ctx.registerMenuItem?.({
      id: "export-unity.menu.open",
      menu: "plugins",
      group: "export-unity",
      order: 42,
      label: bindPluginText(ctx, "command.open", zhFallback),
      icon: <PackageCheck className="w-3.5 h-3.5 text-vx-studio" />,
      run: () => ctx.host.focusView("export-unity"),
    });
  },
};

export default exportUnityPlugin;
