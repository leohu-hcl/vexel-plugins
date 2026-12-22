import { useEffect, useMemo, useRef, useState } from "react";
import {
  Braces,
  Check,
  Copy,
  FileCode2,
  Film,
  Loader2,
  Music,
  Search,
  SkipBack,
  SkipForward,
} from "lucide-react";
import { Button, Input, StatusPill } from "@vexel/ui-kit";
import { usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type { PluginContext, ViewerProps } from "./types";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AudioViewer({ ctx, asset, streamUrl }: ViewerProps & { ctx: PluginContext }) {
  const { t } = usePluginI18n(ctx, zhFallback);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [duration, setDuration] = useState<number | null>(null);

  const src = streamUrl("raw", asset.assetRef);
  const fileName = asset.assetRef.relPath.split("/").pop() ?? asset.assetRef.relPath;

  useEffect(() => {
    const audio = audioRef.current;
    const canvas = canvasRef.current;
    if (!audio || !canvas) return;

    let rafId = 0;
    let audioCtx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;

    const startViz = () => {
      try {
        if (!audioCtx) {
          audioCtx = new AudioContext();
          const source = audioCtx.createMediaElementSource(audio);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 128;
          source.connect(analyser);
          analyser.connect(audioCtx.destination);
        }
        if (audioCtx.state === "suspended") void audioCtx.resume();
      } catch {
        return;
      }

      const data = new Uint8Array(analyser!.frequencyBinCount);
      const draw = () => {
        if (!analyser || !canvas) return;
        const c = canvas.getContext("2d");
        if (!c) return;
        analyser.getByteFrequencyData(data);
        const w = canvas.width;
        const h = canvas.height;
        c.clearRect(0, 0, w, h);
        const barW = Math.max(3, Math.floor(w / data.length) - 2);
        for (let i = 0; i < data.length; i++) {
          const val = data[i] / 255;
          const bh = Math.max(2, val * (h - 12));
          c.fillStyle = val > 0.65 ? "#0d99ff" : "#5e6ad2";
          c.fillRect(i * (barW + 2), h - bh, barW, bh);
        }
        if (!audio.paused) rafId = requestAnimationFrame(draw);
      };
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(draw);
    };

    audio.addEventListener("play", startViz);
    return () => {
      audio.removeEventListener("play", startViz);
      cancelAnimationFrame(rafId);
      void audioCtx?.close();
    };
  }, [src]);

  return (
    <div className="flex-1 flex items-center justify-center p-8 bg-vx-ground">
      <div className="w-full max-w-[560px] rounded-[10px] border border-vx-line-strong bg-vx-rail p-6 flex flex-col gap-5 shadow-[0_16px_40px_rgba(0,0,0,0.45)]">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-[8px] bg-vx-accent/18 border border-vx-accent/40 flex items-center justify-center shrink-0">
              <Music className="w-4 h-4 text-[#a5b0ff]" />
            </div>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-vx-ink truncate">{fileName}</div>
              <div className="vx-mono text-[11px] text-vx-ink-muted">
                {asset.mimeType} · {formatBytes(asset.sizeBytes)}
                {duration != null ? ` · ${duration.toFixed(2)}s` : ""}
              </div>
            </div>
          </div>
          <StatusPill tone="synced">{t("audio.badge")}</StatusPill>
        </div>

        <div className="h-28 rounded-[6px] border border-vx-line bg-vx-ground px-3 py-2 flex items-end overflow-hidden">
          <canvas ref={canvasRef} width={500} height={96} className="w-full h-full block" />
        </div>

        <audio
          ref={audioRef}
          src={src}
          crossOrigin="anonymous"
          controls
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
          className="w-full"
        />
      </div>
    </div>
  );
}

export function VideoViewer({ ctx, asset, streamUrl }: ViewerProps & { ctx: PluginContext }) {
  const { t } = usePluginI18n(ctx, zhFallback);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [rate, setRate] = useState(1);
  const [meta, setMeta] = useState<{ w: number; h: number; dur: number } | null>(null);

  const src = streamUrl("raw", asset.assetRef);
  const fileName = asset.assetRef.relPath.split("/").pop() ?? asset.assetRef.relPath;

  const setPlaybackRate = (next: number) => {
    setRate(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  };

  const stepFrame = (deltaFrames: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + deltaFrames / 30));
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-vx-ground overflow-hidden">
      <div className="h-10 px-4 bg-vx-rail border-b border-vx-line-strong flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Film className="w-4 h-4 text-vx-studio shrink-0" />
          <span className="text-[12px] font-medium text-vx-ink truncate">{fileName}</span>
          {meta && (
            <span className="vx-mono text-[11px] text-vx-ink-muted">
              {meta.w}×{meta.h} · {meta.dur.toFixed(2)}s
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            icon={<SkipBack className="w-3 h-3" />}
            onClick={() => stepFrame(-1)}
          >
            {t("video.prevFrame")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<SkipForward className="w-3 h-3" />}
            onClick={() => stepFrame(1)}
          >
            {t("video.nextFrame")}
          </Button>
          {[0.5, 1, 1.5, 2].map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setPlaybackRate(r)}
              className={`h-6 px-2 rounded-[6px] border vx-mono text-[10.5px] cursor-pointer transition-colors ${
                rate === r
                  ? "bg-vx-studio/20 border-vx-studio/50 text-[#8fd3ff]"
                  : "bg-vx-surface border-vx-line text-vx-ink-soft hover:text-vx-ink"
              }`}
            >
              {r}x
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 flex items-center justify-center p-6 bg-[#060708]">
        <video
          ref={videoRef}
          src={src}
          controls
          loop
          playsInline
          onLoadedMetadata={(e) =>
            setMeta({
              w: e.currentTarget.videoWidth,
              h: e.currentTarget.videoHeight,
              dur: e.currentTarget.duration,
            })
          }
          className="max-w-full max-h-full rounded-none border border-vx-line-strong"
        />
      </div>
    </div>
  );
}

export function TextCodeViewer({ ctx, asset, streamUrl }: ViewerProps & { ctx: PluginContext }) {
  const { t, formatNumber } = usePluginI18n(ctx, zhFallback);
  const [content, setContent] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [errorRaw, setErrorRaw] = useState<string | null>(null);
  const [prettyJson, setPrettyJson] = useState(true);
  const [filter, setFilter] = useState("");
  const [copied, setCopied] = useState(false);

  const fileName = asset.assetRef.relPath.split("/").pop() ?? asset.assetRef.relPath;
  const isJson = fileName.toLowerCase().endsWith(".json");

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setErrorRaw(null);

    (async () => {
      try {
        const res = await ctx.host.call<{ text?: string }>("fs", "readText", {
          workspaceId: asset.assetRef.workspaceId,
          relPath: asset.assetRef.relPath,
        });
        if (alive && typeof res?.text === "string") {
          setContent(res.text);
          setLoading(false);
          return;
        }
        const resp = await fetch(streamUrl("raw", asset.assetRef));
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const text = await resp.text();
        if (alive) {
          setContent(text);
          setLoading(false);
        }
      } catch (err) {
        if (alive) {
          setErrorRaw(String(err));
          setLoading(false);
        }
      }
    })();

    return () => {
      alive = false;
    };
  }, [asset, ctx, streamUrl]);

  const formatted = useMemo(() => {
    if (isJson && prettyJson && content.trim()) {
      try {
        return JSON.stringify(JSON.parse(content), null, 2);
      } catch {
        return content;
      }
    }
    return content;
  }, [content, isJson, prettyJson]);

  const lines = useMemo(() => {
    const all = formatted.split(/\r?\n/);
    const q = filter.trim().toLowerCase();
    return all
      .map((line, idx) => ({ no: idx + 1, line }))
      .filter((row) => (!q ? true : row.line.toLowerCase().includes(q)));
  }, [formatted, filter]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      ctx.host.toast("success", t("text.copiedToast"));
      setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      ctx.host.toast("error", t("text.copyFailedToast", { error: String(e) }));
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-vx-ground overflow-hidden">
      <div className="h-10 px-3 bg-vx-rail border-b border-vx-line-strong flex items-center justify-between gap-2 shrink-0 pr-32">
        <div className="flex items-center gap-2 min-w-0">
          <FileCode2 className="w-4 h-4 text-vx-studio shrink-0" />
          <span className="text-[12px] font-medium text-vx-ink truncate">{fileName}</span>
          <span className="vx-mono text-[10.5px] text-vx-ink-muted">
            {t("text.lineCount", { count: lines.length })} · {formatBytes(asset.sizeBytes)}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="relative">
            <Search className="w-3 h-3 text-vx-ink-muted absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t("text.filterPlaceholder")}
              className="h-6 pl-7 w-40 text-[11px]"
            />
          </div>

          {isJson && (
            <Button
              size="sm"
              variant={prettyJson ? "studio" : "secondary"}
              icon={<Braces className="w-3 h-3" />}
              onClick={() => setPrettyJson((v) => !v)}
            >
              {t("text.formatJson")}
            </Button>
          )}

          <Button
            size="sm"
            variant="secondary"
            icon={copied ? <Check className="w-3 h-3 text-vx-ok" /> : <Copy className="w-3 h-3" />}
            onClick={handleCopy}
          >
            {copied ? t("text.copied") : t("text.copy")}
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="flex-1 flex items-center justify-center gap-2 text-[12px] text-vx-ink-soft">
          <Loader2 className="w-4 h-4 animate-spin text-vx-studio" />
          <span>{t("text.loading")}</span>
        </div>
      ) : errorRaw ? (
        <div className="flex-1 flex items-center justify-center text-[12px] text-vx-danger p-6">
          {t("text.readFailed", { error: errorRaw })}
        </div>
      ) : (
        <div className="flex-1 overflow-auto p-3 vx-mono text-[11.5px] leading-[1.6] select-text">
          {lines.slice(0, 4000).map((row) => (
            <div key={row.no} className="flex gap-3 hover:bg-white/[0.03] px-1 rounded-[3px]">
              <span className="w-10 text-right text-vx-ink-muted select-none shrink-0">
                {row.no}
              </span>
              <span className="text-vx-ink whitespace-pre-wrap break-all">{row.line || " "}</span>
            </div>
          ))}
          {lines.length > 4000 && (
            <div className="py-3 text-center text-vx-ink-muted">
              {t("text.truncated", { limit: formatNumber(4000), total: formatNumber(lines.length) })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
