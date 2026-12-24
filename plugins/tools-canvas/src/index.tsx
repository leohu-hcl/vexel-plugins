import { Grid3X3, MapPin } from "lucide-react";
import { bindPluginText } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import { AnnotationInspector, AnnotationOverlay } from "./AnnotationTool";
import { NineSliceInspector, NineSliceOverlay } from "./NineSliceTool";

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

const toolsCanvasPlugin = {
  async activate(ctx: any) {
    await ensureSharedIcons();

    ctx.registerCanvasTool({
      id: "nine-slice",
      title: bindPluginText(ctx, "tools.nineSlice", zhFallback),
      shortcut: "9",
      order: 10,
      layer: "image",
      tone: "guide",
      icon: <Grid3X3 className="w-3.5 h-3.5 text-[#ff8ab5]" />,
      Overlay: (props: any) => <NineSliceOverlay {...props} ctx={ctx} />,
    });

    ctx.registerCanvasTool({
      id: "annotation",
      title: bindPluginText(ctx, "tools.annotation", zhFallback),
      shortcut: "a",
      order: 20,
      layer: "image",
      icon: <MapPin className="w-3.5 h-3.5 text-vx-danger" />,
      Overlay: (props: any) => <AnnotationOverlay {...props} ctx={ctx} />,
    });

    ctx.registerInspectorPanel({
      id: "nine-slice-panel",
      title: bindPluginText(ctx, "panels.nineSlice", zhFallback),
      icon: <Grid3X3 className="w-3.5 h-3.5 text-[#ff8ab5]" />,
      order: 30,
      when: (asset: any) => asset?.kind === "image" || asset?.kind === "psd",
      emptyHint: bindPluginText(ctx, "panels.nineSliceEmptyHint", zhFallback),
      Component: (props: any) => <NineSliceInspector {...props} ctx={ctx} />,
    });

    ctx.registerInspectorPanel({
      id: "annotation-panel",
      title: bindPluginText(ctx, "panels.annotation", zhFallback),
      icon: <MapPin className="w-3.5 h-3.5 text-vx-danger" />,
      order: 40,
      when: (asset: any) => asset?.kind === "image" || asset?.kind === "psd",
      emptyHint: bindPluginText(ctx, "panels.annotationEmptyHint", zhFallback),
      Component: (props: any) => <AnnotationInspector {...props} ctx={ctx} />,
    });
  },
};

export default toolsCanvasPlugin;
