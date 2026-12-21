import { ScanText } from "lucide-react";
import { OcrInspector, OcrOverlay } from "./OcrTool";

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

const toolsOcrPlugin = {
  async activate(ctx: any) {
    await ensureSharedIcons();

    ctx.registerCanvasTool({
      id: "ocr",
      title: "OCR识字",
      shortcut: "o",
      order: 30,
      layer: "image",
      icon: <ScanText className="w-3.5 h-3.5 text-vx-warn" />,
      Overlay: (props: any) => <OcrOverlay {...props} ctx={ctx} />,
    });

    ctx.registerInspectorPanel({
      id: "ocr-panel",
      title: "本地 OCR 识字",
      order: 50,
      when: (asset: any) => asset?.kind === "image" || asset?.kind === "psd",
      Component: (props: any) => <OcrInspector {...props} ctx={ctx} />,
    });
  },
};

export default toolsOcrPlugin;
