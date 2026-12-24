import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bell,
  FolderOpen,
  Grid3X3,
  PackageCheck,
  Play,
  Plus,
  Save,
  SearchCheck,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import {
  Button,
  Checkbox,
  EmptyState,
  Input,
  Select,
  StatusPill,
  ViewHeader,
} from "@vexel/ui-kit";
import { pluginT, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type {
  ExportSyncConfig,
  PluginContext,
  ReviewRecordLite,
  SyncExecutionResult,
  SyncHistoryEntry,
  SyncPreviewResult,
  SyncSourceScope,
  WorkspaceConfig,
} from "./types";

export const PENDING_ASSET_TOPIC = "export-unity:pending-assets";

const DEFAULT_SYNC_CFG: ExportSyncConfig = {
  targetRoot: "",
  mappings: [],
  flat: false,
  trimTransparent: false,
  alignMultipleOf4: false,
  writeUnityMeta: true,
  backupBeforeOverwrite: true,
  autoMarkSynced: true,
  notifyWebhook: false,
};

function normPath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^\/+/, "");
}

function resolveReviewHash(item: any): string {
  if (typeof item?.contentHash === "string" && item.contentHash.trim()) {
    return item.contentHash.trim();
  }
  const ref = item?.asset?.assetRef;
  if (typeof ref?.contentHash === "string" && ref.contentHash.trim()) {
    return ref.contentHash.trim();
  }
  if (ref?.locator?.kind === "cas" && ref.locator.sha256) {
    return String(ref.locator.sha256);
  }
  return `live:${item?.asset?.sizeBytes ?? 0}:${item?.asset?.modifiedMs ?? 0}`;
}

export function makeUnityExportView(ctx: PluginContext) {
  return function UnityExportView({ workspace }: { workspace: WorkspaceConfig | null }) {
    const { t } = usePluginI18n(ctx, zhFallback);
    const [allWorkspaces, setAllWorkspaces] = useState<WorkspaceConfig[]>(() =>
      ctx.host.workspaces.list(),
    );
    const [hasReviewQuery, setHasReviewQuery] = useState<boolean>(() =>
      ctx.host.intents.canHandle("review.queryRecords"),
    );
    const [hasReviewWrite, setHasReviewWrite] = useState<boolean>(() =>
      ctx.host.intents.canHandle("review.batchApplyVerdict"),
    );
    const [hasCanvasNineSlice, setHasCanvasNineSlice] = useState<boolean>(() =>
      ctx.host.intents.canHandle("canvas.queryNineSlices"),
    );
    const [hasNotifier, setHasNotifier] = useState<boolean>(() =>
      ctx.host.intents.canHandle("notify.send"),
    );

    const [syncCfg, setSyncCfg] = useState<ExportSyncConfig>(DEFAULT_SYNC_CFG);
    const [sourceScope, setSourceScope] = useState<SyncSourceScope>(() =>
      ctx.host.intents.canHandle("review.queryRecords") ? "approved" : "all",
    );
    const [customPaths, setCustomPaths] = useState<string[]>([]);
    const [preview, setPreview] = useState<SyncPreviewResult | null>(null);
    const [execResult, setExecResult] = useState<SyncExecutionResult | null>(null);
    const [logs, setLogs] = useState<SyncHistoryEntry[]>([]);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
      const syncWs = () => setAllWorkspaces(ctx.host.workspaces.list());
      const syncContrib = () => {
        setHasReviewQuery(ctx.host.intents.canHandle("review.queryRecords"));
        setHasReviewWrite(ctx.host.intents.canHandle("review.batchApplyVerdict"));
        setHasCanvasNineSlice(ctx.host.intents.canHandle("canvas.queryNineSlices"));
        setHasNotifier(ctx.host.intents.canHandle("notify.send"));
      };
      const subWs = ctx.host.workspaces.subscribe(syncWs);
      const subContrib = ctx.host.contributions.subscribe(syncContrib);
      return () => {
        subWs.dispose();
        subContrib.dispose();
      };
    }, []);

    // If review plugin was turned off while review-based filter was selected, fall back cleanly
    useEffect(() => {
      if (
        !hasReviewQuery &&
        (sourceScope === "approved" || sourceScope === "pending" || sourceScope === "synced")
      ) {
        setSourceScope("all");
      }
    }, [hasReviewQuery, sourceScope]);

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

    const loadLogs = useCallback(async () => {
      if (!effectiveWorkspace) return;
      try {
        const list = (await ctx.host.call("rpc", "unitySync.listLogs", {
          workspaceId: effectiveWorkspace.id,
          limit: 20,
        })) as SyncHistoryEntry[];
        setLogs(Array.isArray(list) ? list : []);
      } catch {
        // ignore
      }
    }, [effectiveWorkspace?.id]);

    useEffect(() => {
      if (!effectiveWorkspace) return;
      let alive = true;
      setPreview(null);
      setExecResult(null);

      (async () => {
        try {
          const res = await ctx.host.call("rpc", "unitySync.getConfig", {
            workspaceId: effectiveWorkspace.id,
          });
          if (!alive) return;
          let loaded: ExportSyncConfig = { ...DEFAULT_SYNC_CFG, ...(res?.config ?? {}) };
          // One-time seamless migration from pre-v3.0 `vexel.workflow.review` workspace config
          if (
            !res?.configured &&
            typeof ctx.host.intents.request === "function" &&
            ctx.host.intents.canHandle("review.queryLegacyConfig")
          ) {
            try {
              const legacy = await ctx.host.intents.request<{
                exportSync?: Partial<ExportSyncConfig>;
                webhook?: { enabled?: boolean };
              } | null>("review.queryLegacyConfig", { workspaceId: effectiveWorkspace.id });
              if (alive && legacy.handled && legacy.result?.exportSync) {
                loaded = {
                  ...DEFAULT_SYNC_CFG,
                  ...legacy.result.exportSync,
                  notifyWebhook: Boolean(legacy.result.webhook?.enabled),
                };
                await ctx.host.call("rpc", "unitySync.setConfig", {
                  workspaceId: effectiveWorkspace.id,
                  config: loaded,
                });
              }
            } catch {
              // optional migration
            }
          }
          if (!alive) return;
          setSyncCfg(loaded);
        } catch {
          if (!alive) return;
          setSyncCfg(DEFAULT_SYNC_CFG);
        }
      })();

      void loadLogs();
      return () => {
        alive = false;
      };
    }, [effectiveWorkspace?.id, loadLogs]);

    // Receive single-asset push requests from gallery context menu (`export-unity.sync-single`)
    useEffect(() => {
      const sub = ctx.host.events.on(
        PENDING_ASSET_TOPIC,
        (payload: { workspaceId?: string; relPaths?: string[] }) => {
          if (!payload?.relPaths || payload.relPaths.length === 0) return;
          if (payload.workspaceId && effectiveWorkspace && payload.workspaceId !== effectiveWorkspace.id) {
            ctx.host.workspaces.setActive(payload.workspaceId);
          }
          setCustomPaths(payload.relPaths.map(normPath));
          setSourceScope("custom");
          setPreview(null);
          setExecResult(null);
        },
      );
      return () => sub.dispose();
    }, [effectiveWorkspace?.id]);

    const saveConfig = useCallback(
      async (cfg: ExportSyncConfig, showToast = false) => {
        if (!effectiveWorkspace) return;
        const saved = (await ctx.host.call("rpc", "unitySync.setConfig", {
          workspaceId: effectiveWorkspace.id,
          config: cfg,
        })) as ExportSyncConfig;
        setSyncCfg(saved);
        if (showToast) {
          ctx.host.toast("success", pluginT(ctx, "sync.configSavedToast", undefined, zhFallback));
        }
      },
      [effectiveWorkspace?.id],
    );

    const pickTargetDir = async () => {
      const dir = await ctx.host.pickFolder(
        pluginT(ctx, "sync.pickTargetDirTitle", undefined, zhFallback),
      );
      if (dir) {
        setSyncCfg((c) => ({ ...c, targetRoot: dir }));
      }
    };

    const prepareSyncPayload = useCallback(async () => {
      if (!effectiveWorkspace) return null;

      const collectParams =
        sourceScope === "diff" && effectiveWorkspace.versionProvider
          ? {
              workspaceId: effectiveWorkspace.id,
              fromRev: "baseline",
              toRev: "latest",
              includeResolvedPaths: true,
            }
          : {
              workspaceId: effectiveWorkspace.id,
              includeResolvedPaths: true,
            };

      const collected = await ctx.host.call("asset", "collectEntries", collectParams);
      const rawItems: any[] = Array.isArray(collected?.items) ? collected.items : [];

      let filteredItems = rawItems;
      const humanNotesByPath: Record<string, string> = {};

      // Query review records (when `vexel.workflow.review` is installed) for status filter + legacy 9-slice notes
      if (
        typeof ctx.host.intents.request === "function" &&
        ctx.host.intents.canHandle("review.queryRecords")
      ) {
        try {
          const revRes = await ctx.host.intents.request<ReviewRecordLite[]>(
            "review.queryRecords",
            { workspaceId: effectiveWorkspace.id },
          );
          if (revRes.handled && Array.isArray(revRes.result)) {
            const byExact = new Map<string, ReviewRecordLite>();
            const byLatest = new Map<string, ReviewRecordLite>();
            for (const rec of revRes.result) {
              const rel = normPath(rec.relPath);
              byExact.set(`${rel}\0${rec.contentHash}`, rec);
              const prev = byLatest.get(rel);
              if (!prev || rec.updatedMs > prev.updatedMs) {
                byLatest.set(rel, rec);
              }
            }
            for (const [rel, rec] of byLatest.entries()) {
              if (rec.humanNote) humanNotesByPath[rel] = rec.humanNote;
            }

            if (
              sourceScope === "approved" ||
              sourceScope === "pending" ||
              sourceScope === "synced"
            ) {
              filteredItems = rawItems.filter((it) => {
                const rel = normPath(it?.asset?.assetRef?.relPath ?? "");
                const hash = resolveReviewHash(it);
                const hit =
                  byExact.get(`${rel}\0${hash}`) ??
                  byExact.get(`${rel}\0`) ??
                  byLatest.get(rel);
                const status = hit?.status ?? "pending";
                if (hit?.humanNote) humanNotesByPath[rel] = hit.humanNote;
                return status === sourceScope;
              });
            }
          }
        } catch {
          // proceed without review metadata
        }
      }

      // Query persisted 9-slice guides directly from `vexel.tools.canvas` if installed
      let nineSliceMap: Record<string, [number, number, number, number]> | undefined;
      if (
        typeof ctx.host.intents.request === "function" &&
        ctx.host.intents.canHandle("canvas.queryNineSlices")
      ) {
        try {
          const nsRes = await ctx.host.intents.request<
            Record<string, [number, number, number, number]>
          >("canvas.queryNineSlices", { workspaceId: effectiveWorkspace.id });
          if (nsRes.handled && nsRes.result && Object.keys(nsRes.result).length > 0) {
            nineSliceMap = nsRes.result;
          }
        } catch {
          // optional canvas integration
        }
      }

      return {
        workspaceId: effectiveWorkspace.id,
        items: filteredItems,
        ...(sourceScope === "custom" && customPaths.length > 0 ? { relPaths: customPaths } : {}),
        configOverride: syncCfg,
        ...(nineSliceMap ? { nineSliceMap } : {}),
        ...(Object.keys(humanNotesByPath).length > 0 ? { humanNotesByPath } : {}),
      };
    }, [effectiveWorkspace, sourceScope, customPaths, syncCfg]);

    const handlePreview = async () => {
      if (!effectiveWorkspace) return;
      setBusy(true);
      try {
        await saveConfig(syncCfg, false);
        const payload = await prepareSyncPayload();
        if (!payload) return;
        const res = (await ctx.host.call(
          "rpc",
          "unitySync.preview",
          payload,
        )) as SyncPreviewResult;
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
      if (!effectiveWorkspace) return;
      setBusy(true);
      try {
        await saveConfig(syncCfg, false);
        const payload = await prepareSyncPayload();
        if (!payload) return;
        const res = (await ctx.host.call(
          "rpc",
          "unitySync.execute",
          payload,
        )) as SyncExecutionResult;
        setExecResult(res);

        // Optional write-back to `vexel.workflow.review` via decoupled Intent
        if (
          syncCfg.autoMarkSynced &&
          res.markedSyncedPaths.length > 0 &&
          ctx.host.intents.canHandle("review.batchApplyVerdict")
        ) {
          const syncedSet = new Set(res.markedSyncedPaths);
          const batchItems = res.items
            .filter((it) => syncedSet.has(it.relPath))
            .map((it) => ({
              relPath: it.relPath,
              contentHash: it.contentHash,
              status: "synced",
              consumerNote: `Synced -> ${res.targetRoot}`,
            }));
          if (batchItems.length > 0) {
            try {
              await ctx.host.intents.invoke("review.batchApplyVerdict", {
                workspaceId: effectiveWorkspace.id,
                items: batchItems,
                actor: "unity-sync",
              });
            } catch {
              // non-fatal
            }
          }
        }

        // Optional team webhook notification via `vexel.tools.webhook`
        if (syncCfg.notifyWebhook && ctx.host.intents.canHandle("notify.send")) {
          const title = pluginT(
            ctx,
            "sync.webhookTitle",
            { name: effectiveWorkspace.name },
            zhFallback,
          );
          const markdown = pluginT(
            ctx,
            "sync.webhookBody",
            {
              name: effectiveWorkspace.name,
              target: res.targetRoot,
              exported: res.exportedCount,
              overwritten: res.overwrittenCount,
              skipped: res.skippedIdenticalCount,
              meta: res.unityMetaUpdatedCount,
            },
            zhFallback,
          );
          try {
            await ctx.host.intents.invoke("notify.send", {
              workspaceId: effectiveWorkspace.id,
              source: "vexel.export.unity",
              title,
              markdown,
            });
          } catch {
            // non-fatal
          }
        }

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

    if (!effectiveWorkspace) {
      return (
        <EmptyState
          icon={<PackageCheck className="w-5 h-5" />}
          title={t("view.emptyTitle")}
          description={t("view.emptyDesc")}
        />
      );
    }

    return (
      <div className="flex-1 min-h-0 flex flex-col bg-vx-ground">
        <ViewHeader
          left={
            <>
              <PackageCheck className="w-4 h-4 text-vx-studio shrink-0" />
              <span className="text-[12.5px] font-semibold text-vx-ink truncate">
                {t("view.headerTitle")}
              </span>
            </>
          }
          right={
            <div className="flex items-center gap-1.5">
              {hasCanvasNineSlice && (
                <StatusPill tone="neutral">
                  <span className="inline-flex items-center gap-1">
                    <Grid3X3 className="w-3 h-3 text-[#ff8ab5]" />
                    {t("sync.canvasNineSliceReady")}
                  </span>
                </StatusPill>
              )}
              <Button
                size="sm"
                variant="secondary"
                icon={<Save className="w-3.5 h-3.5" />}
                onClick={() => void saveConfig(syncCfg, true)}
              >
                {t("sync.saveConfigBtn")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                icon={<SearchCheck className="w-3.5 h-3.5" />}
                onClick={() => void handlePreview()}
              >
                {t("sync.previewBtn")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                icon={<Play className="w-3.5 h-3.5" />}
                onClick={() => void handleExecute()}
              >
                {t("sync.executeBtn")}
              </Button>
            </div>
          }
        />

        <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4 bg-vx-ground/90">
          <div className="rounded-[8px] border border-vx-line bg-vx-rail p-4 flex flex-col gap-3">
            <div>
              <h3 className="text-[13px] font-semibold text-vx-ink">{t("sync.pipelineHeading")}</h3>
              <p className="text-[11.5px] text-vx-ink-soft mt-0.5">{t("sync.pipelineDesc")}</p>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <Input
                value={syncCfg.targetRoot}
                onChange={(e) => setSyncCfg((c) => ({ ...c, targetRoot: e.target.value }))}
                placeholder={t("sync.targetRootPlaceholder")}
                className="flex-1 min-w-[260px] vx-mono"
              />
              <Button
                size="sm"
                variant="secondary"
                icon={<FolderOpen className="w-3.5 h-3.5" />}
                onClick={() => void pickTargetDir()}
              >
                {t("sync.pickFolderBtn")}
              </Button>
              <Select
                value={sourceScope}
                onChange={(e) => setSourceScope(e.target.value as SyncSourceScope)}
                wrapperClassName="shrink-0"
              >
                {hasReviewQuery && (
                  <>
                    <option value="approved">{t("sync.filterApproved")}</option>
                    <option value="pending">{t("sync.filterPending")}</option>
                    <option value="synced">{t("sync.filterSynced")}</option>
                  </>
                )}
                <option value="all">{t("sync.filterAll")}</option>
                {effectiveWorkspace.versionProvider && (
                  <option value="diff">{t("sync.filterDiff")}</option>
                )}
                {customPaths.length > 0 && (
                  <option value="custom">
                    {t("sync.filterCustom", { count: customPaths.length })}
                  </option>
                )}
              </Select>
            </div>

            {sourceScope === "custom" && customPaths.length > 0 && (
              <div className="rounded-[6px] border border-vx-studio/30 bg-vx-studio/10 px-3 py-2 flex items-center justify-between gap-2 text-[11.5px]">
                <span className="vx-mono text-vx-ink truncate">
                  {t("sync.customPathsBanner", {
                    count: customPaths.length,
                    sample: customPaths.slice(0, 3).join(", "),
                  })}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<X className="w-3 h-3" />}
                  onClick={() => {
                    setCustomPaths([]);
                    setSourceScope(hasReviewQuery ? "approved" : "all");
                  }}
                >
                  {t("sync.clearCustomBtn")}
                </Button>
              </div>
            )}

            <div className="flex flex-wrap gap-4">
              {(
                [
                  ["trimTransparent", t("sync.optTrimTransparent")],
                  ["alignMultipleOf4", t("sync.optAlign4")],
                  ["writeUnityMeta", t("sync.optWriteUnityMeta")],
                  ["backupBeforeOverwrite", t("sync.optBackup")],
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
              {hasReviewWrite && (
                <Checkbox
                  checked={syncCfg.autoMarkSynced}
                  onChange={(checked) => setSyncCfg((c) => ({ ...c, autoMarkSynced: checked }))}
                  label={t("sync.optAutoMarkSynced")}
                />
              )}
              {hasNotifier && (
                <div className="flex items-center gap-2">
                  <Checkbox
                    checked={syncCfg.notifyWebhook}
                    onChange={(checked) => setSyncCfg((c) => ({ ...c, notifyWebhook: checked }))}
                    label={t("sync.optNotifyWebhook")}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Settings className="w-3 h-3" />}
                    onClick={() => ctx.host.openSettings("general")}
                  >
                    {t("sync.openWebhookSettingsBtn")}
                  </Button>
                </div>
              )}
            </div>

            {!hasReviewQuery && (
              <div className="text-[11px] text-vx-ink-muted">{t("sync.standaloneHint")}</div>
            )}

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
                <div className="max-h-[220px] overflow-y-auto divide-y divide-vx-line">
                  {preview.items.map((it) => (
                    <div
                      key={it.relPath}
                      className="py-1 flex items-center justify-between gap-2 vx-mono text-[11px]"
                    >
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

          <div className="rounded-[8px] border border-vx-line bg-vx-rail p-4 flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[13px] font-semibold text-vx-ink">{t("sync.recentLogsHeading")}</h3>
              {!hasNotifier && (
                <span className="text-[11px] text-vx-ink-muted inline-flex items-center gap-1">
                  <Bell className="w-3 h-3" />
                  {t("sync.webhookInstallHint")}
                </span>
              )}
            </div>
            {logs.length === 0 ? (
              <div className="text-[11.5px] text-vx-ink-muted">{t("sync.noLogsYet")}</div>
            ) : (
              <div className="flex flex-col gap-1.5 max-h-[200px] overflow-y-auto">
                {logs.slice(0, 12).map((l) => (
                  <div
                    key={l.id}
                    className="flex items-center justify-between gap-3 text-[11px] vx-mono text-vx-ink-soft border-b border-vx-line/60 pb-1 last:border-b-0"
                  >
                    <span className="truncate max-w-[65%] text-vx-ink">{l.targetRoot}</span>
                    <span className="shrink-0">
                      +{l.exportedCount} ~{l.overwrittenCount} ={l.skippedIdenticalCount}
                      {l.unityMetaUpdatedCount > 0 ? ` · .meta:${l.unityMetaUpdatedCount}` : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };
}
