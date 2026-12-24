import { ScanText } from "lucide-react";
import { bindPluginText } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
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
      title: bindPluginText(ctx, "tool.title", zhFallback),
      shortcut: "o",
      order: 30,
      layer: "image",
      icon: <ScanText className="w-3.5 h-3.5 text-vx-warn" />,
      Overlay: (props: any) => <OcrOverlay {...props} ctx={ctx} />,
    });

    ctx.registerInspectorPanel({
      id: "ocr-panel",
      title: bindPluginText(ctx, "panel.title", zhFallback),
      icon: <ScanText className="w-3.5 h-3.5 text-vx-warn" />,
      order: 50,
      when: (asset: any) => asset?.kind === "image" || asset?.kind === "psd",
      emptyHint: bindPluginText(ctx, "panel.emptyHint", zhFallback),
      Component: (props: any) => <OcrInspector {...props} ctx={ctx} />,
    });
  },
};

export default toolsOcrPlugin;
