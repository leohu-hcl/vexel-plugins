# vexel-plugins

Vexel 桌面端的**官方外部 `.vpkg` 插件总仓**与统一分发源（静态 `marketplace-index.json` + `.vpkg` 包托管），由 GitHub Actions 自动编译、打包并部署至 GitHub Pages。

## 市场索引地址

Vexel 桌面端 **插件管理器 → 插件市场索引** 已默认预填此源，切入页签即自动拉取：

```text
https://leohu-hcl.github.io/vexel-plugins/marketplace-index.json
```

浏览器预览页：https://leohu-hcl.github.io/vexel-plugins/

## 已收录的官方插件（4 个）

| 目录 | 插件 ID | 形态 | 说明 |
| --- | --- | --- | --- |
| `plugins/nas-push` | `com.leohu.nas-push` | Tier 2 Sidecar | 本地目录 → NAS/SMB 多规则主从安全推送工作台（三方基线冲突、4 模式视觉 Diff、覆盖前本地备份、原子写） |
| `plugins/viewer-spine` | `vexel.viewer.spine` | Tier 1 ESM | Spine 3.8–4.3 WebGL 骨骼动画播放器（按版本懒加载 WebGL chunk + 内置 3.8 运行时） |
| `plugins/workflow-agent` | `vexel.workflow.agent` | Tier 2 Sidecar | AI Agent 多 CLI（agy / Codex / Claude Code / OMP / Pi）异步流式联合审图与审核门禁回写 |
| `plugins/tools-diagnostics` | `vexel.tools.diagnostics` | Tier 1 ESM | L3 插件沙箱自检面板（ErrorBoundary 局部降级与权限网关拦截验证） |

相关设计文档归档于 [`docs/`](./docs/)（不参与 `.vpkg` 打包）。

## 如何新增插件

本仓支持两类 `.vpkg` 源码形态（统一放进 `plugins/<dir>/` 并推送到 `main`，GitHub Actions 自动构建发布）：

1. **零构建原生 ESM**（如 `nas-push`、`tools-diagnostics`）：直接提供 `manifest.json` + `frontend/index.mjs`（以及可选 `backend/*.mjs`），从 `window.__VEXEL_SHARED__` 解构 React / `@vexel/ui-kit` / `loadIcons`。
2. **React + TypeScript + 第三方 npm 依赖**（如 `viewer-spine`、`workflow-agent`）：在插件目录下放 `src/` 和 `build.mjs`，复用 [`scripts/esbuild-vexel-shared.mjs`](./scripts/esbuild-vexel-shared.mjs) 将宿主共享依赖映射为外部单例，打包脚本会自动先执行 `build.mjs` 再打 `.vpkg`（自动排除 `src/`、`build.mjs`、`.data/`、`.cache/`）。
3. **独立仓库插件**：若未来某插件需单独建仓发 Release，可在 [`external-plugins.json`](./external-plugins.json) 登记完整 `https://` `downloadUrl` 与 `sha256`。

## 本地构建与验证

```bash
npm ci
npm run build
```

构建产物生成在 `dist/`（已被 `.gitignore` 忽略），包含 `dist/marketplace-index.json`、`dist/index.html` 与 `dist/packages/*.vpkg`。

## License

[MIT](./LICENSE)
