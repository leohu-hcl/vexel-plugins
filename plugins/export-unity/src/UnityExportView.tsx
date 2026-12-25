import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  Download,
  Eye,
  Filter,
  FolderOpen,
  GitCompareArrows,
  Grid3X3,
  Link2,
  PackageCheck,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  SearchCheck,
  Settings,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import {
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  Input,
  Select,
  StatusPill,
  Textarea,
  ViewHeader,
} from "@vexel/ui-kit";
import { pluginT, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import { MappingRulesTree } from "./MappingRulesTree";
import type {
  ExportSyncConfig,
  InstallUnityBridgeResult,
  PathMappingRule,
  PluginContext,
  RenameCandidate,
  RenameMetaResult,
  ReviewRecordLite,
  SyncExecutionResult,
  SyncHistoryEntry,
  SyncPreviewItem,
  SyncPreviewResult,
  SyncSourceScope,
  UnityBridgeStatus,
  UnityLocateResult,
  UnityRefreshResult,
  WorkspaceConfig,
} from "./types";

export const PENDING_ASSET_TOPIC = "export-unity:pending-assets";

export const DEFAULT_EXCLUDE_GLOBS: string[] = [
  "**/*效果图*",
  "**/*标注*",
  "**/*说明*",
  "**/*.psd",
  "**/*.psb",
  "**/Thumbs.db",
  "**/.DS_Store",
  "**/desktop.ini",
];

const DEFAULT_SYNC_CFG: ExportSyncConfig = {
  targetRoot: "",
  mappings: [],
  onlyMapped: true,
  skipNonAscii: true,
  excludeGlobs: DEFAULT_EXCLUDE_GLOBS,
  flat: false,
  trimTransparent: false,
  alignMultipleOf4: false,
  writeUnityMeta: true,
  backupBeforeOverwrite: true,
  autoMarkSynced: true,
  notifyWebhook: false,
};

function parseExcludeGlobs(raw: string): string[] {
  return raw
    .split(/[\r\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function normPath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^\/+/, "");
}

function extractFileName(relPath: string, withExt = false): string {
  const normalized = normPath(relPath);
  const slashIdx = normalized.lastIndexOf("/");
  const base = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
  if (withExt) return base;
  const dotIdx = base.lastIndexOf(".");
  return dotIdx > 0 ? base.slice(0, dotIdx) : base;
}

function formatBytes(b: number): string {
  if (!Number.isFinite(b) || b <= 0) return "0 B";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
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
    const [hasDiffStage, setHasDiffStage] = useState<boolean>(() =>
      Boolean(ctx.host.contributions?.hasRole?.("stage")),
    );

    const [syncCfg, setSyncCfg] = useState<ExportSyncConfig>(DEFAULT_SYNC_CFG);
    const [excludeGlobsText, setExcludeGlobsText] = useState<string>(
      DEFAULT_EXCLUDE_GLOBS.join("\n"),
    );
    const [sourceScope, setSourceScope] = useState<SyncSourceScope>(() =>
      ctx.host.intents.canHandle("review.queryRecords") ? "approved" : "all",
    );
    const [customPaths, setCustomPaths] = useState<string[]>([]);
    const [preview, setPreview] = useState<SyncPreviewResult | null>(null);
    const [showSuggestions, setShowSuggestions] = useState(false);
    const [previewFilter, setPreviewFilter] = useState<
      "changed" | "rename_unity" | "moved_target" | "overwrite" | "new" | "identical" | "all"
    >("changed");
    const [pendingRenameBatch, setPendingRenameBatch] = useState<SyncPreviewItem[] | null>(null);
    const [renamingBusy, setRenamingBusy] = useState(false);
    const [selectedPreviewPaths, setSelectedPreviewPaths] = useState<string[]>([]);
    const [syncingPaths, setSyncingPaths] = useState<string[]>([]);
    const [sessionSyncedCount, setSessionSyncedCount] = useState<number>(0);
    const lastPreparedPayloadRef = useRef<{
      workspaceId: string;
      items: any[];
      nineSliceMap?: Record<string, [number, number, number, number]>;
      humanNotesByPath?: Record<string, string>;
    } | null>(null);
    const [sourceAssetByPath, setSourceAssetByPath] = useState<Record<string, any>>({});
    const [comparingPath, setComparingPath] = useState<string | null>(null);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);
    const copyTimerRef = useRef<number | null>(null);
    const [bridgeStatus, setBridgeStatus] = useState<UnityBridgeStatus | null>(null);
    const [bridgeBusy, setBridgeBusy] = useState<boolean>(false);
    const [locatingKey, setLocatingKey] = useState<string | null>(null);
    const bridgePollTimersRef = useRef<number[]>([]);

    const clearBridgePollTimers = useCallback(() => {
      for (const tid of bridgePollTimersRef.current) {
        window.clearTimeout(tid);
      }
      bridgePollTimersRef.current = [];
    }, []);

    useEffect(() => {
      return () => {
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        clearBridgePollTimers();
      };
    }, [clearBridgePollTimers]);

    const probeBridgeStatus = useCallback(
      async (targetRootOverride?: string): Promise<UnityBridgeStatus | null> => {
        const root = (targetRootOverride ?? syncCfg.targetRoot).trim();
        if (!root) {
          setBridgeStatus(null);
          return null;
        }
        try {
          const st = (await ctx.host.call("rpc", "unitySync.unityBridgeStatus", {
            targetRoot: root,
          })) as UnityBridgeStatus;
          setBridgeStatus(st);
          return st;
        } catch {
          setBridgeStatus(null);
          return null;
        }
      },
      [ctx, syncCfg.targetRoot],
    );

    useEffect(() => {
      const root = syncCfg.targetRoot.trim();
      if (!root) {
        setBridgeStatus(null);
        return;
      }
      const tid = window.setTimeout(() => {
        void probeBridgeStatus(root);
      }, 250);
      return () => window.clearTimeout(tid);
    }, [syncCfg.targetRoot, probeBridgeStatus]);

    const handleInstallBridge = async () => {
      const root = syncCfg.targetRoot.trim();
      if (!root) return;
      setBridgeBusy(true);
      clearBridgePollTimers();
      try {
        const res = (await ctx.host.call("rpc", "unitySync.installUnityBridge", {
          targetRoot: root,
        })) as InstallUnityBridgeResult;
        setBridgeStatus(res.status);
        ctx.host.toast(
          "success",
          pluginT(
            ctx,
            res.status.bridgeAlive
              ? "sync.bridgeInstalledAliveToast"
              : res.refreshTriggered
                ? "sync.bridgeInstalledCompilingToast"
                : "sync.bridgeInstalledToast",
            { path: res.scriptPath },
            zhFallback,
          ),
        );
        if (res.status.unityOpen && !res.status.bridgeAlive) {
          for (const delay of [3000, 7000, 12000, 18000, 26000, 35000]) {
            const tid = window.setTimeout(() => {
              void probeBridgeStatus(root).then((latest) => {
                if (latest?.bridgeAlive) {
                  clearBridgePollTimers();
                }
              });
            }, delay);
            bridgePollTimersRef.current.push(tid);
          }
        }
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "sync.bridgeInstallFailedToast", { error: String(err) }, zhFallback),
        );
      } finally {
        setBridgeBusy(false);
      }
    };

    const handleRefreshUnity = async () => {
      const root = syncCfg.targetRoot.trim();
      if (!root) return;
      setBridgeBusy(true);
      try {
        const res = (await ctx.host.call("rpc", "unitySync.refreshUnity", {
          targetRoot: root,
          waitAck: true,
        })) as UnityRefreshResult;
        if (res.ok) {
          ctx.host.toast(
            "success",
            pluginT(ctx, "sync.bridgeRefreshDoneToast", undefined, zhFallback),
          );
          void probeBridgeStatus(root);
        } else {
          ctx.host.toast("error", res.message);
          void probeBridgeStatus(root);
        }
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "sync.bridgeRefreshFailedToast", { error: String(err) }, zhFallback),
        );
      } finally {
        setBridgeBusy(false);
      }
    };

    const handleLocateInUnity = async (targetAbsPath: string, key: string) => {
      const root = syncCfg.targetRoot.trim();
      if (!root || !targetAbsPath) return;
      if (bridgeStatus && !bridgeStatus.bridgeInstalled) {
        ctx.host.toast(
          "info",
          pluginT(ctx, "sync.bridgeNeedInstallToast", undefined, zhFallback),
        );
        return;
      }
      setLocatingKey(key);
      try {
        const res = (await ctx.host.call("rpc", "unitySync.locateInUnity", {
          targetRoot: root,
          targetAbsPath,
          focusWindow: true,
          refresh: false,
        })) as UnityLocateResult;
        if (res.ok) {
          ctx.host.toast(
            "success",
            pluginT(
              ctx,
              "sync.locateSuccessToast",
              { path: res.assetPath || extractFileName(targetAbsPath, true) },
              zhFallback,
            ),
          );
          setBridgeStatus((prev) =>
            prev ? { ...prev, bridgeAlive: true, unityOpen: true } : prev,
          );
        } else if (res.code === "bridge_not_installed") {
          ctx.host.toast(
            "info",
            pluginT(ctx, "sync.bridgeNeedInstallToast", undefined, zhFallback),
          );
          void probeBridgeStatus(root);
        } else {
          ctx.host.toast("error", res.message);
          void probeBridgeStatus(root);
        }
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "sync.locateFailedToast", { error: String(err) }, zhFallback),
        );
      } finally {
        setLocatingKey(null);
      }
    };

    const handleCopyFileName = useCallback(
      async (relPath: string, key: string, withExt = false) => {
        const text = extractFileName(relPath, withExt);
        if (!text) return;
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
          } else {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            document.execCommand("copy");
            document.body.removeChild(ta);
          }
          setCopiedKey(key);
          if (copyTimerRef.current !== null) {
            window.clearTimeout(copyTimerRef.current);
          }
          copyTimerRef.current = window.setTimeout(() => {
            setCopiedKey((prev) => (prev === key ? null : prev));
          }, 1600);
          ctx.host.toast(
            "success",
            pluginT(ctx, "sync.copiedFileNameToast", { name: text }, zhFallback),
          );
        } catch (err) {
          ctx.host.toast(
            "error",
            pluginT(ctx, "sync.copyFailedToast", { error: String(err) }, zhFallback),
          );
        }
      },
      [ctx],
    );

    const renderCopyNameBtn = (relPath: string, key: string) => {
      const stem = extractFileName(relPath, false);
      const full = extractFileName(relPath, true);
      const isCopied = copiedKey === key;
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void handleCopyFileName(relPath, key, e.shiftKey);
          }}
          title={t("sync.copyFileNameTitle", { name: stem, full })}
          aria-label={t("sync.copyFileNameTitle", { name: stem, full })}
          className={`inline-flex items-center justify-center w-5 h-5 rounded-[4px] shrink-0 transition-colors cursor-pointer ${
            isCopied
              ? "text-vx-ok bg-vx-ok/10"
              : "text-vx-ink-muted hover:text-vx-ink hover:bg-white/[0.08]"
          }`}
        >
          {isCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
        </button>
      );
    };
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
        setHasDiffStage(Boolean(ctx.host.contributions?.hasRole?.("stage")));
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
      setSelectedPreviewPaths([]);
      setSessionSyncedCount(0);
      lastPreparedPayloadRef.current = null;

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
          setExcludeGlobsText(
            (Array.isArray(loaded.excludeGlobs) ? loaded.excludeGlobs : DEFAULT_EXCLUDE_GLOBS).join(
              "\n",
            ),
          );
        } catch {
          if (!alive) return;
          setSyncCfg(DEFAULT_SYNC_CFG);
          setExcludeGlobsText(DEFAULT_EXCLUDE_GLOBS.join("\n"));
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

    const buildEffectiveConfig = useCallback(
      (cfg: ExportSyncConfig = syncCfg): ExportSyncConfig => ({
        ...cfg,
        excludeGlobs: parseExcludeGlobs(excludeGlobsText),
      }),
      [syncCfg, excludeGlobsText],
    );

    const saveConfig = useCallback(
      async (cfg: ExportSyncConfig, showToast = false) => {
        if (!effectiveWorkspace) return;
        const normalized = buildEffectiveConfig(cfg);
        const saved = (await ctx.host.call("rpc", "unitySync.setConfig", {
          workspaceId: effectiveWorkspace.id,
          config: normalized,
        })) as ExportSyncConfig;
        setSyncCfg(saved);
        setExcludeGlobsText(
          (Array.isArray(saved.excludeGlobs) ? saved.excludeGlobs : []).join("\n"),
        );
        if (showToast) {
          ctx.host.toast("success", pluginT(ctx, "sync.configSavedToast", undefined, zhFallback));
        }
      },
      [effectiveWorkspace?.id, buildEffectiveConfig],
    );

    const pickTargetDir = async () => {
      const dir = await ctx.host.pickFolder(
        pluginT(ctx, "sync.pickTargetDirTitle", undefined, zhFallback),
      );
      if (dir) {
        setSyncCfg((c) => ({ ...c, targetRoot: dir }));
      }
    };

    const prepareSyncPayload = useCallback(
      async (cfgOverride?: ExportSyncConfig, explicitRelPaths?: string[]) => {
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
        const assetMap: Record<string, any> = {};
        for (const it of rawItems) {
          const rel = normPath(it?.asset?.assetRef?.relPath ?? "");
          if (rel && it?.asset) {
            assetMap[rel] = it.asset;
          }
        }
        setSourceAssetByPath(assetMap);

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

        lastPreparedPayloadRef.current = {
          workspaceId: effectiveWorkspace.id,
          items: filteredItems,
          ...(nineSliceMap ? { nineSliceMap } : {}),
          ...(Object.keys(humanNotesByPath).length > 0 ? { humanNotesByPath } : {}),
        };

        const effectiveRelPaths =
          explicitRelPaths && explicitRelPaths.length > 0
            ? explicitRelPaths
            : sourceScope === "custom" && customPaths.length > 0
              ? customPaths
              : undefined;

        return {
          workspaceId: effectiveWorkspace.id,
          items: filteredItems,
          ...(effectiveRelPaths ? { relPaths: effectiveRelPaths } : {}),
          configOverride: cfgOverride ?? buildEffectiveConfig(syncCfg),
          ...(nineSliceMap ? { nineSliceMap } : {}),
          ...(Object.keys(humanNotesByPath).length > 0 ? { humanNotesByPath } : {}),
        };
      },
      [effectiveWorkspace, sourceScope, customPaths, syncCfg, buildEffectiveConfig],
    );

    const runPreviewWithConfig = async (cfgToUse: ExportSyncConfig, silentToast = false) => {
      if (!effectiveWorkspace) return;
      setBusy(true);
      try {
        await saveConfig(cfgToUse, false);
        const eff = buildEffectiveConfig(cfgToUse);
        const payload = await prepareSyncPayload(eff);
        if (!payload) return;
        const res = (await ctx.host.call(
          "rpc",
          "unitySync.preview",
          payload,
        )) as SyncPreviewResult;
        setPreview(res);
        setSelectedPreviewPaths([]);
        setSessionSyncedCount(0);
        setShowSuggestions(false);
        const renameCount = res.renameCount ?? 0;
        const movedCount = res.movedCount ?? 0;
        setPreviewFilter(
          renameCount > 0
            ? "rename_unity"
            : movedCount > 0
              ? "moved_target"
              : res.overwriteCount > 0 || res.newCount > 0
                ? "changed"
                : "all",
        );
        setExecResult(null);
        if (!silentToast) {
          ctx.host.toast(
            "info",
            pluginT(
              ctx,
              "sync.previewDoneToast",
              {
                count: res.totalItems,
                changed: res.newCount + res.overwriteCount + renameCount + movedCount,
              },
              zhFallback,
            ),
          );
        }
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "sync.previewFailedToast", { error: String(err) }, zhFallback),
        );
      } finally {
        setBusy(false);
      }
    };

    const handlePreview = async () => {
      await runPreviewWithConfig(syncCfg, false);
    };

    const handleAdoptMappings = async (rulesToAdd: PathMappingRule[]) => {
      if (!effectiveWorkspace || rulesToAdd.length === 0) return;
      const existingKeys = new Set(
        syncCfg.mappings.map(
          (m) => `${normPath(m.sourcePrefix).toLowerCase()}=>${normPath(m.targetPrefix).toLowerCase()}`,
        ),
      );
      const merged = [...syncCfg.mappings];
      let added = 0;
      for (const r of rulesToAdd) {
        const key = `${normPath(r.sourcePrefix).toLowerCase()}=>${normPath(r.targetPrefix).toLowerCase()}`;
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          merged.push({ sourcePrefix: r.sourcePrefix, targetPrefix: r.targetPrefix });
          added++;
        }
      }
      if (added === 0) {
        ctx.host.toast("info", pluginT(ctx, "sync.mappingAlreadyExistsToast", undefined, zhFallback));
        return;
      }
      const nextCfg: ExportSyncConfig = { ...syncCfg, mappings: merged };
      setSyncCfg(nextCfg);
      ctx.host.toast(
        "success",
        pluginT(ctx, "sync.adoptedMappingsToast", { count: added }, zhFallback),
      );
      await runPreviewWithConfig(nextCfg, true);
    };

    const handleConfirmRenameWithMeta = async () => {
      if (!effectiveWorkspace || !pendingRenameBatch || pendingRenameBatch.length === 0) return;
      const batch = pendingRenameBatch;
      setRenamingBusy(true);
      try {
        const effCfg = buildEffectiveConfig(syncCfg);
        const payloadItems = batch
          .filter((it) => it.renameCandidates?.[0])
          .map((it) => {
            const top = it.renameCandidates![0];
            const srcAsset = sourceAssetByPath[normPath(it.relPath)];
            return {
              relPath: it.relPath,
              sourcePath: it.sourcePath,
              oldTargetAbsPath: top.targetAbsPath,
              newTargetAbsPath: it.targetAbsPath,
              contentHash: srcAsset?.assetRef?.contentHash ?? "",
              ...(it.nineSlice ? { nineSliceOverride: it.nineSlice } : {}),
            };
          });

        const res = (await ctx.host.call("rpc", "unitySync.renameWithMeta", {
          workspaceId: effectiveWorkspace.id,
          items: payloadItems,
          configOverride: effCfg,
        })) as RenameMetaResult;

        if (
          effCfg.autoMarkSynced &&
          res.markedSyncedPaths.length > 0 &&
          ctx.host.intents.canHandle("review.batchApplyVerdict")
        ) {
          const syncedSet = new Set(res.markedSyncedPaths);
          const reviewItems = res.items
            .filter((it) => syncedSet.has(it.relPath))
            .map((it) => ({
              relPath: it.relPath,
              contentHash: it.contentHash,
              status: "synced",
              consumerNote: `Renamed + Synced -> ${res.targetRoot}`,
            }));
          if (reviewItems.length > 0) {
            try {
              await ctx.host.intents.invoke("review.batchApplyVerdict", {
                workspaceId: effectiveWorkspace.id,
                items: reviewItems,
                actor: "unity-sync",
              });
            } catch {
              // non-fatal
            }
          }
        }

        setPendingRenameBatch(null);
        if (res.failedCount > 0) {
          const firstErr = res.items.find((i) => i.error)?.error ?? "";
          ctx.host.toast(
            "error",
            pluginT(
              ctx,
              "sync.renameDoneWithErrorsToast",
              {
                renamed: res.renamedCount,
                meta: res.metaRenamedCount,
                failed: res.failedCount,
                error: firstErr,
              },
              zhFallback,
            ),
          );
        } else {
          ctx.host.toast(
            "success",
            pluginT(
              ctx,
              "sync.renameDoneToast",
              {
                renamed: res.renamedCount,
                meta: res.metaRenamedCount,
              },
              zhFallback,
            ),
          );
        }
        if (res.renamedCount > 0 && bridgeStatus?.bridgeAlive) {
          void ctx.host
            .call("rpc", "unitySync.refreshUnity", {
              targetRoot: syncCfg.targetRoot,
              waitAck: false,
            })
            .catch(() => {});
        }
        await runPreviewWithConfig(syncCfg, true);
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "sync.renameFailedToast", { error: String(err) }, zhFallback),
        );
      } finally {
        setRenamingBusy(false);
      }
    };

    const exactRenameItems = useMemo(() => {
      if (!preview) return [];
      return preview.items.filter(
        (it) =>
          it.changeKind === "rename_unity" &&
          (it.renameCandidates?.[0]?.confidence ?? 0) >= 100,
      );
    }, [preview]);

    const uniqueExactRenameTargetCount = useMemo(() => {
      const seen = new Set<string>();
      for (const it of exactRenameItems) {
        const oldP = it.renameCandidates?.[0]?.targetRelPath?.toLowerCase() ?? "";
        const newP = it.targetRelPath.toLowerCase();
        seen.add(`${oldP}=>${newP}`);
      }
      return seen.size;
    }, [exactRenameItems]);

    const applySyncResultToPreview = useCallback((res: SyncExecutionResult) => {
      const succeededSet = new Set<string>();
      let newlyWritten = 0;
      for (const item of res.items ?? []) {
        if (
          item.status === "exported" ||
          item.status === "overwritten" ||
          item.status === "skipped_identical"
        ) {
          succeededSet.add(normPath(item.relPath));
          if (
            item.status === "exported" ||
            item.status === "overwritten" ||
            item.unityMetaUpdated
          ) {
            newlyWritten += 1;
          }
        }
      }
      if (succeededSet.size === 0) return;

      setSelectedPreviewPaths((prev) => prev.filter((p) => !succeededSet.has(normPath(p))));
      if (newlyWritten > 0) {
        setSessionSyncedCount((c) => c + newlyWritten);
      }

      setPreview((prev) => {
        if (!prev) return prev;
        let changedAny = false;
        const nextItems = prev.items.map((it) => {
          if (!succeededSet.has(normPath(it.relPath))) return it;
          if (it.changeKind === "identical" && it.targetExists) return it;
          changedAny = true;
          return {
            ...it,
            targetExists: true,
            changeKind: "identical" as const,
            targetSizeBytes: it.sourceSizeBytes,
            renameCandidates: [],
          };
        });
        if (!changedAny) return prev;
        let newCount = 0;
        let overwriteCount = 0;
        let identicalCount = 0;
        let renameCount = 0;
        let movedCount = 0;
        for (const it of nextItems) {
          if (it.changeKind === "new") newCount += 1;
          else if (it.changeKind === "overwrite") overwriteCount += 1;
          else if (it.changeKind === "rename_unity") renameCount += 1;
          else if (it.changeKind === "moved_target") movedCount += 1;
          else identicalCount += 1;
        }
        return {
          ...prev,
          items: nextItems,
          newCount,
          overwriteCount,
          identicalCount,
          renameCount,
          movedCount,
        };
      });
    }, []);

    const runSyncExecution = async (opts: {
      explicitRelPaths?: string[];
      triggerWebhook: boolean;
      singleItemLabel?: string;
    }) => {
      if (!effectiveWorkspace) return;
      const isManualSubset = Boolean(opts.explicitRelPaths && opts.explicitRelPaths.length > 0);
      const uniquePaths = isManualSubset
        ? Array.from(new Set((opts.explicitRelPaths ?? []).map(normPath).filter(Boolean)))
        : [];
      if (isManualSubset && uniquePaths.length === 0) return;

      if (isManualSubset) {
        setSyncingPaths(uniquePaths);
      } else {
        setBusy(true);
      }

      try {
        const effCfg = buildEffectiveConfig(syncCfg);
        await saveConfig(syncCfg, false);

        let payload: any = null;
        if (isManualSubset) {
          const cached = lastPreparedPayloadRef.current;
          if (cached && cached.workspaceId === effectiveWorkspace.id) {
            const wanted = new Set(uniquePaths);
            const subsetItems = cached.items.filter((it) =>
              wanted.has(normPath(it?.asset?.assetRef?.relPath ?? "")),
            );
            if (subsetItems.length > 0) {
              payload = {
                workspaceId: effectiveWorkspace.id,
                items: subsetItems,
                relPaths: uniquePaths,
                configOverride: effCfg,
                ...(cached.nineSliceMap ? { nineSliceMap: cached.nineSliceMap } : {}),
                ...(cached.humanNotesByPath && Object.keys(cached.humanNotesByPath).length > 0
                  ? { humanNotesByPath: cached.humanNotesByPath }
                  : {}),
              };
            }
          }
          if (!payload) {
            payload = await prepareSyncPayload(effCfg, uniquePaths);
          }
        } else {
          payload = await prepareSyncPayload(effCfg);
        }
        if (!payload) return;

        const res = (await ctx.host.call(
          "rpc",
          "unitySync.execute",
          payload,
        )) as SyncExecutionResult;
        setExecResult(res);
        applySyncResultToPreview(res);

        // Optional write-back to `vexel.workflow.review` via decoupled Intent
        if (
          effCfg.autoMarkSynced &&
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

        // Optional team webhook notification via `vexel.tools.webhook` (only on full sync to avoid chat spam)
        if (opts.triggerWebhook && effCfg.notifyWebhook && ctx.host.intents.canHandle("notify.send")) {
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

        if (res.failedCount > 0) {
          const firstErr = res.items.find((i) => i.error)?.error ?? "";
          ctx.host.toast(
            "error",
            pluginT(
              ctx,
              "sync.execDoneWithErrorsToast",
              {
                exported: res.exportedCount,
                overwritten: res.overwrittenCount,
                failed: res.failedCount,
                error: firstErr,
              },
              zhFallback,
            ),
          );
        } else if (opts.singleItemLabel) {
          if (res.exportedCount + res.overwrittenCount > 0) {
            ctx.host.toast(
              "success",
              pluginT(
                ctx,
                "sync.singleSyncDoneToast",
                { name: opts.singleItemLabel },
                zhFallback,
              ),
            );
          } else if (res.unityMetaUpdatedCount > 0) {
            ctx.host.toast(
              "success",
              pluginT(
                ctx,
                "sync.singleMetaPatchedToast",
                { name: opts.singleItemLabel },
                zhFallback,
              ),
            );
          } else {
            ctx.host.toast(
              "info",
              pluginT(
                ctx,
                "sync.singleSyncIdenticalToast",
                { name: opts.singleItemLabel },
                zhFallback,
              ),
            );
          }
        } else {
          ctx.host.toast(
            "success",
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
        }

        if (
          res.exportedCount + res.overwrittenCount + res.unityMetaUpdatedCount > 0 &&
          bridgeStatus?.bridgeAlive
        ) {
          void ctx.host
            .call("rpc", "unitySync.refreshUnity", {
              targetRoot: effCfg.targetRoot,
              waitAck: false,
            })
            .catch(() => {});
        }
        await loadLogs();
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "sync.execFailedToast", { error: String(err) }, zhFallback),
        );
      } finally {
        if (isManualSubset) {
          setSyncingPaths([]);
        } else {
          setBusy(false);
        }
      }
    };

    const handleExecute = async () => {
      await runSyncExecution({ triggerWebhook: true });
    };

    const handleManualSyncSingle = async (item: SyncPreviewItem) => {
      await runSyncExecution({
        explicitRelPaths: [item.relPath],
        triggerWebhook: false,
        singleItemLabel: extractFileName(item.targetRelPath || item.relPath, true),
      });
    };

    const handleManualSyncBatch = async (relPaths: string[]) => {
      await runSyncExecution({
        explicitRelPaths: relPaths,
        triggerWebhook: false,
      });
    };

    const handleReloadConfig = async () => {
      if (!effectiveWorkspace) return;
      try {
        const res = await ctx.host.call("rpc", "unitySync.getConfig", {
          workspaceId: effectiveWorkspace.id,
        });
        const loaded: ExportSyncConfig = { ...DEFAULT_SYNC_CFG, ...(res?.config ?? {}) };
        setSyncCfg(loaded);
        setExcludeGlobsText(
          (Array.isArray(loaded.excludeGlobs) ? loaded.excludeGlobs : DEFAULT_EXCLUDE_GLOBS).join(
            "\n",
          ),
        );
        ctx.host.toast("info", pluginT(ctx, "sync.configReloadedToast", undefined, zhFallback));
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "sync.previewFailedToast", { error: String(err) }, zhFallback),
        );
      }
    };

    const handleOpenCompare = async (
      item: SyncPreviewItem,
      candidate?: RenameCandidate,
    ) => {
      if (!effectiveWorkspace) return;
      setComparingPath(item.relPath);
      try {
        const effCfg = buildEffectiveConfig(syncCfg);
        const targetAbsPath = candidate ? candidate.targetAbsPath : item.targetAbsPath;
        const targetRelLabel = candidate ? candidate.targetRelPath : item.targetRelPath;
        const res = await ctx.host.call("rpc", "unitySync.prepareCompare", {
          workspaceId: effectiveWorkspace.id,
          relPath: item.relPath,
          sourcePath: item.sourcePath,
          targetAbsPath,
          trimTransparent: effCfg.trimTransparent,
          alignMultipleOf4: effCfg.alignMultipleOf4,
        });
        if (!res?.visualSupported || !res.left) {
          ctx.host.toast(
            "info",
            res?.message || pluginT(ctx, "sync.compareUnsupportedToast", undefined, zhFallback),
          );
          return;
        }
        const sourceAsset = sourceAssetByPath[normPath(item.relPath)] ?? null;
        const rightEntry =
          res.right ??
          sourceAsset ?? {
            assetRef: {
              workspaceId: effectiveWorkspace.id,
              relPath: item.relPath,
              locator: { kind: "disk", absPath: item.sourcePath },
            },
            kind: res.left.kind || "image",
            mimeType: res.left.mimeType || "image/png",
            sizeBytes: item.sourceSizeBytes,
            modifiedMs: Date.now(),
            metadataOnly: false,
          };
        ctx.host.selection.openCompare({
          left: res.left,
          right: rightEntry,
          leftLabel: candidate
            ? pluginT(ctx, "sync.compareCandidateLeftLabel", undefined, zhFallback)
            : pluginT(ctx, "sync.compareLeftLabel", undefined, zhFallback),
          rightLabel: res.processedRight
            ? pluginT(ctx, "sync.compareRightProcessedLabel", undefined, zhFallback)
            : pluginT(ctx, "sync.compareRightLabel", undefined, zhFallback),
          title: `${item.relPath} ⇄ ${targetRelLabel}`,
        });
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "sync.compareFailedToast", { error: String(err) }, zhFallback),
        );
      } finally {
        setComparingPath(null);
      }
    };

    const handleInspectNew = (item: SyncPreviewItem) => {
      const entry = sourceAssetByPath[normPath(item.relPath)];
      if (entry) {
        ctx.host.selection.openInspect(entry);
      }
    };

    const filteredPreviewItems = useMemo(() => {
      if (!preview) return [];
      return preview.items.filter((it) => {
        if (previewFilter === "all") return true;
        if (previewFilter === "changed") return it.changeKind !== "identical";
        return it.changeKind === previewFilter;
      });
    }, [preview, previewFilter]);

    const anyBusy = busy || renamingBusy || syncingPaths.length > 0;

    const selectedPreviewSet = useMemo(
      () => new Set(selectedPreviewPaths),
      [selectedPreviewPaths],
    );

    const allSyncableItems = useMemo(
      () =>
        (preview?.items ?? []).filter(
          (it) => it.changeKind === "new" || it.changeKind === "overwrite",
        ),
      [preview],
    );

    const visibleSyncableItems = useMemo(
      () =>
        filteredPreviewItems.filter(
          (it) => it.changeKind === "new" || it.changeKind === "overwrite",
        ),
      [filteredPreviewItems],
    );

    const allVisibleSyncableSelected =
      visibleSyncableItems.length > 0 &&
      visibleSyncableItems.every((it) => selectedPreviewSet.has(it.relPath));

    const togglePreviewSelect = (relPath: string, checked: boolean) => {
      setSelectedPreviewPaths((prev) => {
        if (checked) {
          return prev.includes(relPath) ? prev : [...prev, relPath];
        }
        return prev.filter((p) => p !== relPath);
      });
    };

    const toggleSelectAllVisibleSyncable = () => {
      const visibleSet = new Set(visibleSyncableItems.map((it) => it.relPath));
      if (allVisibleSyncableSelected) {
        setSelectedPreviewPaths((prev) => prev.filter((p) => !visibleSet.has(p)));
      } else {
        setSelectedPreviewPaths((prev) => {
          const next = new Set(prev);
          for (const p of visibleSet) next.add(p);
          return Array.from(next);
        });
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
                variant="ghost"
                disabled={anyBusy}
                icon={<RefreshCw className="w-3.5 h-3.5" />}
                onClick={() => void handleReloadConfig()}
              >
                {t("sync.reloadConfigBtn")}
              </Button>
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
                disabled={anyBusy}
                icon={<SearchCheck className="w-3.5 h-3.5" />}
                onClick={() => void handlePreview()}
              >
                {t("sync.previewBtn")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={anyBusy}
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

            {bridgeStatus?.isUnityProject && (
              <div className="rounded-[6px] border border-vx-line bg-vx-ground/60 px-2.5 py-1.5 flex items-center justify-between gap-2 flex-wrap text-[11px]">
                <div className="min-w-0 flex items-center gap-2 flex-wrap">
                  <Link2 className="w-3.5 h-3.5 text-vx-studio shrink-0" />
                  {!bridgeStatus.bridgeInstalled ? (
                    <span className="text-vx-ink-soft">
                      {t("sync.bridgeNotInstalledHint")}
                    </span>
                  ) : bridgeStatus.bridgeAlive ? (
                    <>
                      <StatusPill tone="approved">
                        {t("sync.bridgeConnectedPill")}
                      </StatusPill>
                      {bridgeStatus.unityVersion && (
                        <span className="vx-mono text-[10.5px] text-vx-ink-muted">
                          Unity {bridgeStatus.unityVersion}
                        </span>
                      )}
                      <span className="text-vx-ink-muted text-[10.5px]">
                        {t("sync.bridgeConnectedHint")}
                      </span>
                    </>
                  ) : bridgeStatus.unityOpen ? (
                    <>
                      <StatusPill tone="pending">
                        {t("sync.bridgePendingCompilePill")}
                      </StatusPill>
                      <span className="text-vx-ink-muted text-[10.5px]">
                        {t("sync.bridgePendingCompileHint")}
                      </span>
                    </>
                  ) : (
                    <>
                      <StatusPill tone="neutral">
                        {t("sync.bridgeUnityClosedPill")}
                      </StatusPill>
                      <span className="text-vx-ink-muted text-[10.5px]">
                        {t("sync.bridgeUnityClosedHint")}
                      </span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {(!bridgeStatus.bridgeInstalled || bridgeStatus.needsUpdate) && (
                    <Button
                      size="sm"
                      variant={bridgeStatus.bridgeInstalled ? "secondary" : "primary"}
                      disabled={bridgeBusy}
                      icon={<Download className="w-3 h-3" />}
                      onClick={() => void handleInstallBridge()}
                    >
                      {bridgeStatus.needsUpdate
                        ? t("sync.bridgeUpdateBtn")
                        : t("sync.bridgeInstallBtn")}
                    </Button>
                  )}
                  {bridgeStatus.bridgeInstalled && bridgeStatus.unityOpen && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={bridgeBusy}
                      icon={<RefreshCw className="w-3 h-3" />}
                      onClick={() => void handleRefreshUnity()}
                    >
                      {t("sync.bridgeRefreshUnityBtn")}
                    </Button>
                  )}
                  {bridgeStatus.bridgeInstalled && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={bridgeBusy}
                      icon={<RefreshCw className="w-3 h-3" />}
                      onClick={() => void probeBridgeStatus()}
                    >
                      {t("sync.bridgeProbeBtn")}
                    </Button>
                  )}
                </div>
              </div>
            )}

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
                  ["onlyMapped", t("sync.optOnlyMapped")],
                  ["skipNonAscii", t("sync.optSkipNonAscii")],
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

            <MappingRulesTree
              mappings={syncCfg.mappings}
              onChange={(nextMappings) =>
                setSyncCfg((c) => ({ ...c, mappings: nextMappings }))
              }
              t={t}
            />

            <div className="border-t border-vx-line pt-2.5 flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-vx-ink-muted inline-flex items-center gap-1.5">
                  <Filter className="w-3 h-3 text-vx-studio" />
                  {t("sync.excludeGlobsHeading")}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RotateCcw className="w-3 h-3" />}
                  onClick={() => setExcludeGlobsText(DEFAULT_EXCLUDE_GLOBS.join("\n"))}
                >
                  {t("sync.resetExcludeGlobsBtn")}
                </Button>
              </div>
              <Textarea
                value={excludeGlobsText}
                onChange={(e) => setExcludeGlobsText(e.target.value)}
                rows={3}
                placeholder={t("sync.excludeGlobsPlaceholder")}
                className="vx-mono text-[11px]"
              />
            </div>

            {preview && (
              <div className="rounded-[6px] border border-vx-line bg-vx-surface p-3 text-[11.5px] flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 flex-wrap vx-mono">
                  <span className="text-vx-ink font-medium">
                    {t("sync.previewSummary", {
                      total: preview.totalItems,
                      added: preview.newCount,
                      overwritten: preview.overwriteCount,
                      renamed: preview.renameCount ?? 0,
                      moved: preview.movedCount ?? 0,
                      identical: preview.identicalCount ?? 0,
                      meta: preview.metaPatchCount,
                    })}
                  </span>
                  <div className="flex items-center gap-2">
                    {((preview.skippedUnmappedCount ?? 0) > 0 ||
                      (preview.skippedIgnoredCount ?? 0) > 0) && (
                      <span className="text-[10.5px] text-vx-ink-muted">
                        {t("sync.skippedFilterSummary", {
                          unmapped: preview.skippedUnmappedCount ?? 0,
                          ignored: preview.skippedIgnoredCount ?? 0,
                        })}
                      </span>
                    )}
                    {sessionSyncedCount > 0 &&
                    preview.newCount +
                      preview.overwriteCount +
                      (preview.renameCount ?? 0) +
                      (preview.movedCount ?? 0) ===
                      0 ? (
                      <StatusPill tone="approved">{t("sync.allSyncedPill")}</StatusPill>
                    ) : (
                      <>
                        {sessionSyncedCount > 0 && (
                          <StatusPill tone="approved">
                            {t("sync.partialSyncedPill", { count: sessionSyncedCount })}
                          </StatusPill>
                        )}
                        <StatusPill tone="pending">{t("sync.notWrittenPill")}</StatusPill>
                      </>
                    )}
                  </div>
                </div>
                {preview.totalItems === 0 && syncCfg.onlyMapped && syncCfg.mappings.length === 0 && (
                  <div className="text-[11px] text-vx-warn">{t("sync.noMappingsHint")}</div>
                )}

                {/* Banner 1: Filename mismatches -> Rename Unity file + .meta to match art source */}
                {(preview.renameCount ?? 0) > 0 && (
                  <div className="rounded-[6px] border border-vx-warn/40 bg-vx-warn/[0.08] px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[11.5px] font-medium text-vx-warn inline-flex items-center gap-1.5">
                      <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" />
                      {t("sync.renameUnityBanner", {
                        count: preview.renameCount ?? 0,
                      })}
                    </span>
                    {exactRenameItems.length > 0 && (
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={anyBusy}
                        icon={<ArrowRightLeft className="w-3 h-3" />}
                        onClick={() => setPendingRenameBatch(exactRenameItems)}
                      >
                        {t("sync.renameAllExactBtn", { count: uniqueExactRenameTargetCount })}
                      </Button>
                    )}
                  </div>
                )}

                {/* Banner 2: Same filename in another Unity folder -> Adopt directory mapping */}
                {(preview.movedCount ?? 0) > 0 && (
                  <div className="rounded-[6px] border border-vx-line-strong bg-vx-rail/70 px-3 py-2 flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[11.5px] font-medium text-vx-ink inline-flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-vx-studio shrink-0" />
                        {t("sync.movedBannerCompact", {
                          count: preview.movedCount ?? 0,
                          rules: preview.suggestedMappings?.length ?? 0,
                        })}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {(preview.suggestedMappings?.length ?? 0) > 0 && (
                          <>
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={
                                showSuggestions ? (
                                  <ChevronDown className="w-3 h-3" />
                                ) : (
                                  <ChevronRight className="w-3 h-3" />
                                )
                              }
                              onClick={() => setShowSuggestions((v) => !v)}
                            >
                              {showSuggestions
                                ? t("sync.hideSuggestionsBtn")
                                : t("sync.showSuggestionsBtn", {
                                    count: preview.suggestedMappings?.length ?? 0,
                                  })}
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={anyBusy}
                              icon={<Sparkles className="w-3 h-3 text-vx-studio" />}
                              onClick={() =>
                                void handleAdoptMappings(
                                  (preview.suggestedMappings ?? []).map((r) => ({
                                    sourcePrefix: r.sourcePrefix,
                                    targetPrefix: r.targetPrefix,
                                  })),
                                )
                              }
                            >
                              {t("sync.adoptAllSuggestionsBtn", {
                                count: preview.suggestedMappings?.length ?? 0,
                              })}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                    {showSuggestions && (preview.suggestedMappings?.length ?? 0) > 0 && (
                      <div className="flex flex-col gap-1 max-h-[180px] overflow-y-auto border-t border-vx-line pt-1.5">
                        <p className="text-[10.5px] text-vx-ink-muted mb-0.5">
                          {t("sync.movedBannerDesc")}
                        </p>
                        {(preview.suggestedMappings ?? []).map((s) => (
                          <div
                            key={`${s.sourcePrefix}=>${s.targetPrefix}`}
                            className="flex items-center justify-between gap-2 text-[10.5px] vx-mono"
                          >
                            <div className="min-w-0 flex items-center gap-1.5">
                              <StatusPill tone="neutral" className="shrink-0">
                                {s.ruleKind === "wildcard_move"
                                  ? t("sync.ruleWildcardMove", { count: s.matchCount })
                                  : t("sync.ruleExactFile")}
                              </StatusPill>
                              <span
                                className="text-vx-ink truncate"
                                title={`${s.sourcePrefix} → ${s.targetPrefix}`}
                              >
                                {s.sourcePrefix} → {s.targetPrefix}
                              </span>
                            </div>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={anyBusy}
                              icon={<Check className="w-3 h-3 text-vx-ok" />}
                              onClick={() =>
                                void handleAdoptMappings([
                                  {
                                    sourcePrefix: s.sourcePrefix,
                                    targetPrefix: s.targetPrefix,
                                  },
                                ])
                              }
                            >
                              {t("sync.adoptOneBtn")}
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {preview.items.length > 0 && (
                  <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
                    <div className="flex items-center gap-1 flex-wrap">
                      {(
                        [
                          [
                            "changed",
                            t("sync.previewFilterChanged", {
                              count:
                                preview.newCount +
                                preview.overwriteCount +
                                (preview.renameCount ?? 0) +
                                (preview.movedCount ?? 0),
                            }),
                          ],
                          ...((preview.renameCount ?? 0) > 0
                            ? ([
                                [
                                  "rename_unity",
                                  t("sync.previewFilterRenameUnity", {
                                    count: preview.renameCount ?? 0,
                                  }),
                                ],
                              ] as const)
                            : ([] as const)),
                          ...((preview.movedCount ?? 0) > 0
                            ? ([
                                [
                                  "moved_target",
                                  t("sync.previewFilterMoved", {
                                    count: preview.movedCount ?? 0,
                                  }),
                                ],
                              ] as const)
                            : ([] as const)),
                          [
                            "overwrite",
                            t("sync.previewFilterOverwrite", { count: preview.overwriteCount }),
                          ],
                          ["new", t("sync.previewFilterNew", { count: preview.newCount })],
                          [
                            "identical",
                            t("sync.previewFilterIdentical", {
                              count: preview.identicalCount ?? 0,
                            }),
                          ],
                          ["all", t("sync.previewFilterAll", { count: preview.totalItems })],
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setPreviewFilter(key)}
                          className={`h-6 px-2 rounded-[5px] text-[10.5px] vx-mono cursor-pointer transition-colors ${
                            previewFilter === key
                              ? key === "rename_unity"
                                ? "bg-vx-warn/20 text-vx-warn border border-vx-warn/45"
                                : "bg-vx-studio/20 text-vx-ink border border-vx-studio/45"
                              : "text-vx-ink-soft hover:bg-white/[0.05] border border-transparent"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {allSyncableItems.length > 0 && (
                      <div className="flex items-center gap-1.5 flex-wrap ml-auto">
                        {visibleSyncableItems.length > 0 && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={anyBusy}
                            onClick={toggleSelectAllVisibleSyncable}
                          >
                            {allVisibleSyncableSelected
                              ? t("sync.deselectVisibleBtn")
                              : t("sync.selectVisibleBtn", {
                                  count: visibleSyncableItems.length,
                                })}
                          </Button>
                        )}
                        {selectedPreviewPaths.length > 0 ? (
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={anyBusy}
                            icon={<Upload className="w-3 h-3" />}
                            onClick={() => void handleManualSyncBatch(selectedPreviewPaths)}
                          >
                            {t("sync.syncSelectedBtn", { count: selectedPreviewPaths.length })}
                          </Button>
                        ) : (
                          <>
                            {(previewFilter === "overwrite" || previewFilter === "new") &&
                              visibleSyncableItems.length > 0 &&
                              visibleSyncableItems.length < allSyncableItems.length && (
                                <Button
                                  size="sm"
                                  variant="primary"
                                  disabled={anyBusy}
                                  icon={<Upload className="w-3 h-3" />}
                                  onClick={() =>
                                    void handleManualSyncBatch(
                                      visibleSyncableItems.map((it) => it.relPath),
                                    )
                                  }
                                >
                                  {t("sync.syncFilteredBtn", {
                                    count: visibleSyncableItems.length,
                                  })}
                                </Button>
                              )}
                            <Button
                              size="sm"
                              variant={
                                (previewFilter === "overwrite" || previewFilter === "new") &&
                                visibleSyncableItems.length > 0 &&
                                visibleSyncableItems.length < allSyncableItems.length
                                  ? "secondary"
                                  : "primary"
                              }
                              disabled={anyBusy}
                              icon={<Upload className="w-3 h-3" />}
                              title={t("sync.syncPendingTitle")}
                              onClick={() =>
                                void handleManualSyncBatch(
                                  allSyncableItems.map((it) => it.relPath),
                                )
                              }
                            >
                              {t("sync.syncPendingBtn", { count: allSyncableItems.length })}
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <div className="max-h-[360px] overflow-y-auto divide-y divide-vx-line">
                  {filteredPreviewItems.length === 0 ? (
                    <div className="py-4 text-center text-[11.5px] text-vx-ink-muted">
                      {preview.newCount +
                        preview.overwriteCount +
                        (preview.renameCount ?? 0) +
                        (preview.movedCount ?? 0) ===
                        0 && preview.totalItems > 0
                        ? t("sync.allIdenticalHint")
                        : t("sync.noPreviewMatchHint")}
                    </div>
                  ) : (
                    filteredPreviewItems.map((it) => {
                      const topCandidate = it.renameCandidates?.[0];
                      const isRenameUnity = it.changeKind === "rename_unity" && Boolean(topCandidate);
                      const isMovedTarget = it.changeKind === "moved_target" && Boolean(topCandidate);
                      const isSyncableRow =
                        it.changeKind === "new" || it.changeKind === "overwrite";
                      const canPatchMetaOnly =
                        it.changeKind === "identical" &&
                        it.hasUnityMeta &&
                        Boolean(it.nineSlice) &&
                        syncCfg.writeUnityMeta;
                      const isRowSyncing = syncingPaths.includes(it.relPath);
                      const isRowSelected = selectedPreviewSet.has(it.relPath);
                      const unityExistingAbsPath =
                        topCandidate?.targetAbsPath ?? (it.targetExists ? it.targetAbsPath : null);
                      const canLocateUnity =
                        Boolean(bridgeStatus?.isUnityProject) && Boolean(unityExistingAbsPath);
                      const isLocating = locatingKey === it.relPath;
                      const canDiff =
                        (it.targetExists || Boolean(topCandidate)) && it.isVisual && hasDiffStage;
                      const canInspect =
                        !it.targetExists &&
                        !topCandidate &&
                        it.isVisual &&
                        Boolean(sourceAssetByPath[normPath(it.relPath)]);
                      const isComparing = comparingPath === it.relPath;
                      const pillTone = isRenameUnity
                        ? "pending"
                        : isMovedTarget
                          ? "neutral"
                          : it.changeKind === "overwrite"
                            ? "pending"
                            : it.changeKind === "new"
                              ? "approved"
                              : "neutral";
                      const pillText = isRenameUnity
                        ? topCandidate?.matchKind === "exact_hash_renamed"
                          ? t("sync.matchExactRenamed")
                          : t("sync.matchSimilarName")
                        : isMovedTarget
                          ? topCandidate?.matchKind === "exact_hash_moved"
                            ? t("sync.matchExactMoved")
                            : t("sync.matchMovedSameName")
                          : it.changeKind === "overwrite"
                            ? t("sync.itemOverwrite")
                            : it.changeKind === "new"
                              ? t("sync.itemNew")
                              : t("sync.itemIdentical");
                      return (
                        <div
                          key={it.relPath}
                          className="py-1.5 flex items-center justify-between gap-2 vx-mono text-[11px] hover:bg-white/[0.02]"
                        >
                          <div className="min-w-0 flex flex-col gap-0.5">
                            {isRenameUnity && topCandidate ? (
                              <>
                                <div className="min-w-0 flex items-center gap-1.5">
                                  <StatusPill tone={pillTone} className="shrink-0">
                                    {pillText}
                                  </StatusPill>
                                  <span className="text-[10px] text-vx-ink-muted shrink-0">
                                    {t("sync.labelSource")}
                                  </span>
                                  <span className="text-vx-ink truncate" title={it.relPath}>
                                    {it.relPath}
                                  </span>
                                  {renderCopyNameBtn(it.relPath, `src:${it.relPath}`)}
                                </div>
                                <div className="pl-1 flex items-center gap-1.5 flex-wrap text-[10.5px]">
                                  <span
                                    className="text-vx-ink-muted line-through truncate max-w-[380px]"
                                    title={topCandidate.targetRelPath}
                                  >
                                    {t("sync.unityOldName", { path: topCandidate.targetRelPath })}
                                  </span>
                                  {renderCopyNameBtn(
                                    topCandidate.targetRelPath,
                                    `unity:${it.relPath}:${topCandidate.targetRelPath}`,
                                  )}
                                  <span
                                    className="text-vx-warn truncate"
                                    title={it.targetRelPath}
                                  >
                                    →{" "}
                                    {t("sync.unityRenameTo", {
                                      path: it.targetRelPath,
                                      conf: topCandidate.confidence,
                                    })}
                                  </span>
                                </div>
                              </>
                            ) : isMovedTarget && topCandidate ? (
                              <>
                                <div className="min-w-0 flex items-center gap-1.5">
                                  <StatusPill tone={pillTone} className="shrink-0">
                                    {pillText}
                                  </StatusPill>
                                  <span className="text-[10px] text-vx-ink-muted shrink-0">
                                    {t("sync.labelSource")}
                                  </span>
                                  <span className="text-vx-ink truncate" title={it.relPath}>
                                    {it.relPath}
                                  </span>
                                  {renderCopyNameBtn(it.relPath, `src:${it.relPath}`)}
                                </div>
                                <div className="pl-1 flex items-center gap-2 flex-wrap text-[10.5px]">
                                  <span
                                    className="text-vx-ink-muted line-through truncate max-w-[380px]"
                                    title={it.targetRelPath}
                                  >
                                    {t("sync.currentMissingTarget", { path: it.targetRelPath })}
                                  </span>
                                  <span
                                    className="text-vx-studio truncate"
                                    title={topCandidate.targetRelPath}
                                  >
                                    →{" "}
                                    {t("sync.foundExistingInUnity", {
                                      path: topCandidate.targetRelPath,
                                      conf: topCandidate.confidence,
                                    })}
                                  </span>
                                </div>
                              </>
                            ) : (
                              <div className="min-w-0 flex items-center gap-1.5">
                                {isSyncableRow && (
                                  <Checkbox
                                    checked={isRowSelected}
                                    disabled={anyBusy}
                                    onChange={(checked) => togglePreviewSelect(it.relPath, checked)}
                                    className="shrink-0"
                                  />
                                )}
                                <StatusPill tone={pillTone} className="shrink-0">
                                  {pillText}
                                </StatusPill>
                                <span
                                  className="text-vx-ink truncate"
                                  title={`${it.relPath} → ${it.targetRelPath}`}
                                >
                                  {it.relPath} → {it.targetRelPath}
                                </span>
                                {renderCopyNameBtn(it.targetRelPath || it.relPath, `std:${it.relPath}`)}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-[10px] text-vx-ink-muted">
                              {topCandidate
                                ? `${formatBytes(topCandidate.targetSizeBytes)} ⇄ ${formatBytes(it.sourceSizeBytes)}`
                                : it.targetExists && it.targetSizeBytes != null
                                  ? `${formatBytes(it.targetSizeBytes)} → ${formatBytes(it.sourceSizeBytes)}`
                                  : formatBytes(it.sourceSizeBytes)}
                              {it.nineSlice ? ` · 9-Slice(${it.nineSlice.join(",")})` : ""}
                            </span>
                            {isSyncableRow && (
                              <Button
                                size="sm"
                                variant={it.changeKind === "overwrite" ? "primary" : "secondary"}
                                disabled={anyBusy}
                                icon={<Upload className="w-3 h-3" />}
                                title={
                                  it.changeKind === "overwrite"
                                    ? t("sync.syncRowOverwriteTitle")
                                    : t("sync.syncRowNewTitle")
                                }
                                onClick={() => void handleManualSyncSingle(it)}
                              >
                                {isRowSyncing ? t("sync.syncingRowBtn") : t("sync.syncRowBtn")}
                              </Button>
                            )}
                            {canPatchMetaOnly && (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={anyBusy}
                                icon={<Grid3X3 className="w-3 h-3 text-[#ff8ab5]" />}
                                title={t("sync.patchMetaRowTitle")}
                                onClick={() => void handleManualSyncSingle(it)}
                              >
                                {isRowSyncing ? t("sync.syncingRowBtn") : t("sync.patchMetaRowBtn")}
                              </Button>
                            )}
                            {isRenameUnity && (
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={anyBusy}
                                icon={<ArrowRightLeft className="w-3 h-3" />}
                                onClick={() => setPendingRenameBatch([it])}
                              >
                                {t("sync.renameWithMetaBtn")}
                              </Button>
                            )}
                            {isMovedTarget && topCandidate && (
                              <>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={anyBusy}
                                  icon={<ArrowRightLeft className="w-3 h-3" />}
                                  onClick={() => setPendingRenameBatch([it])}
                                >
                                  {t("sync.moveWithMetaBtn")}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={anyBusy}
                                  icon={<Check className="w-3 h-3 text-vx-ok" />}
                                  onClick={() =>
                                    void handleAdoptMappings([
                                      {
                                        sourcePrefix: topCandidate.suggestedSourcePrefix,
                                        targetPrefix: topCandidate.suggestedTargetPrefix,
                                      },
                                    ])
                                  }
                                >
                                  {t("sync.adoptOneBtn")}
                                </Button>
                              </>
                            )}
                            {canLocateUnity && unityExistingAbsPath && (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={isLocating}
                                icon={<Crosshair className="w-3 h-3 text-vx-ok" />}
                                title={
                                  bridgeStatus?.bridgeInstalled
                                    ? t("sync.locateUnityTitle")
                                    : t("sync.bridgeNeedInstallToast")
                                }
                                onClick={() =>
                                  void handleLocateInUnity(unityExistingAbsPath, it.relPath)
                                }
                              >
                                {isLocating ? t("sync.locatingUnityBtn") : t("sync.locateUnityBtn")}
                              </Button>
                            )}
                            {canDiff && (
                              <Button
                                size="sm"
                                variant={
                                  it.changeKind === "overwrite" || isRenameUnity || isMovedTarget
                                    ? "secondary"
                                    : "ghost"
                                }
                                disabled={isComparing}
                                icon={<GitCompareArrows className="w-3 h-3 text-vx-studio" />}
                                onClick={() => void handleOpenCompare(it, topCandidate)}
                              >
                                {isComparing ? t("sync.comparingBtn") : t("sync.visualDiffBtn")}
                              </Button>
                            )}
                            {canInspect && (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<Eye className="w-3 h-3" />}
                                onClick={() => handleInspectNew(it)}
                              >
                                {t("sync.inspectBtn")}
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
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
                {((execResult.skippedUnmappedCount ?? 0) > 0 ||
                  (execResult.skippedIgnoredCount ?? 0) > 0) && (
                  <div className="text-vx-ink-soft">
                    {t("sync.skippedFilterSummary", {
                      unmapped: execResult.skippedUnmappedCount ?? 0,
                      ignored: execResult.skippedIgnoredCount ?? 0,
                    })}
                  </div>
                )}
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

        <ConfirmDialog
          open={Boolean(pendingRenameBatch && pendingRenameBatch.length > 0)}
          title={t("sync.renameConfirmTitle")}
          description={
            <div className="flex flex-col gap-2">
              <p className="text-[12px] text-vx-ink-soft">{t("sync.renameConfirmDesc")}</p>
              <div className="max-h-[200px] overflow-y-auto rounded-[6px] border border-vx-line bg-vx-ground p-2 flex flex-col gap-1 vx-mono text-[10.5px]">
                {Array.from(
                  new Map(
                    (pendingRenameBatch ?? [])
                      .filter((it) => it.renameCandidates?.[0])
                      .map((it) => {
                        const oldRel = it.renameCandidates![0].targetRelPath;
                        const key = `${oldRel.toLowerCase()}=>${it.targetRelPath.toLowerCase()}`;
                        return [key, { oldRel, newRel: it.targetRelPath }] as const;
                      }),
                  ).values(),
                ).map((pair) => (
                  <div key={`${pair.oldRel}=>${pair.newRel}`} className="truncate">
                    <span className="text-vx-ink-muted line-through">{pair.oldRel}</span>
                    <span className="text-vx-warn"> → {pair.newRel}</span>
                    <span className="text-vx-ink-muted"> (+ .meta)</span>
                  </div>
                ))}
              </div>
            </div>
          }
          confirmText={t("sync.renameConfirmBtn")}
          busy={renamingBusy}
          onCancel={() => {
            if (!renamingBusy) setPendingRenameBatch(null);
          }}
          onConfirm={() => void handleConfirmRenameWithMeta()}
        />
      </div>
    );
  };
}
