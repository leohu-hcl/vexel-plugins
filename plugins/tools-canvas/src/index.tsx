import { Grid3X3, MapPin } from "lucide-react";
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
      title: "九宫格",
      shortcut: "9",
      order: 10,
      layer: "image",
      tone: "guide",
      icon: <Grid3X3 className="w-3.5 h-3.5 text-[#ff8ab5]" />,
      Overlay: (props: any) => <NineSliceOverlay {...props} ctx={ctx} />,
    });

    ctx.registerCanvasTool({
      id: "annotation",
      title: "标注",
      shortcut: "a",
      order: 20,
      layer: "image",
      icon: <MapPin className="w-3.5 h-3.5 text-vx-danger" />,
      Overlay: (props: any) => <AnnotationOverlay {...props} ctx={ctx} />,
    });

    ctx.registerInspectorPanel({
      id: "nine-slice-panel",
      title: "九宫格切线",
      order: 30,
      when: (asset: any) => asset?.kind === "image" || asset?.kind === "psd",
      Component: (props: any) => <NineSliceInspector {...props} ctx={ctx} />,
    });

    ctx.registerInspectorPanel({
      id: "annotation-panel",
      title: "返修标注",
      order: 40,
      when: (asset: any) => asset?.kind === "image" || asset?.kind === "psd",
      Component: (props: any) => <AnnotationInspector {...props} ctx={ctx} />,
    });
  },
};

export default toolsCanvasPlugin;
