# vexel-plugins

Vexel 桌面端的**官方外部 `.vpkg` 插件总仓**与统一分发源（静态 `marketplace-index.json` + `.vpkg` 包托管），由 GitHub Actions 自动编译、打包并部署至 GitHub Pages。

## 市场索引地址

Vexel 桌面端 **插件管理器 → 插件市场索引** 已默认预填此源，切入页签即自动拉取：

```text
https://leohu-hcl.github.io/vexel-plugins/marketplace-index.json
```

浏览器预览页：https://leohu-hcl.github.io/vexel-plugins/

## 已收录的官方插件（8 个）

| 目录 | 插件 ID | 形态 | 说明 |
| --- | --- | --- | --- |
| `plugins/viewer-rich-formats` | `vexel.viewer.rich-formats` | Tier 1 ESM | 多格式专业预览（PSD/PSB 图层显隐合成、TTF/OTF/WOFF 字体、音视频、序列帧播放与文本源码预览） |
| `plugins/tools-canvas` | `vexel.tools.canvas` | Tier 1 ESM | 画布专业工具套件（UI 九宫格切图 9-Slice 交互编辑 + 屏幕批注绘制与标注导出） |
| `plugins/tools-ocr` | `vexel.tools.ocr` | Tier 2 Rust Sidecar | 离线 PP-OCRv5 图片文字识别（独立原生 `vexel-ocr-sidecar` + ONNX Runtime，按需拉取本地模型） |
| `plugins/workflow-review` | `vexel.workflow.review` | Tier 2 Rust Sidecar | 审核门禁、7 项切图体检、HTML/MD 审核报告与 Unity `.meta` 同步（独立原生 `vexel-review-sidecar` + SQLite WAL，自动无损迁移旧版 `reviews.db`） |
| `plugins/nas-push` | `com.leohu.nas-push` | Tier 2 Node Sidecar | 本地目录 → NAS/SMB 多规则主从安全推送工作台（三方基线冲突、4 模式视觉 Diff、覆盖前本地备份、原子写） |
| `plugins/viewer-spine` | `vexel.viewer.spine` | Tier 1 ESM | Spine 3.8–4.3 WebGL 骨骼动画播放器（按版本懒加载 WebGL chunk + 内置 3.8 运行时） |
| `plugins/workflow-agent` | `vexel.workflow.agent` | Tier 2 Node Sidecar | AI Agent 多 CLI（agy / Codex / Claude Code / OMP / Pi）异步流式联合审图与审核门禁回写 |
| `plugins/tools-diagnostics` | `vexel.tools.diagnostics` | Tier 1 ESM | L3 插件沙箱自检面板（ErrorBoundary 局部降级与权限网关拦截验证） |

相关设计文档归档于 [`docs/`](./docs/)（不参与 `.vpkg` 打包）；原生 Rust Sidecar 工作区位于 [`sidecars/`](./sidecars/)。

## 如何新增插件

本仓支持三类 `.vpkg` 源码形态（统一放进 `plugins/<dir>/` 并推送到 `main`，GitHub Actions 自动构建发布）：

1. **零构建原生 ESM**（如 `nas-push`、`tools-diagnostics`）：直接提供 `manifest.json` + `frontend/index.mjs`（以及可选 `backend/*.mjs`），从 `window.__VEXEL_SHARED__` 解构 React / `@vexel/ui-kit` / `loadIcons`。
2. **React + TypeScript + Tailwind v4 / 第三方 npm 依赖**（如 `viewer-rich-formats`、`tools-canvas`、`viewer-spine`、`workflow-agent`）：在插件目录下放 `src/` 和 `build.mjs`，复用 [`scripts/esbuild-vexel-shared.mjs`](./scripts/esbuild-vexel-shared.mjs)（共享 React / UI-Kit / `lucide-react` 懒加载）与 [`scripts/build-plugin-css.mjs`](./scripts/build-plugin-css.mjs)（无 preflight 的独立 Tailwind v4 utility CSS），打包脚本会自动执行 `build.mjs` 再打 `.vpkg`（自动排除 `src/`、`build.mjs`、`.data/`、`.cache/`）。
3. **跨平台原生 Rust Sidecar**（如 `tools-ocr`、`workflow-review`）：在 [`sidecars/`](./sidecars/) 新增 Rust bin crate，并在插件 `manifest.json` 声明各平台 `backend.entry`（`windows-x86_64` / `macos-aarch64` / `linux-x86_64`）。GitHub Actions 矩阵会自动编译三端 Release 二进制，通过 [`scripts/pack-native-plugin.mjs`](./scripts/pack-native-plugin.mjs) 分平台打包上传至 GitHub Release，并在 `marketplace-index.json` 中合并为 `platformDownloads`，桌面端拉取索引时按本机平台自动选择对应 `.vpkg`。
4. **独立仓库插件**：若未来某插件需单独建仓发 Release，可在 [`external-plugins.json`](./external-plugins.json) 登记完整 `https://` `downloadUrl` 与 `sha256`。

## 本地构建与验证

```bash
npm ci
# 编译本机平台原生 Rust Sidecar（可选，若已有二进制则 build-marketplace 自动并入本机 .vpkg）
cargo build --release --manifest-path sidecars/Cargo.toml
npm run build
```

构建产物生成在 `dist/`（已被 `.gitignore` 忽略），包含 `dist/marketplace-index.json`、`dist/index.html` 与 `dist/packages/*.vpkg`。

## License

[MIT](./LICENSE)
