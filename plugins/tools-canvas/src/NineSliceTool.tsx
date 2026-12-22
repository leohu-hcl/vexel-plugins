import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Copy, Expand, Grid3X3, Link2, Unlink2, Wand2 } from "lucide-react";
import { Button, InspectorSection, NumericField } from "@vexel/ui-kit";
import { usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type { CanvasToolOverlayProps, InspectorPanelProps, PluginContext } from "./types";
import {
  applyNineSliceEdgeChange,
  assetKeyOf,
  autoDetectNineSliceFromImage,
  canvasToolsStore,
  clampNineSlice,
  defaultNineSliceForSize,
  formatUnityNineSlice,
  type NineSliceEdge,
  type NineSliceGuides,
  type NineSliceSymmetry,
} from "./canvasToolsStore";

function useToolsSnapshot() {
  return useSyncExternalStore(canvasToolsStore.subscribe, canvasToolsStore.get);
}

/** Interactive magenta (#ff4d8d) 9-slice guide overlay pinned 1:1 to image bounds. */
export function NineSliceOverlay({
  ctx,
  asset,
  active,
  naturalWidth,
  naturalHeight,
  imageEl,
}: CanvasToolOverlayProps & { ctx: PluginContext }) {
  const snap = useToolsSnapshot();
  const layerRef = useRef<HTMLDivElement | null>(null);
  const [draggingEdge, setDraggingEdge] = useState<NineSliceEdge | null>(null);
  const key = assetKeyOf(asset);

  // Publish live image element ref so Inspector actions (auto-detect, stretch preview) can read pixels
  useEffect(() => {
    if (imageEl) {
      canvasToolsStore.patch({ activeImageEl: imageEl, activeImageKey: key });
    }
  }, [imageEl, key]);

  // Hydrate persisted 9-slice guides from isolated plugin KV store
  useEffect(() => {
    if (!active) return;
    let alive = true;
    ctx.host
      .call<NineSliceGuides | null>("kv", "get", { key: `nineslice:${key}` })
      .then((saved) => {
        if (!alive) return;
        if (saved && typeof saved.left === "number") {
          canvasToolsStore.setNineSlice(
            key,
            clampNineSlice(saved, naturalWidth || 128, naturalHeight || 128),
          );
        } else if (!canvasToolsStore.get().nineSliceMap[key]) {
          canvasToolsStore.setNineSlice(
            key,
            defaultNineSliceForSize(naturalWidth || 128, naturalHeight || 128),
          );
        }
      })
      .catch(() => {
        if (alive && !canvasToolsStore.get().nineSliceMap[key]) {
          canvasToolsStore.setNineSlice(
            key,
            defaultNineSliceForSize(naturalWidth || 128, naturalHeight || 128),
          );
        }
      });
    return () => {
      alive = false;
    };
  }, [active, ctx, key, naturalWidth, naturalHeight]);

  if (!active || naturalWidth <= 0 || naturalHeight <= 0) return null;

  const guides =
    snap.nineSliceMap[key] ?? defaultNineSliceForSize(naturalWidth, naturalHeight);

  const leftPct = (guides.left / naturalWidth) * 100;
  const rightPct = (guides.right / naturalWidth) * 100;
  const topPct = (guides.top / naturalHeight) * 100;
  const bottomPct = (guides.bottom / naturalHeight) * 100;

  const startDrag = (edge: NineSliceEdge) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setDraggingEdge(edge);

    const updateFromClient = (clientX: number, clientY: number, altKey: boolean, shiftKey: boolean) => {
      const rect = layerRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const curGuides =
        canvasToolsStore.get().nineSliceMap[key] ??
        defaultNineSliceForSize(naturalWidth, naturalHeight);
      const baseSym = canvasToolsStore.get().nineSliceSymmetry;
      const effSym: NineSliceSymmetry = altKey ? "free" : shiftKey ? "hv" : baseSym;

      let rawPx = 0;
      if (edge === "left") {
        rawPx = ((clientX - rect.left) / rect.width) * naturalWidth;
      } else if (edge === "right") {
        rawPx = ((rect.right - clientX) / rect.width) * naturalWidth;
      } else if (edge === "top") {
        rawPx = ((clientY - rect.top) / rect.height) * naturalHeight;
      } else {
        rawPx = ((rect.bottom - clientY) / rect.height) * naturalHeight;
      }
      const next = applyNineSliceEdgeChange(
        curGuides,
        edge,
        rawPx,
        naturalWidth,
        naturalHeight,
        effSym,
      );
      canvasToolsStore.setNineSlice(key, next);
    };

    const onMove = (ev: PointerEvent) => {
      updateFromClient(ev.clientX, ev.clientY, ev.altKey, ev.shiftKey);
    };
    const onUp = () => {
      setDraggingEdge(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const finalGuides = canvasToolsStore.get().nineSliceMap[key];
      if (finalGuides) {
        void ctx.host.call("kv", "set", { key: `nineslice:${key}`, value: finalGuides });
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div ref={layerRef} className="absolute inset-0 z-20 pointer-events-none select-none">
      {/* Subtle shaded center stretch region */}
      <div
        style={{
          left: `${leftPct}%`,
          right: `${rightPct}%`,
          top: `${topPct}%`,
          bottom: `${bottomPct}%`,
        }}
        className="absolute bg-[#ff4d8d]/10 border border-[#ff4d8d]/35"
      />

      {/* Left Guide */}
      <div
        style={{ left: `${leftPct}%` }}
        onPointerDown={startDrag("left")}
        className="absolute top-0 bottom-0 -translate-x-1/2 w-3 pointer-events-auto cursor-ew-resize flex justify-center group"
      >
        <div
          className={`w-[1.5px] h-full ${
            draggingEdge === "left" ? "bg-[#ff4d8d] w-[2px]" : "bg-[#ff4d8d]/85 group-hover:bg-[#ff4d8d]"
          }`}
        />
      </div>

      {/* Right Guide */}
      <div
        style={{ right: `${rightPct}%` }}
        onPointerDown={startDrag("right")}
        className="absolute top-0 bottom-0 translate-x-1/2 w-3 pointer-events-auto cursor-ew-resize flex justify-center group"
      >
        <div
          className={`w-[1.5px] h-full ${
            draggingEdge === "right" ? "bg-[#ff4d8d] w-[2px]" : "bg-[#ff4d8d]/85 group-hover:bg-[#ff4d8d]"
          }`}
        />
      </div>

      {/* Top Guide */}
      <div
        style={{ top: `${topPct}%` }}
        onPointerDown={startDrag("top")}
        className="absolute left-0 right-0 -translate-y-1/2 h-3 pointer-events-auto cursor-ns-resize flex items-center group"
      >
        <div
          className={`h-[1.5px] w-full ${
            draggingEdge === "top" ? "bg-[#ff4d8d] h-[2px]" : "bg-[#ff4d8d]/85 group-hover:bg-[#ff4d8d]"
          }`}
        />
      </div>

      {/* Bottom Guide */}
      <div
        style={{ bottom: `${bottomPct}%` }}
        onPointerDown={startDrag("bottom")}
        className="absolute left-0 right-0 translate-y-1/2 h-3 pointer-events-auto cursor-ns-resize flex items-center group"
      >
        <div
          className={`h-[1.5px] w-full ${
            draggingEdge === "bottom" ? "bg-[#ff4d8d] h-[2px]" : "bg-[#ff4d8d]/85 group-hover:bg-[#ff4d8d]"
          }`}
        />
      </div>
    </div>
  );
}

/** Live 9-patch stretch preview canvas rendered inside the Inspector when toggled on. */
function NineSliceStretchPreview({
  img,
  guides,
  t,
}: {
  img: HTMLImageElement | null;
  guides: NineSliceGuides;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const cvsRef = useRef<HTMLCanvasElement | null>(null);
  const [targetW, setTargetW] = useState(220);
  const [targetH, setTargetH] = useState(96);

  useEffect(() => {
    const cvs = cvsRef.current;
    if (!cvs || !img || !img.naturalWidth || !img.naturalHeight) return;
    const c = cvs.getContext("2d");
    if (!c) return;

    const sw = img.naturalWidth;
    const sh = img.naturalHeight;
    const l = Math.min(guides.left, sw - 1);
    const r = Math.min(guides.right, sw - l);
    const t = Math.min(guides.top, sh - 1);
    const b = Math.min(guides.bottom, sh - t);
    const cw = Math.max(0, sw - l - r);
    const ch = Math.max(0, sh - t - b);

    const dw = Math.max(l + r + 2, targetW);
    const dh = Math.max(t + b + 2, targetH);
    cvs.width = dw;
    cvs.height = dh;
    c.clearRect(0, 0, dw, dh);

    const dMidW = Math.max(0, dw - l - r);
    const dMidH = Math.max(0, dh - t - b);

    const drawPart = (
      sx: number,
      sy: number,
      pw: number,
      ph: number,
      dx: number,
      dy: number,
      tw: number,
      th: number,
    ) => {
      if (pw > 0 && ph > 0 && tw > 0 && th > 0) {
        c.drawImage(img, sx, sy, pw, ph, dx, dy, tw, th);
      }
    };

    // Top row
    drawPart(0, 0, l, t, 0, 0, l, t);
    drawPart(l, 0, cw, t, l, 0, dMidW, t);
    drawPart(sw - r, 0, r, t, dw - r, 0, r, t);
    // Middle row
    drawPart(0, t, l, ch, 0, t, l, dMidH);
    drawPart(l, t, cw, ch, l, t, dMidW, dMidH);
    drawPart(sw - r, t, r, ch, dw - r, t, r, dMidH);
    // Bottom row
    drawPart(0, sh - b, l, b, 0, dh - b, l, b);
    drawPart(l, sh - b, cw, b, l, dh - b, dMidW, b);
    drawPart(sw - r, sh - b, r, b, dw - r, dh - b, r, b);
  }, [img, guides, targetW, targetH]);

  return (
    <div className="rounded-[6px] border border-vx-line bg-vx-ground p-2 flex flex-col gap-2">
      <div className="flex items-center justify-between text-[10.5px] text-vx-ink-muted vx-mono">
        <span>{t("nineSlice.stretchPreviewTitle")}</span>
        <span>
          {targetW}×{targetH}
        </span>
      </div>
      <div className="vx-checkerboard rounded-[4px] p-2 flex items-center justify-center overflow-hidden min-h-[112px]">
        <canvas ref={cvsRef} className="max-w-full max-h-[120px] object-contain" />
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <NumericField
          prefix="W"
          value={targetW}
          min={32}
          max={420}
          title={t("nineSlice.stretchWidthTitle")}
          onChange={(v) => setTargetW(Math.max(32, Math.min(420, Number(v) || 32)))}
        />
        <NumericField
          prefix="H"
          value={targetH}
          min={32}
          max={240}
          title={t("nineSlice.stretchHeightTitle")}
          onChange={(v) => setTargetH(Math.max(32, Math.min(240, Number(v) || 32)))}
        />
      </div>
    </div>
  );
}

export function NineSliceInspector({
  ctx,
  asset,
}: InspectorPanelProps & { ctx: PluginContext }) {
  const { t } = usePluginI18n(ctx, zhFallback);
  const snap = useToolsSnapshot();
  const [activeToolId, setActiveToolId] = useState<string | null>(() =>
    ctx.host.contributions.getActiveCanvasToolId(),
  );

  useEffect(() => {
    const sub = ctx.host.contributions.subscribe(() => {
      setActiveToolId(ctx.host.contributions.getActiveCanvasToolId());
    });
    return () => sub.dispose();
  }, [ctx]);

  if (!asset || (asset.kind !== "image" && asset.kind !== "psd")) return null;
  const key = assetKeyOf(asset);
  const isToolActive = activeToolId === "nine-slice";
  const hasSaved = Boolean(snap.nineSliceMap[key]);
  if (!isToolActive && !hasSaved) return null;

  const w = snap.activeImageKey === key && snap.activeImageEl?.naturalWidth
    ? snap.activeImageEl.naturalWidth
    : asset.width ?? 128;
  const h = snap.activeImageKey === key && snap.activeImageEl?.naturalHeight
    ? snap.activeImageEl.naturalHeight
    : asset.height ?? 128;

  const guides = snap.nineSliceMap[key] ?? defaultNineSliceForSize(w, h);
  const sym = snap.nineSliceSymmetry;

  const updateEdge = (edge: NineSliceEdge, val: number) => {
    const next = applyNineSliceEdgeChange(guides, edge, val, w, h, sym);
    canvasToolsStore.setNineSlice(key, next);
    void ctx.host.call("kv", "set", { key: `nineslice:${key}`, value: next });
  };

  const cycleSymmetry = () => {
    const next: NineSliceSymmetry = sym === "hv" ? "all" : sym === "all" ? "free" : "hv";
    canvasToolsStore.patch({ nineSliceSymmetry: next });
  };

  const handleAutoDetect = () => {
    if (snap.activeImageKey !== key || !snap.activeImageEl) {
      ctx.host.toast("info", t("nineSlice.toast.openInStageFirst"));
      return;
    }
    const res = autoDetectNineSliceFromImage(snap.activeImageEl);
    if (!res) {
      ctx.host.toast("error", t("nineSlice.toast.readPixelsFailed"));
      return;
    }
    canvasToolsStore.setNineSlice(key, res.guides);
    void ctx.host.call("kv", "set", { key: `nineslice:${key}`, value: res.guides });
    ctx.host.toast(
      "success",
      res.confident
        ? t("nineSlice.toast.autoDetectConfident")
        : t("nineSlice.toast.autoDetectFallback"),
    );
  };

  const handleCopyUnity = async () => {
    const text = formatUnityNineSlice(guides);
    try {
      await navigator.clipboard.writeText(text);
      ctx.host.toast("success", t("nineSlice.toast.copiedUnity", { value: text }));
    } catch (e) {
      ctx.host.toast("error", t("nineSlice.toast.copyFailed", { error: String(e) }));
    }
  };

  return (
    <InspectorSection
      title={t("nineSlice.sectionTitle")}
      right={
        <span className="vx-mono text-[10px] text-[#ff8ab5]">
          {t("nineSlice.centerSize", {
            width: Math.max(0, w - guides.left - guides.right),
            height: Math.max(0, h - guides.top - guides.bottom),
          })}
        </span>
      }
    >
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-2 gap-1.5">
          <NumericField
            prefix="L"
            value={guides.left}
            min={0}
            max={w}
            title={t("nineSlice.edgeLeftTitle")}
            onChange={(v) => updateEdge("left", Number(v) || 0)}
          />
          <NumericField
            prefix="B"
            value={guides.bottom}
            min={0}
            max={h}
            title={t("nineSlice.edgeBottomTitle")}
            onChange={(v) => updateEdge("bottom", Number(v) || 0)}
          />
          <NumericField
            prefix="R"
            value={guides.right}
            min={0}
            max={w}
            title={t("nineSlice.edgeRightTitle")}
            onChange={(v) => updateEdge("right", Number(v) || 0)}
          />
          <NumericField
            prefix="T"
            value={guides.top}
            min={0}
            max={h}
            title={t("nineSlice.edgeTopTitle")}
            onChange={(v) => updateEdge("top", Number(v) || 0)}
          />
        </div>

        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            icon={
              sym === "hv" ? (
                <Link2 className="w-3 h-3 text-[#ff8ab5]" />
              ) : sym === "all" ? (
                <Grid3X3 className="w-3 h-3 text-[#ff8ab5]" />
              ) : (
                <Unlink2 className="w-3 h-3" />
              )
            }
            onClick={cycleSymmetry}
          >
            {sym === "hv"
              ? t("nineSlice.symmetry.hv")
              : sym === "all"
                ? t("nineSlice.symmetry.all")
                : t("nineSlice.symmetry.free")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Wand2 className="w-3 h-3 text-vx-studio" />}
            onClick={handleAutoDetect}
          >
            {t("nineSlice.autoDetect")}
          </Button>
          <Button
            size="sm"
            variant={snap.nineSlicePreviewOpen ? "studio" : "secondary"}
            icon={<Expand className="w-3 h-3" />}
            onClick={() =>
              canvasToolsStore.patch({ nineSlicePreviewOpen: !snap.nineSlicePreviewOpen })
            }
          >
            {t("nineSlice.stretchPreview")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Copy className="w-3 h-3" />}
            onClick={handleCopyUnity}
          >
            {t("nineSlice.copyUnity")}
          </Button>
        </div>

        {snap.nineSlicePreviewOpen && (
          <NineSliceStretchPreview
            img={snap.activeImageKey === key ? snap.activeImageEl : null}
            guides={guides}
            t={t}
          />
        )}
      </div>
    </InspectorSection>
  );
}
