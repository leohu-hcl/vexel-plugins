import { Film, Layers } from "lucide-react";
import { bindPluginText } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type { CanvasToolOverlayProps, InspectorPanelProps, PluginContext, ViewerProps } from "./types";
import { FontViewer } from "./FontViewer";
import { AudioViewer, TextCodeViewer, VideoViewer } from "./MediaAndTextViewers";
import { PsdInspectorPanel } from "./PsdInspectorPanel";
import { SequencePlayerOverlay } from "./SequencePlayerOverlay";

async function ensureSharedIcons() {
  const win = window as any;
  if (!win.__VEXEL_SHARED_ICONS__ && win.__VEXEL_SHARED__?.loadIcons) {
    try {
      win.__VEXEL_SHARED_ICONS__ = await win.__VEXEL_SHARED__.loadIcons();
    } catch {
      // Fallback gracefully if icon chunk fails
    }
  }
}

const viewerRichFormatsPlugin = {
  async activate(ctx: PluginContext) {
    await ensureSharedIcons();

    ctx.registerViewer({
      id: "rich-font",
      title: bindPluginText(ctx, "viewers.font", zhFallback),
      extensions: ["ttf", "otf", "woff", "woff2"],
      priority: 90,
      Component: (props: ViewerProps) => <FontViewer {...props} ctx={ctx} />,
    });

    ctx.registerViewer({
      id: "rich-audio",
      title: bindPluginText(ctx, "viewers.audio", zhFallback),
      extensions: ["mp3", "wav", "ogg"],
      priority: 90,
      Component: (props: ViewerProps) => <AudioViewer {...props} ctx={ctx} />,
    });

    ctx.registerViewer({
      id: "rich-video",
      title: bindPluginText(ctx, "viewers.video", zhFallback),
      extensions: ["mp4", "webm", "mov"],
      priority: 90,
      Component: (props: ViewerProps) => <VideoViewer {...props} ctx={ctx} />,
    });

    ctx.registerViewer({
      id: "rich-text",
      title: bindPluginText(ctx, "viewers.text", zhFallback),
      extensions: ["json", "txt", "md", "meta", "yaml", "yml", "xml", "mat", "asset"],
      priority: 60,
      Component: (props: ViewerProps) => <TextCodeViewer {...props} ctx={ctx} />,
    });

    ctx.registerInspectorPanel({
      id: "psd-layers",
      title: bindPluginText(ctx, "inspector.psdLayers", zhFallback),
      icon: <Layers className="w-3.5 h-3.5 text-vx-studio" />,
      order: 20,
      when: (asset: any) => asset?.kind === "psd",
      emptyHint: bindPluginText(ctx, "inspector.psdEmptyHint", zhFallback),
      Component: (props: InspectorPanelProps) => <PsdInspectorPanel {...props} ctx={ctx} />,
    });

    ctx.registerCanvasTool({
      id: "sequence-player",
      title: bindPluginText(ctx, "tools.sequencePlayer", zhFallback),
      shortcut: "f",
      order: 40,
      layer: "stage",
      capturesArrowKeys: true,
      icon: <Film className="w-3.5 h-3.5" />,
      when: (asset: any) => asset.kind === "image",
      Overlay: (props: CanvasToolOverlayProps) => <SequencePlayerOverlay {...props} ctx={ctx} />,
    });
  },
};

export default viewerRichFormatsPlugin;
