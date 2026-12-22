import { useEffect, useState, useSyncExternalStore } from "react";
import { Copy, Download, Loader2, ScanText } from "lucide-react";
import { Button, InspectorSection, Select, StatusPill } from "@vexel/ui-kit";
import { usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type { AssetEntry, OcrImageResult, OcrModelVariant, OcrStatus, PluginContext } from "./types";
import { assetKeyOf, ocrStore } from "./ocrStore";

function useOcrSnapshot() {
  return useSyncExternalStore(ocrStore.subscribe, ocrStore.get);
}

let cachedLegacyModelsDir: string | null | undefined;
async function getLegacyModelsDir(ctx: PluginContext): Promise<string | undefined> {
  if (cachedLegacyModelsDir === undefined) {
    try {
      const base = await ctx.host.getStorageDir();
      if (base) {
        const sep = base.includes("\\") ? "\\" : "/";
        cachedLegacyModelsDir = `${base.replace(/[\\/]+$/, "")}${sep}models${sep}pp-ocrv5`;
      } else {
        cachedLegacyModelsDir = null;
      }
    } catch {
      cachedLegacyModelsDir = null;
    }
  }
  return cachedLegacyModelsDir || undefined;
}

export function OcrOverlay({
  ctx,
  asset,
  active,
}: {
  ctx: PluginContext;
  asset: AssetEntry;
  active: boolean;
}) {
  const { t } = usePluginI18n(ctx, zhFallback);
  const snap = useOcrSnapshot();
  const key = assetKeyOf(asset);
  const result = snap.ocrResultsMap[key];

  if (!active || !result || result.lines.length === 0) return null;

  return (
    <div className="absolute inset-0 z-25 pointer-events-none select-none">
      {result.lines.map((line, idx) => {
        const selected = snap.ocrSelectedIdx === idx;
        return (
          <button
            key={`${idx}-${line.text}`}
            type="button"
            style={{
              left: `${line.x * 100}%`,
              top: `${line.y * 100}%`,
              width: `${Math.max(0.01, line.w) * 100}%`,
              height: `${Math.max(0.01, line.h) * 100}%`,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={async (e) => {
              e.stopPropagation();
              ocrStore.patch({ ocrSelectedIdx: idx });
              try {
                await navigator.clipboard.writeText(line.text);
                ctx.host.toast("success", t("toast.copiedRecognized", { text: line.text }));
              } catch {
                // ignore
              }
            }}
            title={t("overlay.boxTooltip", {
              text: line.text,
              confidence: Math.round(line.confidence * 100),
            })}
            className={`absolute pointer-events-auto cursor-pointer border transition-colors ${
              selected
                ? "border-vx-studio bg-vx-studio/28 ring-1 ring-vx-studio"
                : "border-vx-warn/80 bg-vx-warn/14 hover:bg-vx-studio/22 hover:border-vx-studio"
            }`}
          />
        );
      })}
    </div>
  );
}

export function OcrInspector({
  ctx,
  asset,
}: {
  ctx: PluginContext;
  asset: AssetEntry | null;
}) {
  const { t } = usePluginI18n(ctx, zhFallback);
  const snap = useOcrSnapshot();
  const [activeToolId, setActiveToolId] = useState<string | null>(() =>
    ctx.host.contributions.getActiveCanvasToolId(),
  );

  useEffect(() => {
    const sub = ctx.host.contributions.subscribe(() => {
      setActiveToolId(ctx.host.contributions.getActiveCanvasToolId());
    });
    return () => sub.dispose();
  }, [ctx]);

  const isToolActive = activeToolId === "ocr";
  const key = asset ? assetKeyOf(asset) : "";
  const result = key ? snap.ocrResultsMap[key] ?? null : null;

  const refreshStatus = async (variant: OcrModelVariant) => {
    try {
      const legacyModelsDir = await getLegacyModelsDir(ctx);
      const st = await ctx.host.call<OcrStatus>("rpc", "ocr.status", {
        variant,
        legacyModelsDir,
      });
      ocrStore.patch({ ocrStatus: st, ocrError: null });
    } catch (err) {
      ocrStore.patch({ ocrError: String(err) });
    }
  };

  useEffect(() => {
    if (isToolActive) {
      void refreshStatus(snap.ocrVariant);
    }
  }, [isToolActive, snap.ocrVariant]);

  if (!asset || (asset.kind !== "image" && asset.kind !== "psd")) return null;
  if (!isToolActive && !result) return null;

  const handleDownloadModels = async () => {
    ocrStore.patch({ ocrDownloading: true, ocrError: null });
    ctx.host.toast("info", t("toast.downloadingModels", { variant: snap.ocrVariant }));
    try {
      const legacyModelsDir = await getLegacyModelsDir(ctx);
      const st = await ctx.host.call<OcrStatus>("rpc", "ocr.downloadModels", {
        variant: snap.ocrVariant,
        force: false,
        legacyModelsDir,
      });
      ocrStore.patch({ ocrStatus: st, ocrDownloading: false });
      ctx.host.toast("success", t("toast.modelsReady"));
    } catch (err) {
      ocrStore.patch({ ocrDownloading: false, ocrError: String(err) });
      ctx.host.toast("error", t("toast.downloadFailed", { error: String(err) }));
    }
  };

  const handleRecognize = async () => {
    ocrStore.patch({ ocrRunning: true, ocrError: null });
    try {
      const resolved = await ctx.host.call<{
        path: string;
        ext: string;
        isMaterializedPreview: boolean;
      }>("asset", "resolvePath", {
        workspaceId: asset.assetRef.workspaceId,
        relPath: asset.assetRef.relPath,
        sha256: asset.assetRef.locator.kind === "cas" ? asset.assetRef.locator.sha256 : undefined,
        materializePreview: true,
      });
      const legacyModelsDir = await getLegacyModelsDir(ctx);
      const res = await ctx.host.call<OcrImageResult>("rpc", "ocr.recognize", {
        filePath: resolved.path,
        extHint: resolved.ext,
        variant: snap.ocrVariant,
        legacyModelsDir,
      });
      ocrStore.setOcrResult(key, res);
      ocrStore.patch({ ocrRunning: false });
      ctx.host.toast(
        "success",
        t("toast.ocrComplete", { count: res.lines.length, ms: res.durationMs }),
      );
    } catch (err) {
      ocrStore.patch({ ocrRunning: false, ocrError: String(err) });
      ctx.host.toast("error", t("toast.ocrFailed", { error: String(err) }));
    }
  };

  const handleCopyAll = async () => {
    if (!result || result.lines.length === 0) return;
    try {
      await navigator.clipboard.writeText(result.lines.map((l) => l.text).join("\n"));
      ctx.host.toast("success", t("toast.copiedAll", { count: result.lines.length }));
    } catch (e) {
      ctx.host.toast("error", t("toast.copyFailed", { error: String(e) }));
    }
  };

  return (
    <InspectorSection
      title={t("inspector.sectionTitle")}
      right={
        snap.ocrStatus ? (
          <StatusPill tone={snap.ocrStatus.ready ? "approved" : "pending"}>
            {snap.ocrStatus.ready
              ? t("inspector.statusReady")
              : t("inspector.statusMissing", { count: snap.ocrStatus.missingFiles.length })}
          </StatusPill>
        ) : null
      }
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="text-vx-ink-soft">{t("inspector.variantLabel")}</span>
          <Select
            size="sm"
            value={snap.ocrVariant}
            onChange={(e) =>
              ocrStore.patch({ ocrVariant: e.target.value as OcrModelVariant })
            }
            className="vx-mono text-[10.5px]"
          >
            <option value="mobile">{t("inspector.variantMobile")}</option>
            <option value="server">{t("inspector.variantServer")}</option>
          </Select>
        </div>

        <div className="flex gap-1.5">
          {snap.ocrStatus && !snap.ocrStatus.ready ? (
            <Button
              size="sm"
              variant="primary"
              className="flex-1"
              disabled={snap.ocrDownloading}
              icon={
                snap.ocrDownloading ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Download className="w-3 h-3" />
                )
              }
              onClick={handleDownloadModels}
            >
              {snap.ocrDownloading ? t("inspector.downloadingBtn") : t("inspector.downloadBtn")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="studio"
              className="flex-1"
              disabled={snap.ocrRunning}
              icon={
                snap.ocrRunning ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <ScanText className="w-3 h-3" />
                )
              }
              onClick={handleRecognize}
            >
              {snap.ocrRunning ? t("inspector.runningBtn") : t("inspector.recognizeBtn")}
            </Button>
          )}
        </div>

        {snap.ocrError && (
          <div className="text-[11px] text-vx-danger break-all leading-snug">{snap.ocrError}</div>
        )}

        {result && (
          <div className="flex flex-col gap-1.5 pt-1">
            <div className="flex items-center justify-between text-[10.5px] vx-mono text-vx-ink-muted">
              <span>
                {t(result.tiled ? "inspector.resultSummaryTiled" : "inspector.resultSummary", {
                  count: result.lines.length,
                  ms: result.durationMs,
                })}
              </span>
              {result.lines.length > 0 && (
                <button
                  type="button"
                  onClick={handleCopyAll}
                  className="text-vx-studio hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                >
                  <Copy className="w-2.5 h-2.5" />
                  <span>{t("inspector.copyAll")}</span>
                </button>
              )}
            </div>

            {result.lines.length === 0 ? (
              <div className="text-[11px] text-vx-ink-muted">{t("inspector.noTextDetected")}</div>
            ) : (
              <div className="max-h-56 overflow-y-auto rounded-[6px] border border-vx-line bg-vx-ground p-1 flex flex-col gap-0.5">
                {result.lines.map((line, idx) => (
                  <button
                    key={`${idx}-${line.text}`}
                    type="button"
                    onClick={async () => {
                      ocrStore.patch({ ocrSelectedIdx: idx });
                      try {
                        await navigator.clipboard.writeText(line.text);
                        ctx.host.toast("success", t("toast.copiedLine", { text: line.text }));
                      } catch {
                        // ignore
                      }
                    }}
                    className={`w-full text-left px-2 py-1 rounded-[4px] flex items-center justify-between gap-2 text-[11px] cursor-pointer ${
                      snap.ocrSelectedIdx === idx
                        ? "bg-vx-studio/20 text-vx-ink"
                        : "text-vx-ink-soft hover:bg-white/[0.04] hover:text-vx-ink"
                    }`}
                  >
                    <span className="truncate select-text">{line.text}</span>
                    <span className="vx-mono text-[9.5px] text-vx-ink-muted shrink-0">
                      {Math.round(line.confidence * 100)}%
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </InspectorSection>
  );
}
