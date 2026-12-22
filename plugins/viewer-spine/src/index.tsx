import { bindPluginText } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import { SpineViewer, type SpineIcons } from "./SpineViewer";

declare global {
  interface Window {
    __VEXEL_SHARED__?: {
      loadIcons: () => Promise<SpineIcons>;
    };
  }
}

const viewerSpinePlugin = {
  async activate(ctx: any) {
    let icons: SpineIcons = {};
    try {
      const loaded = await window.__VEXEL_SHARED__?.loadIcons();
      if (loaded) icons = loaded;
    } catch {
      // Fallback to text badges if icon chunk fails
    }

    const BoundSpineViewer = (props: any) => <SpineViewer {...props} ctx={ctx} icons={icons} />;

    ctx.registerViewer({
      id: "spine-webgl",
      title: bindPluginText(ctx, "viewer.title", zhFallback),
      extensions: ["skel", "atlas", "skel.bytes", "atlas.txt"],
      priority: 100,
      Component: BoundSpineViewer,
    });

    ctx.registerViewer({
      id: "spine-webgl-json",
      title: bindPluginText(ctx, "viewer.title", zhFallback),
      extensions: ["json"],
      priority: 70,
      Component: BoundSpineViewer,
    });
  },
};

export default viewerSpinePlugin;
