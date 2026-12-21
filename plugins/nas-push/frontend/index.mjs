const shared = window.__VEXEL_SHARED__;
const { react: React, uiKit, loadIcons } = shared;
const { createElement: h, useCallback, useEffect, useMemo, useRef, useState } = React;
const {
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  Input,
  SegmentedControl,
  StatusPill,
  ViewHeader,
} = uiKit;

const PENDING_EVENT = "nasPush:pending-request";
let nextReqId = 1;
let pendingReq = null;

function enqueuePending(kind, workspaceId, relPath) {
  pendingReq = { requestId: nextReqId++, kind, workspaceId, relPath: relPath || null };
  return pendingReq;
}

function peekPending() {
  return pendingReq;
}

function ackPending(requestId) {
  if (pendingReq && pendingReq.requestId === requestId) pendingReq = null;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatTimeMs(ms) {
  if (!ms) return "—";
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function isRisky(status) {
  return (
    status === "conflict" ||
    status === "conflict_untracked" ||
    status === "remote_ahead" ||
    status === "remote_deleted_conflict"
  );
}

const PLAN_STATUS_META = {
  added: { label: "新增", tone: "approved" },
  modified: { label: "安全更新", tone: "synced" },
  identical: { label: "已一致", tone: "neutral" },
  remote_ahead: { label: "远端领先", tone: "pending" },
  conflict: { label: "双方冲突", tone: "rejected" },
  conflict_untracked: { label: "同名冲突", tone: "rejected" },
  remote_deleted_conflict: { label: "远端已删", tone: "pending" },
  remote_only: { label: "仅NAS存在", tone: "neutral" },
};

const RUN_STATUS_META = {
  running: { label: "执行中", tone: "synced" },
  completed: { label: "已完成", tone: "approved" },
  partial_failed: { label: "部分失败", tone: "rejected" },
  cancelled: { label: "已取消", tone: "pending" },
  interrupted: { label: "异常中断", tone: "rejected" },
};

function getWorkspaceRoot(ws) {
  return ws && typeof ws.settings?.rootPath === "string" ? ws.settings.rootPath : "";
}

function PushPlanTable({
  plan,
  selected,
  busy,
  comparingPath,
  onToggleItem,
  onSelectSafe,
  onClearSelection,
  onCompare,
}) {
  const [bucket, setBucket] = useState("all");
  const [query, setQuery] = useState("");

  const attentionCount =
    plan.conflictCount +
    plan.conflictUntrackedCount +
    plan.remoteAheadCount +
    plan.remoteDeletedConflictCount;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return plan.items.filter((item) => {
      if (bucket === "added" && item.status !== "added") return false;
      if (bucket === "modified" && item.status !== "modified") return false;
      if (bucket === "attention" && !isRisky(item.status)) return false;
      if (bucket === "remote_only" && item.status !== "remote_only") return false;
      if (bucket === "identical" && item.status !== "identical") return false;
      if (q && !item.relPath.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [plan.items, bucket, query]);

  const filters = [
    { id: "all", label: "全部", count: plan.items.length },
    { id: "added", label: "新增", count: plan.addedCount },
    { id: "modified", label: "更新", count: plan.modifiedCount },
    { id: "attention", label: "需关注", count: attentionCount },
    { id: "remote_only", label: "远端独有", count: plan.remoteOnlyCount },
    { id: "identical", label: "已一致", count: plan.identicalCount },
  ];

  return h(
    "div",
    { className: "flex-1 min-h-0 flex flex-col" },
    h(
      "div",
      { className: "px-4 py-2 border-b border-vx-line bg-vx-rail/60 flex items-center justify-between gap-2 flex-wrap shrink-0" },
      h(
        "div",
        { className: "flex items-center gap-1 flex-wrap" },
        filters.map((f) =>
          h(
            "button",
            {
              key: f.id,
              type: "button",
              onClick: () => setBucket(f.id),
              className: `h-[24px] px-2 rounded-[5px] text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                bucket === f.id
                  ? "bg-vx-elevated text-vx-ink border border-vx-line-strong"
                  : "text-vx-ink-soft hover:bg-white/[0.05] hover:text-vx-ink border border-transparent"
              }`,
            },
            h("span", null, f.label),
            h("span", { className: "vx-mono text-[10px] text-vx-ink-muted" }, String(f.count)),
          ),
        ),
      ),
      h(
        "div",
        { className: "flex items-center gap-2" },
        h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: onSelectSafe }, "勾选安全项"),
        h(Button, { size: "sm", variant: "ghost", disabled: busy || selected.size === 0, onClick: onClearSelection }, "清空勾选"),
        h(Input, {
          value: query,
          onChange: (e) => setQuery(e.target.value),
          placeholder: "筛选相对路径…",
          className: "w-[190px] h-6 text-[11px]",
        }),
      ),
    ),
    h(
      "div",
      { className: "px-4 py-1.5 border-b border-vx-line bg-vx-ground/80 text-[10.5px] text-vx-ink-muted flex items-center gap-3 flex-wrap shrink-0" },
      h(
        "span",
        null,
        "扫描口径：",
        h(
          "strong",
          { className: "text-vx-ink-soft ml-0.5" },
          plan.hashMode === "strict_hash" ? "严格全量 SHA-256" : "快速元数据候选",
        ),
        plan.hashMode === "fast_metadata" && "（实际覆写前仍会核验远端 SHA-256，如需字节级预检请点「严格校验」）",
      ),
      plan.skippedSymlinkCount > 0 &&
        h("span", { className: "text-vx-warn" }, `已跳过符号链接/联接点 ${plan.skippedSymlinkCount} 项`),
      plan.recoveredJournalCount > 0 &&
        h("span", { className: "text-vx-studio" }, `已自动恢复遗留提交日志 ${plan.recoveredJournalCount} 项`),
    ),
    h(
      "div",
      { className: "flex-1 min-h-0 overflow-y-auto divide-y divide-vx-line/60" },
      filtered.length === 0
        ? h("div", { className: "py-12 text-center text-[12px] text-vx-ink-muted" }, "当前筛选条件下没有文件")
        : filtered.map((item) => {
            const meta = PLAN_STATUS_META[item.status] || { label: item.status, tone: "neutral" };
            const isDirMismatch = item.caseMismatchKind === "directory";
            const isFnMismatch = item.caseMismatchKind === "filename";
            const canSelect = !isDirMismatch && item.status !== "remote_only" && item.status !== "identical";
            const canCompare = item.localExists && item.remoteExists;
            const risky = isRisky(item.status);
            return h(
              "div",
              {
                key: `${item.status}:${item.relPath}`,
                className: `px-4 py-2 flex items-center justify-between gap-3 text-[12px] transition-colors ${
                  risky ? "bg-vx-danger/[0.03] hover:bg-vx-danger/[0.06]" : "hover:bg-white/[0.025]"
                }`,
              },
              h(
                "div",
                { className: "flex items-center gap-2.5 min-w-0 flex-1" },
                h(Checkbox, {
                  checked: selected.has(item.relPath),
                  disabled: busy || !canSelect,
                  onChange: (next) => onToggleItem(item.relPath, next),
                }),
                h(StatusPill, { tone: meta.tone }, meta.label),
                h(
                  "div",
                  { className: "min-w-0 flex-1" },
                  h("div", { className: "vx-mono text-[11.5px] text-vx-ink truncate", title: item.relPath }, item.relPath),
                  isDirMismatch &&
                    item.caseMismatchRemotePath &&
                    h("div", { className: "text-[10.5px] text-[#fca5a5] truncate" }, `目录大小写或本地碰撞阻断：${item.caseMismatchRemotePath}`),
                  isFnMismatch &&
                    item.caseMismatchRemotePath &&
                    h("div", { className: "text-[10.5px] text-vx-warn truncate" }, `仅文件名大小写不同：远端为 ${item.caseMismatchRemotePath}（强推两步对齐）`),
                  item.status === "remote_ahead" &&
                    h("div", { className: "text-[10.5px] text-vx-warn" }, "本地未修改，但同事在 NAS 上已更新该文件；强推将覆盖回旧版"),
                  item.status === "remote_only" &&
                    h("div", { className: "text-[10.5px] text-vx-ink-muted" }, "V1 护栏：保留 NAS 文件不自动删除"),
                ),
              ),
              h(
                "div",
                { className: "flex items-center gap-3 shrink-0" },
                h(
                  "div",
                  { className: "vx-mono text-[11px] text-vx-ink-soft whitespace-nowrap" },
                  item.localExists ? formatBytes(item.localSizeBytes) : "—",
                  h("span", { className: "mx-1.5 text-vx-ink-muted" }, item.localExists && item.remoteExists ? "↔" : "→"),
                  item.remoteExists ? formatBytes(item.remoteSizeBytes) : "新建",
                ),
                canCompare &&
                  h(
                    Button,
                    {
                      size: "sm",
                      variant: "ghost",
                      disabled: comparingPath === item.relPath,
                      onClick: () => onCompare(item),
                    },
                    comparingPath === item.relPath ? "准备中…" : item.isVisualAsset ? "视觉 Diff" : "元信息",
                  ),
              ),
            );
          }),
    ),
  );
}

function PushHistoryPanel({ ctx, workspaceId }) {
  const [runs, setRuns] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState(null);
  const [items, setItems] = useState([]);
  const [confirmMode, setConfirmMode] = useState(null);
  const [cleaning, setCleaning] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [runList, bakStats] = await Promise.all([
        ctx.host.call("rpc", "nasPush.listRuns", { workspaceId: workspaceId || null, limit: 100 }),
        ctx.host.call("rpc", "nasPush.getBackupStats", {}),
      ]);
      setRuns(runList || []);
      setStats(bakStats || null);
    } catch (err) {
      ctx.host.toast("error", `读取推送历史失败: ${String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [ctx, workspaceId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSelectRun = async (runId) => {
    if (selectedRunId === runId) {
      setSelectedRunId(null);
      setItems([]);
      return;
    }
    setSelectedRunId(runId);
    try {
      const list = await ctx.host.call("rpc", "nasPush.getRunItems", { runId });
      setItems(list || []);
    } catch (err) {
      ctx.host.toast("error", `读取批次明细失败: ${String(err)}`);
    }
  };

  const handleClean = async (mode) => {
    setConfirmMode(null);
    setCleaning(true);
    try {
      const rep = await ctx.host.call("rpc", "nasPush.cleanBackups", {
        olderThanDays: mode === "old30" ? 30 : null,
        includeCustomDirs: false,
      });
      ctx.host.toast(
        rep.removedRuns > 0 ? "success" : "info",
        `清理完成：移除 ${rep.removedRuns} 个批次（${formatBytes(rep.reclaimedBytes)}）`,
      );
      await loadData();
    } catch (err) {
      ctx.host.toast("error", `清理备份失败: ${String(err)}`);
    } finally {
      setCleaning(false);
    }
  };

  return h(
    "div",
    { className: "flex-1 min-h-0 flex flex-col bg-vx-ground" },
    h(
      "div",
      { className: "px-4 py-3 border-b border-vx-line bg-vx-surface flex items-center justify-between gap-3 flex-wrap shrink-0" },
      h(
        "div",
        { className: "flex items-center gap-4 text-[11.5px] flex-wrap" },
        h(
          "div",
          null,
          h("span", { className: "text-vx-ink-muted" }, "默认本地备份："),
          h(
            "span",
            { className: "vx-mono text-vx-ink" },
            stats
              ? `${formatBytes(stats.defaultBackupBytes)} (${stats.defaultBackupRuns} 批次 / ${stats.defaultBackupFiles} 文件)`
              : "—",
          ),
        ),
        stats &&
          stats.customBackupRuns > 0 &&
          h(
            "div",
            null,
            h("span", { className: "text-vx-ink-muted" }, "自定义外部备份："),
            h("span", { className: "vx-mono text-vx-ink" }, `${formatBytes(stats.customBackupBytes)} (${stats.customBackupRuns} 批次)`),
          ),
      ),
      h(
        "div",
        { className: "flex items-center gap-2" },
        h(Button, { size: "sm", variant: "secondary", disabled: loading, onClick: () => void loadData() }, "刷新"),
        h(
          Button,
          { size: "sm", variant: "secondary", disabled: cleaning || !stats || stats.defaultBackupRuns === 0, onClick: () => setConfirmMode("old30") },
          "清理 30 天前",
        ),
        h(
          Button,
          { size: "sm", variant: "danger", disabled: cleaning || !stats || stats.defaultBackupRuns === 0, onClick: () => setConfirmMode("all") },
          "清空默认备份",
        ),
      ),
    ),
    h(
      "div",
      { className: "flex-1 min-h-0 overflow-y-auto divide-y divide-vx-line/60" },
      runs.length === 0
        ? h("div", { className: "py-16 text-center text-[12px] text-vx-ink-muted" }, "暂无推送历史记录")
        : runs.map((run) => {
            const st = RUN_STATUS_META[run.status] || { label: run.status, tone: "neutral" };
            const expanded = selectedRunId === run.id;
            return h(
              "div",
              { key: run.id, className: "bg-vx-ground" },
              h(
                "div",
                {
                  onClick: () => void handleSelectRun(run.id),
                  className: "px-4 py-2.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-white/[0.03]",
                },
                h(
                  "div",
                  { className: "flex items-center gap-2.5 min-w-0" },
                  h(StatusPill, { tone: st.tone }, st.label),
                  h(
                    "div",
                    { className: "min-w-0" },
                    h(
                      "div",
                      { className: "text-[12px] text-vx-ink flex items-center gap-2 flex-wrap" },
                      h("span", { className: "font-medium" }, run.workspaceName),
                      h("span", { className: "vx-mono text-[10.5px] text-vx-ink-muted" }, formatTimeMs(run.createdMs)),
                      h("span", { className: "vx-mono text-[10.5px] text-vx-ink-muted" }, `${run.durationMs}ms`),
                    ),
                    h("div", { className: "vx-mono text-[10.5px] text-vx-ink-muted truncate max-w-[540px]" }, `→ ${run.targetRoot}`),
                  ),
                ),
                h(
                  "div",
                  { className: "flex items-center gap-3 shrink-0" },
                  h(
                    "div",
                    { className: "vx-mono text-[11px] text-vx-ink-soft whitespace-nowrap" },
                    `+${run.addedCount} ~${run.updatedCount} 阻${run.conflictBlockedCount} 败${run.failedCount} · ${formatBytes(run.totalBytesTransferred)}`,
                  ),
                  run.backupExists &&
                    h(
                      Button,
                      {
                        size: "sm",
                        variant: "ghost",
                        onClick: (e) => {
                          e.stopPropagation();
                          void ctx.host.call("rpc", "nasPush.openBackupDir", { runId: run.id }).catch((err) => {
                            ctx.host.toast("error", `打开备份目录失败: ${String(err)}`);
                          });
                        },
                      },
                      "打开备份",
                    ),
                ),
              ),
              expanded &&
                h(
                  "div",
                  { className: "px-6 py-2 bg-vx-rail/50 border-t border-vx-line/60" },
                  run.backupDir &&
                    h(
                      "div",
                      { className: "text-[10.5px] vx-mono text-vx-ink-muted mb-2 break-all" },
                      `备份批次（${run.backupScope === "custom" ? "自定义外部" : "默认受控"}）：${run.backupDir}`,
                    ),
                  h(
                    "div",
                    { className: "space-y-1 max-h-[220px] overflow-y-auto" },
                    items.map((it) =>
                      h(
                        "div",
                        { key: it.id, className: "flex items-center justify-between gap-2 text-[11px] vx-mono" },
                        h("span", { className: "text-vx-ink truncate" }, it.relPath),
                        h(
                          "span",
                          { className: "text-vx-ink-muted shrink-0" },
                          `${it.status}${it.backedUp ? " · 已备份" : ""}${it.error ? ` · ${it.error}` : ""}`,
                        ),
                      ),
                    ),
                  ),
                ),
            );
          }),
    ),
    h(ConfirmDialog, {
      open: confirmMode !== null,
      title: confirmMode === "old30" ? "确认清理 30 天前默认备份" : "确认清空全部默认备份",
      description: "仅清理默认备份目录下的受控批次，正在推送中的批次会自动跳过，自定义外部目录不受影响。",
      confirmText: "确认清理",
      danger: true,
      busy: cleaning,
      onCancel: () => setConfirmMode(null),
      onConfirm: () => { if (confirmMode) void handleClean(confirmMode); },
    }),
  );
}

function makeNasPushView(ctx) {
  return function NasPushView({ workspace }) {
    const [tab, setTab] = useState("push");
    const [targetRoot, setTargetRoot] = useState("");
    const [subpathFilter, setSubpathFilter] = useState("");
    const [backupEnabled, setBackupEnabled] = useState(true);
    const [customBackupDir, setCustomBackupDir] = useState("");
    const [defaultBackupDir, setDefaultBackupDir] = useState("");
    const [ignoreText, setIgnoreText] = useState("");
    const [showAdvanced, setShowAdvanced] = useState(false);

    const [probe, setProbe] = useState(null);
    const [probing, setProbing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [scanning, setScanning] = useState(false);
    const [pushing, setPushing] = useState(false);
    const [cancelling, setCancelling] = useState(false);
    const [progressText, setProgressText] = useState("");
    const [progressPct, setProgressPct] = useState(0);

    const [plan, setPlan] = useState(null);
    const [selected, setSelected] = useState(() => new Set());
    const [lastExec, setLastExec] = useState(null);
    const [comparingPath, setComparingPath] = useState(null);
    const [metaCompare, setMetaCompare] = useState(null);
    const [confirmOpen, setConfirmOpen] = useState(false);

    const cancelRef = useRef(false);
    const targetWrapRef = useRef(null);
    const consumedReqIdRef = useRef(0);

    const isLocal = workspace?.sourceKind === "local";
    const localWorkspaces = ctx.host.workspaces.list().filter((w) => w.sourceKind === "local");

    const loadTarget = useCallback(async (wsId) => {
      try {
        const res = await ctx.host.call("rpc", "nasPush.getTarget", { workspaceId: wsId });
        setDefaultBackupDir(res.defaultBackupDir || "");
        if (res.target) {
          setTargetRoot(res.target.targetRoot || "");
          setSubpathFilter(res.target.subpathFilter || "");
          setBackupEnabled(res.target.backupBeforeOverwrite !== false);
          setCustomBackupDir(res.target.customBackupDir || "");
          setIgnoreText((res.target.ignoreGlobs || []).join("\n"));
          return res.target;
        }
        setTargetRoot("");
        setSubpathFilter("");
        setBackupEnabled(true);
        setCustomBackupDir("");
        setIgnoreText("");
        return null;
      } catch (err) {
        ctx.host.toast("error", `读取推送目标失败: ${String(err)}`);
        return null;
      }
    }, []);

    useEffect(() => {
      setPlan(null);
      setSelected(new Set());
      setProbe(null);
      setLastExec(null);
      if (workspace && workspace.sourceKind === "local") {
        void loadTarget(workspace.id);
      }
    }, [workspace?.id, workspace?.sourceKind, loadTarget]);

    const runPreview = useCallback(async (ws, opts) => {
      const wsRoot = getWorkspaceRoot(ws);
      if (!ws || !wsRoot) return;
      setScanning(true);
      setLastExec(null);
      try {
        const res = await ctx.host.call("rpc", "nasPush.previewPush", {
          workspaceId: ws.id,
          workspaceRoot: wsRoot,
          relPaths: opts?.relPaths ?? null,
          strictHash: Boolean(opts?.strictHash),
        });
        setPlan(res);
        const initSel = new Set();
        for (const it of res.items || []) {
          if (it.defaultSelected) initSel.add(it.relPath);
        }
        setSelected(initSel);
        setTab("push");
      } catch (err) {
        ctx.host.toast("error", `预检失败: ${String(err)}`);
      } finally {
        setScanning(false);
      }
    }, []);

    const runPreviewRef = useRef(runPreview);
    runPreviewRef.current = runPreview;

    useEffect(() => {
      const consume = (incoming) => {
        const req = incoming ?? peekPending();
        if (!req || req.requestId <= consumedReqIdRef.current) return;
        consumedReqIdRef.current = req.requestId;
        void (async () => {
          const targetWs = ctx.host.workspaces.list().find((w) => w.id === req.workspaceId);
          const target = await loadTarget(req.workspaceId);
          if (!target) {
            setTab("push");
            targetWrapRef.current?.querySelector("input")?.focus();
            ctx.host.toast("info", "请先绑定该本地工作区的目标 NAS 目录后再推送");
          } else if (targetWs) {
            await runPreviewRef.current(
              targetWs,
              req.kind === "push_asset" && req.relPath ? { relPaths: [req.relPath] } : undefined,
            );
          }
          ackPending(req.requestId);
        })();
      };
      const d = ctx.host.events.on(PENDING_EVENT, (req) => consume(req));
      consume();
      return () => d.dispose();
    }, [ctx, loadTarget]);

    const selectedItems = useMemo(
      () => (plan ? plan.items.filter((i) => selected.has(i.relPath)) : []),
      [plan, selected],
    );
    const selectedBytes = useMemo(
      () => selectedItems.reduce((acc, it) => acc + (it.localSizeBytes || 0), 0),
      [selectedItems],
    );
    const riskySelected = useMemo(
      () => selectedItems.filter((it) => isRisky(it.status) || it.caseMismatchKind === "filename"),
      [selectedItems],
    );
    const remoteAheadSelectedCount = useMemo(
      () => selectedItems.filter((it) => it.status === "remote_ahead").length,
      [selectedItems],
    );

    const handleProbe = async () => {
      if (!targetRoot.trim()) return;
      setProbing(true);
      try {
        const res = await ctx.host.call("rpc", "nasPush.checkWritable", { path: targetRoot.trim() });
        setProbe(res);
        ctx.host.toast(
          res.writable ? "success" : "error",
          res.writable
            ? (res.exists ? `目标可写 (${res.latencyMs}ms)` : "目录尚未创建，但祖先目录可写")
            : (res.error || "目标不可写"),
        );
      } catch (err) {
        ctx.host.toast("error", `探活失败: ${String(err)}`);
      } finally {
        setProbing(false);
      }
    };

    const handleSaveTarget = async () => {
      if (!workspace) return;
      setSaving(true);
      try {
        await ctx.host.call("rpc", "nasPush.saveTarget", {
          workspaceId: workspace.id,
          workspaceRoot: getWorkspaceRoot(workspace),
          targetRoot: targetRoot.trim(),
          subpathFilter: subpathFilter.trim(),
          backupBeforeOverwrite: backupEnabled,
          customBackupDir: customBackupDir.trim(),
          ignoreGlobs: ignoreText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
        });
        ctx.host.toast("success", "推送目标配置已保存");
        await loadTarget(workspace.id);
      } catch (err) {
        ctx.host.toast("error", `保存配置失败: ${String(err)}`);
      } finally {
        setSaving(false);
      }
    };

    const executePushNow = async () => {
      if (!workspace || selectedItems.length === 0) return;
      setConfirmOpen(false);
      const wsRoot = getWorkspaceRoot(workspace);
      const startedAt = Date.now();
      cancelRef.current = false;
      setPushing(true);
      setCancelling(false);
      setProgressPct(0);
      setProgressText("初始化推送批次…");

      let runId = null;
      try {
        const started = await ctx.host.call("rpc", "nasPush.beginRun", {
          workspaceId: workspace.id,
          workspaceName: workspace.name,
          workspaceRoot: wsRoot,
          triggerKind: selectedItems.length === 1 ? "manual_single" : "manual_batch",
          backupBeforeOverwrite: backupEnabled,
        });
        runId = started.runId;

        const totalBytes = Math.max(selectedBytes, 1);
        let doneBytes = 0;
        let cancelledCount = 0;

        for (let i = 0; i < selectedItems.length; i++) {
          if (cancelRef.current) {
            cancelledCount = selectedItems.length - i;
            break;
          }
          const it = selectedItems[i];
          setProgressText(`[${i + 1}/${selectedItems.length}] ${it.relPath}`);
          await ctx.host.call("rpc", "nasPush.pushOneFile", {
            runId,
            workspaceId: workspace.id,
            workspaceRoot: wsRoot,
            item: {
              relPath: it.relPath,
              allowOverwriteConflict: isRisky(it.status) || it.caseMismatchKind === "filename",
              expectedLocalSize: it.localSizeBytes,
              expectedLocalModifiedMs: it.localModifiedMs,
              expectedRemoteExists: it.expectedRemoteExists,
              expectedRemoteSize: it.expectedRemoteSize ?? null,
              expectedRemoteModifiedMs: it.expectedRemoteModifiedMs ?? null,
              expectedRemoteHash: it.expectedRemoteHash ?? null,
              caseMismatchRemotePath: it.caseMismatchRemotePath ?? null,
              caseMismatchKind: it.caseMismatchKind ?? null,
            },
          });
          doneBytes += it.localSizeBytes || 0;
          setProgressPct(Math.min(100, Math.round((doneBytes / totalBytes) * 100)));
        }

        const fin = await ctx.host.call("rpc", "nasPush.finishRun", {
          runId,
          cancelled: cancelRef.current,
          cancelledCount,
          durationMs: Date.now() - startedAt,
        });
        setLastExec(fin);
        ctx.host.toast(
          fin.failedCount > 0 ? "error" : "success",
          `推送结束：新增 ${fin.addedCount} · 更新 ${fin.updatedCount} · 阻断 ${fin.conflictBlockedCount} · 失败 ${fin.failedCount}`,
        );
        await runPreview(workspace);
      } catch (err) {
        ctx.host.toast("error", `执行推送失败: ${String(err)}`);
      } finally {
        setPushing(false);
        setCancelling(false);
        cancelRef.current = false;
      }
    };

    const handleCompare = async (item) => {
      if (!workspace) return;
      setComparingPath(item.relPath);
      try {
        const res = await ctx.host.call("rpc", "nasPush.prepareCompare", {
          workspaceId: workspace.id,
          workspaceRoot: getWorkspaceRoot(workspace),
          relPath: item.relPath,
          remoteRelPath: item.caseMismatchRemotePath ?? null,
        });
        if (res.visualSupported && res.left && res.right) {
          ctx.host.selection.openCompare({
            left: res.left,
            right: res.right,
            leftLabel: "NAS 远端当前版本",
            rightLabel: "本地待推送版本",
            title: item.relPath,
          });
        } else {
          setMetaCompare(res);
        }
      } catch (err) {
        ctx.host.toast("error", `准备对比失败: ${String(err)}`);
      } finally {
        setComparingPath(null);
      }
    };

    return h(
      "div",
      { className: "h-full flex flex-col bg-vx-ground text-vx-ink" },
      h(ViewHeader, {
        left: h(
          React.Fragment,
          null,
          h("span", { className: "vx-mono text-[10px] px-1.5 py-0.5 rounded-[4px] bg-vx-studio/15 text-vx-studio font-semibold" }, "PUSH"),
          h("span", { className: "vx-display text-[13px] font-semibold" }, "NAS 推送"),
          workspace && h("span", { className: "text-[11.5px] text-vx-ink-muted truncate" }, `· ${workspace.name} (${workspace.sourceKind})`),
          h("span", { className: "vx-mono text-[10px] px-1.5 py-0.5 rounded-[4px] border border-vx-line text-vx-ink-muted" }, "Sidecar .vpkg"),
        ),
        right: h(SegmentedControl, {
          value: tab,
          onChange: setTab,
          options: [
            { value: "push", label: "预检与推送" },
            { value: "history", label: "历史与备份" },
          ],
        }),
      }),
      tab === "history"
        ? h(PushHistoryPanel, { ctx, workspaceId: isLocal ? workspace?.id : null })
        : !isLocal
          ? h(EmptyState, {
              icon: h("span", { className: "vx-mono text-[11px] font-bold" }, "NAS"),
              title: "请选择本地目录工作区",
              description: "NAS 推送仅支持从本地目录工作区向目标 SMB/NAS 共享目录进行单向安全推送。",
              action:
                localWorkspaces.length > 0
                  ? h(
                      "div",
                      { className: "flex items-center gap-2 flex-wrap justify-center" },
                      localWorkspaces.map((ws) =>
                        h(
                          Button,
                          { key: ws.id, variant: "secondary", size: "sm", onClick: () => ctx.host.workspaces.setActive(ws.id) },
                          `切换到 ${ws.name}`,
                        ),
                      ),
                    )
                  : undefined,
            })
          : h(
              React.Fragment,
              null,
              h(
                "div",
                { className: "px-4 py-3 border-b border-vx-line bg-vx-surface flex flex-col gap-2.5 shrink-0" },
                h(
                  "div",
                  { className: "flex items-center gap-2 flex-wrap" },
                  h("span", { className: "text-[11.5px] text-vx-ink-soft shrink-0" }, "目标 NAS 目录"),
                  h(
                    "div",
                    { ref: targetWrapRef, className: "flex-1 min-w-[260px] flex" },
                    h(Input, {
                      value: targetRoot,
                      onChange: (e) => setTargetRoot(e.target.value),
                      placeholder: "\\\\192.168.1.10\\ArtVault\\UI_Delivery",
                      className: "w-full vx-mono text-[11.5px]",
                    }),
                  ),
                  h(
                    Button,
                    {
                      size: "sm",
                      variant: "secondary",
                      onClick: async () => {
                        const picked = await ctx.host.pickFolder("选择目标 NAS 目录");
                        if (picked) setTargetRoot(picked);
                      },
                    },
                    "选择",
                  ),
                  h(
                    Button,
                    { size: "sm", variant: "secondary", disabled: probing || !targetRoot.trim(), onClick: () => void handleProbe() },
                    probing ? "探活中…" : "可写探活",
                  ),
                  probe &&
                    h(
                      StatusPill,
                      { tone: probe.writable ? "approved" : "rejected" },
                      probe.writable
                        ? (probe.exists ? `可写 ${probe.latencyMs}ms` : `祖先可写 ${probe.latencyMs}ms`)
                        : "不可写",
                    ),
                ),
                h(
                  "div",
                  { className: "flex items-center justify-between gap-3 flex-wrap" },
                  h(
                    "div",
                    { className: "flex items-center gap-4 flex-wrap" },
                    h(Checkbox, { checked: backupEnabled, onChange: setBackupEnabled, label: "覆盖前自动备份到本地" }),
                    h(
                      "div",
                      { className: "flex items-center gap-1.5" },
                      h("span", { className: "text-[11px] text-vx-ink-muted" }, "子目录过滤"),
                      h(Input, {
                        value: subpathFilter,
                        onChange: (e) => setSubpathFilter(e.target.value),
                        placeholder: "留空=整个工作区",
                        className: "w-[150px] h-6 text-[11px] vx-mono",
                      }),
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        onClick: () => setShowAdvanced((v) => !v),
                        className: "text-[11px] text-vx-studio hover:underline cursor-pointer",
                      },
                      showAdvanced ? "收起高级设置" : "备份目录与忽略规则",
                    ),
                  ),
                  h(
                    "div",
                    { className: "flex items-center gap-2" },
                    h(Button, { size: "sm", variant: "secondary", disabled: saving || pushing, onClick: () => void handleSaveTarget() }, saving ? "保存中…" : "保存配置"),
                    h(Button, { size: "sm", variant: "secondary", disabled: scanning || pushing, onClick: () => workspace && void runPreview(workspace, { strictHash: false }) }, scanning ? "预检中…" : "预检变更"),
                    h(Button, { size: "sm", variant: "secondary", disabled: scanning || pushing, onClick: () => workspace && void runPreview(workspace, { strictHash: true }) }, "严格校验"),
                    h(
                      Button,
                      {
                        size: "sm",
                        variant: "studio",
                        disabled: pushing || scanning || selectedItems.length === 0,
                        onClick: () => { if (riskySelected.length > 0) setConfirmOpen(true); else void executePushNow(); },
                      },
                      `执行推送 (${selectedItems.length})`,
                    ),
                  ),
                ),
                showAdvanced &&
                  h(
                    "div",
                    { className: "pt-2 border-t border-vx-line/60 grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]" },
                    h(
                      "div",
                      { className: "flex flex-col gap-1" },
                      h("span", { className: "text-vx-ink-muted" }, `自定义本地备份目录（留空=默认：${defaultBackupDir || "插件 .data/backups"}）`),
                      h(Input, {
                        value: customBackupDir,
                        onChange: (e) => setCustomBackupDir(e.target.value),
                        placeholder: "仅支持本地磁盘绝对路径",
                        className: "h-6 vx-mono text-[11px]",
                      }),
                    ),
                    h(
                      "div",
                      { className: "flex flex-col gap-1" },
                      h("span", { className: "text-vx-ink-muted" }, "自定义忽略 Glob（每行一条，留空使用默认规则）"),
                      h("textarea", {
                        value: ignoreText,
                        onChange: (e) => setIgnoreText(e.target.value),
                        rows: 2,
                        placeholder: "**/*.meta",
                        className: "rounded-[6px] border border-vx-line bg-vx-ground px-2 py-1 vx-mono text-[11px] text-vx-ink outline-none",
                      }),
                    ),
                  ),
              ),
              lastExec &&
                h(
                  "div",
                  { className: "px-4 py-1.5 border-b border-vx-line bg-vx-elevated/50 text-[11px] vx-mono flex items-center justify-between gap-2 shrink-0" },
                  h(
                    "span",
                    null,
                    `上次推送 (${lastExec.status})：新增 ${lastExec.addedCount} · 更新 ${lastExec.updatedCount} · 阻断 ${lastExec.conflictBlockedCount} · 失败 ${lastExec.failedCount} · ${formatBytes(lastExec.totalBytesTransferred)} (${lastExec.durationMs}ms)`,
                  ),
                  h("span", { className: "text-vx-ink-muted" }, `一致性级别：${lastExec.commitGuarantee}`),
                ),
              plan
                ? h(PushPlanTable, {
                    plan,
                    selected,
                    busy: pushing || scanning,
                    comparingPath,
                    onToggleItem: (rel, next) => {
                      setSelected((prev) => {
                        const copy = new Set(prev);
                        if (next) copy.add(rel);
                        else copy.delete(rel);
                        return copy;
                      });
                    },
                    onSelectSafe: () => {
                      const next = new Set();
                      for (const it of plan.items) {
                        if (it.defaultSelected) next.add(it.relPath);
                      }
                      setSelected(next);
                    },
                    onClearSelection: () => setSelected(new Set()),
                    onCompare: (it) => void handleCompare(it),
                  })
                : h(EmptyState, {
                    icon: h("span", { className: "vx-mono text-[11px] font-bold" }, "NAS"),
                    title: "尚未执行预检",
                    description: "保存目标 NAS 目录后，点击「预检变更」查看三方基线差异、远端领先与冲突清单。",
                  }),
              h(
                "div",
                { className: "h-9 px-4 border-t border-vx-line-strong bg-vx-rail flex items-center justify-between gap-3 text-[11.5px] shrink-0" },
                h(
                  "div",
                  { className: "flex items-center gap-3 min-w-0 flex-1" },
                  pushing
                    ? h(
                        React.Fragment,
                        null,
                        h(
                          "div",
                          { className: "w-[140px] h-1.5 rounded-full bg-vx-surface overflow-hidden shrink-0" },
                          h("div", { className: "h-full bg-vx-studio transition-[width] duration-150", style: { width: `${progressPct}%` } }),
                        ),
                        h("span", { className: "vx-mono text-vx-ink-soft truncate" }, cancelling ? "正在中止（当前文件完成后停止）…" : `${progressPct}% · ${progressText}`),
                        h(
                          Button,
                          {
                            size: "sm",
                            variant: "danger",
                            disabled: cancelling,
                            onClick: () => { cancelRef.current = true; setCancelling(true); },
                          },
                          cancelling ? "正在中止…" : "取消",
                        ),
                      )
                    : h("span", { className: "text-vx-ink-muted" }, "默认不删除 NAS 文件 · 临时文件原子替换 · 覆盖前强制远端 SHA-256 校验"),
                ),
                h("div", { className: "vx-mono text-vx-ink-soft shrink-0" }, `已选 ${selectedItems.length} 项 · ${formatBytes(selectedBytes)}`),
              ),
            ),
      h(ConfirmDialog, {
        open: confirmOpen,
        title: "确认强制覆盖需关注文件",
        danger: true,
        confirmText: "确认并执行推送",
        description: h(
          "div",
          { className: "flex flex-col gap-2" },
          h("div", { className: "text-vx-warn font-medium" }, `当前勾选包含 ${riskySelected.length} 个冲突/远端领先/大小写差异文件`),
          remoteAheadSelectedCount > 0 &&
            h("div", { className: "text-[#fca5a5] font-medium" }, `包含 ${remoteAheadSelectedCount} 个仅远端更新的文件，强制推送将把同事的最新版本回退为你的旧版。`),
          h(
            "div",
            { className: backupEnabled ? "text-vx-ink-soft" : "text-[#fca5a5] font-medium" },
            backupEnabled
              ? `已开启覆盖前本地备份（根目录：${customBackupDir.trim() || defaultBackupDir}）`
              : "警告：当前已关闭本地备份，覆盖后旧版文件将不可恢复！",
          ),
          h("div", { className: "text-[11px] text-vx-ink-muted border-t border-vx-line pt-2" }, "裸 SMB 共享无服务端原子锁，若其他同事在重命名瞬间同时写入仍存在极窄竞态窗口，建议保持本地备份开启。"),
        ),
        onCancel: () => setConfirmOpen(false),
        onConfirm: () => void executePushNow(),
      }),
      h(ConfirmDialog, {
        open: metaCompare !== null,
        title: `非视觉资产元信息对比 · ${metaCompare?.relPath ?? ""}`,
        confirmText: "知道了",
        cancelText: "关闭",
        onCancel: () => setMetaCompare(null),
        onConfirm: () => setMetaCompare(null),
        description:
          metaCompare?.metaDiff &&
          h(
            "div",
            { className: "vx-mono text-[11px] space-y-1.5" },
            h("div", null, metaCompare.message),
            h("div", null, `本地：${formatBytes(metaCompare.metaDiff.localSizeBytes)} · ${formatTimeMs(metaCompare.metaDiff.localModifiedMs)} · ${metaCompare.metaDiff.localSha256Prefix ?? "—"}`),
            h("div", null, `远端：${formatBytes(metaCompare.metaDiff.remoteSizeBytes)} · ${formatTimeMs(metaCompare.metaDiff.remoteModifiedMs)} · ${metaCompare.metaDiff.remoteSha256Prefix ?? "—"}`),
          ),
      }),
    );
  };
}

export default {
  async activate(ctx) {
    let iconEl = h("span", { className: "vx-mono text-[10px] font-bold" }, "NAS");
    try {
      const icons = await loadIcons();
      if (icons?.UploadCloud) iconEl = h(icons.UploadCloud, { className: "w-4 h-4" });
    } catch {
      // Fallback text badge if icon chunk fails
    }

    ctx.registerActivityRail({
      id: "nas-push",
      title: "NAS 推送",
      shortLabel: "推送",
      roles: ["publisher"],
      handlesIntents: ["nasPush.openView"],
      icon: iconEl,
      order: 40,
      renderView: makeNasPushView(ctx),
    });

    ctx.registerIntent("nasPush.previewWorkspace", (raw) => {
      const payload = raw;
      if (!payload?.workspaceId) return;
      const req = enqueuePending("preview_workspace", payload.workspaceId);
      ctx.host.workspaces.setActive(payload.workspaceId);
      ctx.host.focusView("nas-push");
      ctx.host.events.emit(PENDING_EVENT, req);
    });

    ctx.registerIntent("nasPush.pushAsset", (raw) => {
      const payload = raw;
      if (!payload?.workspaceId || !payload?.relPath) return;
      const req = enqueuePending("push_asset", payload.workspaceId, payload.relPath);
      ctx.host.workspaces.setActive(payload.workspaceId);
      ctx.host.focusView("nas-push");
      ctx.host.events.emit(PENDING_EVENT, req);
    });

    ctx.registerToolbarAction({
      id: "nas-push.gallery-trigger",
      scope: "gallery",
      order: 30,
      when: (ws) => ws.sourceKind === "local",
      Component: ({ workspace }) =>
        h(
          Button,
          {
            variant: "secondary",
            size: "sm",
            onClick: () => {
              void ctx.host.intents.invoke("nasPush.previewWorkspace", { workspaceId: workspace.id });
            },
          },
          "推送到 NAS",
        ),
    });

    ctx.registerAssetAction({
      id: "nas-push.push-single",
      label: "推送此文件到 NAS",
      order: 30,
      when: (asset, ws) => ws?.sourceKind === "local" && !asset.assetRef.revisionId,
      run: async ({ workspace, asset }) => {
        if (!workspace) return;
        await ctx.host.intents.invoke("nasPush.pushAsset", {
          workspaceId: workspace.id,
          relPath: asset.assetRef.relPath,
        });
      },
    });

    ctx.registerCommand({
      id: "nasPush.open",
      title: "NAS 推送：打开本地推送工作台",
      category: "NAS Push",
      run: () => ctx.host.focusView("nas-push"),
    });

    ctx.registerCommand({
      id: "nasPush.previewCurrent",
      title: "NAS 推送：预检当前本地工作区变更",
      category: "NAS Push",
      run: async () => {
        const wsId = ctx.host.workspaces.activeId();
        if (!wsId) {
          ctx.host.toast("info", "请先选择一个本地工作区");
          return;
        }
        await ctx.host.intents.invoke("nasPush.previewWorkspace", { workspaceId: wsId });
      },
    });
  },
};
