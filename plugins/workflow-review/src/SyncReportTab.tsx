import { useCallback, useEffect, useState } from "react";
import {
  Bell,
  FileCode2,
  FileText,
  FolderOpen,
  Play,
  Plus,
  Save,
  SearchCheck,
  Send,
  Trash2,
} from "lucide-react";
import { Button, Checkbox, Input, Select, StatusPill } from "@vexel/ui-kit";
import { pluginT, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type {
  ExportSyncConfig,
  PluginContext,
  ReportGenerateResult,
  SyncExecutionResult,
  SyncHistoryEntry,
  SyncPreviewResult,
  WebhookConfig,
  WebhookKind,
  WebhookSendResult,
  WorkspaceConfig,
  WorkspaceReviewConfig,
} from "./types";
import { callReviewRpc, collectEntriesForReview } from "./reviewClient";

export function SyncReportTab({
  ctx,
  workspace,
  config,
  onSaveConfig,
}: {
  ctx: PluginContext;
  workspace: WorkspaceConfig;
  config: WorkspaceReviewConfig;
  onSaveConfig: (next: WorkspaceReviewConfig) => Promise<void>;
}) {
  const { t } = usePluginI18n(ctx, zhFallback);
  const [syncCfg, setSyncCfg] = useState<ExportSyncConfig>(config.exportSync);
  const [webhookCfg, setWebhookCfg] = useState<WebhookConfig>(config.webhook);
  const [statusFilter, setStatusFilter] = useState("approved");
  const [preview, setPreview] = useState<SyncPreviewResult | null>(null);
  const [execResult, setExecResult] = useState<SyncExecutionResult | null>(null);
  const [logs, setLogs] = useState<SyncHistoryEntry[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setSyncCfg(config.exportSync);
    setWebhookCfg(config.webhook);
  }, [config]);

  const loadLogs = useCallback(async () => {
    try {
      const list = await callReviewRpc<SyncHistoryEntry[]>(ctx, "listSyncLogs", {
        workspaceId: workspace.id,
      });
      setLogs(list);
    } catch {
      // ignore
    }
  }, [ctx, workspace.id]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const pickTargetDir = async () => {
    const dir = await ctx.host.pickFolder(
      pluginT(ctx, "sync.pickTargetDirTitle", undefined, zhFallback),
    );
    if (dir) {
      setSyncCfg((c) => ({ ...c, targetRoot: dir }));
    }
  };

  const handleSave = async () => {
    await onSaveConfig({ ...config, exportSync: syncCfg, webhook: webhookCfg });
  };

  const handlePreview = async () => {
    setBusy(true);
    try {
      await onSaveConfig({ ...config, exportSync: syncCfg, webhook: webhookCfg });
      const collected = await collectEntriesForReview(ctx, { workspaceId: workspace.id });
      const res = await callReviewRpc<SyncPreviewResult>(ctx, "previewSync", {
        workspaceId: workspace.id,
        items: collected.items,
        statusFilter,
        configOverride: syncCfg,
      });
      setPreview(res);
      setExecResult(null);
      ctx.host.toast(
        "info",
        pluginT(ctx, "sync.previewDoneToast", { count: res.totalItems }, zhFallback),
      );
    } catch (err) {
      ctx.host.toast(
        "error",
        pluginT(ctx, "sync.previewFailedToast", { error: String(err) }, zhFallback),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleExecute = async () => {
    setBusy(true);
    try {
      await onSaveConfig({ ...config, exportSync: syncCfg, webhook: webhookCfg });
      const collected = await collectEntriesForReview(ctx, { workspaceId: workspace.id });
      const res = await callReviewRpc<SyncExecutionResult>(ctx, "executeSync", {
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        items: collected.items,
        statusFilter,
        configOverride: syncCfg,
        notifyWebhook: webhookCfg.enabled,
      });
      setExecResult(res);
      ctx.host.toast(
        res.failedCount > 0 ? "error" : "success",
        pluginT(
          ctx,
          "sync.execDoneToast",
          {
            exported: res.exportedCount,
            overwritten: res.overwrittenCount,
            meta: res.unityMetaUpdatedCount,
          },
          zhFallback,
        ),
      );
      await loadLogs();
    } catch (err) {
      ctx.host.toast(
        "error",
        pluginT(ctx, "sync.execFailedToast", { error: String(err) }, zhFallback),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleExportReport = async (format: "html" | "md") => {
    try {
      const ext = format === "html" ? "html" : "md";
      const outPath = await ctx.host.saveFile(
        pluginT(ctx, "sync.exportReportDialogTitle", { format: format.toUpperCase() }, zhFallback),
        `${workspace.name}-review-report.${ext}`,
      );
      if (!outPath) return;
      const collected = await collectEntriesForReview(ctx, {
        workspaceId: workspace.id,
        includeResolvedPaths: false,
      });
      const res = await callReviewRpc<ReportGenerateResult>(ctx, "generateReport", {
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        scope: collected.scope,
        items: collected.items,
        format,
        outPath,
      });
      ctx.host.toast(
        "success",
        pluginT(
          ctx,
          "sync.reportExportedToast",
          { count: res.itemCount, path: res.savedPath ?? "" },
          zhFallback,
        ),
      );
    } catch (err) {
      ctx.host.toast(
        "error",
        pluginT(ctx, "sync.reportExportFailedToast", { error: String(err) }, zhFallback),
      );
    }
  };

  const handleTestWebhook = async () => {
    setBusy(true);
    try {
      await onSaveConfig({ ...config, exportSync: syncCfg, webhook: webhookCfg });
      const res = await callReviewRpc<WebhookSendResult>(ctx, "sendWebhook", {
        workspaceId: workspace.id,
        configOverride: webhookCfg,
        title: pluginT(ctx, "sync.webhookTestTitle", { name: workspace.name }, zhFallback),
        markdown: pluginT(ctx, "sync.webhookTestBody", { name: workspace.name }, zhFallback),
      });
      if (res.ok) {
        ctx.host.toast(
          "success",
          pluginT(ctx, "sync.webhookSuccessToast", { code: res.statusCode }, zhFallback),
        );
      } else {
        ctx.host.toast(
          "error",
          pluginT(
            ctx,
            "sync.webhookFailedToast",
            { error: res.error ?? `HTTP ${res.statusCode}` },
            zhFallback,
          ),
        );
      }
    } catch (err) {
      ctx.host.toast(
        "error",
        pluginT(ctx, "sync.webhookErrorToast", { error: String(err) }, zhFallback),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4 bg-vx-ground/90">
      <div className="rounded-[8px] border border-vx-line bg-vx-rail p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="text-[13px] font-semibold text-vx-ink">
              {t("sync.pipelineHeading")}
            </h3>
            <p className="text-[11.5px] text-vx-ink-soft mt-0.5">
              {t("sync.pipelineDesc")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" icon={<Save className="w-3.5 h-3.5" />} onClick={() => void handleSave()}>
              {t("sync.saveConfigBtn")}
            </Button>
            <Button size="sm" variant="secondary" disabled={busy} icon={<SearchCheck className="w-3.5 h-3.5" />} onClick={() => void handlePreview()}>
              {t("sync.previewBtn")}
            </Button>
            <Button size="sm" variant="primary" disabled={busy} icon={<Play className="w-3.5 h-3.5" />} onClick={() => void handleExecute()}>
              {t("sync.executeBtn")}
            </Button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Input
            value={syncCfg.targetRoot}
            onChange={(e) => setSyncCfg((c) => ({ ...c, targetRoot: e.target.value }))}
            placeholder={t("sync.targetRootPlaceholder")}
            className="flex-1 vx-mono"
          />
          <Button size="sm" variant="secondary" icon={<FolderOpen className="w-3.5 h-3.5" />} onClick={() => void pickTargetDir()}>
            {t("sync.pickFolderBtn")}
          </Button>
          <Select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            wrapperClassName="shrink-0"
          >
            <option value="approved">{t("sync.filterApproved")}</option>
            <option value="pending">{t("sync.filterPending")}</option>
            <option value="synced">{t("sync.filterSynced")}</option>
          </Select>
        </div>

        <div className="flex flex-wrap gap-4">
          {(
            [
              ["trimTransparent", t("sync.optTrimTransparent")],
              ["alignMultipleOf4", t("sync.optAlign4")],
              ["writeUnityMeta", t("sync.optWriteUnityMeta")],
              ["backupBeforeOverwrite", t("sync.optBackup")],
              ["autoMarkSynced", t("sync.optAutoMarkSynced")],
              ["flat", t("sync.optFlat")],
            ] as const
          ).map(([key, label]) => (
            <Checkbox
              key={key}
              checked={syncCfg[key]}
              onChange={(checked) => setSyncCfg((c) => ({ ...c, [key]: checked }))}
              label={label}
            />
          ))}
        </div>

        <div className="border-t border-vx-line pt-2.5 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-vx-ink-muted">{t("sync.mappingsHeading")}</span>
            <Button
              size="sm"
              variant="ghost"
              icon={<Plus className="w-3 h-3" />}
              onClick={() =>
                setSyncCfg((c) => ({
                  ...c,
                  mappings: [...c.mappings, { sourcePrefix: "", targetPrefix: "" }],
                }))
              }
            >
              {t("sync.addMappingBtn")}
            </Button>
          </div>
          {syncCfg.mappings.map((m, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <Input
                value={m.sourcePrefix}
                onChange={(e) =>
                  setSyncCfg((c) => ({
                    ...c,
                    mappings: c.mappings.map((x, i) =>
                      i === idx ? { ...x, sourcePrefix: e.target.value } : x,
                    ),
                  }))
                }
                placeholder={t("sync.sourcePrefixPlaceholder")}
                className="flex-1 vx-mono"
              />
              <span className="text-vx-ink-muted">→</span>
              <Input
                value={m.targetPrefix}
                onChange={(e) =>
                  setSyncCfg((c) => ({
                    ...c,
                    mappings: c.mappings.map((x, i) =>
                      i === idx ? { ...x, targetPrefix: e.target.value } : x,
                    ),
                  }))
                }
                placeholder={t("sync.targetPrefixPlaceholder")}
                className="flex-1 vx-mono"
              />
              <Button
                size="sm"
                variant="ghost"
                icon={<Trash2 className="w-3.5 h-3.5" />}
                onClick={() =>
                  setSyncCfg((c) => ({
                    ...c,
                    mappings: c.mappings.filter((_, i) => i !== idx),
                  }))
                }
              />
            </div>
          ))}
        </div>

        {preview && (
          <div className="rounded-[6px] border border-vx-line bg-vx-surface p-3 text-[11.5px] flex flex-col gap-2">
            <div className="flex items-center justify-between vx-mono">
              <span className="text-vx-ink font-medium">
                {t("sync.previewSummary", {
                  total: preview.totalItems,
                  added: preview.newCount,
                  overwritten: preview.overwriteCount,
                  meta: preview.metaPatchCount,
                })}
              </span>
              <StatusPill tone="pending">{t("sync.notWrittenPill")}</StatusPill>
            </div>
            <div className="max-h-[150px] overflow-y-auto divide-y divide-vx-line">
              {preview.items.map((it) => (
                <div key={it.relPath} className="py-1 flex items-center justify-between gap-2 vx-mono text-[11px]">
                  <span className="text-vx-ink truncate">
                    {it.relPath} → {it.targetRelPath}
                  </span>
                  <span className="text-vx-ink-muted shrink-0">
                    {it.targetExists ? t("sync.itemOverwrite") : t("sync.itemNew")}
                    {it.nineSlice ? ` · 9-Slice(${it.nineSlice.join(",")})` : ""}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {execResult && (
          <div className="rounded-[6px] border border-vx-ok/30 bg-vx-ok/5 p-3 text-[11.5px] vx-mono flex flex-col gap-1">
            <div className="text-vx-ink">
              {t("sync.execSummary", {
                exported: execResult.exportedCount,
                overwritten: execResult.overwrittenCount,
                skipped: execResult.skippedIdenticalCount,
                failed: execResult.failedCount,
                meta: execResult.unityMetaUpdatedCount,
              })}
            </div>
            {execResult.backupDir && (
              <div className="text-vx-ink-soft">
                {t("sync.backupDirLabel", { dir: execResult.backupDir })}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-[8px] border border-vx-line bg-vx-rail p-4 flex flex-col gap-3">
          <h3 className="text-[13px] font-semibold text-vx-ink">{t("sync.reportHeading")}</h3>
          <p className="text-[11.5px] text-vx-ink-soft">{t("sync.reportDesc")}</p>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              icon={<FileCode2 className="w-3.5 h-3.5" />}
              onClick={() => void handleExportReport("html")}
            >
              {t("sync.exportHtmlBtn")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<FileText className="w-3.5 h-3.5" />}
              onClick={() => void handleExportReport("md")}
            >
              {t("sync.exportMdBtn")}
            </Button>
          </div>
          {logs.length > 0 && (
            <div className="border-t border-vx-line pt-2.5">
              <div className="text-[11px] text-vx-ink-muted mb-1.5">{t("sync.recentLogsHeading")}</div>
              <div className="flex flex-col gap-1 max-h-[120px] overflow-y-auto">
                {logs.slice(0, 5).map((l) => (
                  <div key={l.id} className="flex items-center justify-between text-[11px] vx-mono text-vx-ink-soft">
                    <span className="truncate max-w-[65%]">{l.targetRoot}</span>
                    <span>
                      +{l.exportedCount} ~{l.overwrittenCount} ={l.skippedIdenticalCount}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="rounded-[8px] border border-vx-line bg-vx-rail p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h3 className="text-[13px] font-semibold text-vx-ink flex items-center gap-1.5">
              <Bell className="w-4 h-4 text-vx-studio" />
              {t("sync.webhookHeading")}
            </h3>
            <Checkbox
              checked={webhookCfg.enabled}
              onChange={(checked) => setWebhookCfg((w) => ({ ...w, enabled: checked }))}
              label={t("sync.webhookAutoSend")}
            />
          </div>
          <div className="flex items-center gap-2">
            <Select
              value={webhookCfg.kind}
              onChange={(e) => setWebhookCfg((w) => ({ ...w, kind: e.target.value as WebhookKind }))}
              wrapperClassName="shrink-0"
            >
              <option value="feishu">{t("sync.webhookFeishu")}</option>
              <option value="we_com">{t("sync.webhookWeCom")}</option>
              <option value="ding_talk">{t("sync.webhookDingTalk")}</option>
              <option value="generic">{t("sync.webhookGeneric")}</option>
            </Select>
            <Input
              value={webhookCfg.url}
              onChange={(e) => setWebhookCfg((w) => ({ ...w, url: e.target.value }))}
              placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
              className="flex-1 vx-mono"
            />
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || !webhookCfg.url.trim()}
              icon={<Send className="w-3.5 h-3.5" />}
              onClick={() => void handleTestWebhook()}
            >
              {t("sync.testWebhookBtn")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
