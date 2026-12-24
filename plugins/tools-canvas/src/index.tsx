import { Grid3X3, MapPin } from "lucide-react";
import { bindPluginText } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import { AnnotationInspector, AnnotationOverlay } from "./AnnotationTool";
import { NineSliceInspector, NineSliceOverlay } from "./NineSliceTool";
import { canvasToolsStore, type NineSliceGuides } from "./canvasToolsStore";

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

    // Expose persisted 9-slice guides in Unity spriteBorder order `[left, bottom, right, top]`
    // so downstream export plugins (e.g. `vexel.export.unity`) can patch `.meta` files automatically.
    ctx.registerIntent?.("canvas.queryNineSlices", async (raw: unknown) => {
      const payload = raw as { workspaceId?: string } | undefined;
      const wsId = payload?.workspaceId?.trim();
      if (!wsId) return {};
      const prefix = `nineslice:${wsId}:`;
      const result: Record<string, [number, number, number, number]> = {};
      try {
        const listed = await ctx.host.call("kv", "listKeys", {});
        const keys: string[] = Array.isArray(listed?.keys) ? listed.keys : [];
        const matched = keys.filter((k) => typeof k === "string" && k.startsWith(prefix));
        await Promise.all(
          matched.map(async (k) => {
            try {
              const g = (await ctx.host.call("kv", "get", { key: k })) as NineSliceGuides | null;
              if (g && typeof g.left === "number") {
                const relPath = k.slice(prefix.length).replace(/\\/g, "/");
                result[relPath] = [g.left, g.bottom, g.right, g.top];
              }
            } catch {
              // skip unreadable key
            }
          }),
        );
      } catch {
        // fallback to in-memory store
      }
      const memPrefix = `${wsId}:`;
      for (const [k, g] of Object.entries(canvasToolsStore.get().nineSliceMap)) {
        if (k.startsWith(memPrefix) && g) {
          const relPath = k.slice(memPrefix.length).replace(/\\/g, "/");
          result[relPath] = [g.left, g.bottom, g.right, g.top];
        }
      }
      return result;
    });
  },
};

export default toolsCanvasPlugin;
