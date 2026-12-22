# vexel-plugins

Vexel 桌面端的**精选外部 `.vpkg` 插件库**与默认分发源（静态 `marketplace-index.json` + `.vpkg` 包托管），由 GitHub Actions 自动编译、校验多语言词典、打包并部署至 GitHub Pages。

## 插件索引地址

Vexel 桌面端 **插件管理器 → 插件市场索引** 已默认预填此源，切入页签即自动拉取：

```text
https://leohu-hcl.github.io/vexel-plugins/marketplace-index.json
```

浏览器预览页：https://leohu-hcl.github.io/vexel-plugins/

## 已收录插件（8 个）

自 `v2.2.0` 起，全部 8 个插件均支持 **简体中文（`zh-CN`）与英文（`en`）** 双语界面的运行时热切换，并保持对 Vexel `v2.0.x` 宿主的平滑回退兼容。

| 目录 | 插件 ID | 形态 | 多语言 | 说明 |
| --- | --- | --- | --- | --- |
| `plugins/viewer-rich-formats` | `vexel.viewer.rich-formats` | Tier 1 ESM | `zh-CN`, `en` | 多格式专业预览（PSD/PSB 图层显隐合成、TTF/OTF/WOFF 字体、音视频、序列帧播放与文本源码预览） |
| `plugins/tools-canvas` | `vexel.tools.canvas` | Tier 1 ESM | `zh-CN`, `en` | 画布专业工具套件（UI 九宫格切图 9-Slice 交互编辑 + 屏幕批注绘制与标注导出） |
| `plugins/tools-ocr` | `vexel.tools.ocr` | Tier 2 Rust Sidecar | `zh-CN`, `en` | 离线 PP-OCRv5 图片文字识别（独立原生 `vexel-ocr-sidecar` + ONNX Runtime，按需拉取本地模型） |
| `plugins/workflow-review` | `vexel.workflow.review` | Tier 2 Rust Sidecar | `zh-CN`, `en` | 审核门禁、7 项切图体检、HTML/MD 审核报告与 Unity `.meta` 同步（独立原生 `vexel-review-sidecar` + SQLite WAL，自动无损迁移旧版 `reviews.db`） |
| `plugins/nas-push` | `com.leohu.nas-push` | Tier 2 Node Sidecar | `zh-CN`, `en` | 本地目录 → NAS/SMB 多规则主从安全推送工作台（三方基线冲突、4 模式视觉 Diff、覆盖前本地备份、原子写） |
| `plugins/viewer-spine` | `vexel.viewer.spine` | Tier 1 ESM | `zh-CN`, `en` | Spine 3.8–4.3 WebGL 骨骼动画播放器（按版本懒加载 WebGL chunk + 内置 3.8 运行时） |
| `plugins/workflow-agent` | `vexel.workflow.agent` | Tier 2 Node Sidecar | `zh-CN`, `en` | AI Agent 多 CLI（agy / Codex / Claude Code / OMP / Pi）异步流式联合审图与审核门禁回写 |
| `plugins/tools-diagnostics` | `vexel.tools.diagnostics` | Tier 1 ESM | `zh-CN`, `en` | L3 插件沙箱自检面板（ErrorBoundary 局部降级与权限网关拦截验证） |

相关设计文档归档于 [`docs/`](./docs/)（不参与 `.vpkg` 打包）；原生 Rust Sidecar 工作区位于 [`sidecars/`](./sidecars/)。

## 多语言（i18n / l10n）适配架构

本仓插件全面适配 Vexel `v2.1+` 多语言协议，同时通过兜底词典兼容未升级的 `v2.0.x` 宿主：

1. **清单声明与词典结构**：每个插件在 `manifest.json` 中声明 `"locales": { "default": "zh-CN", "supported": ["zh-CN", "en"], "dir": "locales" }`，并在 `locales/zh-CN.json` 与 `locales/en.json` 中维护多语言词典（加载时自动展平为点分 Key）。
2. **清单元数据本地化（`$manifest`）**：词典内的 `$manifest` 节点声明多语言 `name`、`description`、`tags` 及贡献点标题。Vexel 宿主可在激活插件前按当前语言展示；打包脚本还会将其自动提取至 `marketplace-index.json` 的 `i18n` 字段供插件市场直接渲染。
3. **前端运行时与无刷新热切换**：
   - esbuild 构建型插件统一导入虚拟模块 `@vexel/plugin-i18n`（由 [`scripts/esbuild-vexel-shared.mjs`](./scripts/esbuild-vexel-shared.mjs) 映射，提供 `usePluginI18n` / `pluginT` / `bindPluginText`），在 Vexel `v2.1+` 上代理到宿主 `ctx.i18n` 响应实时语言切换，在旧版宿主上自动回退到本地兜底词典。
   - 零构建 ESM 插件（`tools-diagnostics`、`nas-push`）使用轻量内置适配函数直连 `ctx.i18n` 并保留回退逻辑。
4. **Tier 2 Sidecar 语言同步**：全部 4 个 Node / Rust Sidecar 均支持宿主启动时注入的 `VEXEL_LOCALE` 环境变量，并正确处理运行期 JSON-RPC 2.0 单向通知 `vexel/localeChanged`（无 `id` 通知不写回包）。[`scripts/pack-native-plugin.mjs`](./scripts/pack-native-plugin.mjs) 会同步将 `locales/` 打入分平台原生 `.vpkg` 包中。
5. **构建期词典门禁校验**：[`scripts/build-marketplace.mjs`](./scripts/build-marketplace.mjs) 会在每次构建时检查每个插件 `locales/*.json` 的 JSON 语法、多语言 Key 对齐（允许英文 `_one` / `_other` 复数变体）以及 `{param}` 插值占位符一致性，不通过即阻断发布。

## 如何新增插件

本仓支持四类 `.vpkg` 源码形态（统一放进 `plugins/<dir>/` 并推送到 `main`，GitHub Actions 自动校验、构建并发布）：

1. **零构建原生 ESM**（如 `nas-push`、`tools-diagnostics`）：直接提供 `manifest.json` + `locales/{zh-CN,en}.json` + `frontend/index.mjs`（以及可选 `backend/*.mjs`），从 `window.__VEXEL_SHARED__` 解构 React / `@vexel/ui-kit` / `loadIcons`，并通过 `ctx.i18n` 读取多语言文案。
2. **React + TypeScript + Tailwind v4 / 第三方 npm 依赖**（如 `viewer-rich-formats`、`tools-canvas`、`viewer-spine`、`workflow-agent`）：在插件目录下放 `src/`、`locales/` 和 `build.mjs`，复用 [`scripts/esbuild-vexel-shared.mjs`](./scripts/esbuild-vexel-shared.mjs)（共享 React / UI-Kit / `@vexel/plugin-i18n` / `lucide-react` 懒加载）与 [`scripts/build-plugin-css.mjs`](./scripts/build-plugin-css.mjs)（无 preflight 的独立 Tailwind v4 utility CSS），打包脚本会自动执行 `build.mjs` 再打 `.vpkg`（自动排除 `src/`、`build.mjs`、`.data/`、`.cache/`）。
3. **跨平台原生 Rust Sidecar**（如 `tools-ocr`、`workflow-review`）：在 [`sidecars/`](./sidecars/) 新增 Rust bin crate，并在插件 `manifest.json` 声明各平台 `backend.entry`（`windows-x86_64` / `macos-aarch64` / `linux-x86_64`）与 `locales` 字段。GitHub Actions 矩阵会自动编译三端 Release 二进制，通过 [`scripts/pack-native-plugin.mjs`](./scripts/pack-native-plugin.mjs) 分平台打包（含 `locales/`）并上传至 GitHub Release，最终在 `marketplace-index.json` 中合并为 `platformDownloads` 与 `i18n`。
4. **独立仓库插件**：若未来某插件需单独建仓发 Release，可在 [`external-plugins.json`](./external-plugins.json) 登记完整 `https://` `downloadUrl`、`sha256` 及可选 `i18n` 元数据。

## 本地构建与验证

```bash
npm ci
# 编译本机平台原生 Rust Sidecar（可选，若已有二进制则 build-marketplace 自动并入本机 .vpkg）
cargo build --release --manifest-path sidecars/Cargo.toml
# 执行所有插件编译、多语言词典校验、.vpkg 打包与市场索引生成
npm run build
```

构建产物生成在 `dist/`（已被 `.gitignore` 忽略），包含 `dist/marketplace-index.json`、`dist/index.html` 与 `dist/packages/*.vpkg`。

## License

[MIT](./LICENSE)
