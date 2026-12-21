# Vexel 本地向 NAS 推送同步插件（`vexel.workflow.nas-push`）技术设计文档

> **文档状态**：技术设计（v1.3 · V1 范围冻结 · 三轮评审定稿版）  
> **目标插件**：`vexel.workflow.nas-push`（Tier 0 官方内置插件）  
> **核心定位**：面向本地工作区的 **「预检对比（Dry-Run）→ 冲突/远端领先检测与 4 模式视觉 Diff → 覆盖前自动本地备份 → 原子安全推送到 NAS」** 交付工作流插件  
> **创建日期**：2026-12-21

---

## 1. 背景、定位与核心架构决策

### 1.1 与仓库现有能力的职责边界

当前 Vexel 仓库中已有两套与 NAS/同步相关的能力，本插件与二者严格正交、互不侵入：

| 模块 | 插件 ID | 方向与职责 | 权限模型 | 本次变更 |
| --- | --- | --- | --- | --- |
| **NAS 共享源** | `vexel.workspace.nas` | **NAS → 本地 CAS 快照仓**（只读挂载、定时巡检、防半图稳定窗口、自动入库） | 仅 `fs:workspace-read` | **零改动，继续保持纯只读** |
| **审核门禁同步** | `vexel.workflow.review` | 审核放行后导出到 Unity/游戏工程（裁边、4px 对齐、`.meta` 回写） | 强绑定审核状态 | **零改动** |
| **本地推送到 NAS（本文）** | `vexel.workflow.nas-push` | **本地工作区 → NAS 目标目录**（手动预检、三方基线冲突检测、本地自动备份、原子写推送） | 独立声明 `fs:workspace-write`，高危写路由额外实施 **Owner-Only** 调用者校验 | **新建独立 Tier 0 插件** |

### 1.2 冻结设计决策（ADR）与保证边界（强保证 vs 尽力保证）

| 决策项 | 冻结结论 | 原因与收益 |
| --- | --- | --- |
| **插件形态** | **新建独立 Tier 0 内置插件** `vexel.workflow.nas-push`（Rust `crates/vexel-plugin-nas-push` + 前端 `plugins/workflow-nas-push`） | UNC 规范化/忽略规则/路径防逃逸已在 L0 `vexel-kernel` 中；独立插件让 `vexel.workspace.nas` 保持 100% 只读零回归，同时天然实现按角色启停写权限与「停用即消失」。 |
| **同步形态（V1）** | **路线 A：显式手动单向推送 + 底层持久化三方基线表（Base State）** | 规避裸 SMB/NAS 无服务端事务引擎带来的双向误删/时钟漂移覆盖隐患；通过三方基线严格区分「仅本地改」「仅远端改（`remote_ahead`）」「双方冲突（`conflict`）」，并为 V1.1 按需平滑补齐「手动 Pull（NAS → 本地）」留好地基。 |
| **4 条安全护栏** | ① **默认不删除 NAS 文件**；② **临时文件原子写防半图（含句柄显式释放、仅文件名大小写两步对齐重命名、WAL 提交日志与错误分类）**；③ **覆盖写强制远端内容哈希校验（无论是否开启备份）+ 重命名前毫秒级最终复核 + 服务端独立基线兜底 + 本地双端 TOCTOU**；④ **远端冲突/远端领先/大小写碰撞（含目录大小写阻断）默认不勾选 + 一键 4 模式视觉 Diff** | 针对二进制美术资产不可合并、SMB 无服务端 CAS 原语、网络断线与多人协作冲突提供清晰分层的工程级兜底。 |
| **强保证 vs 尽力保证边界** | **强保证**：绝不自动删 NAS 文件；单文件临时写原子替换防半图；开启备份时备份落盘并校验后才覆盖；已识别冲突/远端领先/目录大小写差异在未授权时服务端强制阻断；通过 `nas_push_journal` 闭合单文件重命名与基线写入间的崩溃裂脑。<br>**尽力保证（SMB 协议物理边界，需在 API 与 UI 显式告知）**：裸 SMB 共享缺乏服务端 compare-and-swap 原语且无法约束 Photoshop/Explorer 等非 Vexel 客户端，因此在“重命名前最终 `metadata` 复核 → `fs::rename`”之间仍存在毫秒级残余竞态窗口；同步 SMB I/O 在网络断开期间的取消为“尽力协作取消”（需待 OS 底层调用返回后中止并通过 journal 续清）。 | 避免过度承诺超出裸 SMB 协议物理能力的语义；通过将最终复核后移到 `.vexel.tmp` 传完之后，将竞态窗口从数十秒压缩至毫秒级，并在 UI 与返回 DTO 中诚实披露边界。 |
| **覆盖前自动备份** | 提供独立开关 `backupBeforeOverwrite`（**默认开启 `true`**），**将即将被覆盖的 NAS 旧版文件备份到本地受控批次目录** | 不往团队 NAS 写入多余隐藏备份目录；备份工作区子目录名经安全清洗/哈希防路径遍历；默认备份按相对路径登记并配合 `data_dir` 迁移停写屏障；同步接入 `StorageContributor`（`metrics: []` 严格遵守「停用即消失」，仅停用残留时通过 `run_storage_action` 回收）。 |
| **UI 入口布局** | **左侧主导航 `order: 40` 常驻视图（「推送」）** + 本地画廊顶栏按钮 + 单资产右键菜单 + `Ctrl+K` 命令 + 存储设置备份治理区块 | 顺承「画廊(10) → 舞台(20) → 版本(25) → 审核(30) → AI(35) → 推送(40)」工作流动线；跨视图带参跳转采用 `registerIntent` + 幂等 `pendingRequest` 队列（兼容首次未挂载视图与 React `StrictMode`）；从冲突行跳转「舞台」做 4 模式 Diff 后可一键切回，且宿主视图保活机制保留勾选与预检状态。 |

---

## 2. 系统分层与仓库接线规划

### 2.1 L0–L4 架构拓扑（严格满足 `scripts/check-architecture.mjs`）

```mermaid
flowchart TB
    subgraph L4["L4 宿主壳层（零业务硬编码）"]
        Desktop["apps/desktop (注册内置入口 + vite exclude + 预览 Mock) + crates/vexel-desktop (vexel:// 零改动; HostEventSink::reveal_path 3 行复用)"]
    end

    subgraph L3["L3 前端插件 plugins/workflow-nas-push"]
        Rail["ActivityRail: nas-push (order: 40)"]
        Intents["registerIntent + 幂等 pendingRequest 队列 (previewWorkspace / pushAsset)"]
        Toolbar["ToolbarAction: gallery (order: 30, sourceKind=local)"]
        AssetAct["AssetAction: 单文件推送 (sourceKind=local, 非快照)"]
        Settings["SettingsSection: storage (order: 40, handles: nas-push-backups)"]
    end

    subgraph L2["L2 运行时 crates/vexel-runtime"]
        Adapter["plugins/nas_push.rs (BackendPlugin, ns='nasPush', Owner-Only 写校验 + 停用即 cancel_all)"]
        MediaDiff["plugins/media.rs (仅 media.pixelDiff 专用解析 '__media'，不污染 resolve_asset_path)"]
        SvcReg["ServiceRegistry (StorageContributor 含迁移停写屏障与删除预检)"]
        Bus["EventBus (EVENT_NAS_PUSH_PROGRESS / EVENT_PLUGIN_TOGGLED / reveal_path)"]
    end

    subgraph L1["L1 领域插件 Crate & 基础设施"]
        PushCrate["crates/vexel-plugin-nas-push (跨进程 SQLite 租约 + WAL Journal，无横向插件依赖)"]
        MediaCore["crates/vexel-media-core (classify_asset + 按精确前缀分桶淘汰)"]
    end

    subgraph L0["L0 微内核 crates/vexel-kernel"]
        Kernel["WorkspaceStore / CapabilityGatekeeper / normalize_os_path / display_clean_os_path / default_snapshot_ignore_globs / StorageContributor / EventBus"]
    end

    Rail & Toolbar & AssetAct & Settings -->|"ctx.host.call('nasPush', ...)"| Adapter
    Toolbar & AssetAct --> Intents --> Rail
    Rail -->|"ctx.host.selection.openCompare()"| Desktop
    Adapter --> PushCrate & MediaCore & Bus
    Adapter & SvcReg & MediaDiff --> Kernel
    MediaDiff --> MediaCore
    PushCrate --> Kernel & MediaCore
```

### 2.2 新增文件与最小修改清单

**新增目录与文件**：
- `crates/vexel-plugin-nas-push/`
  - `Cargo.toml`（仅依赖 L0/L1 `vexel-kernel`、`vexel-media-core`（复用 `classify_asset` 单一事实源判定 `isVisualAsset`）及 `rusqlite`、`serde`、`serde_json`、`chrono`、`uuid`、`sha2`、`hex`、`walkdir`、`globset`，零横向插件依赖）
  - `src/lib.rs`（`NasPushEngine`、SQLite WAL + `busy_timeout` 管理与短锁事务封装、**跨进程 SQLite 租约表 `nas_push_leases`**（心跳续租 + TTL 过期自愈 + RAII 释放）、**WAL 提交恢复表 `nas_push_journal`**、安全工作区备份目录名 `safe_workspace_dir_name`、启动 `running -> interrupted` 崩溃收敛、`cancel_all()`、`StorageContributor` 实现）
  - `src/health.rs`（目标路径 & 自定义备份目录前置词法校验与边界校验、最近存在祖先 `canonicalize` 防互嵌/防占 `data_dir`、逐组件 `symlink_metadata` 不跟随符号链接/Junction 边界校验、**双探针原子覆盖可写探活**及非 Windows 大小写敏感性探活）
  - `src/plan.rs`（目录扫描、`follow_links(false)` + `is_symlink()`、`globset` 目录早剪枝与 Windows 大小写不敏感匹配、`subpath_filter` 过滤、子集 `relPaths` 定向快扫、Unicode 逐段大小写折叠检测（区分 `filename` 与 `directory` 碰撞）、支持快速元数据模式与 `strictHash` 严格全量哈希模式、单事务仅回填已哈希验证的 `identical` 基线）
  - `src/executor.rs`（执行前逐组件复核路径防链接替换、本地与远端双端 TOCTOU 校验 + 服务端独立基线强制冲突兜底、**覆盖写强制远端内容哈希核验（无论备份开关是否开启）**、相对路径可迁移安全本地备份、可取消分块拷贝 + `nas_push_journal` 预写提交日志 + **重命名前毫秒级最终 `metadata` 复核** + 显式关闭句柄原子写 + 仅文件名大小写两步对齐重命名、推送后回读 NAS `metadata` 并原子提交基线与清理 journal）
- `crates/vexel-runtime/src/plugins/nas_push.rs`（`NasPushBackendPlugin` 路由、能力与 **Owner-Only** 写权限校验、订阅 `EVENT_PLUGIN_TOGGLED` 在插件停用时触发 `cancel_all()`）
- `plugins/workflow-nas-push/`
  - `manifest.json`（Tier 0 单一事实源清单）
  - `package.json`、`tsconfig.json`
  - `src/index.tsx`（注册 ActivityRail、ToolbarAction、AssetAction、Command、SettingsSection 与显式 `registerIntent`）
  - `src/pendingRequest.ts`（带单调 `requestId` 的幂等跨视图待消费队列 `peek / ack`，兼容首次未挂载视图与 React `StrictMode` 双挂载）
  - `src/types.ts`（前端完整 DTO 定义）
  - `src/NasPushView.tsx`（主容器：目标配置栏 + 快速/严格全量哈希预检开关 + Tab 切换 + 进度与协作取消控制）
  - `src/PushPlanTable.tsx`（Dry-Run 差异分组清单、勾选与动态字节汇总、搜索过滤、冲突/远端领先/文件名与目录大小写碰撞提示、一键视觉 Diff）
  - `src/PushHistoryPanel.tsx`（推送历史日志、状态徽章、单次明细、备份目录路径与一键打开）
  - `src/GalleryPushAction.tsx`（本地画廊顶栏快捷按钮）
  - `src/NasPushStorageSection.tsx`（存储弹窗中的本地备份统计与清理区块）

**仓库已有文件的最小接线修改**：
1. `Cargo.toml`：在 `workspace.members` 与 `workspace.dependencies` 注册 `vexel-plugin-nas-push`。
2. `crates/vexel-kernel/src/events.rs`、`crates/vexel-kernel/src/services.rs`（及 `lib.rs` re-export）：
   - 新增常量 `pub const EVENT_NAS_PUSH_PROGRESS: &str = "vexel:nas-push-progress";`（统一仓库 `vexel:<kebab-case>` 命名约定）；
   - 在 `HostEventSink` trait 新增默认方法 `fn reveal_path(&self, _path: &std::path::Path) -> Result<(), String>`（默认返回 CLI/无头环境不支持错误），并在 `EventBus` 上暴露转发方法 `reveal_path(&self, path: &Path)`；
   - 在 `StorageContributor` trait 新增 3 个默认无操作生命周期钩子（向下兼容现有 contributor 零破坏）：
     - `fn prepare_workspace_removal(&self, _workspace_id: &str) -> KernelResult<()> { Ok(()) }`（工作区删除预检：先阻断/取消在途任务，失败则在任何数据被删前直接中止）；
     - `fn begin_data_dir_migration(&self) -> KernelResult<()> { Ok(()) }`（数据目录迁移停写屏障：获取全局迁移租约并拒绝/拦截在途推送）；
     - `fn end_data_dir_migration(&self) {}`（迁移结束释放停写屏障）。
3. `crates/vexel-desktop/src/lib.rs`：
   - 导入 `display_clean_os_path`，**仅**在 `TauriHostEventSink` 实现 `reveal_path`（3 行直接复用已有 `host_reveal_path(display_clean_os_path(path))`）；`vexel://` 协议处理器本身**零改动**。
4. `crates/vexel-media-core/src/lib.rs`：
   - 导出共享常量 `pub const PIXEL_DIFF_MAX_SVG_SIDE: u32 = 1600;`（供 `vexel-plugin-media` 与 `nasPush.prepareCompare` 统一使用）；
   - 调整 `MediaCache::prune_ephemeral_if_needed(&self, tag: &str)` 为**按精确前缀 `format!("{tag}_")` 分桶淘汰**（每个前缀独立保留最多 48 个文件，既避免 `nas_remote` / `pixel_diff` 含下划线切分歧义，也避免第 4 模式容差滑块高频生成 `pixel_diff_*` 把正在对比的 `nas_remote_*` 左图淘汰掉）。
5. `crates/vexel-runtime/Cargo.toml`、`src/plugins/mod.rs`、`src/plugins/media.rs`、`src/lib.rs`、`src/storage.rs`：
   - 嵌入 `plugins/workflow-nas-push/manifest.json`；
   - 在 `VexelRuntime` 结构体对称暴露 `pub nas_push: Arc<NasPushEngine>`；
   - 初始化 `NasPushEngine::open(data_dir.join("nas-push"))` 并注册到 `routes` 与 `services.register_storage_contributor(...)`；
   - **安全隔离虚拟媒体解析**：**不修改通用的 `RuntimeContext::resolve_asset_path`**（确保 `asset.exportFile`、`ocr.recognize`、`agent.runSingle` 等路由权限边界零扩张），改为**仅在 `crates/vexel-runtime/src/plugins/media.rs` 的 `media.pixelDiff` 动作中**通过专用辅助函数解析 `workspace_id == "__media"`（且校验 `ephemeral` 白名单前缀）；
   - **修复 `remove_workspace` 吞错缺陷**：在 [crates/vexel-runtime/src/lib.rs](https://github.com/leohu-hcl/vexel/blob/main/crates/vexel-runtime/src/lib.rs#L405-L417) 中采用两阶段删除——先对全部 `storage_contributors` 调用 `prepare_workspace_removal(workspace_id)?`（任一失败则立刻返回错误、零数据删除），通过后再依次传播 `on_workspace_removed(workspace_id)?` 并移除工作区配置；
   - **修复 `data_dir` 迁移无停写屏障与吞错缺陷**：将 [crates/vexel-runtime/src/lib.rs](https://github.com/leohu-hcl/vexel/blob/main/crates/vexel-runtime/src/lib.rs#L419-L424) 的 `checkpoint_all_wals(&self)` 改为返回 `Result<(), String>`（传播 `kv` 与所有 contributor 的 checkpoint 错误）；在 [crates/vexel-runtime/src/storage.rs](https://github.com/leohu-hcl/vexel/blob/main/crates/vexel-runtime/src/storage.rs#L253-L269) 的 `set_data_dir` 中通过 RAII 守卫先调用全部 contributor 的 `begin_data_dir_migration()?` 冻结写入，再执行 `self.checkpoint_all_wals()?` 和 `copy_data_dir_safe(...)`，失败立即中止并保留原目录继续工作；
   - 同步更新 `crates/vexel-runtime/src/lib.rs` 单测 `builtin_manifests_load_from_single_source_of_truth` 中的内置清单数量断言（`10 → 11`）。
6. `apps/desktop/src/builtins/m1Plugins.tsx`、`apps/desktop/package.json` 与 **`apps/desktop/vite.config.ts`**：注册 `vexel.workflow.nas-push` 清单与前端模块加载器，并在 `vite.config.ts` 的 `optimizeDeps.exclude` 补入 `"@vexel/plugin-workflow-nas-push"`（避免 `npm run v2:dev` 预打包缓存异常与模块双实例）。
7. `apps/desktop/src/runtime/hostApi.ts`：在浏览器预览模式（`npm run v2:dev`）的 `dispatch` mock 中补充 `if (namespace === "nasPush")` 分支，并对称调用 `mockRequireEnabled("vexel.workflow.nas-push")`、`mockCheckCap(...)` 与写路由 Owner-Only 校验，防止非 Tauri 预览报错。
8. `scripts/check-architecture.mjs`：在 `forbiddenShellPatterns`（L201）补入 `nas-push`，与其他视图插件保持宿主纯洁性门禁对称。
9. `package.json`：在 `v2:typecheck`、`v2:test:rust` 脚本中补充新包。

> **架构红线确认**：`apps/desktop/src/App.tsx`、其余宿主 UI 壳层、`crates/vexel-plugin-nas`、`plugins/workspace-nas`、`plugins/workspace-local`、`plugins/viewer-image-diff` **均不需要任何业务改动**。

---

## 3. 核心算法：三方基线状态机与安全推送时序

### 3.1 为什么不依赖“时间戳谁新覆盖谁”

Windows 本地与 Linux/SMB NAS 之间常存在秒级甚至分钟级时钟漂移，**严禁采用 `local_mtime > remote_mtime` 的 Last-Write-Wins 策略**。  
本插件通过本地持久化 **三方基线表（Base State）** 记录上次成功同步的指纹 `{ synced_hash, local_size, local_mtime_ms, remote_size, remote_mtime_ms }`，按**内容一致性和基线漂移**做确定性分类。

### 3.2 扫描作用域、忽略规则与碰撞语义（V1 冻结）

1. **`subpath_filter` 路径映射、离线判别与子集快扫语义**：
   - **路径清洗与映射**：`saveTarget` 保存非空 `subpathFilter` 时必须经 `vexel_kernel::sanitize_rel_subpath` 校验并规范为正斜杠、无首尾 `/` 的相对前缀。严格采用「作用域过滤、保留完整工作区相对路径」：例如 `subpath_filter = "UI/Lobby"` 时，本地 `UI/Lobby/btn.png` 固定推送至 `<target_root>/UI/Lobby/btn.png`（不剥离前缀），保证 `rel_path` 在本地、远端、基线与历史表全链路唯一一致。
   - **远端离线 vs 子目录未创建区分**：`previewPush` 必须先确认 `<target_root>` 可达（已存在目录，或目标子目录尚未创建但最近祖先可读可写）。**若 `<target_root>` 离线、断网、凭据失效或不可达，必须直接返回错误阻断，严禁将其当作远端空目录误判为全量 `added` 或 `remote_deleted_conflict`**；仅当 `<target_root>` 确认在线（或可创建）且 `<target_root>/<subpath_filter>` 尚不存在时，才将远端作用域视为空集。
   - **单文件/子集预检快路径（`relPaths?: string[]`）**：当传入非空 `relPaths`（如画廊右键「推送此文件到 NAS」）时，**严禁全目录 `WalkDir` 扫描整个 SMB 共享**，而是直接对目标相对路径逐个 `stat`，并仅对其 NAS 父目录做单层 `read_dir` 执行大小写查重；若请求的 `relPath` 不在当前 `subpathFilter` 作用域内或命中 `ignoreGlobs`，必须返回明确提示错误/原因（而非静默返回空清单）。
2. **符号链接与目录联接点（Symlink / Windows Junction）**：本地与远端扫描统一使用 `WalkDir::new(...).follow_links(false)`，在 `is_file()` / `is_dir()` 判定前统一通过 **`entry.file_type().is_symlink()`** 识别符号链接与 NTFS 目录联接点并一律跳过（不读取、不推送、不跟随目录），在 `PushPlanResult.skippedSymlinkCount` 中上报计数，杜绝逃逸根目录；**严禁裸检 Windows `FILE_ATTRIBUTE_REPARSE_POINT`**（避免误伤 OneDrive 等云盘同步目录中的占位文件）。
3. **默认忽略规则与目录早剪枝（`default_nas_push_ignore_globs`）**：
   - 当配置中 `ignore_globs_json` 为空数组 `[]` 时，以 L0 `vexel_kernel::default_snapshot_ignore_globs()`（含 `.git`/`.svn`/`node_modules` 及 `.tmp`/`.part`/`.crdownload`/`Thumbs.db`/`.DS_Store`/`desktop.ini`/`~$*` 等系统与临时杂项文件）为基础，补充与本地画廊 [vexel-plugin-local/src/lib.rs](https://github.com/leohu-hcl/vexel/blob/main/crates/vexel-plugin-local/src/lib.rs#L44-L53) 共享的 IDE/工具目录规则（`**/.vscode/**`、`**/.idea/**`、`**/.hg/**`、`**/__pycache__/**`）。
   - **与画廊扫描的刻意差异说明**：本地画廊 `scan_local_folder` 仅跳过硬编码目录列表 `SKIP_DIRS`（含 `target/`），仍显示普通临时文件；而 NAS 推送额外默认忽略临时/系统杂项文件以防污染团队共享库，且默认不忽略 `target/`（避免误跳美术目录名）与 Unity `**/*.meta`（美术向共享库交付时常需连带同步，按需由团队显式添加到自定义 `ignoreGlobs`）。
   - **目录早剪枝与大小写**：因 `globset` 中 `**/.git/**`、`**/node_modules/**` 不会直接匹配目录名 `.git` / `node_modules` 本身，扫描目录项 `rel_dir` 时必须判断 `ignore_set.is_match(rel_dir) || ignore_set.is_match(format!("{rel_dir}/__probe__"))`，命中立即调用 `walker.skip_current_dir()` 避免遍历海量忽略子树；在 Windows 端构建 `GlobBuilder` 时开启 `case_insensitive(true)`（防止漏掉 `Thumbs.DB` / `DESKTOP.INI` / `*.TMP`）。
4. **Windows / SMB 大小写不敏感碰撞防静默覆盖（Unicode 逐段比对 + 目录差异阻断 + 文件名两步对齐）**：
   - **启用条件**：Windows 端默认开启；非 Windows 端通过 `check_nas_writable` / `plan.rs` 中的临时大小写探针实测目标卷是否大小写不敏感（创建 `.vexel_case_probe_<uuid>.tmp` 并检测大写变体 `.VEXEL_CASE_PROBE_<uuid>.tmp` 是否存在，随即删除）按实测结果开启。
   - **Unicode 逐段大小写折叠**：统一使用 **Unicode 小写折叠**（按 `/` 拆段后对每段执行 `seg.to_lowercase()`，而非 `to_ascii_lowercase()`，覆盖 `Über.png`/`über.png` 等非 ASCII 字符），并基于远端真实目录枚举结果建立折叠索引。
   - **区分「仅文件名大小写差异」与「父目录大小写差异」**：若本地 `rel_path` 未精确命中远端，但逐段折叠索引命中远端实际路径 `remote_rel`（`local_rel != remote_rel`）：
     - **严禁判为 `added`**（否则会跳过冲突检测与备份直接覆写远端文件）；
     - 归入 `conflict`（有基线）或 `conflict_untracked`（无基线），在 `PushPlanItem` 中填充 `caseMismatchRemotePath: remote_rel` 与 `caseMismatchKind`，默认不勾选：
       - **`caseMismatchKind = "filename"`**（所有父目录段大小写完全一致，仅末段文件名不同，如 `UI/Btn_Play.png` vs `UI/btn_play.png`）：允许用户在二次确认后强推，执行器先备份 `remote_rel` 并写 `nas_push_journal`，随后执行**两步大小写对齐重命名**（`btn_play.png` → `.btn_play.png.<uuid>.old.vexel.tmp` → `.Btn_Play.png.<uuid>.vexel.tmp` 改名为精确大小写 `Btn_Play.png` → 删除 `.old.vexel.tmp`，失败按 journal 回滚），推送后下次预检稳定判为 `identical`；
       - **`caseMismatchKind = "directory"`**（任一父目录段存在大小写差异，如 `UI/Lobby/Icon.png` vs `ui/Lobby/Icon.png`）：**V1 明确禁止自动重命名远端共享目录**（避免牵连同目录内同事的其他资产或破坏外部路径引用），服务端强制以 `conflict_blocked` 阻断推送，UI 明确提示“远端目录为 `ui/Lobby/`、本地为 `UI/Lobby/`，请先统一目录大小写后再推送”。
   - **本地自碰撞拦截（非 Windows 推大小写不敏感卷）**：扫描本地目录时同样按 Unicode 逐段折叠建立索引；若本地同时存在折叠后同键的两个文件/目录（如 `UI/Icon.png` 与 `UI/icon.png`），全部标记为不可推送的冲突项并明确提示原因，避免后者静默覆盖前者。

### 3.3 Dry-Run 预检分类真值表

对作用域内的所有相对路径 `rel_path`，同时收集 **Local（本地磁盘）**、**Remote（NAS 目标目录）**、**Base（上次同步基线）** 三态：

| Local | Remote | Base | 内容/漂移判断条件 | 分类 `status` | 默认勾选 | 说明与建议操作 |
| :---: | :---: | :---: | --- | --- | :---: | --- |
| 存在 | 不存在 | 不存在 | — | `added`（新增） | 是 | NAS 上无此文件，安全新增 |
| 存在 | 不存在 | 存在 | — | `remote_deleted_conflict`（远端已删） | **否** | 上次同步过，但同事在 NAS 上删除/移走了它；需人工确认是否重新上传 |
| 存在 | 存在 | 任意 | `local_sha256 == remote_sha256`（且无大小写错位） | `identical`（已一致） | 否（跳过） | 内容完全一致，无需传输；**预检确认一致后幂等回填/刷新本地 `nas_push_baseline`（只写本地 SQLite，不写远端）**，避免首次绑定后微调单文件误报未跟踪冲突 |
| 存在 | 存在 | 存在 | `remote == Base` 且 `local != Base` | `modified`（安全更新） | 是 | 仅本地修改、NAS 未被他人改动，可安全覆盖（覆盖前按开关备份） |
| 存在 | 存在 | 存在 | **`local == Base` 且 `remote != Base`** | **`remote_ahead`（远端领先）** | **否** | **你本地未改动，但同事在 NAS 上已更新该文件**；强烈警示“若勾选推送会将 NAS 覆盖回旧版”（支持 4 模式视觉 Diff；为 V1.1 手动 Pull 快进预留标准状态） |
| 存在 | 存在 | 存在 | **`local != Base` 且 `remote != Base` 且 `local != remote`** | `conflict`（双方冲突） | **否** | **同事修改了 NAS 文件，且你本地也改了**；标红阻断，支持一键 4 模式视觉 Diff |
| 存在 | 存在 | 不存在 | `local_sha256 != remote_sha256`（或命中大小写错位） | `conflict_untracked`（首次同名冲突） | **否** | 首次绑定尚无基线但 NAS 已存在不同版本的同名文件，防初次误覆盖 |
| 不存在 | 存在 | 任意 | — | `remote_only`（仅 NAS 存在） | 不可选（只读展示） | **V1 护栏：绝不自动删除 NAS 文件**，仅列表提示差异 |

> **扫描性能模式（快速元数据候选 vs `strictHash` 严格全量哈希）与提交期内容硬约束**：
> - **核心原则**：`size + mtime` 匹配仅为 **Dry-Run 交互加速的候选快路径（`hashMode: "fast_metadata"`）**，因文件可在保持相同体积与时间戳（或受 SMB 1–2s 时间精度影响）的情况下发生内容篡改，**绝不能将元数据快判作为安全覆盖提交的唯一依据**。
> 1. **`strictHash: true`（严格全量内容模式）**：对所有双端均存在的文件强制跳过 `size + mtime` 快判，逐一执行流式 SHA-256（256 KB 缓冲）与三方基线比对（对标 [SnapshotService::preview_changes](https://github.com/leohu-hcl/vexel/blob/main/crates/vexel-kernel/src/services.rs#L84-L89) 的 `force_strict` 机制），彻底消除同大小同时间戳漏判；在预检栏提供「严格全量校验」一键入口，并在 `PushPlanResult.hashMode` 中明确返回本次扫描口径。
> 2. **`strictHash: false`（默认快速预检模式，面向大目录免全量读 SMB）**：
>    - 若存在 `Base` 且无大小写错位，先做双端元数据候选快判：
>      - `local_fast_unchanged = (local_size == base.local_size && local_mtime_ms == base.local_mtime_ms)`
>      - `remote_fast_unchanged = (remote_size == base.remote_size && remote_mtime_ms == base.remote_mtime_ms)`
>    - **双方均 fast_unchanged**：候选举为 `identical`（0 字节 I/O，且**不改写**已有基线，UI 提示“快速元数据匹配，如需字节级确认可点严格校验”）。
>    - **仅本地变更 + 远端 fast_unchanged**：流式计算 `local_sha256`；若等于 `base.synced_hash` 则判 `identical`，否则候选举为 `modified`（远端 0 字节读取；**但真正执行 `executePush` 覆盖该远端文件前，仍必须完成远端真实 SHA-256 核验，参见 §3.4 校验表第 4 步**）。
>    - **远端变更（`!remote_fast_unchanged`）**：先判定本地是否相对基线变化；若 `local_size != remote_size`，无需读远端字节即可直接分为 `remote_ahead` 或 `conflict`；若 `local_size == remote_size`，流式计算 `remote_sha256` 精准区分 `identical` / `modified` / `remote_ahead` / `conflict`。
>    - **无 `Base` 且双端存在**：若 `local_size != remote_size` 直接判 `conflict_untracked`；仅当 `local_size == remote_size` 时流式计算双端 SHA-256 区分 `identical` 与 `conflict_untracked`。
> 3. **基线幂等回填事务约束**：**仅对经过真实内容 SHA-256 校验确认 `local_sha256 == remote_sha256`（且无大小写错位）的 `identical` 项**，在扫描结束后通过**单次 SQLite 事务批量回填/刷新 `nas_push_baseline`**（绝不把仅凭 `size + mtime` 推测的结果写入新基线）；且 `previewPush` 开始前必须先检查 `nas_push_leases` 跨进程租约，若工作区存在在途推送或迁移屏障则直接拒绝。

### 3.4 端到端推送执行时序、提交日志与服务端强制判定表

```mermaid
sequenceDiagram
    actor User as 用户
    participant UI as workflow-nas-push
    participant RT as vexel-runtime (nasPush)
    participant Engine as NasPushEngine
    participant Local as 本地工作区 / 备份盘
    participant NAS as NAS SMB 共享目录

    User->>UI: 点击「预检变更」(默认快速 / 可选严格全量哈希)
    UI->>RT: call("nasPush", "previewPush", { workspaceId, strictHash })
    RT->>Engine: 恢复遗留 nas_push_journal -> plan_push(ws_root, target_root, baseline)
    Engine->>Local: 扫描本地目录 (is_symlink跳过, glob早剪枝, Unicode逐段折叠)
    Engine->>NAS: 校验 target_root 在线并扫描目标目录 (Unicode逐段折叠)
    Engine->>Engine: 单事务仅回填已真实哈希验证的 identical 项到本地 baseline
    Engine-->>UI: 返回 PushPlanResult (含 hashMode / expectedLocal* / expectedRemote*)

    opt 发现冲突或远端领先项 (conflict / conflict_untracked / remote_ahead)
        User->>UI: 点击冲突项「4 模式视觉 Diff」
        UI->>RT: call("nasPush", "prepareCompare", { workspaceId, relPath, remoteRelPath })
        RT->>NAS: PNG校验直拷 / 非PNG按1600px解码 -> MediaCache::store_ephemeral_png()
        RT-->>UI: 返回 { visualSupported, left(__media), right(local) }
        UI->>User: ctx.host.selection.openCompare() 跳转舞台对比
    end

    User->>UI: 确认勾选列表（冲突/远端领先需显式二次确认），点击「执行推送」
    UI->>RT: call("nasPush", "executePush", { workspaceId, transferId, items, backupBeforeOverwrite })
    Engine->>Engine: BEGIN IMMEDIATE 获取跨进程租约 nas_push_leases (RAII+心跳) + 恢复遗留 journal + 写入 nas_push_runs(running)

    loop 逐文件串行受控推送（每 256KB 检查 cancel_flag 并按需续租；短事务读写 SQLite）
        Engine->>Local: resolve_scoped_path() + 逐组件 symlink_metadata + [校验1] expectedLocalSize/Mtime
        Engine->>NAS: 逐组件 symlink_metadata 防链接替换 + [校验2/3] 远端存在性/元数据 & 服务端独立 baseline 强兜底
        alt 本地已变 / 远端漂移 / 未授权冲突 / 目录大小写差异
            Engine-->>UI: 跳过并标记 local_changed / conflict_changed / conflict_blocked
        else 校验通过
            opt 目标已存在（无论 backupBeforeOverwrite 开或关，均强制核验远端内容 SHA-256）
                alt backupBeforeOverwrite == true
                    Engine->>NAS: [校验4] 流式读取 NAS 旧版并同步算 actual_remote_sha256
                    Engine->>Local: 逐组件校验备份根边界 -> 写 <safeWsDir>/<ts>_<run6>/<relPath>.part -> 原子重命名
                else backupBeforeOverwrite == false
                    Engine->>NAS: [校验4] 流式读取 NAS 旧版计算 actual_remote_sha256 核验与预期/基线一致
                end
                Note over Engine: 备份失败 或 actual_remote_sha256 漂移<br/>立即清理 .part 并以 conflict_changed 中止该文件覆写
            end
            Engine->>NAS: 分块写入 .<name>.<uuid>.vexel.tmp (同步算 local_sha256) -> [校验5] 复核本地 stat -> sync_data() -> 显式 drop(file)
            Engine->>UI: EventBus 推送 vexel:nas-push-progress (仅计上传字节)
            Engine->>Engine: 短事务写入 nas_push_journal(stage='staged', expected_new_sha256)
            Engine->>NAS: [校验6] 重命名前毫秒级最终 metadata 复核 -> 原子重命名覆盖（仅 filename 大小写错位走两步对齐并更新 journal）
            Engine->>NAS: [校验7] 重读 fs::metadata(target) 获取真实 NAS remote_size/remote_mtime_ms
            Engine->>Engine: 单事务原子提交 nas_push_baseline + nas_push_run_items + DELETE nas_push_journal
        end
    end

    Engine->>Engine: 更新 nas_push_runs 终态(completed/partial_failed/cancelled) 并释放跨进程租约
    Engine-->>UI: 返回 PushExecutionResult（含 guaranteeNotice / backupDir / 每项明细）
```

**服务端强制冲突、双端 TOCTOU 与提交前内容核验契约（`executor.rs` 必须逐项独立执行，不得仅信任前端传参）**：

| 校验阶段 | 校验条件 | 失败/拦截结果 | 说明 |
| --- | --- | --- | --- |
| **1. 本地写前与路径校验** | 经 `resolve_scoped_path` + 逐组件 `symlink_metadata` 拒绝符号链接/Junction；若请求提供 `expectedLocalSize` / `expectedLocalModifiedMs`，比对当前本地 `fs::metadata` | 跳过，标记 `local_changed`（路径非法标 `failed`） | 防止预检/视觉 Diff 后在 Photoshop 改图保存或目录被替换 |
| **2. 远端路径与元数据初检** | 逐组件 `symlink_metadata` 确认从 `target_root` 到父目录与目标均无符号链接/Junction；核对 `actual_exists == expectedRemoteExists` 及元数据未漂移 | 跳过，标记 `conflict_changed` | 捕获预检到执行窗口期内他人抢建/删除/改写 |
| **3. 服务端独立基线兜底** | 独立读取 `nas_push_baseline`：<br>• 命中 `caseMismatchKind == "directory"` → **无条件阻断**；<br>• 当 `allowOverwriteConflict == false` 时，若命中 `caseMismatchKind == "filename"` / 无基线远端存在（`conflict_untracked`）/ 有基线远端缺失（`remote_deleted_conflict`）/ 远端偏离基线（`remote_ahead` / `conflict`） | 跳过，标记 `conflict_blocked` | 即使外部调用方或旧状态 UI 传了匹配的 `expectedRemote*`，服务端也绝不放行未授权覆盖 |
| **4. 覆盖前强制远端 SHA-256 核验（覆盖 `backupBeforeOverwrite=false`）** | 只要远端目标已存在且即将覆写：<br>• 开启备份时，流式备份顺带算出 `actual_remote_sha256`（零额外流量）；<br>• **关闭备份时，同样先流式读取远端计算 `actual_remote_sha256`**；<br>• 若 `expectedRemoteHash` 为 `Some(h)` 要求 `actual == h`；若为 `None` 且 `!allowOverwriteConflict` 且有基线，要求 `actual == base.synced_hash` | 清理 `.part` 并中止覆写，标记 `conflict_changed` | 彻底堵住「关备份跳过哈希」以及「同大小同时间戳被静默篡改」漏洞 |
| **5. 本地读中一致性校验** | 流式写完 `.vexel.tmp` 并算出 `local_sha256` 后，再次 `fs::metadata(local_path)` 校验 `(size, mtime_ms)` 与读前一致 | 删除 `.vexel.tmp`，标记 `local_changed` | 防止 Photoshop/Spine 正在写盘时读出半截文件并污染基线 |
| **6. 重命名前毫秒级最终复核** | `.vexel.tmp` 落盘关闭句柄并写入 `nas_push_journal(stage='staged')` 后、执行 `fs::rename` **前最后一步**，再次 `fs::metadata(&remote_target)` 核对存在性、`size` 与 `mtime_ms` 未在上传耗时窗口内被他人改动 | 删除 `.vexel.tmp` 与 journal，标记 `conflict_changed` | 将大文件上传期间长达数十秒的 SMB TOCTOU 窗口压缩至毫秒级；并在 DTO/UI 明确告知裸 SMB 无原子 CAS 导致的毫秒级残余窗口 |
| **7. 写后元数据回读与原子提交** | 原子重命名成功后，重读 `fs::metadata(&target_path)` 获取 NAS 实际 `remote_size` 与 `remote_mtime_ms`，在**单 SQLite 事务**内同步写入 `nas_push_baseline`、写入 `nas_push_run_items` 并删除对应 `nas_push_journal` | 若 `metadata` 偶发失败写入 `remote_mtime_ms = 0`；若进程在此前崩溃，下次连接由 `nas_push_journal` 按 `expected_new_sha256` 自动前滚提交或回滚清理 | 彻底闭合「远端已提交、基线未落盘」与「两步大小写重命名中间崩溃」的崩溃一致性缺口 |

---

## 4. 安全护栏、路径边界与零 Base64 视觉 Diff 细节

### 4.1 原子写防半图、Windows SMB 兼容性与取消清理

- **临时文件命名**：在目标文件所在目录创建 `.<原文件名>.<short_uuid>.vexel.tmp`（以 `.tmp` 结尾，天然命中 `vexel_kernel::default_snapshot_ignore_globs()` 中的 `**/*.tmp`，避免另一台运行 `vexel.workspace.nas` 巡检的客户端把临时文件扫入快照）。
- **长路径统一规范化**：Windows 下 `vexel_kernel::normalize_os_path` 仅在入参总长度 `> 220` 时自动追加 `\\?\` 前缀。因此凡是目录与 `rel_path` 拼接后的完整最终路径（包括远端目标路径、`.vexel.tmp` 路径及本地备份文件路径），**必须在拼接完成后再次经 `normalize_os_path` 规范化**，避免短父目录拼接深层 `rel_path` 超过 260 字符后触发 `ERROR_PATH_NOT_FOUND`。
- **分块流式传输与尽力协作取消（Cooperative Best-Effort Cancel）**：
  - 统一使用 256 KB buffer 流式读写计算 SHA-256 并触发进度回调（约每 512 KB 或 100 ms 节流发射一次 `vexel:nas-push-progress`）；`overallCopiedBytes` / `overallTotalBytes` **仅统计上传写入字节数**（备份读取阶段仅更新 `phase: "backing_up"` 与单文件 `fileCopiedBytes` / `fileTotalBytes`，避免总进度条在 `backing_up → copying` 间回跳或超过 100%）。
  - **取消语义诚实边界**：每个 256 KB chunk 边界检查 `cancel_flag` 并按需续约跨进程租约（正常网络下几十毫秒内响应）。但在**SMB 断网或服务端无响应**时，正在进行中的同步 OS `read`/`write`/`rename` 系统调用可能阻塞直至系统 SMB 超时返回，取消线程无法强杀内核态 I/O。因此 UI 点击取消后立即切换为「**正在中止（等待当前网络 I/O 返回）…**」；一旦当前 I/O 返回或出错，执行器立刻中止后续文件、在 NAS 可达时清理 `.vexel.tmp`（若已断网则保留 `nas_push_journal` 记录，待下次重连自动清理残留临时文件）并将剩余项标为 `cancelled`。
- **原子替换策略（`replace_file_atomic_with_retry`）**：
  1. 写完临时文件后调用 `file.sync_data()`（SMB 上若底层不支持 fsync 返回 `ErrorKind::Unsupported` 则降级忽略，仅保留 `flush()`）；
  2. **显式 `drop(tmp_file)` 关闭写句柄**、写入 `nas_push_journal(stage='staged')` 并执行**重命名前毫秒级最终 `metadata` 复核**后，再执行 `fs::rename(&tmp_path, &target_path)`（防止 Windows/Samba SMBv2 因打开句柄返回 `ERROR_SHARING_VIOLATION`）；若命中 `caseMismatchKind == "filename"` 强覆盖，按 §3.2(4) 执行两步安全对齐重命名并维护 journal 状态；
  3. **只读属性明确策略**：在重命名前（或 `PermissionDenied` 后）检查目标 `metadata.permissions().readonly()`。**V1 冻结策略：不私自强清目标文件的只读属性**，立即清理 `.tmp` 快速失败并返回清晰中文错误（“远端目标文件为只读属性，请先确认权限或版本库签出状态后再推送”），避免破坏受只读锁保护的资产；
  4. **按错误码区分重试**：仅对 Windows 瞬时共享/锁冲突（raw OS error `32` `ERROR_SHARING_VIOLATION` / `33` `ERROR_LOCK_VIOLATION`）进行最多 3 次指数退避重试（50ms → 150ms → 300ms）；对权限不足、磁盘满、路径非法等持久错误快速失败，失败时必须清理 `.vexel.tmp` 与 journal 残留，绝不留下破损目标文件。

### 4.2 路径安全校验、跨进程租约、生命周期与可写性探活

1. **本地源路径**：所有待推送文件的本地物理路径**必须**通过 `ctx.workspaces.resolve_scoped_path(workspace_id, rel_path)` 解析，并强制确认 `ws.source_kind == "local"`。
2. **NAS 目标路径校验（`validate_target_root`）与执行期逐组件防逃逸**：
   - **前置词法校验（必须在 `normalize_os_path` 追加 `\\?\` / `\\?\UNC\` 前执行）**：Windows 内核对 `\\?\` 路径不做 `.` / `..` / 重复 `\` 词法规范化，因此必须先拒绝空路径、相对路径（含 Windows 盘符相对路径如 `C:foo`）、`\\.\` 设备路径及包含 `..` 段的路径，折叠重复分隔符并去尾斜杠，再调用 `vexel_kernel::normalize_os_path`（支持 Windows `\\?\UNC\Server\Share\中文目录` 长路径）；
   - **根目录边界**：禁止盘符根目录（`C:\`、`D:\` 等 `Prefix::Disk` + 0 个 `Normal` 段）与 UNC 顶层主机路径（`\\192.168.1.10`）；允许已完整指定共享名的专用 UNC 共享根目录（`\\192.168.1.10\UI_Delivery`，Windows 下为 `Prefix::UNC` / `Prefix::VerbatimUNC` + `RootDir`）；
   - **防互嵌与防污染**：对路径的最近存在祖先做 `fs::canonicalize` 并拼接剩余子段后比对（防映射网络盘 `Z:\` 与 UNC 同源或 junction 绕过），**强制禁止**与本地源工作区根目录或 **Vexel `data_dir`** 相同或互为父子目录；
   - **执行期防检查后替换（Check-then-Use 防护）**：除 `saveTarget` 时校验外，**每次 `executePush` 开始与单文件创建目录/写备份/写 `.vexel.tmp`/重命名前均重新核验边界**：从 `target_root`（以及 `backup_root`）起**逐路径组件**检查 `fs::symlink_metadata`，禁止任何中间目录或目标文件为符号链接或 NTFS Junction；创建缺失子目录时改为逐段 `create_dir` + `symlink_metadata` 校验，禁止盲调 `create_dir_all` 穿透中途被替换的链接目录。
   - 相对目标路径拼接前一律通过 `vexel_kernel::sanitize_rel_subpath` 清洗，禁止 `..` 与绝对路径注入。
3. **自定义本地备份目录校验（`validate_backup_dir`）与工作区目录名安全清洗**：
   - **工作区 ID 安全映射（防路径遍历）**：核查 [workspace.rs](https://github.com/leohu-hcl/vexel/blob/main/crates/vexel-kernel/src/workspace.rs#L67-L82) 可知 `WorkspaceStore::upsert` 仅校验 `id` 非空，外部注册的 `workspace_id` 可能含 `/`、`\` 或 `..`。因此默认备份目录**严禁直接拼接原始 `workspace_id`**，一律通过确定性函数 `safe_workspace_dir_name(workspace_id)` 映射为 `<sanitized_ascii_prefix_max32>_<sha256(workspace_id)[..12]>`（仅允许 `[A-Za-z0-9_-]`，无碰撞且数学上杜绝路径逃逸），删除和统计前同步校验最终路径严格位于 `<backups_root>` 之内。
   - `customBackupDir` 为空时走默认 `<data_dir>/nas-push/backups`；
   - 非空时执行与 `validate_target_root` 相同的前置词法清洗、祖先 `canonicalize` 及执行期逐组件 `symlink_metadata` 校验，**强制禁止**：
     - 相对路径、盘符根目录（如 `C:\`、`D:\`）或含 `..` 路径；
     - UNC 网络路径（`\\Server\Share`——备份必须落在本地磁盘）；
     - 与本地源工作区根目录、NAS 目标目录或 **Vexel `data_dir`** 相同或互为父子目录；
     - 路径过长（Windows 下超过 200 字符时拒绝并提示，确保批次根目录可被 `explorer.exe` 正常打开）。
4. **可写性与大小写探活（`check_nas_writable`）**：
   - 先做存在性、是否目录与耗时统计；
   - 若最终目标目录尚未创建（例如用户新填的子目录 `\\nas\Art\UI_v2`），向上回溯最近存在的祖先目录检查可读/可写性，在结果中返回 `exists: false, canCreateDir: true/false`（目标配置保存允许指向尚未创建的子目录，首次推送时自动逐段校验创建）；
   - 若目录已存在，在目录内执行**双探针原子覆盖权限闭环**：`create(.vexel_write_probe_<uuid>_a.tmp)`（写入 1 字节）+ `create(.vexel_write_probe_<uuid>_b.tmp)` → 显式 `drop` 两个句柄 → **`rename(a -> b)` 实测覆盖已有目标文件** → `remove(b)`（异常路径均尽力清理残留），一次性验证企业 SMB ACL 所需的**创建、写入、重命名覆盖（含目标 DELETE 权）与删除**全套权限（探针文件名均以 `.tmp` 结尾，不会触发其他客户端 NAS 巡检）；
   - **大小写敏感性探活**：Windows 端默认 `caseInsensitive = true`；非 Windows 端在可写目录下顺带创建 `.vexel_case_probe_<uuid>.tmp` 并检测 `.VEXEL_CASE_PROBE_<uuid>.tmp` 是否存在后清理，返回 `caseInsensitive: boolean` 供 `plan.rs` 决定是否启用大小写折叠检测。
5. **跨进程 SQLite 租约、崩溃自愈与生命周期治理**：
   - **跨进程租约（覆盖桌面端 ↔ CLI 共享 WAL 并发）**：在 `nas_push.db` 中维护 `nas_push_leases` 表（配合 `PRAGMA busy_timeout = 5000` 与 `BEGIN IMMEDIATE` 原子抢锁），支持 `"ws:<workspace_id>"`、`"backup_dir:<key>"` 与 `"global:migrate"` 三类租约；每条租约包含 `owner_id`（`<pid>:<instance_uuid>`）、`pid`、`operation`、`run_id`、`heartbeat_ms` 与 `expires_ms`（默认 TTL 30s，推送期间每 5s 在分块循环心跳续租，RAII `Drop` 自动释放；若进程强杀导致租约超时，后续 `BEGIN IMMEDIATE` 事务可自动回收过期租约）。
   - **全路由统一租约策略**：`executePush`、`previewPush`、`saveTarget`、`removeTarget`、`cleanBackups`、`prepare_workspace_removal` 与 `begin_data_dir_migration` 全部接入 `nas_push_leases`（并辅以进程内 `cancel_tokens: Mutex<HashMap<String, Arc<AtomicBool>>>` 实现快速进程内协作取消）。
   - **SQLite 锁粒度铁律**：`Mutex<Connection>` 严禁跨越 SMB I/O、文件拷贝或 SHA-256 哈希计算持有，所有数据库与租约读写均通过毫秒级短事务完成；
   - **启动崩溃自愈与 Journal 恢复**：`NasPushEngine::open()` 启动时将本机已失效/残留的 `nas_push_runs(status = 'running')` 收敛为 `'interrupted'`；对 `nas_push_journal` 中遗留的单文件提交记录，在下次 `previewPush` / `executePush` 访问该 `(workspace_id, target_root)`（或启动时目标在线）时自动执行闭环恢复：
     1. 清理属于该 `run_id` 的遗留 `tmp_rel_path`；
     2. 若 `stage == 'old_parked'` 且目标不存在但 `old_tmp_rel_path` 存在，自动将 `old_tmp_rel_path` 恢复为 `remote_target_rel`；
     3. 若目标文件已存在且其 SHA-256 等于 `expected_new_sha256`，自动前滚提交 `nas_push_baseline`、清理残留 `old_tmp_rel_path` 并删除 journal 记录，彻底消除“重命名成功但基线未写入”导致的误报冲突。
   - **插件停用协作中止**：`NasPushBackendPlugin::new` 订阅 `EVENT_PLUGIN_TOGGLED`，当 `pluginId == "vexel.workflow.nas-push" && enabled == false` 时立即调用 `nas_push.cancel_all()` 置位全部进程内取消令牌。

### 4.3 覆盖前自动本地备份（`backupBeforeOverwrite`）

- **默认批次目录与可迁移存储设计**：
  - 默认落盘于 `<Vexel data_dir>/nas-push/backups/<safe_ws_dir>/<YYYYMMDD_HHmmss>_<short_run_id>/`（`<safe_ws_dir>` 由 `safe_workspace_dir_name(workspace_id)` 生成以防路径遍历；附带 6 位 run ID 消除同秒连续单文件推送或自动化测试时的目录碰撞；支持用户配置通过 `validate_backup_dir` 校验的 `customBackupDir` 覆盖根路径）；
  - **兼容 `set_data_dir` 数据目录迁移**：在 `nas_push_runs` 中记录 `backup_scope`（`'default' | 'custom'`）：默认备份的 `backup_dir` 列**仅存相对 `backups/` 的相对路径**（`<safe_ws_dir>/<ts>_<short_run_id>`），运行时动态拼接当前 `<data_dir>/nas-push/backups/`；仅 `'custom'` 存规范化绝对路径。配合 §5.3 的 `begin_data_dir_migration` 停写屏障与 `checkpoint_all_wals()?` 错误传播，迁移后历史备份自动跟随新目录生效，不会出现半截数据库、重复统计或“幽灵目录”。
- **按需建目录 + 受控标记**：仅当本次推送**实际发生了至少 1 个旧文件备份**时才创建时间戳批次目录，并在批次根目录写入 `.vexel-backup-run.json`（记录 `runId`、`workspaceId`、`createdMs`），同时回写 `nas_push_runs.backup_scope` 与 `backup_dir`；零覆盖推送不产生空目录。
- **单文件备份原子性 + 同步内容校验**：
  - 流式读取 NAS 旧版文件写入 `<backup_dir>/<rel_path>.part`（写入前逐组件复核备份目录无符号链接/Junction）的同时，在内存中顺带更新 `Sha256` 计算出 `actual_remote_sha256`（**零额外 SMB 流量**）；
  - 按 §3.4 校验表第 4 步比对 `expectedRemoteHash`（或无预期哈希且非强覆盖时的 `base.synced_hash`）；若发生漂移，立即删除 `.part` 并以 `conflict_changed` 中止该文件覆写；
  - 校验通过并 `flush` 后重命名为 `<backup_dir>/<rel_path>`；备份环节任何 I/O 失败均**直接中断该文件推送**，避免无备份覆盖。
- **安全清理规则**：`cleanBackups` **绝不对 `customBackupDir` 根目录做盲目递归删除**，仅清理 `nas_push_runs` 已登记且包含 `.vexel-backup-run.json` 标记（或位于默认 `<data_dir>/nas-push/backups/` 下）的受控批次子目录，并基于跨进程 `nas_push_leases` 跳过正在运行中的批次（跨桌面端/CLI 均生效且不受僵尸 DB 记录影响）。
- **备份目录快速打开（无头合规）**：`nasPush.openBackupDir({ runId })` 仅从 `nas_push_runs` 查出**已登记且存在的批次根目录路径**（按 `backup_scope` 动态解析），经 `display_clean_os_path` 剥离 Windows `\\?\` 扩展前缀（避免 `explorer.exe` 回退打开“文档”），再通过 `ctx.events.reveal_path(&clean_path)` 交由宿主壳层执行（Tauri 桌面端复用 `host_reveal_path`；CLI/无头环境清晰报错不拉起 GUI）。批次内深层子文件仍完整支持 >260 字符长路径，而批次根目录本身受 `validate_backup_dir` 长度约束保证可被资源管理器正常打开。

### 4.4 冲突文件 4 模式视觉 Diff（零 Base64 与最小权限隔离方案）

由于 `vexel://asset/...` 协议严格校验工作区沙箱，不能直接让前端传任意 NAS 绝对路径读取图片。本设计采用 **完全合规的零 Base64 临时媒体通道，且严格收窄后端解析边界**：

1. 前端对冲突/远端领先/更新项点击「视觉 Diff」时，调用 `ctx.host.call("nasPush", "prepareCompare", { workspaceId, relPath, remoteRelPath })`（其中 `remoteRelPath` 可选，命中大小写错位时传 `caseMismatchRemotePath`）。
2. Rust 后端：
   - 校验 `relPath`（与可选 `remoteRelPath`，经 `sanitize_rel_subpath` + 逐组件 `symlink_metadata`）在该工作区绑定的 NAS 目标目录内存在；
   - 按格式准备 `ephemeral` PNG 临时图：
     - **PNG 原文件**：校验 PNG 文件头后可直接流式拷贝至 `media-cache/ephemeral/`（保留原尺寸与压缩率，避免 `Fast + NoFilter` PNG 重编码带来的 3–10× 体积膨胀与额外 CPU 开销）；
     - **其余视觉格式（JPG/WebP/TGA/EXR/SVG/PSD/PSB）**：使用 `vexel_media_core::decode_visual_image(&remote_path, vexel_media_core::PIXEL_DIFF_MAX_SVG_SIDE)`（**固定 `1600`，与 `vexel_plugin_media::compute_pixel_diff_with_ext` 严格一致**，保证第 4 模式逐像素热力图零 `dimensionChanged` 误报）解码，并调用 `ctx.media_cache.store_ephemeral_png("nas_remote", &dyn_img)` 写入 `media-cache/ephemeral/`；
     - `MediaCache::prune_ephemeral_if_needed(&self, tag: &str)` 按精确前缀 `format!("{tag}_")` 分桶淘汰（每桶最多保留 48 个文件，重启自动清理），避免第 4 模式高频拖动容差滑块生成的 `pixel_diff_*` 淘汰正在对比的 `nas_remote_*` 左图。
   - 生成虚拟 `AssetRef`：
     ```json
     {
       "workspaceId": "__media",
       "relPath": "nas_remote_<pid>_<ts>_<seq>.png",
       "locator": { "kind": "virtual", "pluginId": "__media", "uri": "nas_remote_<pid>_<ts>_<seq>.png" }
     }
     ```
   - 构造 `left: AssetEntry`（远端 NAS 图像）与 `right: AssetEntry`（本地工作区文件）返回给前端。
3. **专用隔离解析（不污染 `RuntimeContext::resolve_asset_path`）**：
   - **禁止**在通用的 `RuntimeContext::resolve_asset_path` 中放行 `"__media"`（否则 `asset.exportFile`、`ocr.recognize` 等普通工作区路由都会隐式获得虚拟媒体空间权限）；
   - 改为**仅在 [crates/vexel-runtime/src/plugins/media.rs](https://github.com/leohu-hcl/vexel/blob/main/crates/vexel-runtime/src/plugins/media.rs#L72-L101) 的 `media.pixelDiff` 动作中**使用专用解析辅助函数：
     ```rust
     fn resolve_pixel_diff_side(
         ctx: &RuntimeContext,
         workspace_id: &str,
         rel_path: &str,
         sha256: Option<&str>,
     ) -> KernelResult<PathBuf> {
         if workspace_id == "__media" {
             // 仅允许通过合法单段 ephemeral 白名单读取 nas_remote_ 临时图
             if !rel_path.starts_with("nas_remote_") {
                 return Err(KernelError::InvalidArgument(format!(
                     "disallowed ephemeral media key for pixelDiff: {rel_path}"
                 )));
             }
             return ctx.media_cache.resolve_ephemeral_file(rel_path);
         }
         ctx.resolve_asset_path(workspace_id, rel_path, sha256, false)
     }
     ```
   - 权限边界收敛至单一只读动作 `media.pixelDiff`（且 `vexel://asset/preview/__ext/__media/...` 原本已在 `vexel-desktop` 中支持并受 `resolve_ephemeral_file` 单段白名单保护），其余工作区 API 零变动。
4. 前端拿到结果后直接调用 `ctx.host.selection.openCompare({ left, right, leftLabel: "NAS 远端当前版本", rightLabel: "本地待推送版本", title: relPath })`：
   - 并排 / 卷帘 / 洋葱皮直接通过 `vexel://asset/preview/__ext/__media/...` 流式加载；
   - 第 4 模式（Rust RGBA 逐像素热力图 `media.pixelDiff`）经由专用 `resolve_pixel_diff_side` 自动生效；
   - **超分辨率非原生格式已知权衡说明**：由于现有 `vexel://asset/preview/` 对本地 SVG 按 `2048px` 栅格化、对本地 `>2048px` PSD 缩放至 `2048px`，而 `nas_remote_*.png` 为保真 Mode 4 逐像素比对保留原始 PSD 分辨率与 `1600px` SVG 尺寸，在 2K/4K 屏上查看宽画幅 `>1600px` SVG 或 `>2048px` PSD 时，Mode 2/3（卷帘/洋葱皮）下左右固有像素尺寸可能略有差异（Mode 4 逐像素差完全对齐），后续如需要可在 V1.1 统一 preview 通道边长；
   - 若文件为非图像格式（如 `.json`/`.atlas`/`.txt` 等），`prepareCompare` 返回 `visualSupported: false` 与基础元信息差异（大小、修改时间、SHA-256 前缀），UI 友好提示不支持像素对比。

---

## 5. 数据持久化与 `StorageContributor` 设计

### 5.1 存储目录布局

所有持久化数据严格收拢于 `<Vexel data_dir>/nas-push/`：

```text
<data_dir>/nas-push/
├── nas_push.db              # SQLite WAL 数据库（目标配置、三方基线、推送历史、跨进程租约、WAL 提交日志）
├── nas_push.db-wal
├── nas_push.db-shm
└── backups/                 # 自动本地备份默认根目录
    └── <safe_ws_dir>/       # 由 safe_workspace_dir_name(workspace_id) 生成，杜绝路径遍历
        └── 20261221_103015_a1b2c3/
            ├── .vexel-backup-run.json
            └── UI/Lobby/btn_play.png
```

### 5.2 SQLite Schema（WAL 模式 + 跨进程租约 + 崩溃恢复提交日志）

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

-- 1. 本地工作区绑定的 NAS 推送目标配置（1 个本地工作区在 V1 对应 1 个主推送目标）
CREATE TABLE IF NOT EXISTS nas_push_targets (
    workspace_id            TEXT PRIMARY KEY,
    target_root             TEXT NOT NULL,              -- 规范化显示路径（如 \\192.168.1.10\Art\UI）
    subpath_filter          TEXT NOT NULL DEFAULT '',   -- 可选：作用域子目录前缀（保留完整相对路径，空表示整个工作区）
    backup_before_overwrite INTEGER NOT NULL DEFAULT 1, -- 1=开启覆盖前本地备份（默认开），0=关闭
    custom_backup_dir       TEXT NOT NULL DEFAULT '',   -- 可选自定义本地备份根目录，空则走 <data_dir>/nas-push/backups
    ignore_globs_json       TEXT NOT NULL DEFAULT '[]', -- 空数组表示采用 default_nas_push_ignore_globs()
    updated_ms              INTEGER NOT NULL
);

-- 2. 三方基线表（按 workspace_id + 规范化 target_root_key 隔离，换目标目录不会串基线）
--    target_root_key 规则：经 normalize_os_path -> display_clean_os_path -> 去尾斜杠；
--    仅在 #[cfg(windows)] 下转 Unicode 小写，非 Windows 平台保持大小写敏感。
CREATE TABLE IF NOT EXISTS nas_push_baseline (
    workspace_id     TEXT NOT NULL,
    target_root_key  TEXT NOT NULL,
    rel_path         TEXT NOT NULL,   -- 正斜杠相对路径，如 "UI/Lobby/btn_play.png"
    synced_hash      TEXT NOT NULL,   -- 上次成功同步（或真实哈希验证一致）的完整 SHA-256
    local_size       INTEGER NOT NULL,
    local_mtime_ms   INTEGER NOT NULL,
    remote_size      INTEGER NOT NULL,
    remote_mtime_ms  INTEGER NOT NULL,
    synced_ms        INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, target_root_key, rel_path)
);

CREATE INDEX IF NOT EXISTS idx_nas_push_baseline_ws_target
    ON nas_push_baseline (workspace_id, target_root_key);

-- 3. 推送执行历史主表（开始执行时即插入 status='running'，结束/取消时更新汇总，启动时将残留 running 收敛为 interrupted）
CREATE TABLE IF NOT EXISTS nas_push_runs (
    id                      TEXT PRIMARY KEY,
    workspace_id            TEXT NOT NULL,
    workspace_name          TEXT NOT NULL,
    target_root             TEXT NOT NULL,
    trigger_kind            TEXT NOT NULL,  -- "manual_batch" | "manual_single"
    status                  TEXT NOT NULL DEFAULT 'completed', -- "running" | "completed" | "partial_failed" | "cancelled" | "interrupted"
    backup_enabled          INTEGER NOT NULL,
    backup_scope            TEXT,           -- NULL | "default" | "custom"
    backup_dir              TEXT,           -- "default" 存相对 backups/ 的路径 (<safeWsDir>/<ts>_<run6>)，兼容 data_dir 迁移；"custom" 存规范化绝对路径
    added_count             INTEGER NOT NULL DEFAULT 0,
    updated_count           INTEGER NOT NULL DEFAULT 0,
    skipped_identical_count INTEGER NOT NULL DEFAULT 0,
    conflict_blocked_count  INTEGER NOT NULL DEFAULT 0,
    failed_count            INTEGER NOT NULL DEFAULT 0,
    cancelled_count         INTEGER NOT NULL DEFAULT 0,
    total_bytes_transferred INTEGER NOT NULL DEFAULT 0,
    duration_ms             INTEGER NOT NULL DEFAULT 0,
    created_ms              INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nas_push_runs_ws_time
    ON nas_push_runs (workspace_id, created_ms DESC);

-- 4. 推送执行单文件明细表
CREATE TABLE IF NOT EXISTS nas_push_run_items (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id          TEXT NOT NULL REFERENCES nas_push_runs(id) ON DELETE CASCADE,
    rel_path        TEXT NOT NULL,
    status          TEXT NOT NULL,  -- "added" | "updated" | "skipped_identical" | "local_changed" | "conflict_changed" | "conflict_blocked" | "cancelled" | "failed"
    size_bytes      INTEGER NOT NULL DEFAULT 0,
    backed_up       INTEGER NOT NULL DEFAULT 0,
    error           TEXT
);

CREATE INDEX IF NOT EXISTS idx_nas_push_run_items_run
    ON nas_push_run_items (run_id);

-- 5. 跨进程协作租约表（统一覆盖桌面端与未来 CLI 并发推送、配置修改、备份清理与 data_dir 迁移停写屏障）
CREATE TABLE IF NOT EXISTS nas_push_leases (
    resource_key TEXT PRIMARY KEY, -- "ws:<workspace_id>" | "backup_dir:<key>" | "global:migrate"
    owner_id     TEXT NOT NULL,    -- "<pid>:<instance_uuid>"
    pid          INTEGER NOT NULL,
    operation    TEXT NOT NULL,    -- "execute_push" | "preview_push" | "save_target" | "remove_target" | "clean_backups" | "remove_workspace" | "migrate"
    run_id       TEXT,
    acquired_ms  INTEGER NOT NULL,
    heartbeat_ms INTEGER NOT NULL,
    expires_ms   INTEGER NOT NULL  -- 默认 TTL 30s，执行期间每 5s 续约，过期后允许新进程原子接管
);

-- 6. 单文件提交预写日志（闭合“远端重命名成功 vs SQLite 基线落盘”及“两步大小写重命名中间崩溃”的崩溃一致性）
CREATE TABLE IF NOT EXISTS nas_push_journal (
    run_id              TEXT NOT NULL REFERENCES nas_push_runs(id) ON DELETE CASCADE,
    workspace_id        TEXT NOT NULL,
    target_root_key     TEXT NOT NULL,
    target_root         TEXT NOT NULL,
    rel_path            TEXT NOT NULL,
    remote_target_rel   TEXT NOT NULL,  -- 远端原路径（含大小写错位时的旧路径）
    tmp_rel_path        TEXT NOT NULL,  -- 本次写入的 .<name>.<uuid>.vexel.tmp 相对路径
    old_tmp_rel_path    TEXT,           -- 两步大小写对齐时的 .<old>.<uuid>.old.vexel.tmp
    expected_new_sha256 TEXT NOT NULL,  -- 待提交本地内容的 SHA-256
    local_size          INTEGER NOT NULL,
    local_mtime_ms      INTEGER NOT NULL,
    stage               TEXT NOT NULL,  -- "staged" | "old_parked" | "renamed"
    updated_ms          INTEGER NOT NULL,
    PRIMARY KEY (run_id, rel_path)
);

CREATE INDEX IF NOT EXISTS idx_nas_push_journal_ws_target
    ON nas_push_journal (workspace_id, target_root_key);
```

### 5.3 `StorageContributor`、迁移停写屏障与工作区删除一致性

`NasPushEngine` 实现 `vexel_kernel::StorageContributor`（参考 [ReviewEngine](https://github.com/leohu-hcl/vexel/blob/main/crates/vexel-plugin-review/src/lib.rs#L753-L787) 与 [SnapshotEngine](https://github.com/leohu-hcl/vexel/blob/main/crates/vexel-plugin-snapshot/src/lib.rs#L2066-L2189)）：
- `contributor_id()` → `"nas-push-backups"`
- `plugin_id()` → `"vexel.workflow.nas-push"`
- `checkpoint_wal()` → 执行 `PRAGMA wal_checkpoint(TRUNCATE)` 并**检查返回的 `(busy, log, checkpointed)` 状态**（若 `busy != 0` 则返回错误而非静默吞错）。
- **`begin_data_dir_migration()` / `end_data_dir_migration()`（停写屏障）**：
  - `begin_data_dir_migration()` 通过 `BEGIN IMMEDIATE` 在 `nas_push_leases` 中检查是否存在未过期的活跃推送/清理租约；若存在则直接拒绝迁移（提示等待完成或取消），否则原子写入 `"global:migrate"` 租约并置位进程内停写标志，阻塞一切新写入；
  - `VexelRuntime::set_data_dir` 按序执行：`begin_data_dir_migration()?`（RAII 守卫负责 `end_data_dir_migration`）→ `checkpoint_all_wals()?`（传播错误，任一失败立即中止并保持原目录不变）→ `copy_data_dir_safe(...)` → 写入 bootstrap 配置。
- `inspect_storage()`：
  - **严格遵守「停用即消失」**：`metrics` 必须返回空数组 `Vec::new()`（因 [StorageSettingsModal.tsx](https://github.com/leohu-hcl/vexel/blob/main/apps/desktop/src/shell/StorageSettingsModal.tsx#L401-L445) 会无视插件启停渲染 `metrics` 卡片）；
  - 将 `<data_dir>/nas-push/nas_push.db` 体积上报至 `db_bytes`（确保 `StorageInfo.dbBytes` 与 `totalDataBytes` 统计完整）；
  - 扫描默认本地备份目录 `<data_dir>/nas-push/backups/`，统计 `default_backup_runs`、`default_backup_files`、`default_backup_bytes` 计入 `disk_bytes`（跟随 `data_dir` 空间汇总与迁移）；
  - 仅对 `nas_push_runs` 中 `backup_scope = 'custom'` 登记的外部批次目录，单独在 `details.customBackupRuns / customBackupBytes` 中汇总展示（**不计入 `data_dir` 的 `disk_bytes` / `total_data_bytes`**，因 `backup_scope = 'default'` 存相对路径，迁移后绝不会与 `default` 重复计数；UI 同步注明外部自定义备份不随 `data_dir` 自动迁移）；
  - 若 `default_backup_bytes > 0`，上报 `label: "已停用 NAS 推送插件的本地备份数据"`、`has_residual_data: true`、`residual_bytes: default_backup_bytes`、`residual_summary`（如 `"N 个备份批次 · M 个文件"`）、`residual_detail` 与 `residual_actions: [{ id: "clear_all_backups", label: "清理全部默认 NAS 推送备份", danger: true, confirm_title: ..., confirm_description: ... }]`；
  - 当插件启用时，前端注册 `SettingsSection` 并声明 `handles: ["nas-push-backups"]` 接管展示（支持「清理 30 天前备份」与「清空全部受控备份」）；当插件停用时，宿主设置弹窗自动按遗留数据规则展示一行默认折叠的轻量回收提示。
- `run_storage_action(action, _payload)`：
  - 支持 `"clear_all_backups"`（供插件停用后宿主弹窗通过 `host_run_storage_action` 触发残留回收），跳过 `nas_push_leases` 中未过期活跃批次，清理所有默认受控备份批次并同步置空对应 DB 引用，按 [StorageSettingsModal.tsx](https://github.com/leohu-hcl/vexel/blob/main/apps/desktop/src/shell/StorageSettingsModal.tsx#L190-L204) 契约返回 `{ "message": "...", "tone": "success" | "info", "report": { ... } }`。
- **`prepare_workspace_removal(workspace_id)` + `on_workspace_removed(workspace_id)`（两阶段阻断，策略冻结）**：
  - `VexelRuntime::remove_workspace` 先对所有 contributor 调用 `prepare_workspace_removal(workspace_id)?`：`NasPushEngine` 在此阶段先触发本进程该工作区取消令牌并短暂等待（如 ≤ 2s），再通过 `nas_push_leases` 尝试独占 `"ws:<workspace_id>"` 租约；**若推送仍无法在窗口内中止或被其他进程（如 CLI）持有活跃租约，立即返回错误阻断整个删除流程，保证其他 contributor 数据与工作区配置完好无损**；
  - 预检全部通过后，再调用 `on_workspace_removed(workspace_id)?`（传播错误）：删除该工作区的 `nas_push_targets`、`nas_push_baseline`、`nas_push_runs`、`nas_push_journal` 与明细记录，并**同步删除 `<data_dir>/nas-push/backups/<safe_ws_dir>/` 下的历史备份**（经安全路径校验确认位于 `backups/` 内部；外部 `customBackupDir` 仅删 DB 记录，不擅自删外部目录文件），全部完成后才移除工作区并释放租约。

---

## 6. 插件清单、权限矩阵与前后端 API 契约

### 6.1 `plugins/workflow-nas-push/manifest.json`

```json
{
  "id": "vexel.workflow.nas-push",
  "name": "本地资产推送到 NAS",
  "version": "2.0.0",
  "apiVersion": "1.0",
  "tier": "built_in",
  "author": "Vexel Core",
  "description": "面向本地工作区的安全推送工具：支持可写性探活、三方基线冲突与远端领先检测、4 模式视觉 Diff、覆盖前自动本地备份与原子写防半图。",
  "activationEvents": ["onStartup"],
  "capabilities": [
    "assets:read",
    "fs:workspace-read",
    "fs:workspace-write",
    "image:primitives",
    "ui:toast"
  ]
}
```

> 说明：① `nas_push.db` 由 Rust Tier 0 引擎直接通过 `rusqlite` 持久化，不经 `kv.*` 原语（`storage:plugin-kv` 仅用于 [dispatcher.rs](https://github.com/leohu-hcl/vexel/blob/main/crates/vexel-primitives/src/dispatcher.rs#L120-L148) 的 `kv.*` 原语隔离），因此 V1 清单按最小权限原则**不声明无用的 `storage:plugin-kv`**，改由后端 **Owner-Only 调用者校验 + `fs:workspace-write`** 保护 `nas_push.db` 与 NAS 写操作；② 因插件需在左侧主导航（`order: 40`）和本地画廊顶栏常驻提供入口，V1 采用 `["onStartup"]`，但 `activate(ctx)` 仅做轻量扩展点注册，**启动时不触发任何磁盘扫描或网络探活**，冷启动耗时 < 1 ms。

### 6.2 后端路由表（Namespace：`nasPush`）与调用者边界

`NasPushBackendPlugin` 遵循 `require_owner_enabled() -> true`（插件停用时所有 `nasPush.*` 调用自动拒绝），并实施**双层安全门禁（Capability + Owner-Only）**：
- **高危写操作与系统动作（Owner-Only）**：`saveTarget`、`removeTarget`、`executePush`、`cancelPush`、`cleanBackups`、`openBackupDir` 除校验所需 Capability 外，**强制校验 `req.caller_plugin_id == "vexel.workflow.nas-push"`**（未来 CLI 宿主亦以该受信任内置身份调用），严禁其他外部插件（即使获批了 `fs:workspace-write`）跨命名空间篡改 `nas_push.db`、跳过人工确认触发 NAS 覆写、清空备份或滥弹系统文件管理器。外部插件如需唤起推送流程，统一通过前端 `ctx.host.intents.invoke("nasPush.previewWorkspace" / "nasPush.pushAsset")` 进入人工确认界面。
- **只读查询接口**：按 Capability 矩阵开放给具备对应只读权限的已启用插件。

| Action | 调用者限制 | 所需 Capability | 说明 |
| --- | --- | --- | --- |
| `getTarget` | 任意已启用插件 | `assets:read` | 获取指定本地工作区的推送目标配置（含默认备份路径提示） |
| `saveTarget` | **Owner-Only** | `fs:workspace-write` | 校验并保存/更新推送目标路径、子路径过滤、自动备份开关、自定义备份目录与忽略规则（获取跨进程租约） |
| `removeTarget` | **Owner-Only** | `fs:workspace-write` | 解绑推送目标（可选 `clearBaseline: boolean` 是否同时清除基线；获取跨进程租约） |
| `checkWritable` | **Owner-Only** | `fs:workspace-read` + `fs:workspace-write` | 规范化 UNC 路径并执行存在性/可创建性、延迟、双探针原子覆盖可写性及大小写敏感性探活 |
| `previewPush` | 任意已启用插件 | `fs:workspace-read` | 执行 Dry-Run 三方比对（支持 `strictHash` 与可选 `relPaths?: string[]` 定向快扫；自动恢复该目标遗留 journal） |
| `executePush` | **Owner-Only** | `fs:workspace-read` + `fs:workspace-write` | 执行用户勾选的文件推送（跨进程租约、逐组件防链接校验、双端 TOCTOU + 强制覆盖前远端 SHA-256 核验 + 重命名前最终复核、journal 崩溃自愈、实时进度事件） |
| `cancelPush` | **Owner-Only** | `fs:workspace-write` | 置位指定 `transferId` 的进程内协作取消标志（尽力中止，阻塞 SMB I/O 返回后生效） |
| `prepareCompare` | 任意已启用插件 | `fs:workspace-read` + `image:primitives` | 将远端 NAS 冲突/远端领先/更新图像写入 `MediaCache` 临时区（PNG 校验直拷 / 其余按 `1600px` 解码），返回左右 `AssetEntry` 或非视觉元信息对比 |
| `listRuns` | 任意已启用插件 | `assets:read` | 查询工作区历史推送批次列表（含 `status`、`backupScope`、解析后的 `backupDir` 与统计） |
| `getRunItems` | 任意已启用插件 | `assets:read` | 查询某次推送批次的单文件明细结果 |
| `getBackupStats` | 任意已启用插件 | `assets:read` | 查询本地备份占用空间、批次与文件数（区分默认目录与自定义备份目录） |
| `cleanBackups` | **Owner-Only** | `fs:workspace-write` | 仅清理受控登记批次目录（按跨进程租约跳过活跃批次；支持 `olderThanDays?: number`、可选 `includeCustomDirs?: boolean` 或清空全部） |
| `openBackupDir` | **Owner-Only** | `fs:workspace-read` | 仅限打开 `nas_push_runs` 中已登记且存在的本地备份批次根目录（按 `backupScope` 动态解析，经 `display_clean_os_path` + `EventBus::reveal_path` 委派桌面宿主） |

### 6.3 核心 TypeScript DTO 契约（`plugins/workflow-nas-push/src/types.ts`）

```ts
import type { AssetEntry } from "@vexel/sdk";

export interface NasPushTargetConfig {
  workspaceId: string;
  targetRoot: string;
  subpathFilter: string;
  backupBeforeOverwrite: boolean; // 默认 true
  customBackupDir: string;        // 空字符串表示使用默认 <dataDir>/nas-push/backups
  ignoreGlobs: string[];
  updatedMs: number;
}

export interface SaveTargetRequest {
  workspaceId: string;
  targetRoot: string;
  subpathFilter?: string;
  backupBeforeOverwrite?: boolean;
  customBackupDir?: string;
  ignoreGlobs?: string[];
}

export interface RemoveTargetRequest {
  workspaceId: string;
  clearBaseline?: boolean;
}

export interface NasWritableProbeResult {
  online: boolean;
  exists: boolean;
  canCreateDir: boolean;          // 目录尚不存在但祖先目录可写时为 true
  writable: boolean;              // 通过双探针 create -> write -> rename(overwrite) -> remove 闭环校验
  caseInsensitive: boolean;       // Windows 默认 true；非 Windows 经大小写探针实测
  isDir: boolean;
  latencyMs: number;
  normalizedPath: string;
  error?: string | null;
}

export interface PreviewPushRequest {
  workspaceId: string;
  /** 可选：单文件/子集定向快扫路径（不走全量 WalkDir） */
  relPaths?: string[];
  /** 可选：默认 false（快速元数据候选模式）；true 强制跳过 size+mtime 快判执行全量 SHA-256 校验 */
  strictHash?: boolean;
}

export type PushHashMode = "fast_metadata" | "strict_hash";

export type CaseMismatchKind = "filename" | "directory";

export type PushPlanStatus =
  | "added"
  | "modified"
  | "identical"
  | "remote_ahead"
  | "conflict"
  | "conflict_untracked"
  | "remote_deleted_conflict"
  | "remote_only";

export interface PushPlanItem {
  relPath: string;
  status: PushPlanStatus;
  defaultSelected: boolean;
  localExists: boolean;
  localSizeBytes: number;
  localModifiedMs: number;
  remoteExists: boolean;
  remoteSizeBytes: number;
  remoteModifiedMs: number;
  /** Windows/SMB 大小写不敏感场景下命中的远端实际大小写路径 */
  caseMismatchRemotePath?: string | null;
  /** "filename"=仅文件名大小写不同(强推可两步对齐)；"directory"=父目录大小写不同(V1 强制阻断) */
  caseMismatchKind?: CaseMismatchKind | null;
  /** 供 executePush 执行前二次乐观校验（防远端 TOCTOU） */
  expectedRemoteExists: boolean;
  expectedRemoteSize?: number | null;
  expectedRemoteModifiedMs?: number | null;
  expectedRemoteHash?: string | null;
  localSha256?: string | null;
  baselineSyncedMs?: number | null;
  isVisualAsset: boolean;
}

export interface PushPlanResult {
  workspaceId: string;
  targetRoot: string;
  scannedMs: number;
  hashMode: PushHashMode;
  recoveredJournalCount: number;
  addedCount: number;
  modifiedCount: number;
  identicalCount: number;
  remoteAheadCount: number;
  conflictCount: number;                // 双方均修改 (conflict)
  conflictUntrackedCount: number;       // 首次同名冲突 (conflict_untracked)
  remoteDeletedConflictCount: number;
  remoteOnlyCount: number;
  skippedSymlinkCount: number;
  /** 初始默认勾选项总字节估算；用户增减勾选后前端按当前勾选动态汇总 */
  selectedBytesEstimate: number;
  items: PushPlanItem[];
}

export interface PushExecuteItemInput {
  relPath: string;
  allowOverwriteConflict: boolean;
  /** 供 executePush 防本地侧 TOCTOU（预检后本机又改图保存） */
  expectedLocalSize?: number | null;
  expectedLocalModifiedMs?: number | null;
  expectedRemoteExists: boolean;
  expectedRemoteSize?: number | null;
  expectedRemoteModifiedMs?: number | null;
  expectedRemoteHash?: string | null;
  caseMismatchRemotePath?: string | null;
  caseMismatchKind?: CaseMismatchKind | null;
}

export interface PushExecuteRequest {
  workspaceId: string;
  /** 必填：由前端调用前预生成，用于绑定进度事件与 cancelPush */
  transferId: string;
  triggerKind?: "manual_batch" | "manual_single";
  backupBeforeOverwrite?: boolean; // 允许本次临时覆盖配置中的开关
  items: PushExecuteItemInput[];
}

export type PushRunStatus =
  | "running"
  | "completed"
  | "partial_failed"
  | "cancelled"
  | "interrupted";

export type PushRunItemStatus =
  | "added"
  | "updated"
  | "skipped_identical"
  | "local_changed"
  | "conflict_changed"
  | "conflict_blocked"
  | "cancelled"
  | "failed";

export interface PushExecutionItemOutcome {
  relPath: string;
  status: PushRunItemStatus;
  sizeBytes: number;
  backedUp: boolean;
  error?: string | null;
}

export interface PushExecutionResult {
  runId: string;
  workspaceId: string;
  targetRoot: string;
  status: PushRunStatus;
  /** 明确标注本次提交的协议一致性级别（裸 SMB 下固定为 best_effort_smb_rename） */
  commitGuarantee: "best_effort_smb_rename";
  backupEnabled: boolean;
  backupScope?: "default" | "custom" | null;
  /** 解析为当前可用绝对路径的批次根目录（无覆写时为 null） */
  backupDir?: string | null;
  addedCount: number;
  updatedCount: number;
  skippedIdenticalCount: number;
  conflictBlockedCount: number;
  failedCount: number;
  cancelledCount: number;
  totalBytesTransferred: number;
  durationMs: number;
  items: PushExecutionItemOutcome[];
}

export interface PrepareCompareResult {
  visualSupported: boolean;
  relPath: string;
  left?: AssetEntry | null;
  right?: AssetEntry | null;
  /** 非视觉资产时的基础元信息对比 */
  metaDiff?: {
    localSizeBytes: number;
    localModifiedMs: number;
    localSha256Prefix?: string | null;
    remoteSizeBytes: number;
    remoteModifiedMs: number;
    remoteSha256Prefix?: string | null;
  } | null;
  message?: string | null;
}

export interface PushRunSummary {
  id: string;
  workspaceId: string;
  workspaceName: string;
  targetRoot: string;
  triggerKind: "manual_batch" | "manual_single";
  status: PushRunStatus;
  backupEnabled: boolean;
  backupScope?: "default" | "custom" | null;
  backupDir?: string | null;
  backupExists: boolean;
  addedCount: number;
  updatedCount: number;
  skippedIdenticalCount: number;
  conflictBlockedCount: number;
  failedCount: number;
  cancelledCount: number;
  totalBytesTransferred: number;
  durationMs: number;
  createdMs: number;
}

export interface PushRunItemRecord {
  id: number;
  runId: string;
  relPath: string;
  status: PushRunItemStatus;
  sizeBytes: number;
  backedUp: boolean;
  error?: string | null;
}

export interface BackupStatsResult {
  defaultBackupDir: string;
  defaultBackupRuns: number;
  defaultBackupFiles: number;
  defaultBackupBytes: number;
  customBackupRuns: number;
  customBackupFiles: number;
  customBackupBytes: number;
}

export interface CleanBackupsRequest {
  olderThanDays?: number | null;
  includeCustomDirs?: boolean;
}

export interface CleanBackupsResult {
  removedRuns: number;
  removedFiles: number;
  reclaimedBytes: number;
  skippedActiveRuns: number;
}

/** 对应后端事件名：vexel:nas-push-progress（overall* 仅计上传写入字节，不含备份读取字节） */
export interface NasPushProgressEvent {
  transferId: string;
  workspaceId: string;
  currentIndex: number;
  totalCount: number;
  relPath: string;
  phase: "verifying" | "backing_up" | "copying" | "renaming" | "done" | "cancelled" | "error";
  fileCopiedBytes: number;
  fileTotalBytes: number;
  overallCopiedBytes: number;
  overallTotalBytes: number;
  bytesPerSec: number;
}
```

---

## 7. 前端 UI 交互与组件拆分（Figma × Linear 规范）

严格遵循 `@vexel/ui-kit` 原语与 `vx-*` 语义色板（单组件 ≤ 350 行）。

### 7.1 SDK 扩展点与跨视图传参设计（`plugins/workflow-nas-push/src/index.tsx` + `pendingRequest.ts`）

> **宿主行为约束说明**：核查 [pluginLoader.ts](https://github.com/leohu-hcl/vexel/blob/main/apps/desktop/src/runtime/pluginLoader.ts#L238-L253)、[App.tsx](https://github.com/leohu-hcl/vexel/blob/main/apps/desktop/src/App.tsx#L101-L103) 与 [main.tsx](https://github.com/leohu-hcl/vexel/blob/main/apps/desktop/src/main.tsx#L6-L9) 可知：① `activityRail.handlesIntents` 只调用 `focusView` 并丢弃 `payload`；② 视图在首次访问前尚未挂载，纯 `ctx.host.events.emit` 会丢失首次冷跳转事件；③ 开发环境启用了 React `<StrictMode>`（首次挂载触发 `mount → cleanup → remount`），若 `useEffect` 直接弹出清空队列会在二次挂载时丢请求。因此采用 **`registerIntent` + 带单调 `requestId` 的幂等 `peek / ack` 队列（`pendingRequest.ts`）** 保证冷/热跳转与 StrictMode 100% 可靠：

1. **`ctx.registerActivityRail`**：
   - `id: "nas-push"`，`title: "NAS 推送"`，`shortLabel: "推送"`，`order: 40`
   - `roles: ["publisher"]`，`handlesIntents: ["nasPush.openView"]`（仅无参切视图）
   - `icon`: `<UploadCloud className="w-4 h-4" />`
2. **显式带参 Intent（`ctx.registerIntent`）**：
   - `nasPush.previewWorkspace`（payload：`{ workspaceId: string }`）：生成单调 `requestId` 写入 `pendingRequest.ts` → 调用 `ctx.host.workspaces.setActive(payload.workspaceId)`（同步全局顶栏 `WorkspaceSwitcher`）→ 调用 `ctx.host.focusView("nas-push")` → 发射内部唤醒事件 `ctx.host.events.emit("nasPush:pending-request", req)`；`NasPushView` 在挂载与事件监听时通过 `peekPendingRequest()` 按 `requestId` 去重消费，待实际启动/结束后再 `ackPendingRequest(requestId)`（`useEffect` 依赖保持 `[ctx]`，避免重复向 `ctx.subscriptions` 追加监听句柄）。
   - `nasPush.pushAsset`（payload：`{ workspaceId: string; relPath: string }`）：同上机制，同步激活工作区并跳至 `nas-push` 后仅对该单文件触发 `previewPush({ workspaceId, relPaths: [relPath] })` 定向快扫（未绑定目标时自动聚焦目标路径输入框引导绑定）。
3. **`ctx.registerToolbarAction`**：
   - `id: "nas-push.gallery-trigger"`，`scope: "gallery"`，`order: 30`
   - `when: (ws) => ws.sourceKind === "local"`
   - 组件 `GalleryPushAction.tsx`：点击调用 `ctx.host.intents.invoke("nasPush.previewWorkspace", { workspaceId: workspace.id })`。
4. **`ctx.registerAssetAction`**：
   - `id: "nas-push.push-single"`，`label: "推送此文件到 NAS"`，`order: 30`
   - `when: (asset, ws) => ws?.sourceKind === "local" && !asset.assetRef.revisionId`
   - 行为：校验 `if (!workspace) return;` 后调用 `ctx.host.intents.invoke("nasPush.pushAsset", { workspaceId: workspace.id, relPath: asset.assetRef.relPath })`。
5. **`ctx.registerCommand`**：
   - `nasPush.open`：「NAS 推送：打开本地推送工作台」
   - `nasPush.previewCurrent`：「NAS 推送：预检当前本地工作区变更」
6. **`ctx.registerSettingsSection`**：
   - `id: "nas-push.backups"`，`title: "NAS 推送本地备份"`，`scope: "storage"`，`order: 40`，`handles: ["nas-push-backups"]`

### 7.2 主视图布局草图（`NasPushView.tsx`）

```text
+--------------------------------------------------------------------------------------+
| [UploadCloud] NAS 推送 · 当前工作区: MyGame_UI (local)   [预检与推送 | 历史与备份]   |  <- ViewHeader (40px)
+--------------------------------------------------------------------------------------+
| 目标 NAS 目录: [ \\192.168.1.10\ArtVault\UI_Delivery         ] [选择] [可写探活]     |
| 状态: ● 可写 14ms  | [✓] 覆盖前自动备份到本地 (默认目录/更改)  | 子目录过滤: [全部]   |  <- 策略条
|                                                   [保存配置] [预检变更] [执行推送]   |
+--------------------------------------------------------------------------------------+
| 筛选: [全部 20] [新增 6] [更新 8] [需关注 4 ⚠] [远端独有 2]     搜索: [输入路径...]   |
| ------------------------------------------------------------------------------------ |
| [ ] ⚠ UI/Lobby/btn_play.png      [双方冲突]   本地 128KB ↔ NAS 114KB    [视觉 Diff]  |
| [ ] ⚠ UI/Lobby/bg_home.png       [远端领先]   本地未改 · NAS 已被同事更新 [视觉 Diff]  |
| [x] + UI/Lobby/icon_new.png      [新增]       本地 42KB  → NAS (新建)                |
| [x] ~ UI/Shop/banner.psd         [安全更新]   本地 18MB  → NAS 17.5MB   [视觉 Diff]  |
| [ ] · UI/Legacy/old_logo.png     [仅NAS存在]  保留不删除                             |
+--------------------------------------------------------------------------------------+
| [进度条 64% · 正在备份/写入 UI/Shop/banner.psd (42.5 MB/s)] [取消] 已选 9 项 · 18.4MB |  <- 底部状态/操作条
+--------------------------------------------------------------------------------------+
```

- **非本地工作区兜底态**：如果用户当前选中的是 `nas` 或 `adhoc` 工作区，视图顶部给出温和提示（`EmptyState`）并直接列出已挂载的本地工作区快捷切换按钮，不报错、不混淆数据源。
- **预检模式与保证边界提示**：策略条提供「预检变更（快速）」与「严格全量校验（SHA-256）」入口；快速模式下在结果栏提示当前基于元数据候选匹配（实际覆写前仍会做远端内容哈希核验），对 `caseMismatchKind === "directory"` 的冲突行禁用勾选并直接标明远端目录实际大小写。
- **二次确认保护**：
  - 只要勾选列表中包含任意 `conflict` / `conflict_untracked` / `remote_ahead` / `remote_deleted_conflict` 项（含 `caseMismatchKind === "filename"` 项），点击「执行推送」时弹出 `ConfirmDialog`：
    - 分类列出待强覆盖数量，若包含 `remote_ahead` 特别红字警示「包含 N 个仅远端更新的文件，强制推送将把同事的最新版本回退为你的旧版」；
    - 明确展示当前备份开关状态（开启时显示备份根目录，关闭时红色高亮警示不可恢复），并附一行诚实提示「裸 SMB 共享无服务端原子锁，若其他同事在重命名瞬间同时写入仍存在极窄竞态窗口，建议保持本地备份开启」。
- **大目录扫描与断网协作取消 UX**：预检与推送期间禁用重复提交按钮，执行推送时底部状态条提供「取消推送」按钮（点击后切换为「正在中止（等待当前网络 I/O 返回）…」，调用 `nasPush.cancelPush`），并友好呈现部分失败、中断或待重连恢复的结果明细。

---

## 8. V1.1+ 演进预留

本设计刻意在底层留好扩展接口，避免后续需求变化时推翻重来：
1. **平滑扩展手动 Pull（NAS → 本地目录）**：复用同一张 `nas_push_baseline` 表与 `nas_push_targets` 绑定关系，在 `plan.rs` 中将 `remote_only`、`remote_ahead`（安全快进）与 `conflict` 暴露给对称的 `execute_pull`，并在覆盖本地未保存文件前同样复用本地备份机制。
2. **关联资产成组提示**：针对 Spine（`.skel`/`.json` + `.atlas` + `.png`）等配套资源，在 `PushPlanTable` 中对“只勾选了套件部分文件”的情况弹出轻量警示，减少半提交。
3. **CLI 接入**：后续在 `crates/vexel-cli` 新增 `vexel-cli nas-push preview/run --workspace <id> --json`，直接复用 `VexelRuntime` 与 `nasPush` 路由（以受信任内置身份调用），通过共享的 SQLite WAL 与 **`nas_push_leases` 跨进程租约表**实现桌面端与 CLI 的安全互斥（且 `reveal_path` 在 CLI 模式下安全降级，不触发 GUI 进程）。

---

## 9. 分阶段实施计划与 V1 验收门槛

### 9.1 实施步骤

- **Phase 1：L0 事件/存储生命周期抽象与后端核心引擎（`crates/vexel-kernel`、`crates/vexel-media-core`、`crates/vexel-plugin-nas-push`）**
  - 在 `vexel-kernel` 新增 `EVENT_NAS_PUSH_PROGRESS`、`HostEventSink::reveal_path` 默认方法，以及 `StorageContributor` 的 3 个默认钩子（`prepare_workspace_removal`、`begin_data_dir_migration`、`end_data_dir_migration`）；在 `vexel-media-core` 导出 `PIXEL_DIFF_MAX_SVG_SIDE` 并实现 `prune_ephemeral_if_needed(&self, tag: &str)` 精确前缀分桶淘汰。
  - 完成 `health.rs`、`plan.rs`、`executor.rs`、SQLite WAL Schema（含 `backup_scope` 相对路径、跨进程 `nas_push_leases` 租约表、单文件崩溃恢复 `nas_push_journal` 表、安全工作区目录名 `safe_workspace_dir_name`）与 `StorageContributor`（`metrics: []`、`db_bytes`、`checkpoint_wal` 检错与 `run_storage_action`）。
  - 编写完整 Rust 单元测试：
    - UNC 规范化、前置词法校验（拒绝相对路径/`C:foo`/`..`/盘符根/与工作区或 `data_dir` 互嵌，正确处理 UNC 共享根）、长路径拼接规范化、`customBackupDir` 边界与长度校验、**恶意 `workspace_id`（含 `../`、`/`、`\`）安全目录名清洗与逃逸拦截**、执行期逐组件 `symlink_metadata` 拒绝中途替换的符号链接/Junction；
    - 双探针原子覆盖可写探活（`a -> b` 覆盖重命名）、未创建子目录祖先探测与非 Windows 大小写探针；
    - 8 种三方状态分类（覆盖 `remote_ahead` 与 `conflict` 区分、快速模式 vs `strictHash: true` 捕获**同大小同时间戳内容篡改**、仅真实哈希验证通过的 `identical` 才单事务回填基线、远端离线报错阻断 vs 未创建 `subpath_filter` 视为空集、子集 `relPaths` 定向快扫与过滤提示、`globset` 目录早剪枝、`is_symlink()` 跳过、Unicode 非 ASCII 大小写折叠、`filename` 与 `directory` 大小写碰撞分离、本地自碰撞拦截）；
    - 双端 TOCTOU、**`backupBeforeOverwrite = false` 同样执行覆盖前远端 SHA-256 核验**、重命名前最终 `metadata` 复核、服务端独立基线兜底（含 `caseMismatchKind == "directory"` 无条件阻断）；
    - 仅文件名大小写碰撞强推两步对齐重命名（推送后立即再次 `previewPush` 稳定判为 `identical`）、**模拟远端重命名后/两步改名中间进程崩溃并通过 `nas_push_journal` 自动前滚或回滚恢复**、推送后回读 NAS `metadata` 写入真实 `remote_mtime_ms`；
    - 跨进程 `nas_push_leases` 互斥、过期租约自愈、备份失败阻断覆写、同秒多次推送目录不碰撞、临时文件显式关句柄原子写、目标只读位快速失败、`cancelPush` 协作取消与断网重连后 journal 残留清理；
    - `data_dir` 迁移停写屏障（在途推送阻断迁移、`checkpoint_wal` 失败中止迁移）、迁移后相对路径备份不重复统计且可正常清理、受控批次清理（不误删自定义目录外部文件）、`prepare_workspace_removal` 阻断删除活跃推送工作区、`run_storage_action` 契约校验。
- **Phase 2：Runtime 与桌面宿主最小接线（`crates/vexel-runtime`、`crates/vexel-desktop`）**
  - 新增 `crates/vexel-runtime/src/plugins/nas_push.rs` 并注册 `BackendPlugin`（**Owner-Only** 写校验 + 订阅 `EVENT_PLUGIN_TOGGLED` 停用即 `cancel_all()`）、`StorageContributor`、`VexelRuntime.nas_push` 与 `manifest.json`。
  - **仅**在 `crates/vexel-runtime/src/plugins/media.rs` 的 `media.pixelDiff` 接入专用 `__media` 解析函数（`nas_remote_` 前缀白名单），保持 `RuntimeContext::resolve_asset_path` 零改动；在 `crates/vexel-runtime/src/lib.rs` 与 `storage.rs` 落地两阶段 `remove_workspace` 错传与 `set_data_dir` 停写屏障 + `checkpoint_all_wals()?` 错传；在 `TauriHostEventSink` 导入 `display_clean_os_path` 并实现 `reveal_path`。
  - 更新 `builtin_manifests_load_from_single_source_of_truth` 断言（`10 → 11`），补充 Runtime 级集成测试（含外部插件即使持有 `fs:workspace-write` 调 `saveTarget`/`executePush`/`cleanBackups` 仍被 Owner-Only 拒绝、`asset.exportFile`/`ocr.recognize` 拒绝 `__media` 虚拟工作区、禁用插件后路由失效并置位取消、在途推送阻断 `remove_workspace` 与 `set_data_dir`、停用插件后 `metrics` 为空且仍可通过 `run_storage_action` 清理残留备份）。
- **Phase 3：前端插件与存储设置区块（`plugins/workflow-nas-push` + 宿主接线）**
  - 实现 `manifest.json`、`index.tsx`、`pendingRequest.ts`（StrictMode 幂等 `peek / ack`）、`NasPushView.tsx`（含快速/严格全量校验切换与强/尽力保证提示文案）、`PushPlanTable.tsx`、`PushHistoryPanel.tsx`、`GalleryPushAction.tsx`、`NasPushStorageSection.tsx`。
  - 接入 `apps/desktop/src/builtins/m1Plugins.tsx`、`apps/desktop/package.json`、`apps/desktop/vite.config.ts`（`optimizeDeps.exclude`）、`apps/desktop/src/runtime/hostApi.ts`（带 `mockRequireEnabled` / `mockCheckCap` / Owner-Only 的浏览器预览 Mock）与 `scripts/check-architecture.mjs`，完成 `vexel:nas-push-progress` 实时进度与协作取消控制渲染。
- **Phase 4：门禁检查与端到端验收**
  - 依次运行：
    - `npm run check:arch`（验证 5 项架构门禁全部通过）
    - `npm run typecheck`
    - `npm run test:rust`

### 9.2 V1 冻结验收门槛（发布前必过矩阵）

1. **三环境文件系统实测矩阵（Windows 本地 NTFS / Windows 局域网 SMB / Linux 挂载 SMB）**：
   - 原子覆盖（含打开句柄/防毒锁重试、只读目标快速失败）；
   - **同大小同时间戳内容篡改**（验证 `strictHash: true` 预检检出，以及快速模式下 `executePush` 无论 `backupBeforeOverwrite` 开或关均在覆写前凭远端 SHA-256 拦截）；
   - **断网期间协作取消与重连自愈**（验证 UI 明确显示等待当前 I/O 返回，网络恢复后 journal 自动清理 `.vexel.tmp`）。
2. **跨进程并发与 `data_dir` 迁移一致性测试**：
   - 双进程（模拟桌面端 + CLI 共享 WAL）并发操作同一工作区被 `nas_push_leases` 互斥拦截，强杀持锁进程后租约超时自愈；
   - 推送进行中发起 `set_data_dir` 与 `remove_workspace` 均被明确阻断且零数据破坏；推送完成后执行 `data_dir` 迁移，历史备份自动可统计、可打开、可清理。
3. **崩溃恢复闭环测试**：
   - 注入故障模拟「远端 `fs::rename` 成功后、`nas_push_baseline` 落盘前崩溃」与「文件名大小写两步改名停在 `old_parked` 崩溃」→ 重启重连后由 `nas_push_journal` 自动前滚或回滚，绝不遗留孤立 `.old.vexel.tmp` 或误报冲突。
4. **路径安全与大小写边界测试**：
   - 恶意 `workspace_id`（`../escape`）、执行前替换目标/备份子目录为符号链接/Junction、Unicode 非 ASCII 文件名碰撞、`directory` 级大小写碰撞无条件阻断、`filename` 级大小写碰撞强推对齐后下次预检变为 `identical`。
5. **交互、视觉 Diff 与「停用即消失」验收**：
   - 开发模式（`<StrictMode>`）冷启动画廊快捷按钮/右键单文件推送，验证顶栏工作区同步与定向快扫；
   - 4 模式视觉 Diff 验证 PNG/PSD/SVG（含高频拖动容差滑块不 404，且 `asset.exportFile`/`ocr.recognize` 不接受 `__media`）；
   - API 返回 `hashMode` / `commitGuarantee` 且 UI 清晰区分强保证与裸 SMB 残余竞态边界；
   - 停用 `vexel.workflow.nas-push` 后所有导航/按钮/右键/命令/设置区块与顶部卡片干净消失，仅在有默认备份残留时底部出现轻量折叠回收行且 `vexel.workspace.nas` 原有只读拉取完全不受影响。
