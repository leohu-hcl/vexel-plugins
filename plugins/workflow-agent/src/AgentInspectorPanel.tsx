import { useEffect, useMemo, useState } from "react";
import { Button, InspectorSection, StatusPill } from "@vexel/ui-kit";
import { pluginT, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import { maybeAutoWriteback, prepareAssetTargetPayload, runAsyncAgentJob } from "./agentClient";
import type { AgentGlobalConfig, AgentIcons, AgentItemReviewRecord, AgentVerdict } from "./types";

const VERDICT_TONES: Record<AgentVerdict, "approved" | "pending" | "rejected"> = {
  approve: "approved",
  needs_review: "pending",
  reject: "rejected",
};

export function makeAgentInspectorPanel(ctx: any, icons: AgentIcons) {
  const Bot = icons.Bot;
  const Play = icons.Play;

  return function AgentInspectorPanel({ workspace, asset }: { workspace: any; asset: any }) {
    const { t, locale } = usePluginI18n(ctx, zhFallback);
    const [latest, setLatest] = useState<AgentItemReviewRecord | null>(null);
    const [running, setRunning] = useState(false);

    const verdictLabels = useMemo<Record<AgentVerdict, string>>(
      () => ({
        approve: t("inspector.verdict.approve"),
        needs_review: t("inspector.verdict.needs_review"),
        reject: t("inspector.verdict.reject"),
      }),
      [locale, t],
    );

    const workspaceId = workspace?.id ?? "";
    const relPath = asset?.assetRef?.relPath ?? "";

    useEffect(() => {
      if (!workspaceId || !relPath) {
        setLatest(null);
        return;
      }
      let alive = true;
      const timer = window.setTimeout(() => {
        ctx.host
          .call("rpc", "agent.listItemReviews", { workspaceId, relPath, limit: 1 })
          .then((list: AgentItemReviewRecord[]) => {
            if (alive) setLatest((list || [])[0] ?? null);
          })
          .catch(() => {
            if (alive) setLatest(null);
          });
      }, 80);
      return () => {
        alive = false;
        window.clearTimeout(timer);
      };
    }, [workspaceId, relPath]);

    if (!workspace || !asset) return null;

    const handleQuickReview = async () => {
      setRunning(true);
      try {
        const [dataDir, cfg, prepared] = await Promise.all([
          ctx.host.getStorageDir(),
          ctx.host.call("rpc", "agent.getConfig", {}) as Promise<AgentGlobalConfig>,
          prepareAssetTargetPayload(ctx, workspace, asset),
        ]);
        const rec = await runAsyncAgentJob<AgentItemReviewRecord>(ctx, "agent.startSingle", {
          workspaceId: workspace.id,
          dataDir,
          ...prepared,
        });
        setLatest(rec);
        const hasReview = ctx.host.intents.canHandle("review.applyVerdict");
        await maybeAutoWriteback(ctx, workspace.id, rec, cfg.writebackMode, hasReview);
        ctx.host.toast(
          "success",
          pluginT(
            ctx,
            "inspector.toast.reviewDone",
            { verdict: pluginT(ctx, `inspector.verdict.${rec.verdict}`, undefined, zhFallback) },
            zhFallback,
          ),
        );
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "inspector.toast.reviewFailed", { error: String(err) }, zhFallback),
        );
      } finally {
        setRunning(false);
      }
    };

    return (
      <InspectorSection
        title={t("inspector.title")}
        right={
          latest ? (
            <StatusPill tone={VERDICT_TONES[latest.verdict]}>
              {verdictLabels[latest.verdict]}
            </StatusPill>
          ) : undefined
        }
      >
        <div className="flex flex-col gap-2">
          {latest ? (
            <>
              <p className="text-[11.5px] text-vx-ink-soft leading-relaxed">{latest.summary}</p>
              {latest.findings.length > 0 && (
                <ul className="list-disc pl-4 text-[11px] text-vx-ink-muted">
                  {latest.findings.slice(0, 3).map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              )}
              <div className="vx-mono text-[10px] text-vx-ink-muted">
                {latest.tool} · {latest.model} · {(latest.durationMs / 1000).toFixed(1)}s
              </div>
            </>
          ) : (
            <p className="text-[11px] text-vx-ink-muted">{t("inspector.empty")}</p>
          )}
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="primary"
              disabled={running}
              icon={Play ? <Play className="w-3 h-3" /> : undefined}
              onClick={() => void handleQuickReview()}
              className="flex-1"
            >
              {running ? t("inspector.reviewingBtn") : t("inspector.reviewNowBtn")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={Bot ? <Bot className="w-3 h-3" /> : undefined}
              onClick={() => ctx.host.focusView("workflow-agent")}
            >
              {t("inspector.consoleBtn")}
            </Button>
          </div>
        </div>
      </InspectorSection>
    );
  };
}
