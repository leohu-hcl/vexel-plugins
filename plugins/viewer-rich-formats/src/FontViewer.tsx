import { useEffect, useId, useState } from "react";
import { AlertTriangle, Loader2, RotateCcw, Type } from "lucide-react";
import { Button, Input, Slider, StatusPill, ViewHeader } from "@vexel/ui-kit";
import { usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type { PluginContext, ViewerProps } from "./types";

const RAMP_SIZES = [12, 14, 18, 24, 36, 48];

export function FontViewer({ ctx, asset, streamUrl }: ViewerProps & { ctx: PluginContext }) {
  const { t } = usePluginI18n(ctx, zhFallback);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const familyName = `VexelPreviewFont_${uid}`;

  const defaultSpecimen = t("font.defaultSpecimen");
  const glyphSet = t("font.glyphSet");

  const [loading, setLoading] = useState(true);
  const [errorRaw, setErrorRaw] = useState<string | null>(null);
  const [customSampleText, setCustomSampleText] = useState<string | null>(null);
  const [fontSize, setFontSize] = useState(36);
  const [tracking, setTracking] = useState(0);
  const [darkPaper, setDarkPaper] = useState(true);

  const sampleText = customSampleText ?? defaultSpecimen;
  const fontUrl = streamUrl("raw", asset.assetRef);
  const fileName = asset.assetRef.relPath.split("/").pop() ?? asset.assetRef.relPath;

  useEffect(() => {
    let alive = true;
    let face: FontFace | null = null;
    setLoading(true);
    setErrorRaw(null);

    (async () => {
      try {
        face = new FontFace(familyName, `url("${fontUrl}")`);
        const loaded = await face.load();
        if (!alive) return;
        document.fonts.add(loaded);
        setLoading(false);
      } catch (err) {
        if (alive) {
          setErrorRaw(String(err));
          setLoading(false);
        }
      }
    })();

    return () => {
      alive = false;
      if (face) {
        try {
          document.fonts.delete(face);
        } catch {
          // ignore
        }
      }
    };
  }, [familyName, fontUrl]);

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-vx-ground overflow-hidden">
      {/* Toolbar */}
      <ViewHeader
        left={
          <>
            <Type className="w-4 h-4 text-vx-studio shrink-0" />
            <span className="text-[12.5px] font-medium text-vx-ink truncate">{fileName}</span>
            <StatusPill tone={errorRaw ? "lint" : loading ? "pending" : "approved"}>
              {errorRaw ? t("font.statusError") : loading ? t("font.statusLoading") : t("font.statusReady")}
            </StatusPill>
          </>
        }
        right={
          <div className="flex items-center gap-3 shrink-0 text-[11px] text-vx-ink-soft">
            <label className="inline-flex items-center gap-2">
              <span>{t("font.size")}</span>
              <Slider
                min={14}
                max={96}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="w-24"
              />
              <span className="vx-mono text-vx-ink w-10 text-right">{fontSize}px</span>
            </label>

            <label className="inline-flex items-center gap-2">
              <span>{t("font.tracking")}</span>
              <Slider
                min={-4}
                max={16}
                step={0.5}
                value={tracking}
                onChange={(e) => setTracking(Number(e.target.value))}
                className="w-20"
              />
              <span className="vx-mono text-vx-ink w-10 text-right">{tracking}px</span>
            </label>

            <Button size="sm" variant="secondary" onClick={() => setDarkPaper((v) => !v)}>
              {darkPaper ? t("font.lightPaper") : t("font.darkPaper")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<RotateCcw className="w-3.5 h-3.5" />}
              onClick={() => {
                setCustomSampleText(null);
                setFontSize(36);
                setTracking(0);
              }}
            >
              {t("font.reset")}
            </Button>
          </div>
        }
      />

      {/* Specimen Stage */}
      <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-5">
        <div className="max-w-4xl w-full mx-auto flex flex-col gap-4">
          <Input
            value={sampleText}
            onChange={(e) => setCustomSampleText(e.target.value)}
            placeholder={t("font.samplePlaceholder")}
            className="h-9 text-[12.5px]"
          />

          {loading ? (
            <div className="h-44 rounded-[8px] border border-vx-line bg-vx-surface flex items-center justify-center gap-2 text-[12px] text-vx-ink-soft">
              <Loader2 className="w-4 h-4 animate-spin text-vx-studio" />
              <span>{t("font.loadingGlyphs")}</span>
            </div>
          ) : errorRaw ? (
            <div className="h-44 rounded-[8px] border border-vx-danger/40 bg-vx-danger/10 flex flex-col items-center justify-center gap-2 p-4 text-center">
              <AlertTriangle className="w-5 h-5 text-vx-danger" />
              <div className="text-[12px] text-vx-ink">{t("font.loadFailed", { error: errorRaw })}</div>
            </div>
          ) : (
            <>
              {/* Hero Live Specimen */}
              <div
                className={`rounded-[8px] border p-6 transition-colors select-text ${
                  darkPaper
                    ? "border-vx-line-strong bg-vx-surface text-vx-ink"
                    : "border-black/15 bg-[#f4f5f7] text-[#111318]"
                }`}
              >
                <div
                  style={{
                    fontFamily: `"${familyName}", sans-serif`,
                    fontSize: `${fontSize}px`,
                    letterSpacing: `${tracking}px`,
                    lineHeight: 1.35,
                  }}
                  className="break-words"
                >
                  {sampleText || defaultSpecimen}
                </div>
              </div>

              {/* Multi-size Waterfall Ramp */}
              <div className="rounded-[8px] border border-vx-line bg-vx-rail p-4 flex flex-col gap-3">
                <div className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-vx-ink-muted">
                  {t("font.sizeWaterfall")}
                </div>
                {RAMP_SIZES.map((sz) => (
                  <div
                    key={sz}
                    className="flex items-baseline gap-4 border-b border-vx-line/60 pb-2 last:border-b-0 last:pb-0"
                  >
                    <span className="vx-mono text-[10.5px] text-vx-ink-muted w-10 shrink-0">
                      {sz}px
                    </span>
                    <div
                      style={{
                        fontFamily: `"${familyName}", sans-serif`,
                        fontSize: `${sz}px`,
                        letterSpacing: `${tracking}px`,
                      }}
                      className="text-vx-ink truncate flex-1 select-text"
                    >
                      {sampleText || defaultSpecimen}
                    </div>
                  </div>
                ))}
              </div>

              {/* Character Matrix */}
              <div className="rounded-[8px] border border-vx-line bg-vx-rail p-4 flex flex-col gap-2">
                <div className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-vx-ink-muted">
                  {t("font.characterSet")}
                </div>
                <div
                  style={{
                    fontFamily: `"${familyName}", sans-serif`,
                    fontSize: "20px",
                    lineHeight: 1.7,
                  }}
                  className="text-vx-ink-soft tracking-wide break-words select-text"
                >
                  {glyphSet}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
