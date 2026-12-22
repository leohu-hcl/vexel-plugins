import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Input,
  NumericField,
  SegmentedControl,
  Select,
  StatusPill,
  ViewHeader,
} from "@vexel/ui-kit";
import { pluginT, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import { maybeAutoWriteback, prepareAssetTargetPayload, runAsyncAgentJob } from "./agentClient";
import { AgentSettingsBar } from "./AgentSettingsBar";
import { AgentStreamConsole } from "./AgentStreamConsole";
import type {
  AgentDirectoryReviewRecord,
  AgentGlobalConfig,
  AgentIcons,
  AgentItemReviewRecord,
  AgentStreamEvent,
  AgentToolStatus,
  AgentVerdict,
} from "./types";

const DEFAULT_CFG: AgentGlobalConfig = {
  activeTool: "agy",
  timeoutSecs: 240,
  writebackMode: "advisory",
  customPrompt: "",
  profiles: {},
};

const VERDICT_TONES: Record<AgentVerdict, "approved" | "pending" | "rejected"> = {
  approve: "approved",
  needs_review: "pending",
  reject: "rejected",
};

export function makeAgentWorkflowView(ctx: any, icons: AgentIcons) {
  const Bot = icons.Bot;
  const Check = icons.Check;
  const Crosshair = icons.Crosshair;
  const FolderSearch = icons.FolderSearch;
  const ImageIcon = icons.Image;
  const Play = icons.Play;
  const Search = icons.Search;
  const Trash2 = icons.Trash2;

  return function AgentWorkflowView({ workspace }: { workspace: any }) {
    const { t, locale } = usePluginI18n(ctx, zhFallback);
    const [config, setConfig] = useState<AgentGlobalConfig>(DEFAULT_CFG);
    const [tools, setTools] = useState<AgentToolStatus[]>([]);
    const [events, setEvents] = useState<AgentStreamEvent[]>([]);
    const [runningRunId, setRunningRunId] = useState<string | null>(null);
    const [mode, setMode] = useState<"single" | "directory">("single");
    const [workspaceEntries, setWorkspaceEntries] = useState<any[]>([]);
    const [assetSearch, setAssetSearch] = useState("");
    const [selectedRelPath, setSelectedRelPath] = useState("");
    const [dirPrefix, setDirPrefix] = useState("");
    const [maxImages, setMaxImages] = useState(12);
    const [itemReviews, setItemReviews] = useState<AgentItemReviewRecord[]>([]);
    const [dirReviews, setDirReviews] = useState<AgentDirectoryReviewRecord[]>([]);
    const [allWorkspaces, setAllWorkspaces] = useState<any[]>(() => ctx.host.workspaces.list());
    const [hasReviewView, setHasReviewView] = useState<boolean>(() =>
      ctx.host.intents.canHandle("review.applyVerdict"),
    );

    useEffect(() => {
      const syncWs = () => setAllWorkspaces(ctx.host.workspaces.list());
      const syncContrib = () => setHasReviewView(ctx.host.intents.canHandle("review.applyVerdict"));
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

    const activeWs = useMemo(
      () =>
        workspace && workspace.sourceKind !== "adhoc"
          ? workspace
          : (selectableWorkspaces[0] ?? null),
      [workspace, selectableWorkspaces],
    );

    const workspaceAssets = useMemo(
      () => workspaceEntries.map((e) => e.assetRef.relPath as string),
      [workspaceEntries],
    );

    const verdictLabels = useMemo<Record<AgentVerdict, string>>(
      () => ({
        approve: t("verdict.approve"),
        needs_review: t("verdict.needs_review"),
        reject: t("verdict.reject"),
      }),
      [locale, t],
    );

    const modeOptions = useMemo(
      () => [
        { value: "single" as const, label: t("workflow.modeSingle") },
        { value: "directory" as const, label: t("workflow.modeDirectory") },
      ],
      [locale, t],
    );

    const loadMeta = useCallback(async () => {
      try {
        const [cfg, det] = await Promise.all([
          ctx.host.call("rpc", "agent.getConfig", {}),
          ctx.host.call("rpc", "agent.detectTools", {}),
        ]);
        if (cfg) setConfig(cfg);
        if (Array.isArray(det)) setTools(det);
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "workflow.toast.initFailed", { error: String(err) }, zhFallback),
        );
      }
    }, []);

    const loadWorkspaceData = useCallback(async () => {
      if (!activeWs) return;
      try {
        const fetchEntries = async (): Promise<any[]> => {
          if (activeWs.sourceKind === "nas" && activeWs.versionProvider) {
            try {
              const revs: any[] = await ctx.host.call("snapshot", "listRevisions", {
                workspaceId: activeWs.id,
              });
              if (Array.isArray(revs) && revs.length > 0) {
                const entries = await ctx.host.call("snapshot", "listEntries", {
                  workspaceId: activeWs.id,
                  revId: revs[0].id,
                });
                if (Array.isArray(entries) && entries.length > 0) return entries;
              }
            } catch {
              // Fall back to direct scan
            }
          }
          const scan = await ctx.host.call("local", "scan", { workspaceId: activeWs.id });
          return Array.isArray(scan?.entries) ? scan.entries : [];
        };

        const [entries, items, dirs] = await Promise.all([
          fetchEntries(),
          ctx.host.call("rpc", "agent.listItemReviews", { workspaceId: activeWs.id, limit: 40 }),
          ctx.host.call("rpc", "agent.listDirectoryReviews", { workspaceId: activeWs.id, limit: 20 }),
        ]);
        const paths = entries.map((e: any) => e.assetRef.relPath as string);
        setWorkspaceEntries(entries);
        setItemReviews(Array.isArray(items) ? items : []);
        setDirReviews(Array.isArray(dirs) ? dirs : []);

        const sel = ctx.host.selection.getAsset();
        if (sel && sel.assetRef.workspaceId === activeWs.id) {
          setSelectedRelPath(sel.assetRef.relPath);
        } else if (paths.length > 0) {
          setSelectedRelPath((prev) => (prev && paths.includes(prev) ? prev : paths[0]));
        } else {
          setSelectedRelPath("");
        }
      } catch {
        // ignore
      }
    }, [activeWs?.id, activeWs?.sourceKind, activeWs?.versionProvider]);

    useEffect(() => {
      void loadMeta();
    }, [loadMeta]);

    useEffect(() => {
      void loadWorkspaceData();
    }, [loadWorkspaceData]);

    const filteredAssets = useMemo(() => {
      const q = assetSearch.trim().toLowerCase();
      const matched = q
        ? workspaceAssets.filter((p) => p.toLowerCase().includes(q))
        : workspaceAssets;
      const capped = matched.slice(0, 200);
      if (selectedRelPath && matched.includes(selectedRelPath) && !capped.includes(selectedRelPath)) {
        capped.unshift(selectedRelPath);
      }
      return { total: matched.length, options: capped };
    }, [workspaceAssets, assetSearch, selectedRelPath]);

    const handleUseSelectedAsset = () => {
      const sel = ctx.host.selection.getAsset();
      if (!activeWs || !sel) {
        ctx.host.toast(
          "info",
          hasReviewView
            ? t("workflow.toast.noSelectionWithReview")
            : t("workflow.toast.noSelection"),
        );
        return;
      }
      if (sel.assetRef.workspaceId !== activeWs.id) {
        ctx.host.toast("info", t("workflow.toast.wrongWorkspace"));
        return;
      }
      setAssetSearch("");
      setSelectedRelPath(sel.assetRef.relPath);
      ctx.host.toast("success", t("workflow.toast.assetLocked", { relPath: sel.assetRef.relPath }));
    };

    const dirOptions = useMemo(() => {
      const set = new Set<string>([""]);
      for (const p of workspaceAssets) {
        const idx = p.lastIndexOf("/");
        if (idx > 0) set.add(p.slice(0, idx));
      }
      return Array.from(set).sort();
    }, [workspaceAssets]);

    const handleSaveConfig = useCallback(async (next: AgentGlobalConfig) => {
      const saved = await ctx.host.call("rpc", "agent.setConfig", next);
      setConfig(saved);
      ctx.host.toast("success", pluginT(ctx, "workflow.toast.configSaved", undefined, zhFallback));
    }, []);

    const handleRunSingle = async () => {
      if (!activeWs || !selectedRelPath) {
        ctx.host.toast("error", t("workflow.toast.selectAssetFirst"));
        return;
      }
      const runId = `single-${Date.now()}`;
      setRunningRunId(runId);
      setEvents([]);
      try {
        await ctx.host.call("rpc", "agent.setConfig", config);
        const dataDir = await ctx.host.getStorageDir();
        const entry = workspaceEntries.find((e) => e.assetRef.relPath === selectedRelPath) ?? {
          assetRef: {
            workspaceId: activeWs.id,
            relPath: selectedRelPath,
            locator: { kind: "disk", absPath: "" },
          },
          sizeBytes: 0,
        };
        const prepared = await prepareAssetTargetPayload(ctx, activeWs, entry);
        const rec = await runAsyncAgentJob<AgentItemReviewRecord>(
          ctx,
          "agent.startSingle",
          {
            runId,
            workspaceId: activeWs.id,
            dataDir,
            tool: config.activeTool,
            ...prepared,
          },
          (batch) => setEvents((prev) => [...prev.slice(-300), ...batch]),
        );
        setItemReviews((prev) => [rec, ...prev]);
        const wroteBack = await maybeAutoWriteback(
          ctx,
          activeWs.id,
          rec,
          config.writebackMode,
          hasReviewView,
        );
        ctx.host.toast(
          "success",
          pluginT(
            ctx,
            wroteBack ? "workflow.toast.singleDoneWriteback" : "workflow.toast.singleDone",
            {
              verdict: pluginT(ctx, `verdict.${rec.verdict}`, undefined, zhFallback),
              durationMs: rec.durationMs,
            },
            zhFallback,
          ),
        );
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "workflow.toast.singleFailed", { error: String(err) }, zhFallback),
        );
      } finally {
        setRunningRunId(null);
      }
    };

    const handleRunDirectory = async () => {
      if (!activeWs) return;
      const runId = `dir-${Date.now()}`;
      setRunningRunId(runId);
      setEvents([]);
      try {
        await ctx.host.call("rpc", "agent.setConfig", config);
        const dataDir = await ctx.host.getStorageDir();
        const cleanPrefix = dirPrefix.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
        const matched = workspaceEntries.filter((e) => {
          const rel: string = e.assetRef.relPath.replace(/\\/g, "/");
          return !cleanPrefix || rel === cleanPrefix || rel.startsWith(`${cleanPrefix}/`);
        });
        if (matched.length === 0) {
          throw new Error(pluginT(ctx, "workflow.errors.noMatchedDirAssets", undefined, zhFallback));
        }
        const targets = [];
        for (let i = 0; i < matched.length; i++) {
          targets.push(
            await prepareAssetTargetPayload(ctx, activeWs, matched[i], {
              allowPreviewFetch: i < maxImages,
            }),
          );
        }
        const rec = await runAsyncAgentJob<AgentDirectoryReviewRecord>(
          ctx,
          "agent.startDirectory",
          {
            runId,
            workspaceId: activeWs.id,
            dirPrefix: cleanPrefix,
            dataDir,
            tool: config.activeTool,
            maxImages,
            targets,
          },
          (batch) => setEvents((prev) => [...prev.slice(-300), ...batch]),
        );
        setDirReviews((prev) => [rec, ...prev]);
        ctx.host.toast(
          "success",
          pluginT(
            ctx,
            "workflow.toast.dirDone",
            { verdict: pluginT(ctx, `verdict.${rec.verdict}`, undefined, zhFallback) },
            zhFallback,
          ),
        );
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "workflow.toast.dirFailed", { error: String(err) }, zhFallback),
        );
      } finally {
        setRunningRunId(null);
      }
    };

    const handleCancel = async () => {
      try {
        await ctx.host.call("rpc", "agent.cancel", { runId: runningRunId ?? "*" });
        ctx.host.toast("info", pluginT(ctx, "workflow.toast.cancelSent", undefined, zhFallback));
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "workflow.toast.cancelFailed", { error: String(err) }, zhFallback),
        );
      }
    };

    const handleClearHistory = async () => {
      if (!activeWs) return;
      try {
        await ctx.host.call("rpc", "agent.clearHistory", { workspaceId: activeWs.id });
        setItemReviews([]);
        setDirReviews([]);
        ctx.host.toast("info", pluginT(ctx, "workflow.toast.historyCleared", undefined, zhFallback));
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "workflow.toast.clearHistoryFailed", { error: String(err) }, zhFallback),
        );
      }
    };

    const applyToReviewGate = async (rec: AgentItemReviewRecord) => {
      if (!activeWs || !hasReviewView) return;
      const status =
        rec.verdict === "approve"
          ? "approved"
          : rec.verdict === "reject"
            ? "rejected"
            : "pending";
      try {
        const handled = await ctx.host.intents.invoke("review.applyVerdict", {
          workspaceId: activeWs.id,
          relPath: rec.relPath,
          contentHash: rec.contentHash,
          status,
          humanNote: `[AI/${rec.tool}] ${rec.suggestedNote || rec.summary}`,
          actor: "agent",
        });
        if (handled) {
          ctx.host.toast(
            "success",
            pluginT(ctx, "workflow.toast.writebackSuccess", { relPath: rec.relPath }, zhFallback),
          );
        } else {
          ctx.host.toast(
            "info",
            pluginT(ctx, "workflow.toast.writebackUnavailable", undefined, zhFallback),
          );
        }
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "workflow.toast.writebackFailed", { error: String(err) }, zhFallback),
        );
      }
    };

    return (
      <div className="flex-1 min-h-0 flex flex-col bg-vx-ground">
        <ViewHeader
          left={
            <>
              {Bot && <Bot className="w-4 h-4 text-vx-studio shrink-0" />}
              <span className="text-[12.5px] font-semibold text-vx-ink truncate">
                {t("workflow.headerTitle")}
              </span>
              <span className="vx-mono text-[10px] px-1.5 py-0.5 rounded-[4px] border border-vx-line text-vx-ink-muted">
                Sidecar v2.1
              </span>
            </>
          }
          right={
            <SegmentedControl
              value={mode}
              onChange={setMode}
              options={modeOptions}
            />
          }
        />

        <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4">
          <AgentSettingsBar
            ctx={ctx}
            icons={icons}
            config={config}
            tools={tools}
            hasReviewView={hasReviewView}
            onConfigChange={setConfig}
            onSaveConfig={handleSaveConfig}
            onRedetect={loadMeta}
          />

          {!activeWs ? (
            <div className="rounded-[8px] border border-vx-line bg-vx-rail p-6 text-center text-[12px] text-vx-ink-muted">
              {t("workflow.noWorkspace")}
            </div>
          ) : (
            <div className="rounded-[8px] border border-vx-line bg-vx-rail p-4 flex flex-col gap-3">
              {mode === "single" ? (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      {Search && (
                        <Search className="w-3.5 h-3.5 text-vx-ink-muted absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                      )}
                      <Input
                        value={assetSearch}
                        onChange={(e: any) => {
                          const nextQ = e.target.value;
                          setAssetSearch(nextQ);
                          const lower = nextQ.trim().toLowerCase();
                          if (lower) {
                            const firstHit = workspaceAssets.find((p) =>
                              p.toLowerCase().includes(lower),
                            );
                            if (firstHit) setSelectedRelPath(firstHit);
                          }
                        }}
                        placeholder={t("workflow.searchPlaceholder")}
                        className="pl-7 w-[190px]"
                      />
                    </div>
                    <Select
                      value={selectedRelPath}
                      onChange={(e: any) => setSelectedRelPath(e.target.value)}
                      leadingIcon={ImageIcon ? <ImageIcon className="w-3.5 h-3.5" /> : undefined}
                      wrapperClassName="flex-1 min-w-[240px]"
                      className="vx-mono"
                    >
                      {filteredAssets.options.length === 0 && (
                        <option value="">
                          {workspaceAssets.length === 0
                            ? t("workflow.emptyWorkspaceAssets")
                            : t("workflow.noMatchingAssets")}
                        </option>
                      )}
                      {filteredAssets.options.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </Select>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={Crosshair ? <Crosshair className="w-3.5 h-3.5" /> : undefined}
                      onClick={handleUseSelectedAsset}
                      title={t("workflow.followSelectionTitle")}
                    >
                      {t("workflow.followSelectionBtn")}
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={Boolean(runningRunId) || !selectedRelPath}
                      icon={Play ? <Play className="w-3.5 h-3.5" /> : undefined}
                      onClick={() => void handleRunSingle()}
                    >
                      {t("workflow.startSingleBtn")}
                    </Button>
                  </div>
                  {filteredAssets.total > 200 && (
                    <div className="text-[10.5px] vx-mono text-vx-ink-muted">
                      {t("workflow.dropdownCappedHint", { total: filteredAssets.total, limit: 200 })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {FolderSearch && <FolderSearch className="w-4 h-4 text-vx-ink-soft shrink-0" />}
                  <Input
                    list="vexel-agent-dirs"
                    value={dirPrefix}
                    onChange={(e: any) => setDirPrefix(e.target.value)}
                    placeholder={t("workflow.dirPrefixPlaceholder")}
                    className="flex-1 min-w-[220px] vx-mono"
                  />
                  <datalist id="vexel-agent-dirs">
                    {dirOptions.map((d) => (
                      <option key={d} value={d}>
                        {d || t("workflow.rootDirOption")}
                      </option>
                    ))}
                  </datalist>
                  <NumericField
                    prefix={t("workflow.maxImagesPrefix")}
                    value={maxImages}
                    min={1}
                    max={24}
                    onChange={(v: string) => setMaxImages(Math.min(24, Math.max(1, Number(v) || 12)))}
                    className="w-[120px]"
                  />
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={Boolean(runningRunId)}
                    icon={Play ? <Play className="w-3.5 h-3.5" /> : undefined}
                    onClick={() => void handleRunDirectory()}
                  >
                    {t("workflow.startDirectoryBtn")}
                  </Button>
                </div>
              )}
            </div>
          )}

          <AgentStreamConsole
            ctx={ctx}
            icons={icons}
            events={events}
            running={Boolean(runningRunId)}
            onCancel={() => void handleCancel()}
            onClear={() => setEvents([])}
          />

          {activeWs && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-[8px] border border-vx-line bg-vx-rail overflow-hidden flex flex-col">
                <div className="px-3.5 py-2 border-b border-vx-line flex items-center justify-between gap-2 text-[12px] font-medium text-vx-ink">
                  <span>{t("workflow.singleHistoryTitle", { count: itemReviews.length })}</span>
                  {(itemReviews.length > 0 || dirReviews.length > 0) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={Trash2 ? <Trash2 className="w-3 h-3" /> : undefined}
                      onClick={() => void handleClearHistory()}
                    >
                      {t("workflow.clearHistoryBtn")}
                    </Button>
                  )}
                </div>
                <div className="vx-agent-history-body overflow-y-auto divide-y divide-vx-line">
                  {itemReviews.length === 0 ? (
                    <div className="p-4 text-[12px] text-vx-ink-muted text-center">
                      {t("workflow.emptyHistory")}
                    </div>
                  ) : (
                    itemReviews.map((rec) => (
                      <div key={rec.id} className="p-3 flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="vx-mono text-[12px] text-vx-ink truncate font-medium">
                            {rec.relPath}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <StatusPill tone={VERDICT_TONES[rec.verdict]}>
                              {verdictLabels[rec.verdict]}
                            </StatusPill>
                            <span className="vx-mono text-[10px] text-vx-ink-muted">
                              {rec.tool} · {(rec.durationMs / 1000).toFixed(1)}s
                            </span>
                          </div>
                        </div>
                        <p className="text-[12px] text-vx-ink-soft">{rec.summary}</p>
                        {rec.findings.length > 0 && (
                          <ul className="list-disc pl-4 text-[11.5px] text-vx-ink-muted">
                            {rec.findings.map((f, i) => (
                              <li key={i}>{f}</li>
                            ))}
                          </ul>
                        )}
                        {hasReviewView && (
                          <div className="flex items-center justify-end">
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={Check ? <Check className="w-3 h-3" /> : undefined}
                              onClick={() => void applyToReviewGate(rec)}
                            >
                              {t("workflow.applyToReviewGateBtn")}
                            </Button>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="rounded-[8px] border border-vx-line bg-vx-rail overflow-hidden flex flex-col">
                <div className="px-3.5 py-2 border-b border-vx-line text-[12px] font-medium text-vx-ink">
                  {t("workflow.dirHistoryTitle", { count: dirReviews.length })}
                </div>
                <div className="vx-agent-history-body overflow-y-auto divide-y divide-vx-line">
                  {dirReviews.length === 0 ? (
                    <div className="p-4 text-[12px] text-vx-ink-muted text-center">
                      {t("workflow.emptyHistory")}
                    </div>
                  ) : (
                    dirReviews.map((rec) => (
                      <div key={rec.id} className="p-3 flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="vx-mono text-[12px] text-vx-ink font-medium truncate">
                            {rec.dirPrefix || t("workflow.workspaceRootLabel")} (
                            {t("workflow.assetCount", { count: rec.assetCount })})
                          </span>
                          <StatusPill tone={VERDICT_TONES[rec.verdict]}>
                            {verdictLabels[rec.verdict]}
                          </StatusPill>
                        </div>
                        <p className="text-[12px] text-vx-ink-soft">{rec.summary}</p>
                        {rec.issues.length > 0 && (
                          <div className="flex flex-col gap-1 mt-1">
                            {rec.issues.slice(0, 6).map((iss, idx) => (
                              <div
                                key={idx}
                                className="rounded bg-vx-surface border border-vx-line px-2 py-1 text-[11px]"
                              >
                                <span className="vx-mono text-vx-warn mr-1.5">[{iss.category}]</span>
                                <span className="vx-mono text-vx-ink">{iss.relPath}</span>
                                <div className="text-vx-ink-soft mt-0.5">{iss.message}</div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };
}
