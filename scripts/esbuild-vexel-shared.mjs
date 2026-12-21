/**
 * Shared esbuild plugin for Vexel Tier 1/2 `.vpkg` frontend bundles.
 *
 * Maps `react`, `react-dom`, `react/jsx-runtime`, `@vexel/ui-kit`, and `@vexel/sdk`
 * onto the host's `window.__VEXEL_SHARED__` singleton so external plugins never bundle
 * duplicate React instances or diverge from host UI tokens.
 */
export function vexelSharedPlugin() {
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
        SegmentedControl, Select, Slider, StatusPill, Textarea, ViewHeader
      } = U;
    `,
    "@vexel/sdk": `
      const S = window.__VEXEL_SHARED__.sdk;
      export default S;
    `,
  };

  return {
    name: "vexel-shared-runtime",
    setup(build) {
      build.onResolve(
        { filter: /^(react|react-dom|react\/jsx-runtime|@vexel\/ui-kit|@vexel\/sdk)$/ },
        (args) => ({ path: args.path, namespace: "vexel-shared" }),
      );
      build.onLoad({ filter: /.*/, namespace: "vexel-shared" }, (args) => ({
        contents: shims[args.path],
        loader: "js",
      }));
    },
  };
}
