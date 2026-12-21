# vexel-plugins

Vexel 桌面端的统一插件分发源（静态 `marketplace-index.json` + `.vpkg` 包托管），由 GitHub Actions 自动构建并部署至 GitHub Pages。

## 索引地址

在 Vexel **插件管理器 → 插件市场索引** 中填入：

```text
https://leohu-hcl.github.io/vexel-plugins/marketplace-index.json
```

浏览器预览页：https://leohu-hcl.github.io/vexel-plugins/

## 后续新插件怎么部署到这里？

本源支持两种发布方式（且仅收录可热安装的 `external_esm` / `external_bridge` 插件；`built_in` 源码插件请登记在 `catalog.json` 的 `sourceOnlyPlugins`）：

### 方式一：直接放入本仓库 `plugins/` 目录（最简单）

1. 在 `plugins/<plugin-dir>/` 放置插件文件，至少包含：
   - `manifest.json`（`apiVersion: "1.0"`、`tier: "external_esm"` 或 `"external_bridge"`、`capabilities`、`activationEvents`）
   - `frontend/index.mjs`（以及可选 `backend/` Sidecar 文件）
2. 提交并推送到 `main`。
3. GitHub Actions 会自动：
   - 校验 manifest 与入口文件；
   - 打包为 `dist/packages/<plugin-dir>-<version>.vpkg` 并计算 SHA-256；
   - 生成包含绝对 `https://` `downloadUrl` 的 `dist/marketplace-index.json`；
   - 部署到 GitHub Pages。

### 方式二：插件有独立 GitHub 仓库（通过 Release 分发）

1. 在该插件仓库的 GitHub Release 上传 `.vpkg` 产物并记录 SHA-256。
2. 在本仓库 `external-plugins.json` 中新增条目（`downloadUrl` 必须是完整 `https://` 地址）：
   ```json
   {
     "plugins": [
       {
         "id": "com.leohu.example",
         "name": "示例插件",
         "version": "1.0.0",
         "tier": "external_esm",
         "author": "leohu-hcl",
         "description": "插件简介",
         "capabilities": ["assets:read", "ui:toast"],
         "downloadUrl": "https://github.com/leohu-hcl/vexel-plugin-example/releases/download/v1.0.0/example.vpkg",
         "sha256": "<64-char hex>",
         "tags": ["Tier 1 ESM"]
       }
     ]
   }
   ```
3. 推送 `main`（或在独立插件仓库的 Release Workflow 中调用 `repository_dispatch` 事件 `publish-plugin` 触发重部署）。

## 本地预览构建

```bash
node scripts/build-marketplace.mjs
```

生成产物位于 `dist/`（已被 `.gitignore` 忽略）。

## 源码级内置插件（非 `.vpkg` 热装）

- [`vexel.workflow.nas-push`](https://github.com/leohu-hcl/vexel-plugin-nas-push) — Tier 0 内置插件，需随 `file-storage` 主仓库编译。

## License

[MIT](./LICENSE)
