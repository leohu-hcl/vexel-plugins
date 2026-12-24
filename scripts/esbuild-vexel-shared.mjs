import fs from "node:fs";
import path from "node:path";

function collectImportedIcons(srcDir) {
  const icons = new Set();
  if (!srcDir || !fs.existsSync(srcDir)) return [];

  const stack = [srcDir];
  const importRe = /import\s*\{([^}]+)\}\s*from\s*["']lucide-react["']/gs;
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
        const text = fs.readFileSync(full, "utf8");
        for (const m of text.matchAll(importRe)) {
          for (const part of m[1].split(",")) {
            const clean = part.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*/g, "").trim();
            if (!clean) continue;
            const name = clean.split(/\s+as\s+/)[0].replace(/^type\s+/, "").trim();
            if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
              icons.add(name);
            }
          }
        }
      }
    }
  }
  return [...icons].sort();
}

/**
 * Shared esbuild plugin for Vexel Tier 1/2 `.vpkg` frontend bundles.
 *
 * Maps `react`, `react-dom`, `react/jsx-runtime`, `@vexel/ui-kit`, `@vexel/sdk`,
 * and (optionally) `lucide-react` onto the host's `window.__VEXEL_SHARED__` singleton
 * so external plugins never bundle duplicate React/icon runtimes or diverge from host tokens.
 *
 * Plugins using `lucide-react` should await `ensureSharedIcons()` inside `activate(ctx)`.
 */
export function vexelSharedPlugin(options = {}) {
  const iconNames = collectImportedIcons(options.srcDir);
  const iconExports = iconNames
    .map((name) => `export const ${name} = makeIcon(${JSON.stringify(name)});`)
    .join("\n");

  const shims = {
    react: `
      const R = window.__VEXEL_SHARED__.react;
      export default R;
      export const {
        Children, Component, Fragment, Profiler, PureComponent, StrictMode, Suspense,
        cache, cloneElement, createContext, createElement, createRef, forwardRef,
        isValidElement, lazy, memo, startTransition, use, useActionState, useCallback,
        useContext, useDebugValue, useDeferredValue, useEffect, useId, useImperativeHandle,
        useInsertionEffect, useLayoutEffect, useMemo, useOptimistic, useReducer, useRef,
        useState, useSyncExternalStore, useTransition, version
      } = R;
    `,
    "react-dom": `
      const RD = window.__VEXEL_SHARED__.reactDom;
      export default RD;
      export const { createPortal, flushSync, version } = RD;
    `,
    "react/jsx-runtime": `
      const J = window.__VEXEL_SHARED__.reactJsxRuntime;
      export const { Fragment, jsx, jsxs } = J;
      export default J;
    `,
    "@vexel/ui-kit": `
      const U = window.__VEXEL_SHARED__.uiKit;
      export default U;
      export const {
        Button, Checkbox, ConfirmDialog, EmptyState, FloatingHud, HudButton, HudDivider,
        IconRailButton, Input, InspectorSection, Kbd, NumericField, PermissionDialog,
        ResizablePane, SegmentedControl, Select, Slider, StatusPill, Textarea, ViewHeader,
        UiKitLocaleProvider, useUiKitMessages
      } = U;
    `,
    "@vexel/sdk": `
      const S = window.__VEXEL_SHARED__.sdk;
      export default S;
    `,
    "@vexel/plugin-i18n": `
      function interpolate(tpl, params) {
        if (!params) return tpl;
        return String(tpl).replace(/\\{([a-zA-Z0-9_.-]+)\\}/g, (m, k) =>
          params[k] === undefined || params[k] === null ? m : String(params[k]),
        );
      }
      function lookupFlat(obj, key) {
        if (!obj || typeof obj !== "object") return undefined;
        if (typeof obj[key] === "string") return obj[key];
        let cur = obj;
        for (const seg of key.split(".")) {
          if (!cur || typeof cur !== "object") return undefined;
          cur = cur[seg];
        }
        return typeof cur === "string" ? cur : undefined;
      }
      function makeFallbackT(fallbackCatalog) {
        return (key, params, fallback) => {
          const hit = lookupFlat(fallbackCatalog, key);
          return interpolate(hit !== undefined ? hit : (fallback ?? key), params);
        };
      }
      const fallbackFormatDate = (input, options) => {
        const d = input instanceof Date ? input : new Date(input);
        if (Number.isNaN(d.getTime())) return typeof input === "string" ? input : "";
        try { return new Intl.DateTimeFormat("zh-CN", options).format(d); } catch { return d.toISOString(); }
      };
      const fallbackFormatNumber = (value, options) => {
        try { return new Intl.NumberFormat("zh-CN", options).format(value); } catch { return String(value); }
      };
      const fallbackCompareText = (a, b) => a.localeCompare(b, "zh-CN", { numeric: true });

      export function pluginT(ctx, key, params, fallbackCatalog, fallbackText) {
        if (ctx && ctx.i18n && typeof ctx.i18n.t === "function") {
          const fb = fallbackText ?? lookupFlat(fallbackCatalog, key);
          return ctx.i18n.t(key, params, fb);
        }
        return makeFallbackT(fallbackCatalog)(key, params, fallbackText);
      }

      export function bindPluginText(ctx, key, fallbackCatalog, params, fallbackText) {
        if (ctx && ctx.i18n && typeof ctx.i18n.bind === "function") {
          const fb = fallbackText ?? lookupFlat(fallbackCatalog, key);
          return ctx.i18n.bind(key, params, fb);
        }
        return makeFallbackT(fallbackCatalog)(key, params, fallbackText);
      }

      export function usePluginI18n(ctx, fallbackCatalog) {
        if (ctx && ctx.i18n && typeof ctx.i18n.useTranslation === "function") {
          const res = ctx.i18n.useTranslation();
          return {
            locale: res.locale,
            t: (key, params, fallbackText) =>
              res.t(key, params, fallbackText ?? lookupFlat(fallbackCatalog, key)),
            formatDate: res.formatDate,
            formatNumber: res.formatNumber,
            compareText: res.compareText,
          };
        }
        return {
          locale: "zh-CN",
          t: makeFallbackT(fallbackCatalog),
          formatDate: fallbackFormatDate,
          formatNumber: fallbackFormatNumber,
          compareText: fallbackCompareText,
        };
      }
    `,
    "lucide-react": `
      const R = window.__VEXEL_SHARED__.react;
      function makeIcon(name) {
        return function VexelSharedIcon(props) {
          const icons = window.__VEXEL_SHARED_ICONS__;
          const Comp = icons && icons[name];
          return Comp ? R.createElement(Comp, props) : null;
        };
      }
      ${iconExports}
    `,
  };

  return {
    name: "vexel-shared-runtime",
    setup(build) {
      build.onResolve(
        { filter: /^(react|react-dom|react\/jsx-runtime|@vexel\/ui-kit|@vexel\/sdk|@vexel\/plugin-i18n|lucide-react)$/ },
        (args) => ({ path: args.path, namespace: "vexel-shared" }),
      );
      build.onLoad({ filter: /.*/, namespace: "vexel-shared" }, (args) => ({
        contents: shims[args.path],
        loader: "js",
      }));
    },
  };
}
