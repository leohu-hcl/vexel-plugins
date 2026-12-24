import { useEffect, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Button, InspectorSection, StatusPill } from "@vexel/ui-kit";
import { usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type { InspectorPanelProps, LintIssue, PluginContext } from "./types";

export function makeLintInspectorPanel(ctx: PluginContext) {
  return function LintInspectorPanel({ workspace, asset }: InspectorPanelProps) {
    const { t } = usePluginI18n(ctx, zhFallback);
    const [loading, setLoading] = useState(false);
    const [skipped, setSkipped] = useState(false);
    const [issues, setIssues] = useState<LintIssue[]>([]);
    const seqRef = useRef(0);

    const workspaceId = workspace?.id ?? "";
    const relPath = asset?.assetRef.relPath ?? "";

    useEffect(() => {
      if (!workspaceId || !asset || !relPath) {
        seqRef.current += 1;
        setIssues([]);
        setSkipped(false);
        return;
      }
      const seq = ++seqRef.current;
      const timer = window.setTimeout(() => {
        setLoading(true);
        (async () => {
          try {
            let sourcePath: string | null = null;
            if (asset.assetRef.locator?.kind === "disk") {
              sourcePath = asset.assetRef.locator.absPath;
            } else {
              try {
                const resolved = await ctx.host.call("asset", "resolvePath", {
                  assetRef: asset.assetRef,
                });
                sourcePath = resolved?.absPath ?? null;
              } catch {
                sourcePath = null;
              }
            }
            const res = await ctx.host.call("rpc", "lint.checkSingle", {
              workspaceId,
              item: {
                change: "live",
                contentHash: asset.assetRef.contentHash ?? "",
                sourcePath,
                asset,
              },
            });
            if (seq !== seqRef.current) return;
            setSkipped(Boolean(res?.skipped));
            setIssues(Array.isArray(res?.issues) ? res.issues : []);
          } catch {
            if (seq !== seqRef.current) return;
            setIssues([]);
          } finally {
            if (seq === seqRef.current) setLoading(false);
          }
        })();
      }, 120);

      return () => window.clearTimeout(timer);
    }, [workspaceId, relPath, asset?.sizeBytes, asset?.modifiedMs]);

    if (!workspace || !asset) return null;

    const hasError = issues.some((i) => i.severity === "error");
    const hasWarn = issues.some((i) => i.severity === "warning");
    const pillTone = skipped
      ? "neutral"
      : hasError
        ? "rejected"
        : hasWarn
          ? "pending"
          : issues.length > 0
            ? "neutral"
            : "approved";
    const pillText = loading
      ? t("inspector.checking")
      : skipped
        ? t("inspector.skipped")
        : issues.length === 0
          ? t("inspector.passed")
          : t("inspector.issueCount", { count: issues.length });

    return (
      <InspectorSection
        title={t("inspector.title")}
        right={<StatusPill tone={pillTone}>{pillText}</StatusPill>}
      >
        <div className="flex flex-col gap-2">
          {issues.length === 0 ? (
            <div className="text-[11.5px] text-vx-ink-muted">
              {skipped ? t("inspector.skippedHint") : t("inspector.passedHint")}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {issues.map((iss, idx) => (
                <div
                  key={`${iss.ruleCode}-${idx}`}
                  className="p-2 rounded-[6px] border border-vx-line bg-vx-surface text-[11px]"
                >
                  <div className="flex items-center gap-1.5">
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
                  </div>
                  <div className="text-vx-ink mt-1">{iss.message}</div>
                  <div className="text-vx-ink-muted mt-0.5">{iss.detail}</div>
                </div>
              ))}
            </div>
          )}

          <Button
            size="sm"
            variant="ghost"
            icon={<ShieldCheck className="w-3 h-3" />}
            onClick={() => ctx.host.focusView("tools-lint")}
          >
            {t("inspector.openWorkbenchBtn")}
          </Button>
        </div>
      </InspectorSection>
    );
  };
}
