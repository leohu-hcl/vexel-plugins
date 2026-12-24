# vexel-plugins

Vexel 桌面端的**精选外部 `.vpkg` 插件库**与默认分发源（静态 `marketplace-index.json` + `.vpkg` 包托管），由 GitHub Actions 自动编译、校验多语言词典、打包并部署至 GitHub Pages。

## 插件索引地址

Vexel 桌面端 **插件管理器 → 插件市场索引** 已默认预填此源，切入页签即自动拉取：

```text
https://leohu-hcl.github.io/vexel-plugins/marketplace-index.json
```

浏览器预览页：https://leohu-hcl.github.io/vexel-plugins/

## 已收录插件（11 个）

全部 11 个插件均支持 **简体中文（`zh-CN`）与英文（`en`）** 双语界面的运行时热切换，并保持对 Vexel `v2.0.x` 宿主的平滑回退兼容。自 `v3.0.0` 起，原单体 `vexel.workflow.review` 拆分为职责清晰、权限最小化的 4 个独立插件（旧版一体化包原地退役，并通过 Intent 契约保持松耦合联动）：

| 目录 | 插件 ID | 形态 | 多语言 | 说明 |
| --- | --- | --- | --- | --- |
| `plugins/viewer-rich-formats` | `vexel.viewer.rich-formats` | Tier 1 ESM | `zh-CN`, `en` | 多格式专业预览（PSD/PSB 图层显隐合成、TTF/OTF/WOFF 字体、音视频、序列帧播放与文本源码预览） |
| `plugins/tools-canvas` | `vexel.tools.canvas` | Tier 1 ESM | `zh-CN`, `en` | 画布专业工具套件（UI 九宫格切图 9-Slice 交互编辑 + 屏幕批注绘制与标注导出，并向 `vexel.export.unity` 开放九宫格切线查询 Intent） |
| `plugins/tools-ocr` | `vexel.tools.ocr` | Tier 2 Rust Sidecar | `zh-CN`, `en` | 离线 PP-OCRv5 图片文字识别（独立原生 `vexel-ocr-sidecar` + ONNX Runtime，按需拉取本地模型） |
| `plugins/workflow-review` | `vexel.workflow.review` | Tier 2 Rust Sidecar | `zh-CN`, `en` | 审核门禁与交付报告（键盘流 J/K/A/R/S/Ctrl+Z、独立 `vexel-review-sidecar` SQLite WAL 与 CLI 同步、HTML/MD 审核报告） |
| `plugins/tools-lint` | `vexel.tools.lint` | Tier 2 Rust Sidecar | `zh-CN`, `en` | 切图体检与资产治理（纯只读多线程 `vexel-lint-sidecar`：7 项静态规范、健康分、Top 大文件、重复哈希组与实时单图检视面板） |
| `plugins/export-unity` | `vexel.export.unity` | Tier 2 Rust Sidecar | `zh-CN`, `en` | Unity 资产导出与同步管线（独立 `vexel-unity-sync-sidecar`：前缀路径映射、PNG 透明裁边与 4px 对齐、覆盖前备份与 `.meta` 九宫格无损回写） |
| `plugins/tools-webhook` | `vexel.tools.webhook` | Tier 2 Node Sidecar | `zh-CN`, `en` | 群机器人 Webhook 通知中心（飞书 / 企业微信 / 钉钉 / 通用 JSON，全局与工作区覆盖配置，通过 `notify.send` Intent 供全生态复用） |
| `plugins/nas-push` | `com.leohu.nas-push` | Tier 2 Node Sidecar | `zh-CN`, `en` | 本地目录 → NAS/SMB 多规则主从安全推送工作台（三方基线冲突、4 模式视觉 Diff、覆盖前本地备份、原子写） |
| `plugins/viewer-spine` | `vexel.viewer.spine` | Tier 1 ESM | `zh-CN`, `en` | Spine 3.8–4.3 WebGL 骨骼动画播放器（按版本懒加载 WebGL chunk + 内置 3.8 运行时） |
| `plugins/workflow-agent` | `vexel.workflow.agent` | Tier 2 Node Sidecar | `zh-CN`, `en` | AI Agent 多 CLI（agy / Codex / Claude Code / OMP / Pi）异步流式联合审图与审核门禁回写 |
| `plugins/tools-diagnostics` | `vexel.tools.diagnostics` | Tier 1 ESM | `zh-CN`, `en` | L3 插件沙箱自检面板（ErrorBoundary 局部降级与权限网关拦截验证） |

相关设计文档归档于 [`docs/`](./docs/)（不参与 `.vpkg` 打包）；原生 Rust Sidecar 工作区位于 [`sidecars/`](./sidecars/)（共享内部 `sidecar-common` 公共模型与 JSON-RPC 2.0 骨架）。

## 多语言（i18n / l10n）适配架构

本仓插件全面适配 Vexel `v2.1+` 多语言协议，同时通过兜底词典兼容未升级的 `v2.0.x` 宿主：

1. **清单声明与词典结构**：每个插件在 `manifest.json` 中声明 `"locales": { "default": "zh-CN", "supported": ["zh-CN", "en"], "dir": "locales" }`，并在 `locales/zh-CN.json` 与 `locales/en.json` 中维护多语言词典（加载时自动展平为点分 Key）。
2. **清单元数据本地化（`$manifest`）**：词典内的 `$manifest` 节点声明多语言 `name`、`description`、`tags` 及贡献点标题。Vexel 宿主可在激活插件前按当前语言展示；打包脚本还会将其自动提取至 `marketplace-index.json` 的 `i18n` 字段供插件市场直接渲染。
3. **前端运行时与无刷新热切换**：
   - esbuild 构建型插件统一导入虚拟模块 `@vexel/plugin-i18n`（由 [`scripts/esbuild-vexel-shared.mjs`](./scripts/esbuild-vexel-shared.mjs) 映射，提供 `usePluginI18n` / `pluginT` / `bindPluginText`），在 Vexel `v2.1+` 上代理到宿主 `ctx.i18n` 响应实时语言切换，在旧版宿主上自动回退到本地兜底词典。
   - 零构建 ESM 插件（`tools-diagnostics`、`nas-push`）使用轻量内置适配函数直连 `ctx.i18n` 并保留回退逻辑。
4. **Tier 2 Sidecar 语言同步**：全部 Node / Rust Sidecar 均支持宿主启动时注入的 `VEXEL_LOCALE` 环境变量，并正确处理运行期 JSON-RPC 2.0 单向通知 `vexel/localeChanged`（无 `id` 通知不写回包）。[`scripts/pack-native-plugin.mjs`](./scripts/pack-native-plugin.mjs) 会同步将 `locales/` 打入分平台原生 `.vpkg` 包中。
5. **构建期词典门禁校验**：[`scripts/build-marketplace.mjs`](./scripts/build-marketplace.mjs) 会在每次构建时检查每个插件 `locales/*.json` 的 JSON 语法、多语言 Key 对齐（允许英文 `_one` / `_other` 复数变体）以及 `{param}` 插值占位符一致性，不通过即阻断发布。

## 如何新增插件

本仓支持四类 `.vpkg` 源码形态（统一放进 `plugins/<dir>/` 并推送到 `main`，GitHub Actions 自动校验、构建并发布）：

1. **零构建原生 ESM**（如 `nas-push`、`tools-diagnostics`）：直接提供 `manifest.json` + `locales/{zh-CN,en}.json` + `frontend/index.mjs`（以及可选 `backend/*.mjs`），从 `window.__VEXEL_SHARED__` 解构 React / `@vexel/ui-kit` / `loadIcons`，并通过 `ctx.i18n` 读取多语言文案。
2. **React + TypeScript + Tailwind v4 / 第三方 npm 依赖**（如 `viewer-rich-formats`、`tools-canvas`、`viewer-spine`、`workflow-agent`、`tools-webhook`）：在插件目录下放 `src/`、`locales/` 和 `build.mjs`，复用 [`scripts/esbuild-vexel-shared.mjs`](./scripts/esbuild-vexel-shared.mjs) 与 [`scripts/build-plugin-css.mjs`](./scripts/build-plugin-css.mjs)，打包脚本会自动执行 `build.mjs` 再打 `.vpkg`（自动排除 `src/`、`build.mjs`、`.data/`、`.cache/`）。
3. **跨平台原生 Rust Sidecar**（如 `tools-ocr`、`workflow-review`、`tools-lint`、`export-unity`）：在 [`sidecars/`](./sidecars/) 新增 Rust bin crate（可复用 `sidecar-common`），并在插件 `manifest.json` 声明各平台 `backend.entry` 与 `locales` 字段。GitHub Actions 矩阵会自动编译三端 Release 二进制并通过 [`scripts/pack-native-plugin.mjs`](./scripts/pack-native-plugin.mjs) 分平台打包上传。
4. **独立仓库插件**：若未来某插件需单独建仓发 Release，可在 [`external-plugins.json`](./external-plugins.json) 登记完整 `https://` `downloadUrl`、`sha256` 及可选 `i18n` 元数据。

## 预发布通道（Pre-release）

自 `v3.0.0` 起，插件市场索引采用 **正式版 + 预发布双轨模型**（`plugins[]` 仅保留正式版，预发布包写入 `prereleasePlugins[]`），与 Vexel 主程序预发布更新体验一致，且对旧版桌面端 100% 向下兼容：

- **桌面端开启方式**：在「设置 → 通用 → 插件市场包含预发布版本（Pre-release）」或「插件管理器 → 插件市场索引」顶部勾选 **显示预发布版本（Pre-release）**，即可查看并一键升级到预发布插件或体验实验性新插件；取消勾选后可一键切回正式版。
- **发布预发布插件（3 种方式）**：
  1. **单插件 SemVer 预发布号**：在对应插件 `manifest.json` 中设置预发布版本（如 `1.1.0-beta.1`）或 `"prerelease": true` 后推送至 `main`，打包脚本自动将其归入 `prereleasePlugins[]` 并保留线上正式版 `plugins[]`。
  2. **推送预发布 Tag**：推送 `v*-*`（如 `v3.1.0-rc.1`）或 `pre-*` 标签触发 GitHub Actions，自动编译三端原生 Sidecar 上传至 GitHub Pre-release，并与线上正式版双轨合并发布。
  3. **手动触发 Workflow**：在 Actions 中运行 `Deploy Marketplace`，选择 `channel: prerelease`，可指定 `version_suffix`（如 `rc.1`）、`only_plugins`（仅预发布指定插件）与 `release_notes`。
- **自动清理**：当某插件发布更高版本的正式版时，旧的预发布条目会被自动淘汰；也可在手动发布正式版时勾选 `prune_prereleases` 清空历史预发布条目。

## 本地构建与验证

```bash
npm ci
# 编译本机平台原生 Rust Sidecar（可选，若已有二进制则 build-marketplace 自动并入本机 .vpkg）
cargo build --release --manifest-path sidecars/Cargo.toml
# 正式版构建（所有插件编译、多语言词典校验、.vpkg 打包与市场索引生成）
npm run build
# 本地模拟预发布双轨构建（保留 dist 正式版，追加指定插件的 rc.1 预发布包）
node scripts/build-marketplace.mjs --channel prerelease --version-suffix rc.1 --bump-patch --only-plugins workflow-review,tools-lint --base-index dist/marketplace-index.json --release-notes "测试预发布包"
```

构建产物生成在 `dist/`（已被 `.gitignore` 忽略），包含 `dist/marketplace-index.json`、`dist/index.html` 与 `dist/packages/*.vpkg`。

## License

[MIT](./LICENSE)
