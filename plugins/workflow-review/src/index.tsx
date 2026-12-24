import { useEffect, useState } from "react";
import { ClipboardCheck, Database } from "lucide-react";
import { bindPluginText, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type { PluginContext, ReviewStatus } from "./types";
import { callReviewRpc } from "./reviewClient";
import { emitReviewLocalUpdates, type ReviewRecordUpdate } from "./reviewEvents";
import { makeReviewWorkflowView } from "./ReviewWorkflowView";
import { makeReviewInspectorPanel } from "./ReviewInspectorPanel";

interface ApplyReviewVerdictPayload {
  workspaceId: string;
  relPath: string;
  contentHash: string;
  status: ReviewStatus;
  humanNote?: string;
  consumerNote?: string;
  actor?: string;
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

function formatBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function ReviewStorageSection({ ctx }: { ctx: PluginContext }) {
  const { t } = usePluginI18n(ctx, zhFallback);
  const [info, setInfo] = useState<{ dbPath: string; dbBytes: number } | null>(null);
  useEffect(() => {
    let alive = true;
    callReviewRpc<{ dbPath: string; dbBytes: number }>(ctx, "ping", {})
      .then((res) => {
        if (alive) setInfo(res);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [ctx]);

  return (
    <div className="rounded-[8px] border border-vx-line bg-vx-surface p-3.5 flex items-center justify-between gap-3 text-[11.5px]">
      <div className="min-w-0 flex items-center gap-2">
        <Database className="w-3.5 h-3.5 text-vx-studio shrink-0" />
        <div className="min-w-0">
          <div className="text-vx-ink font-medium">{t("storage.dbTitle")}</div>
          <div className="vx-mono text-[10.5px] text-vx-ink-muted truncate">
            {info?.dbPath ?? t("storage.loading")}
          </div>
        </div>
      </div>
      <span className="vx-mono text-vx-ink-soft shrink-0">
        {info ? formatBytes(info.dbBytes) : "--"}
      </span>
    </div>
  );
}

const workflowReviewPlugin = {
  async activate(ctx: PluginContext) {
    await ensureSharedIcons();

    ctx.registerActivityRail({
      id: "workflow-review",
      title: bindPluginText(ctx, "view.title", zhFallback),
      shortLabel: bindPluginText(ctx, "view.shortLabel", zhFallback),
      roles: ["review"],
      handlesIntents: ["review.openGate"],
      icon: <ClipboardCheck className="w-4 h-4" />,
      order: 30,
      renderView: makeReviewWorkflowView(ctx),
    });

    ctx.registerIntent("review.applyVerdict", async (raw: unknown) => {
      const payload = raw as ApplyReviewVerdictPayload | undefined;
      if (!payload?.workspaceId || !payload.relPath || !payload.status) return;
      const saved = await callReviewRpc<ReviewRecordUpdate>(ctx, "set", {
        workspaceId: payload.workspaceId,
        relPath: payload.relPath,
        contentHash: payload.contentHash ?? "",
        status: payload.status,
        humanNote: payload.humanNote,
        consumerNote: payload.consumerNote,
        actor: payload.actor ?? "agent",
      });
      emitReviewLocalUpdates(ctx, payload.workspaceId, [saved]);
    });

    ctx.registerInspectorPanel({
      id: "workflow-review.gate",
      title: bindPluginText(ctx, "inspector.title", zhFallback),
      icon: <ClipboardCheck className="w-3.5 h-3.5 text-vx-studio" />,
      order: 25,
      when: (asset: any, workspace: any) => Boolean(asset && workspace),
      emptyHint: bindPluginText(ctx, "inspector.emptyHint", zhFallback),
      Component: makeReviewInspectorPanel(ctx),
    });

    ctx.registerSettingsSection({
      id: "workflow-review.storage",
      title: bindPluginText(ctx, "storage.sectionTitle", zhFallback),
      scope: "storage",
      order: 45,
      Component: () => <ReviewStorageSection ctx={ctx} />,
    });

    ctx.registerCommand({
      id: "workflow-review.open",
      title: bindPluginText(ctx, "command.open", zhFallback),
      category: bindPluginText(ctx, "command.category", zhFallback),
      run: () => ctx.host.focusView("workflow-review"),
    });

    ctx.registerMenuItem?.({
      id: "workflow-review.menu.open",
      menu: "plugins",
      group: "workflow-review",
      order: 30,
      label: bindPluginText(ctx, "command.open", zhFallback),
      icon: <ClipboardCheck className="w-3.5 h-3.5 text-vx-studio" />,
      run: () => ctx.host.focusView("workflow-review"),
    });
  },
};

export default workflowReviewPlugin;
