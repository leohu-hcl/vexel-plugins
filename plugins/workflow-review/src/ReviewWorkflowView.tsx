import { useCallback, useEffect, useMemo, useState } from "react";
import { Bell, ClipboardCheck, FileCode2, FileText } from "lucide-react";
import { Button, EmptyState, ViewHeader } from "@vexel/ui-kit";
import { pluginT, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type {
  PluginContext,
  ReportGenerateResult,
  ReviewListResult,
  WorkspaceConfig,
} from "./types";
import { callReviewRpc, collectEntriesForReview } from "./reviewClient";
import { ReviewGateTab } from "./ReviewGateTab";

export function makeReviewWorkflowView(ctx: PluginContext) {
  return function ReviewWorkflowView({
    workspace,
    panelId,
    isFocused,
  }: {
    workspace: WorkspaceConfig | null;
    panelId?: string;
    isFocused?: boolean;
  }) {
    const { t } = usePluginI18n(ctx, zhFallback);
    const [exporting, setExporting] = useState(false);
    const [notifying, setNotifying] = useState(false);
    const [allWorkspaces, setAllWorkspaces] = useState<WorkspaceConfig[]>(() =>
      ctx.host.workspaces.list(),
    );
    const [hasNotifier, setHasNotifier] = useState<boolean>(() =>
      ctx.host.intents.canHandle("notify.send"),
    );

    useEffect(() => {
      const syncWs = () => setAllWorkspaces(ctx.host.workspaces.list());
      const syncContrib = () => setHasNotifier(ctx.host.intents.canHandle("notify.send"));
      const subWs = ctx.host.workspaces.subscribe(syncWs);
      const subContrib = ctx.host.contributions.subscribe(syncContrib);
      return () => {
        subWs.dispose();
        subContrib.dispose();
      };
    }, []);

    const selectableWorkspaces = useMemo(
      () => allWorkspaces.filter((w) => w.sourceKind !== "adhoc"),
      [allWorkspaces],
    );

    const effectiveWorkspace = useMemo(
      () =>
        workspace && workspace.sourceKind !== "adhoc"
          ? workspace
          : (selectableWorkspaces[0] ?? null),
      [workspace, selectableWorkspaces],
    );

    const handleExportReport = useCallback(
      async (format: "html" | "md") => {
        if (!effectiveWorkspace) return;
        setExporting(true);
        try {
          const ext = format === "html" ? "html" : "md";
          const outPath = await ctx.host.saveFile(
            pluginT(
              ctx,
              "report.exportDialogTitle",
              { format: format.toUpperCase() },
              zhFallback,
            ),
            `${effectiveWorkspace.name}-review-report.${ext}`,
          );
          if (!outPath) return;

          const collected = await collectEntriesForReview(ctx, {
            workspaceId: effectiveWorkspace.id,
            includeResolvedPaths: false,
          });

          // Enrich report with latest lint warning counts when `vexel.tools.lint` is active
          let lintWarningsByPath: Record<string, number> | undefined;
          if (
            typeof ctx.host.intents.request === "function" &&
            ctx.host.intents.canHandle("lint.queryLastReport")
          ) {
            try {
              const lintRes = await ctx.host.intents.request<{
                issues?: { relPath: string }[];
              } | null>("lint.queryLastReport", { workspaceId: effectiveWorkspace.id });
              if (lintRes.handled && lintRes.result?.issues) {
                lintWarningsByPath = {};
                for (const iss of lintRes.result.issues) {
                  lintWarningsByPath[iss.relPath] = (lintWarningsByPath[iss.relPath] ?? 0) + 1;
                }
              }
            } catch {
              // optional enrichment
            }
          }

          const res = await callReviewRpc<ReportGenerateResult>(ctx, "generateReport", {
            workspaceId: effectiveWorkspace.id,
            workspaceName: effectiveWorkspace.name,
            scope: collected.scope,
            items: collected.items,
            format,
            outPath,
            ...(lintWarningsByPath ? { lintWarningsByPath } : {}),
          });
          ctx.host.toast(
            "success",
            pluginT(
              ctx,
              "report.exportedToast",
              { count: res.itemCount, path: res.savedPath ?? "" },
              zhFallback,
            ),
          );
        } catch (err) {
          ctx.host.toast(
            "error",
            pluginT(ctx, "report.exportFailedToast", { error: String(err) }, zhFallback),
          );
        } finally {
          setExporting(false);
        }
      },
      [ctx, effectiveWorkspace],
    );

    const handleNotifySummary = useCallback(async () => {
      if (!effectiveWorkspace) return;
      setNotifying(true);
      try {
        const collected = await collectEntriesForReview(ctx, {
          workspaceId: effectiveWorkspace.id,
          includeResolvedPaths: false,
        });
        const list = await callReviewRpc<ReviewListResult>(ctx, "list", {
          workspaceId: effectiveWorkspace.id,
          scope: collected.scope,
          items: collected.items,
        });
        const s = list.stats;
        const rejectedList = list.items
          .filter((it) => it.status === "rejected")
          .slice(0, 8)
          .map((it) => `- \`${it.relPath}\`${it.humanNote ? ` — ${it.humanNote}` : ""}`)
          .join("\n");

        const summaryLines = [
          pluginT(
            ctx,
            "report.notifySummaryBody",
            {
              name: effectiveWorkspace.name,
              total: s.total,
              approved: s.approved,
              synced: s.synced,
              rejected: s.rejected,
              pending: s.pending,
            },
            zhFallback,
          ),
          rejectedList
            ? `\n**${pluginT(ctx, "report.notifyRejectedHeading", undefined, zhFallback)}**\n${rejectedList}`
            : "",
        ]
          .filter(Boolean)
          .join("\n");

        const payload = {
          workspaceId: effectiveWorkspace.id,
          source: "vexel.workflow.review",
          title: pluginT(
            ctx,
            "report.notifySummaryTitle",
            { name: effectiveWorkspace.name },
            zhFallback,
          ),
          markdown: summaryLines,
        };

        if (typeof ctx.host.intents.request === "function") {
          const res = await ctx.host.intents.request<{
            ok?: boolean;
            skipped?: boolean;
            error?: string;
          }>("notify.send", payload);
          if (!res.handled) {
            ctx.host.toast("info", pluginT(ctx, "report.notifyUnavailable", undefined, zhFallback));
          } else if (res.result?.ok) {
            ctx.host.toast("success", pluginT(ctx, "report.notifySentToast", undefined, zhFallback));
          } else {
            ctx.host.toast(
              res.result?.skipped ? "info" : "error",
              res.result?.error || pluginT(ctx, "report.notifyFailedToast", { error: "" }, zhFallback),
            );
          }
        } else {
          await ctx.host.intents.invoke("notify.send", payload);
          ctx.host.toast("success", pluginT(ctx, "report.notifySentToast", undefined, zhFallback));
        }
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "report.notifyFailedToast", { error: String(err) }, zhFallback),
        );
      } finally {
        setNotifying(false);
      }
    }, [ctx, effectiveWorkspace]);

    if (!effectiveWorkspace) {
      return (
        <EmptyState
          icon={<ClipboardCheck className="w-5 h-5" />}
          title={t("workflow.emptyTitle")}
          description={t("workflow.emptyDesc")}
        />
      );
    }

    return (
      <div className="flex-1 min-h-0 flex flex-col bg-vx-ground">
        <ViewHeader
          left={
            <>
              <ClipboardCheck className="w-4 h-4 text-vx-studio shrink-0" />
              <span className="text-[12.5px] font-semibold text-vx-ink truncate">
                {t("workflow.headerTitle")}
              </span>
            </>
          }
          right={
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                disabled={exporting}
                icon={<FileCode2 className="w-3.5 h-3.5" />}
                onClick={() => void handleExportReport("html")}
              >
                {t("report.exportHtmlBtn")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={exporting}
                icon={<FileText className="w-3.5 h-3.5" />}
                onClick={() => void handleExportReport("md")}
              >
                {t("report.exportMdBtn")}
              </Button>
              {hasNotifier && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={notifying}
                  icon={<Bell className="w-3.5 h-3.5 text-vx-studio" />}
                  onClick={() => void handleNotifySummary()}
                >
                  {t("report.notifyBtn")}
                </Button>
              )}
            </div>
          }
        />

        <ReviewGateTab
          ctx={ctx}
          workspace={effectiveWorkspace}
          panelId={panelId}
          isFocused={isFocused}
        />
      </div>
    );
  };
}
