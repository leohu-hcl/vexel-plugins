import { useCallback, useEffect, useMemo, useState } from "react";
import { ClipboardCheck } from "lucide-react";
import { EmptyState, SegmentedControl, ViewHeader } from "@vexel/ui-kit";
import { pluginT, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type { PluginContext, WorkspaceConfig, WorkspaceReviewConfig } from "./types";
import { callReviewRpc } from "./reviewClient";
import { ReviewGateTab } from "./ReviewGateTab";
import { LintGovernanceTab } from "./LintGovernanceTab";
import { SyncReportTab } from "./SyncReportTab";

const DEFAULT_CONFIG: WorkspaceReviewConfig = {
  lintRules: {
    maxFileSizeKb: 2048,
    requireEvenDimensions: true,
    requireMultipleOf4: false,
    maxResolution: 2048,
    maxTransparentMarginPct: 40,
    forbidNonAsciiFilename: true,
    forbidSpacesOrSpecialChars: true,
    skipLintGlobs: [],
    alignExemptGlobs: [],
  },
  exportSync: {
    targetRoot: "",
    mappings: [],
    flat: false,
    trimTransparent: false,
    alignMultipleOf4: false,
    writeUnityMeta: true,
    backupBeforeOverwrite: true,
    autoMarkSynced: true,
  },
  webhook: {
    enabled: false,
    kind: "feishu",
    url: "",
  },
};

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
    const [tab, setTab] = useState<"gate" | "lint" | "sync">("gate");
    const [config, setConfig] = useState<WorkspaceReviewConfig>(DEFAULT_CONFIG);
    const [allWorkspaces, setAllWorkspaces] = useState<WorkspaceConfig[]>(() =>
      ctx.host.workspaces.list(),
    );

    useEffect(() => {
      const sync = () => setAllWorkspaces(ctx.host.workspaces.list());
      const sub = ctx.host.workspaces.subscribe(sync);
      return () => sub.dispose();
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

    useEffect(() => {
      if (!effectiveWorkspace) return;
      let alive = true;
      callReviewRpc<WorkspaceReviewConfig>(ctx, "getConfig", {
        workspaceId: effectiveWorkspace.id,
      })
        .then((cfg) => {
          if (alive) setConfig(cfg);
        })
        .catch(() => {
          if (alive) setConfig(DEFAULT_CONFIG);
        });
      return () => {
        alive = false;
      };
    }, [effectiveWorkspace?.id]);

    const handleSaveConfig = useCallback(
      async (next: WorkspaceReviewConfig) => {
        if (!effectiveWorkspace) return;
        const saved = await callReviewRpc<WorkspaceReviewConfig>(ctx, "setConfig", {
          workspaceId: effectiveWorkspace.id,
          config: next,
        });
        setConfig(saved);
        ctx.host.toast("success", pluginT(ctx, "workflow.configSaved", undefined, zhFallback));
      },
      [effectiveWorkspace?.id],
    );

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
            <SegmentedControl
              value={tab}
              onChange={setTab}
              options={[
                { value: "gate", label: t("workflow.tabGate") },
                { value: "lint", label: t("workflow.tabLint") },
                { value: "sync", label: t("workflow.tabSync") },
              ]}
            />
          }
        />

        {tab === "gate" && (
          <ReviewGateTab
            ctx={ctx}
            workspace={effectiveWorkspace}
            panelId={panelId}
            isFocused={isFocused}
          />
        )}
        {tab === "lint" && (
          <LintGovernanceTab
            ctx={ctx}
            workspace={effectiveWorkspace}
            config={config}
            onSaveConfig={handleSaveConfig}
          />
        )}
        {tab === "sync" && (
          <SyncReportTab
            ctx={ctx}
            workspace={effectiveWorkspace}
            config={config}
            onSaveConfig={handleSaveConfig}
          />
        )}
      </div>
    );
  };
}
