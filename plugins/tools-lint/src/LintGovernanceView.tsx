import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { AlertTriangle, Bell, Copy, Eye, Play, Save, ShieldCheck } from "lucide-react";
import {
  Button,
  Checkbox,
  EmptyState,
  Input,
  NumericField,
  StatusPill,
  ViewHeader,
} from "@vexel/ui-kit";
import { pluginT, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type {
  AssetEntry,
  CollectedItem,
  LintGovernanceReport,
  LintRules,
  PluginContext,
  WorkspaceConfig,
} from "./types";
import { getLastLintReport, saveLastLintReport } from "./lintStore";

const DEFAULT_RULES: LintRules = {
  maxFileSizeKb: 2048,
  requireEvenDimensions: true,
  requireMultipleOf4: false,
  maxResolution: 2048,
  maxTransparentMarginPct: 40,
  forbidNonAsciiFilename: true,
  forbidSpacesOrSpecialChars: true,
  skipLintGlobs: [],
  alignExemptGlobs: [],
};

function formatBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

export function makeLintGovernanceView(ctx: PluginContext) {
  return function LintGovernanceView({ workspace }: { workspace: WorkspaceConfig | null }) {
    const { t } = usePluginI18n(ctx, zhFallback);
    const [allWorkspaces, setAllWorkspaces] = useState<WorkspaceConfig[]>(() =>
      ctx.host.workspaces.list(),
    );
    const [hasNotifier, setHasNotifier] = useState<boolean>(() =>
      ctx.host.intents.canHandle("notify.send"),
    );
    const [rules, setRules] = useState<LintRules>(DEFAULT_RULES);
    const [skipText, setSkipText] = useState("");
    const [exemptText, setExemptText] = useState("");
    const [report, setReport] = useState<LintGovernanceReport | null>(null);
    const [entriesByPath, setEntriesByPath] = useState<Map<string, AssetEntry>>(() => new Map());
    const [running, setRunning] = useState(false);
    const [notifying, setNotifying] = useState(false);
    const [sevFilter, setSevFilter] = useState<"all" | "error" | "warning" | "info">("all");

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

    useEffect(() => {
      if (!effectiveWorkspace) return;
      let alive = true;
      setReport(getLastLintReport(effectiveWorkspace.id));

      (async () => {
        try {
          const res = await ctx.host.call("rpc", "lint.getRules", {
            workspaceId: effectiveWorkspace.id,
          });
          if (!alive) return;
          let loaded: LintRules = res?.rules ?? DEFAULT_RULES;
          // One-time seamless migration from pre-v3.0 `vexel.workflow.review` workspace config
          if (
            !res?.configured &&
            typeof ctx.host.intents.request === "function" &&
            ctx.host.intents.canHandle("review.queryLegacyConfig")
          ) {
            try {
              const legacy = await ctx.host.intents.request<{ lintRules?: LintRules } | null>(
                "review.queryLegacyConfig",
                { workspaceId: effectiveWorkspace.id },
              );
              if (alive && legacy.handled && legacy.result?.lintRules) {
                loaded = { ...DEFAULT_RULES, ...legacy.result.lintRules };
                await ctx.host.call("rpc", "lint.setRules", {
                  workspaceId: effectiveWorkspace.id,
                  rules: loaded,
                });
              }
            } catch {
              // optional legacy migration
            }
          }
          if (!alive) return;
          setRules(loaded);
          setSkipText((loaded.skipLintGlobs ?? []).join(", "));
          setExemptText((loaded.alignExemptGlobs ?? []).join(", "));
        } catch {
          if (!alive) return;
          setRules(DEFAULT_RULES);
          setSkipText("");
          setExemptText("");
        }
      })();

      return () => {
        alive = false;
      };
    }, [effectiveWorkspace?.id]);

    const buildRules = useCallback(
      (): LintRules => ({
        ...rules,
        skipLintGlobs: skipText
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        alignExemptGlobs: exemptText
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      }),
      [rules, skipText, exemptText],
    );

    const handleSaveAndRun = useCallback(
      async (runAfter: boolean) => {
        if (!effectiveWorkspace) return;
        const nextRules = buildRules();
        try {
          const saved = await ctx.host.call("rpc", "lint.setRules", {
            workspaceId: effectiveWorkspace.id,
            rules: nextRules,
          });
          setRules(saved);
          if (!runAfter) {
            ctx.host.toast("success", pluginT(ctx, "lint.rulesSavedToast", undefined, zhFallback));
            return;
          }
        } catch (err) {
          ctx.host.toast(
            "error",
            pluginT(ctx, "lint.failedToast", { error: String(err) }, zhFallback),
          );
          return;
        }

        setRunning(true);
        try {
          const collected = await ctx.host.call("asset", "collectEntries", {
            workspaceId: effectiveWorkspace.id,
            includeResolvedPaths: true,
          });
          const items: CollectedItem[] = Array.isArray(collected?.items) ? collected.items : [];
          const map = new Map<string, AssetEntry>();
          for (const it of items) {
            if (it?.asset?.assetRef?.relPath) {
              map.set(it.asset.assetRef.relPath.replace(/\\/g, "/"), it.asset);
            }
          }
          setEntriesByPath(map);

          const res = (await ctx.host.call("rpc", "lint.run", {
            workspaceId: effectiveWorkspace.id,
            items,
          })) as LintGovernanceReport;
          setReport(res);
          saveLastLintReport(effectiveWorkspace.id, res);
          ctx.host.toast(
            res.summary.errorCount > 0 ? "info" : "success",
            pluginT(
              ctx,
              "lint.doneToast",
              { score: res.summary.healthScore, count: res.issues.length },
              zhFallback,
            ),
          );
        } catch (err) {
          ctx.host.toast(
            "error",
            pluginT(ctx, "lint.failedToast", { error: String(err) }, zhFallback),
          );
        } finally {
          setRunning(false);
        }
      },
      [effectiveWorkspace, buildRules],
    );

    const handleNotifyReport = useCallback(async () => {
      if (!effectiveWorkspace || !report) return;
      setNotifying(true);
      try {
        const s = report.summary;
        const topIssues = report.issues
          .slice(0, 6)
          .map((i) => `- \`${i.relPath}\` [${i.ruleCode}] ${i.message}`)
          .join("\n");
        const markdown = [
          pluginT(
            ctx,
            "lint.notifyBody",
            {
              name: effectiveWorkspace.name,
              score: s.healthScore,
              errors: s.errorCount,
              warnings: s.warningCount,
              infos: s.infoCount,
              dups: s.duplicateGroupCount,
            },
            zhFallback,
          ),
          topIssues ? `\n${topIssues}` : "",
        ]
          .filter(Boolean)
          .join("\n");

        const payload = {
          workspaceId: effectiveWorkspace.id,
          source: "vexel.tools.lint",
          title: pluginT(ctx, "lint.notifyTitle", { name: effectiveWorkspace.name }, zhFallback),
          markdown,
        };
        if (typeof ctx.host.intents.request === "function") {
          const res = await ctx.host.intents.request<{
            ok?: boolean;
            skipped?: boolean;
            error?: string;
          }>("notify.send", payload);
          if (res.handled && res.result?.ok) {
            ctx.host.toast("success", pluginT(ctx, "lint.notifySentToast", undefined, zhFallback));
          } else {
            ctx.host.toast(
              res.result?.skipped ? "info" : "error",
              res.result?.error || pluginT(ctx, "lint.notifyFailedToast", { error: "" }, zhFallback),
            );
          }
        } else {
          await ctx.host.intents.invoke("notify.send", payload);
          ctx.host.toast("success", pluginT(ctx, "lint.notifySentToast", undefined, zhFallback));
        }
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "lint.notifyFailedToast", { error: String(err) }, zhFallback),
        );
      } finally {
        setNotifying(false);
      }
    }, [effectiveWorkspace, report]);

    const openRelPathInStage = useCallback(
      (relPath: string) => {
        const norm = relPath.replace(/\\/g, "/");
        const entry = entriesByPath.get(norm);
        if (entry) {
          ctx.host.selection.openInspect(entry, Array.from(entriesByPath.values()));
        }
      },
      [entriesByPath],
    );

    const filteredIssues = useMemo(
      () => (report?.issues ?? []).filter((i) => sevFilter === "all" || i.severity === sevFilter),
      [report?.issues, sevFilter],
    );

    const issuesScrollRef = useRef<HTMLDivElement | null>(null);
    const issuesVirtualizer = useVirtualizer({
      count: filteredIssues.length,
      getScrollElement: () => issuesScrollRef.current,
      estimateSize: () => 82,
      overscan: 6,
    });

    if (!effectiveWorkspace) {
      return (
        <EmptyState
          icon={<ShieldCheck className="w-5 h-5" />}
          title={t("view.emptyTitle")}
          description={t("view.emptyDesc")}
        />
      );
    }

    const sevLabels: Record<"all" | "error" | "warning" | "info", string> = {
      all: t("lint.sevAll"),
      error: t("lint.sevError"),
      warning: t("lint.sevWarning"),
      info: t("lint.sevInfo"),
    };

    return (
      <div className="flex-1 min-h-0 flex flex-col bg-vx-ground">
        <ViewHeader
          left={
            <>
              <ShieldCheck className="w-4 h-4 text-vx-studio shrink-0" />
              <span className="text-[12.5px] font-semibold text-vx-ink truncate">
                {t("view.headerTitle")}
              </span>
            </>
          }
          right={
            <div className="flex items-center gap-1.5">
              {hasNotifier && report && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={notifying}
                  icon={<Bell className="w-3.5 h-3.5 text-vx-studio" />}
                  onClick={() => void handleNotifyReport()}
                >
                  {t("lint.notifyBtn")}
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                icon={<Save className="w-3.5 h-3.5" />}
                onClick={() => void handleSaveAndRun(false)}
              >
                {t("lint.saveRulesBtn")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={running}
                icon={<Play className="w-3.5 h-3.5" />}
                onClick={() => void handleSaveAndRun(true)}
              >
                {running ? t("lint.runningBtn") : t("lint.saveAndRunBtn")}
              </Button>
            </div>
          }
        />

        <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4 bg-vx-ground/90">
          <div className="rounded-[8px] border border-vx-line bg-vx-rail p-4 flex flex-col gap-3">
            <div>
              <h3 className="text-[13px] font-semibold text-vx-ink flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-vx-studio" />
                {t("lint.rulesHeading")}
              </h3>
              <p className="text-[11.5px] text-vx-ink-soft mt-0.5">{t("lint.rulesDesc")}</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <NumericField
                prefix={t("lint.maxFileSizeKb")}
                value={rules.maxFileSizeKb}
                min={0}
                step={128}
                onChange={(v) => setRules((r) => ({ ...r, maxFileSizeKb: Math.max(0, Number(v) || 0) }))}
              />
              <NumericField
                prefix={t("lint.maxResolutionPx")}
                value={rules.maxResolution}
                min={0}
                step={256}
                onChange={(v) => setRules((r) => ({ ...r, maxResolution: Math.max(0, Number(v) || 0) }))}
              />
              <NumericField
                prefix={t("lint.maxTransparentMarginPct")}
                value={rules.maxTransparentMarginPct}
                min={0}
                max={99}
                step={5}
                onChange={(v) =>
                  setRules((r) => ({
                    ...r,
                    maxTransparentMarginPct: Math.min(99, Math.max(0, Number(v) || 0)),
                  }))
                }
              />
            </div>

            <div className="flex flex-wrap gap-4">
              {(
                [
                  ["requireEvenDimensions", t("lint.ruleEvenDim")],
                  ["requireMultipleOf4", t("lint.ruleMult4")],
                  ["forbidNonAsciiFilename", t("lint.ruleAsciiOnly")],
                  ["forbidSpacesOrSpecialChars", t("lint.ruleNoSpacesSpecial")],
                ] as const
              ).map(([key, label]) => (
                <Checkbox
                  key={key}
                  checked={rules[key]}
                  onChange={(checked) => setRules((r) => ({ ...r, [key]: checked }))}
                  label={label}
                />
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-vx-ink-muted">{t("lint.skipGlobsLabel")}</span>
                <Input
                  value={skipText}
                  onChange={(e) => setSkipText(e.target.value)}
                  placeholder={t("lint.skipGlobsPlaceholder")}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-vx-ink-muted">{t("lint.exemptGlobsLabel")}</span>
                <Input
                  value={exemptText}
                  onChange={(e) => setExemptText(e.target.value)}
                  placeholder={t("lint.exemptGlobsPlaceholder")}
                />
              </label>
            </div>
          </div>

          {report && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5">
                <div className="rounded-[8px] border border-vx-line bg-vx-rail p-3">
                  <div className="text-[11px] text-vx-ink-muted">{t("lint.healthScore")}</div>
                  <div
                    className={`text-[22px] font-semibold vx-mono mt-1 ${
                      report.summary.healthScore >= 85
                        ? "text-vx-ok"
                        : report.summary.healthScore >= 60
                          ? "text-vx-warn"
                          : "text-vx-danger"
                    }`}
                  >
                    {report.summary.healthScore}
                    <span className="text-[12px] text-vx-ink-muted">/100</span>
                  </div>
                </div>
                <div className="rounded-[8px] border border-vx-line bg-vx-rail p-3">
                  <div className="text-[11px] text-vx-ink-muted">{t("lint.totalScanned")}</div>
                  <div className="text-[18px] font-semibold vx-mono text-vx-ink mt-1">
                    {t("lint.itemCount", { count: report.summary.totalFiles })}
                  </div>
                  <div className="text-[10.5px] vx-mono text-vx-ink-muted">
                    {formatBytes(report.summary.totalBytes)}
                  </div>
                </div>
                <div className="rounded-[8px] border border-vx-line bg-vx-rail p-3">
                  <div className="text-[11px] text-vx-ink-muted">{t("lint.errorCount")}</div>
                  <div className="text-[20px] font-semibold vx-mono text-vx-danger mt-1">
                    {report.summary.errorCount}
                  </div>
                </div>
                <div className="rounded-[8px] border border-vx-line bg-vx-rail p-3">
                  <div className="text-[11px] text-vx-ink-muted">{t("lint.warningCount")}</div>
                  <div className="text-[20px] font-semibold vx-mono text-vx-warn mt-1">
                    {report.summary.warningCount}
                  </div>
                </div>
                <div className="rounded-[8px] border border-vx-line bg-vx-rail p-3">
                  <div className="text-[11px] text-vx-ink-muted">{t("lint.duplicateWaste")}</div>
                  <div className="text-[18px] font-semibold vx-mono text-vx-ink mt-1">
                    {t("lint.groupCount", { count: report.summary.duplicateGroupCount })}
                  </div>
                  <div className="text-[10.5px] vx-mono text-vx-ink-muted">
                    {formatBytes(report.summary.duplicateWastedBytes)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                <div className="lg:col-span-2 rounded-[8px] border border-vx-line bg-vx-rail flex flex-col overflow-hidden">
                  <div className="px-3.5 py-2.5 border-b border-vx-line flex items-center justify-between">
                    <span className="text-[12px] font-medium text-vx-ink flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-vx-warn" />
                      {t("lint.issuesHeading", { count: filteredIssues.length })}
                    </span>
                    <div className="flex items-center gap-1">
                      {(["all", "error", "warning", "info"] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setSevFilter(s)}
                          className={`h-6 px-2 rounded text-[11px] cursor-pointer ${
                            sevFilter === s
                              ? "bg-vx-studio/20 text-vx-ink"
                              : "text-vx-ink-muted hover:text-vx-ink"
                          }`}
                        >
                          {sevLabels[s]}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div ref={issuesScrollRef} className="max-h-[420px] overflow-y-auto">
                    {filteredIssues.length === 0 ? (
                      <div className="p-6 text-center text-[12px] text-vx-ok">
                        {t("lint.allPassed")}
                      </div>
                    ) : (
                      <div
                        style={{
                          height: `${issuesVirtualizer.getTotalSize()}px`,
                          width: "100%",
                          position: "relative",
                        }}
                      >
                        {issuesVirtualizer.getVirtualItems().map((vRow) => {
                          const iss = filteredIssues[vRow.index];
                          if (!iss) return null;
                          const canInspect = entriesByPath.has(iss.relPath.replace(/\\/g, "/"));
                          return (
                            <div
                              key={`${iss.relPath}-${iss.ruleCode}-${vRow.index}`}
                              data-index={vRow.index}
                              ref={issuesVirtualizer.measureElement}
                              style={{
                                position: "absolute",
                                top: 0,
                                left: 0,
                                width: "100%",
                                transform: `translateY(${vRow.start}px)`,
                              }}
                              className="px-3.5 py-2 border-b border-vx-line flex items-start justify-between gap-3 hover:bg-white/[0.02]"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <StatusPill
                                    tone={
                                      iss.severity === "error"
                                        ? "rejected"
                                        : iss.severity === "warning"
                                          ? "pending"
                                          : "neutral"
                                    }
                                  >
                                    {iss.ruleCode}
                                  </StatusPill>
                                  <span className="vx-mono text-[11.5px] text-vx-ink truncate">
                                    {iss.relPath}
                                  </span>
                                </div>
                                <div className="text-[12px] text-vx-ink-soft mt-1">{iss.message}</div>
                                <div className="text-[11px] text-vx-ink-muted">{iss.detail}</div>
                              </div>
                              {canInspect && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  icon={<Eye className="w-3.5 h-3.5" />}
                                  onClick={() => openRelPathInStage(iss.relPath)}
                                >
                                  {t("lint.inspectBtn")}
                                </Button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                <div className="rounded-[8px] border border-vx-line bg-vx-rail p-3.5 flex flex-col gap-3">
                  <div>
                    <h4 className="text-[11.5px] font-semibold text-vx-ink-soft uppercase tracking-wider">
                      {t("lint.formatBreakdown")}
                    </h4>
                    <div className="mt-2 flex flex-col gap-1.5">
                      {report.summary.formatBreakdown.slice(0, 8).map((b) => (
                        <div key={b.ext} className="flex items-center justify-between text-[11.5px] vx-mono">
                          <span className="text-vx-ink uppercase">.{b.ext}</span>
                          <span className="text-vx-ink-soft">
                            {t("lint.formatBucketMeta", { count: b.count, size: formatBytes(b.totalBytes) })}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="border-t border-vx-line pt-3">
                    <h4 className="text-[11.5px] font-semibold text-vx-ink-soft uppercase tracking-wider">
                      {t("lint.largestAssets")}
                    </h4>
                    <div className="mt-2 flex flex-col gap-1.5">
                      {report.summary.largestFiles.slice(0, 6).map((f) => {
                        const clickable = entriesByPath.has(f.relPath.replace(/\\/g, "/"));
                        return (
                          <button
                            key={f.relPath}
                            type="button"
                            disabled={!clickable}
                            onClick={() => openRelPathInStage(f.relPath)}
                            className="flex items-center justify-between gap-2 text-[11px] vx-mono text-left hover:text-vx-studio disabled:cursor-default cursor-pointer"
                          >
                            <span className="text-vx-ink truncate">{f.relPath}</span>
                            <span className="text-vx-ink-muted shrink-0">{formatBytes(f.sizeBytes)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {report.summary.duplicateGroups.length > 0 && (
                    <div className="border-t border-vx-line pt-3">
                      <h4 className="text-[11.5px] font-semibold text-vx-ink-soft uppercase tracking-wider flex items-center gap-1">
                        <Copy className="w-3 h-3" /> {t("lint.duplicateGroups")}
                      </h4>
                      <div className="mt-2 flex flex-col gap-1.5 text-[11px]">
                        {report.summary.duplicateGroups.slice(0, 4).map((g) => (
                          <div key={g.contentHash} className="p-2 rounded bg-vx-surface border border-vx-line">
                            <div className="vx-mono text-vx-warn">
                              {t("lint.duplicateGroupMeta", {
                                count: g.paths.length,
                                size: formatBytes(g.wastedBytes),
                              })}
                            </div>
                            <div className="vx-mono text-vx-ink-muted truncate mt-0.5">
                              {g.paths.join(" / ")}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    );
  };
}
