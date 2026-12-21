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
  Select,
  StatusPill,
  ViewHeader,
} = uiKit;

const PENDING_EVENT = "nasPush:pending-request";
const ACTIVE_RULE_STORAGE_KEY = "vexel.nasPush.activeRuleId";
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

function cleanDisplayPath(raw) {
  let s = String(raw ?? "").trim();
  if (s.startsWith("\\\\?\\UNC\\")) return "\\\\" + s.slice(8);
  if (s.startsWith("\\\\?\\")) return s.slice(4);
  return s;
}

function normalizeComparePath(raw) {
  return cleanDisplayPath(raw).replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

function extractFolderBaseName(raw) {
  const clean = cleanDisplayPath(raw).replace(/[\\/]+$/, "");
  if (!clean) return "";
  const parts = clean.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function deriveRuleName(localRoot, targetRoot, subpathFilter) {
  const l = extractFolderBaseName(localRoot);
  const t = extractFolderBaseName(targetRoot);
  if (!l && !t) return "";
  const base = l && t ? (l === t ? l : `${l} → ${t}`) : (l || t);
  const sub = String(subpathFilter || "").trim().replace(/^[/\\]+|[/\\]+$/g, "");
  return sub ? `${base} (${sub})` : base;
}

function inSubpathFilter(rel, filter) {
  const f = String(filter || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!f) return true;
  const r = String(rel || "").replace(/\\/g, "/").replace(/^\/+/, "");
  return r === f || r.startsWith(`${f}/`);
}

function getWorkspaceRoot(ws) {
  return ws && typeof ws.settings?.rootPath === "string" ? cleanDisplayPath(ws.settings.rootPath) : "";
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

function formatTimeShort(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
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

function useLucideIcons() {
  const [icons, setIcons] = useState(null);
  useEffect(() => {
    let alive = true;
    loadIcons()
      .then((mod) => {
        if (alive && mod) setIcons(mod);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return icons;
}

// ---------------------------------------------------------------------------
// Rule Create / Edit Modal
// ---------------------------------------------------------------------------

function RuleEditorModal({
  open,
  ctx,
  initialRule,
  prefillWorkspace,
  localWorkspaces,
  defaultBackupDir,
  icons,
  onClose,
  onSaved,
}) {
  const isEdit = Boolean(initialRule?.id);
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [workspaceId, setWorkspaceId] = useState("");
  const [localRoot, setLocalRoot] = useState("");
  const [targetRoot, setTargetRoot] = useState("");
  const [subpathFilter, setSubpathFilter] = useState("");
  const [backupEnabled, setBackupEnabled] = useState(true);
  const [customBackupDir, setCustomBackupDir] = useState("");
  const [ignoreText, setIgnoreText] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [probe, setProbe] = useState(null);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  const targetWrapRef = useRef(null);
  const localWorkspacesRef = useRef(localWorkspaces);
  localWorkspacesRef.current = localWorkspaces;

  useEffect(() => {
    if (!open) return;
    setProbe(null);
    setProbing(false);
    setSaving(false);
    setFormError("");

    if (initialRule) {
      setName(initialRule.name || "");
      setNameEdited(Boolean(initialRule.name));
      setWorkspaceId(initialRule.workspaceId || "");
      setLocalRoot(cleanDisplayPath(initialRule.localRoot || ""));
      setTargetRoot(cleanDisplayPath(initialRule.targetRoot || ""));
      setSubpathFilter(initialRule.subpathFilter || "");
      setBackupEnabled(initialRule.backupBeforeOverwrite !== false);
      setCustomBackupDir(cleanDisplayPath(initialRule.customBackupDir || ""));
      setIgnoreText((initialRule.ignoreGlobs || []).join("\n"));
      setShowAdvanced(
        Boolean(initialRule.customBackupDir) ||
          (Array.isArray(initialRule.ignoreGlobs) && initialRule.ignoreGlobs.length > 0),
      );
    } else if (prefillWorkspace) {
      const wsRoot = getWorkspaceRoot(prefillWorkspace);
      setName("");
      setNameEdited(false);
      setWorkspaceId(prefillWorkspace.id || "");
      setLocalRoot(wsRoot);
      setTargetRoot("");
      setSubpathFilter("");
      setBackupEnabled(true);
      setCustomBackupDir("");
      setIgnoreText("");
      setShowAdvanced(false);
      setTimeout(() => {
        targetWrapRef.current?.querySelector("input")?.focus();
      }, 30);
    } else {
      const curList = localWorkspacesRef.current;
      const firstWs = curList.length === 1 ? curList[0] : null;
      setName("");
      setNameEdited(false);
      setWorkspaceId(firstWs ? firstWs.id : "");
      setLocalRoot(firstWs ? getWorkspaceRoot(firstWs) : "");
      setTargetRoot("");
      setSubpathFilter("");
      setBackupEnabled(true);
      setCustomBackupDir("");
      setIgnoreText("");
      setShowAdvanced(false);
    }
  }, [open, initialRule, prefillWorkspace]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape" && !saving) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, saving, onClose]);

  const autoName = useMemo(
    () => deriveRuleName(localRoot, targetRoot, subpathFilter),
    [localRoot, targetRoot, subpathFilter],
  );

  const matchWorkspaceByPath = useCallback(
    (rawPath) => {
      const key = normalizeComparePath(rawPath);
      if (!key) return "";
      const hit = localWorkspaces.find((w) => normalizeComparePath(getWorkspaceRoot(w)) === key);
      return hit ? hit.id : "";
    },
    [localWorkspaces],
  );

  const handleSelectWorkspace = (wsId) => {
    setWorkspaceId(wsId);
    if (!wsId) return;
    const ws = localWorkspaces.find((w) => w.id === wsId);
    if (ws) {
      const root = getWorkspaceRoot(ws);
      setLocalRoot(root);
      if (!nameEdited) {
        setName(deriveRuleName(root, targetRoot, subpathFilter));
      }
    }
  };

  const handleLocalRootChange = (nextVal) => {
    const clean = cleanDisplayPath(nextVal);
    setLocalRoot(clean);
    setWorkspaceId(matchWorkspaceByPath(clean));
    if (!nameEdited) {
      setName(deriveRuleName(clean, targetRoot, subpathFilter));
    }
  };

  const handleTargetRootChange = (nextVal) => {
    setTargetRoot(nextVal);
    setProbe(null);
    if (!nameEdited) {
      setName(deriveRuleName(localRoot, nextVal, subpathFilter));
    }
  };

  const handleSubpathChange = (nextVal) => {
    setSubpathFilter(nextVal);
    if (!nameEdited) {
      setName(deriveRuleName(localRoot, targetRoot, nextVal));
    }
  };

  const handleProbe = async () => {
    if (!targetRoot.trim()) return;
    setProbing(true);
    setFormError("");
    try {
      const res = await ctx.host.call("rpc", "nasPush.checkWritable", { path: targetRoot.trim() });
      setProbe(res);
    } catch (err) {
      setProbe({ writable: false, online: false, exists: false, latencyMs: 0, error: String(err) });
    } finally {
      setProbing(false);
    }
  };

  const handleSubmit = async () => {
    if (!localRoot.trim()) {
      setFormError("请先选择或填写本地源目录");
      return;
    }
    if (!targetRoot.trim()) {
      setFormError("请先选择或填写目标 NAS 共享目录");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      const res = await ctx.host.call("rpc", "nasPush.saveRule", {
        id: initialRule?.id || null,
        name: name.trim() || autoName,
        workspaceId: workspaceId || matchWorkspaceByPath(localRoot) || null,
        localRoot: localRoot.trim(),
        targetRoot: targetRoot.trim(),
        subpathFilter: subpathFilter.trim(),
        backupBeforeOverwrite: backupEnabled,
        customBackupDir: customBackupDir.trim(),
        ignoreGlobs: ignoreText
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
      });
      ctx.host.toast("success", isEdit ? `规则「${res.rule.name}」已更新` : `已新建推送规则「${res.rule.name}」`);
      onSaved(res.rule, probe);
    } catch (err) {
      setFormError(String(err?.message || err));
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const FolderIcon = icons?.FolderOpen;
  const ActivityIcon = icons?.Activity;

  return h(
    "div",
    {
      className: "fixed inset-0 z-[90] bg-black/65 flex items-center justify-center p-4",
      onPointerDown: () => {
        if (!saving) onClose();
      },
    },
    h(
      "div",
      {
        role: "dialog",
        "aria-modal": "true",
        onPointerDown: (e) => e.stopPropagation(),
        className: "w-full max-w-[580px] max-h-[90vh] flex flex-col rounded-[10px] border border-vx-line-strong bg-vx-rail shadow-[0_20px_52px_rgba(0,0,0,0.6)] overflow-hidden",
      },
      h(
        "div",
        { className: "px-5 py-3.5 border-b border-vx-line flex items-center justify-between gap-2 shrink-0" },
        h("h2", { className: "vx-display text-[14px] font-semibold tracking-[-0.015em] text-vx-ink" }, isEdit ? "编辑 NAS 推送规则" : "新建 NAS 推送规则"),
        h("span", { className: "vx-mono text-[10.5px] text-vx-ink-muted" }, "本地 (L) → NAS (N)"),
      ),
      h(
        "div",
        { className: "px-5 py-4 overflow-y-auto flex flex-col gap-3.5 text-[12px]" },
        // Rule name
        h(
          "div",
          { className: "flex flex-col gap-1" },
          h(
            "div",
            { className: "flex items-center justify-between gap-2" },
            h("span", { className: "text-[11.5px] text-vx-ink-soft font-medium" }, "规则名称"),
            nameEdited &&
              autoName &&
              name !== autoName &&
              h(
                "button",
                {
                  type: "button",
                  onClick: () => {
                    setName(autoName);
                    setNameEdited(false);
                  },
                  className: "text-[10.5px] text-vx-studio hover:underline cursor-pointer",
                },
                `恢复默认「${autoName}」`,
              ),
          ),
          h(Input, {
            value: name,
            onChange: (e) => {
              setName(e.target.value);
              setNameEdited(e.target.value.trim().length > 0);
            },
            placeholder: autoName || "留空将按「本地目录 → NAS目录」自动命名",
            className: "w-full",
          }),
        ),
        // Local source directory
        h(
          "div",
          { className: "rounded-[7px] border border-vx-line bg-vx-surface/70 p-3 flex flex-col gap-2" },
          h(
            "div",
            { className: "flex items-center justify-between gap-2 flex-wrap" },
            h("span", { className: "text-[11.5px] text-vx-ink font-medium" }, "本地源目录（L）"),
            localWorkspaces.length > 0 &&
              h(
                Select,
                {
                  size: "sm",
                  value: workspaceId,
                  onChange: (e) => handleSelectWorkspace(e.target.value),
                  wrapperClassName: "w-[220px]",
                },
                h("option", { value: "" }, "自定义本地目录（不限工作区）"),
                localWorkspaces.map((ws) =>
                  h("option", { key: ws.id, value: ws.id }, `工作区：${ws.name}`),
                ),
              ),
          ),
          h(
            "div",
            { className: "flex items-center gap-1.5" },
            h(Input, {
              value: localRoot,
              onChange: (e) => handleLocalRootChange(e.target.value),
              placeholder: "例如 D:\\ArtWork\\UI_Assets",
              className: "flex-1 vx-mono text-[11.5px]",
            }),
            h(
              Button,
              {
                size: "sm",
                variant: "secondary",
                icon: FolderIcon ? h(FolderIcon, { className: "w-3.5 h-3.5" }) : undefined,
                onClick: async () => {
                  const picked = await ctx.host.pickFolder("选择本地源目录");
                  if (picked) handleLocalRootChange(picked);
                },
              },
              "选择",
            ),
          ),
          h(
            "div",
            { className: "text-[10.5px] text-vx-ink-muted" },
            workspaceId
              ? "已关联本地工作区：画廊顶部「推送到 NAS」和右键单文件推送将自动匹配此规则。"
              : "支持直接选任意本地磁盘文件夹；同一本地目录可建多条规则指向不同 NAS 路径。",
          ),
        ),
        // Target NAS directory
        h(
          "div",
          { className: "rounded-[7px] border border-vx-line bg-vx-surface/70 p-3 flex flex-col gap-2" },
          h("span", { className: "text-[11.5px] text-vx-ink font-medium" }, "目标 NAS / SMB 共享目录（N）"),
          h(
            "div",
            { className: "flex items-center gap-1.5" },
            h(
              "div",
              { ref: targetWrapRef, className: "flex-1 min-w-0 flex" },
              h(Input, {
                value: targetRoot,
                onChange: (e) => handleTargetRootChange(e.target.value),
                placeholder: "\\\\192.168.1.10\\ArtVault\\UI_Delivery",
                className: "w-full vx-mono text-[11.5px]",
              }),
            ),
            h(
              Button,
              {
                size: "sm",
                variant: "secondary",
                icon: FolderIcon ? h(FolderIcon, { className: "w-3.5 h-3.5" }) : undefined,
                onClick: async () => {
                  const picked = await ctx.host.pickFolder("选择目标 NAS 目录");
                  if (picked) handleTargetRootChange(picked);
                },
              },
              "选择",
            ),
            h(
              Button,
              {
                size: "sm",
                variant: "secondary",
                disabled: probing || !targetRoot.trim(),
                icon: ActivityIcon ? h(ActivityIcon, { className: "w-3.5 h-3.5 text-vx-studio" }) : undefined,
                onClick: () => void handleProbe(),
              },
              probing ? "探活中…" : "可写探活",
            ),
          ),
          probe &&
            h(
              "div",
              { className: "flex items-center gap-2 flex-wrap text-[11px]" },
              h(
                StatusPill,
                { tone: probe.writable ? "approved" : "rejected" },
                probe.writable
                  ? (probe.exists ? `可写 · ${probe.latencyMs}ms` : `祖先可写（首次推送自动建目录）· ${probe.latencyMs}ms`)
                  : "不可写",
              ),
              !probe.writable && probe.error && h("span", { className: "text-[#fca5a5] break-all" }, probe.error),
            ),
        ),
        // Subpath + Backup
        h(
          "div",
          { className: "grid grid-cols-1 sm:grid-cols-2 gap-3 items-end" },
          h(
            "div",
            { className: "flex flex-col gap-1" },
            h("span", { className: "text-[11px] text-vx-ink-soft" }, "子目录过滤（可选）"),
            h(Input, {
              value: subpathFilter,
              onChange: (e) => handleSubpathChange(e.target.value),
              placeholder: "留空=整个本地目录，如 gacha",
              className: "w-full vx-mono text-[11.5px]",
            }),
          ),
          h(
            "div",
            { className: "h-7 flex items-center" },
            h(Checkbox, {
              checked: backupEnabled,
              onChange: setBackupEnabled,
              label: "覆盖前自动备份旧版到本地",
            }),
          ),
        ),
        // Advanced toggle
        h(
          "div",
          null,
          h(
            "button",
            {
              type: "button",
              onClick: () => setShowAdvanced((v) => !v),
              className: "text-[11px] text-vx-studio hover:underline cursor-pointer",
            },
            showAdvanced ? "收起高级选项（备份目录与忽略规则）" : "展开高级选项（自定义备份目录与忽略规则）",
          ),
          showAdvanced &&
            h(
              "div",
              { className: "mt-2.5 pt-2.5 border-t border-vx-line flex flex-col gap-3 text-[11px]" },
              h(
                "div",
                { className: "flex flex-col gap-1" },
                h(
                  "span",
                  { className: "text-vx-ink-muted" },
                  `自定义本地备份目录（留空=默认：${defaultBackupDir || "插件 .data/backups"}）`,
                ),
                h(
                  "div",
                  { className: "flex items-center gap-1.5" },
                  h(Input, {
                    value: customBackupDir,
                    onChange: (e) => setCustomBackupDir(e.target.value),
                    placeholder: "仅支持本地磁盘绝对路径",
                    className: "flex-1 vx-mono text-[11px]",
                  }),
                  h(
                    Button,
                    {
                      size: "sm",
                      variant: "secondary",
                      onClick: async () => {
                        const picked = await ctx.host.pickFolder("选择自定义本地备份目录");
                        if (picked) setCustomBackupDir(cleanDisplayPath(picked));
                      },
                    },
                    "选择",
                  ),
                ),
              ),
              h(
                "div",
                { className: "flex flex-col gap-1" },
                h("span", { className: "text-vx-ink-muted" }, "自定义忽略 Glob（每行一条，留空使用默认忽略列表）"),
                h("textarea", {
                  value: ignoreText,
                  onChange: (e) => setIgnoreText(e.target.value),
                  rows: 3,
                  placeholder: "**/*.meta\n**/temp/**",
                  className: "w-full rounded-[6px] border border-vx-line bg-vx-ground px-2.5 py-1.5 vx-mono text-[11px] text-vx-ink outline-none focus:border-vx-studio",
                }),
              ),
            ),
        ),
        formError &&
          h(
            "div",
            { className: "rounded-[6px] border border-vx-danger/40 bg-vx-danger/10 px-3 py-2 text-[11.5px] text-[#fca5a5] break-all" },
            formError,
          ),
      ),
      h(
        "div",
        { className: "px-5 py-3 border-t border-vx-line bg-vx-ground flex items-center justify-end gap-2 shrink-0" },
        h(Button, { variant: "secondary", disabled: saving, onClick: onClose }, "取消"),
        h(
          Button,
          { variant: "studio", disabled: saving || !localRoot.trim() || !targetRoot.trim(), onClick: () => void handleSubmit() },
          saving ? "保存中…" : isEdit ? "保存修改" : "创建规则",
        ),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// Multi-Rule Picker Modal (when Gallery trigger matches 2+ rules)
// ---------------------------------------------------------------------------

function RulePickerModal({ open, title, description, rules, onSelect, onCreateNew, onCancel }) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onCancel]);

  if (!open) return null;

  return h(
    "div",
    {
      className: "fixed inset-0 z-[91] bg-black/65 flex items-center justify-center p-4",
      onPointerDown: onCancel,
    },
    h(
      "div",
      {
        role: "dialog",
        "aria-modal": "true",
        onPointerDown: (e) => e.stopPropagation(),
        className: "w-full max-w-[480px] rounded-[10px] border border-vx-line-strong bg-vx-rail shadow-[0_20px_52px_rgba(0,0,0,0.6)] overflow-hidden",
      },
      h(
        "div",
        { className: "px-5 py-3.5 border-b border-vx-line" },
        h("h2", { className: "vx-display text-[14px] font-semibold text-vx-ink" }, title),
        description && h("div", { className: "text-[11.5px] text-vx-ink-muted mt-0.5" }, description),
      ),
      h(
        "div",
        { className: "p-3 max-h-[320px] overflow-y-auto space-y-2" },
        rules.map((r) =>
          h(
            "button",
            {
              key: r.id,
              type: "button",
              onClick: () => onSelect(r),
              className: "w-full text-left rounded-[7px] border border-vx-line bg-vx-surface hover:bg-vx-elevated hover:border-vx-studio/50 px-3.5 py-2.5 transition-colors cursor-pointer",
            },
            h(
              "div",
              { className: "flex items-center justify-between gap-2" },
              h("span", { className: "text-[12.5px] font-semibold text-vx-ink truncate" }, r.name),
              r.subpathFilter &&
                h("span", { className: "vx-mono text-[10px] px-1.5 py-0.5 rounded-[4px] bg-vx-studio/15 text-vx-studio shrink-0" }, `/${r.subpathFilter}`),
            ),
            h("div", { className: "vx-mono text-[10.5px] text-vx-ink-muted truncate mt-1" }, `→ ${r.targetRoot}`),
          ),
        ),
      ),
      h(
        "div",
        { className: "px-5 py-3 border-t border-vx-line bg-vx-ground flex items-center justify-between gap-2" },
        h(Button, { size: "sm", variant: "ghost", onClick: onCreateNew }, "+ 新建推送规则"),
        h(Button, { size: "sm", variant: "secondary", onClick: onCancel }, "取消"),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// Left Rules Sidebar
// ---------------------------------------------------------------------------

function RuleSidebar({
  rules,
  activeRuleId,
  probeMap,
  probingAll,
  pushing,
  icons,
  onSelect,
  onCreate,
  onEdit,
  onDelete,
  onProbeAll,
}) {
  const [filterText, setFilterText] = useState("");
  const PlusIcon = icons?.Plus;
  const PencilIcon = icons?.Pencil;
  const TrashIcon = icons?.Trash2;
  const ActivityIcon = icons?.Activity;

  const filteredRules = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter(
      (r) =>
        (r.name || "").toLowerCase().includes(q) ||
        (r.localRoot || "").toLowerCase().includes(q) ||
        (r.targetRoot || "").toLowerCase().includes(q),
    );
  }, [rules, filterText]);

  return h(
    "aside",
    { className: "w-[272px] shrink-0 border-r border-vx-line bg-vx-rail flex flex-col min-h-0" },
    h(
      "div",
      { className: "px-3 py-2.5 border-b border-vx-line flex items-center justify-between gap-2 shrink-0" },
      h(
        "div",
        { className: "flex items-center gap-1.5 min-w-0" },
        h("span", { className: "vx-display text-[12px] font-semibold text-vx-ink" }, "推送规则"),
        h("span", { className: "vx-mono text-[10px] px-1.5 py-0.5 rounded-[4px] bg-vx-surface border border-vx-line text-vx-ink-muted" }, String(rules.length)),
      ),
      h(
        "div",
        { className: "flex items-center gap-1" },
        rules.length > 0 &&
          h(
            Button,
            {
              size: "sm",
              variant: "ghost",
              disabled: probingAll || pushing,
              title: "检测全部规则的 NAS 可写状态",
              icon: ActivityIcon ? h(ActivityIcon, { className: `w-3 h-3 ${probingAll ? "animate-pulse text-vx-studio" : ""}` }) : undefined,
              onClick: onProbeAll,
            },
            probingAll ? "探活中" : "探活",
          ),
        h(
          Button,
          {
            size: "sm",
            variant: "studio",
            disabled: pushing,
            icon: PlusIcon ? h(PlusIcon, { className: "w-3.5 h-3.5" }) : undefined,
            onClick: onCreate,
          },
          "新建",
        ),
      ),
    ),
    rules.length >= 5 &&
      h(
        "div",
        { className: "px-2.5 py-2 border-b border-vx-line/60 shrink-0" },
        h(Input, {
          value: filterText,
          onChange: (e) => setFilterText(e.target.value),
          placeholder: "筛选规则名或路径…",
          className: "w-full h-6 text-[11px]",
        }),
      ),
    h(
      "div",
      { className: "flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5" },
      rules.length === 0
        ? h(
            "div",
            { className: "rounded-[7px] border border-dashed border-vx-line p-4 text-center flex flex-col items-center gap-2.5 mt-2" },
            h("div", { className: "text-[11.5px] text-vx-ink-soft" }, "尚未创建推送规则"),
            h("div", { className: "text-[10.5px] text-vx-ink-muted leading-relaxed" }, "支持多对「本地目录 → NAS」，同一目录也可推多个目标"),
            h(Button, { size: "sm", variant: "secondary", onClick: onCreate }, "+ 新建第一条规则"),
          )
        : filteredRules.length === 0
          ? h("div", { className: "py-8 text-center text-[11px] text-vx-ink-muted" }, "没有匹配的规则")
          : filteredRules.map((rule) => {
              const active = rule.id === activeRuleId;
              const probeEntry = probeMap[rule.id];
              const isProbingOne = probeEntry === "probing";
              const dotClass = isProbingOne
                ? "bg-sky-400 animate-pulse"
                : probeEntry && typeof probeEntry === "object"
                  ? probeEntry.writable
                    ? "bg-emerald-400"
                    : "bg-rose-400"
                  : "bg-vx-ink-muted/35";
              const dotTitle = isProbingOne
                ? "正在探活…"
                : probeEntry && typeof probeEntry === "object"
                  ? probeEntry.writable
                    ? `可写 (${probeEntry.latencyMs}ms)`
                    : `不可写: ${probeEntry.error || "连接失败"}`
                  : "尚未探活";

              const lr = rule.lastRun;
              const localBase = extractFolderBaseName(rule.localRoot) || "未设本地目录";
              const targetBase = extractFolderBaseName(rule.targetRoot) || "NAS";

              return h(
                "div",
                {
                  key: rule.id,
                  onClick: () => onSelect(rule.id),
                  className: `group rounded-[7px] border px-2.5 py-2 transition-colors cursor-pointer ${
                    active
                      ? "bg-vx-elevated border-vx-studio/60 shadow-[inset_0_0_0_1px_rgba(56,189,248,0.12)]"
                      : "bg-vx-surface/50 border-vx-line hover:bg-vx-surface hover:border-white/[0.14]"
                  } ${pushing && !active ? "opacity-55" : ""}`,
                },
                h(
                  "div",
                  { className: "flex items-center justify-between gap-1.5" },
                  h(
                    "div",
                    { className: "flex items-center gap-2 min-w-0 flex-1" },
                    h("span", {
                      className: `w-2 h-2 rounded-full shrink-0 ${dotClass}`,
                      title: dotTitle,
                    }),
                    h("span", { className: "text-[12px] font-medium text-vx-ink truncate", title: rule.name }, rule.name),
                  ),
                  h(
                    "div",
                    { className: "flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0" },
                    h(
                      "button",
                      {
                        type: "button",
                        disabled: pushing,
                        title: "编辑规则",
                        onClick: (e) => {
                          e.stopPropagation();
                          onEdit(rule);
                        },
                        className: "p-1 rounded-[4px] text-vx-ink-muted hover:text-vx-ink hover:bg-white/[0.08] cursor-pointer disabled:opacity-40",
                      },
                      PencilIcon ? h(PencilIcon, { className: "w-3 h-3" }) : h("span", { className: "text-[10px]" }, "改"),
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        disabled: pushing,
                        title: "删除规则",
                        onClick: (e) => {
                          e.stopPropagation();
                          onDelete(rule);
                        },
                        className: "p-1 rounded-[4px] text-vx-ink-muted hover:text-[#fca5a5] hover:bg-vx-danger/15 cursor-pointer disabled:opacity-40",
                      },
                      TrashIcon ? h(TrashIcon, { className: "w-3 h-3" }) : h("span", { className: "text-[10px]" }, "删"),
                    ),
                  ),
                ),
                h(
                  "div",
                  {
                    className: "mt-1 vx-mono text-[10.5px] text-vx-ink-muted truncate flex items-center gap-1",
                    title: `${rule.localRoot || "(未设置)"} → ${rule.targetRoot}`,
                  },
                  h("span", { className: "truncate" }, `${localBase} → ${targetBase}`),
                  rule.subpathFilter &&
                    h("span", { className: "px-1 rounded-[3px] bg-vx-studio/15 text-vx-studio text-[9.5px] shrink-0" }, `/${rule.subpathFilter}`),
                ),
                h(
                  "div",
                  { className: "mt-1.5 flex items-center justify-between gap-1 text-[10px]" },
                  !rule.localRoot
                    ? h("span", { className: "text-vx-warn font-medium" }, "需编辑补充本地目录")
                    : lr
                      ? h(
                          "span",
                          { className: `vx-mono truncate ${lr.failedCount > 0 ? "text-[#fca5a5]" : "text-vx-ink-muted"}` },
                          `${formatTimeShort(lr.createdMs)} · +${lr.addedCount} ~${lr.updatedCount}${lr.failedCount > 0 ? ` 败${lr.failedCount}` : ""}`,
                        )
                      : h("span", { className: "text-vx-ink-muted" }, "尚未推送"),
                  !rule.backupBeforeOverwrite
                    ? h("span", { className: "text-vx-warn shrink-0" }, "无备份")
                    : rule.workspaceId
                      ? h("span", { className: "text-vx-ink-muted/75 shrink-0" }, "画廊联动")
                      : null,
                ),
              );
            }),
    ),
  );
}

// ---------------------------------------------------------------------------
// Dry-run Push Plan Table
// ---------------------------------------------------------------------------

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
          className: "w-[180px] h-6 text-[11px]",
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

// ---------------------------------------------------------------------------
// History & Backup Panel (Current Rule / All Rules)
// ---------------------------------------------------------------------------

function PushHistoryPanel({ ctx, activeRule }) {
  const [scope, setScope] = useState(activeRule ? "current" : "all");
  const [runs, setRuns] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState(null);
  const [items, setItems] = useState([]);
  const [confirmMode, setConfirmMode] = useState(null);
  const [cleaning, setCleaning] = useState(false);

  const effectiveScope = activeRule ? scope : "all";

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [runList, bakStats] = await Promise.all([
        ctx.host.call("rpc", "nasPush.listRuns", {
          ruleId: effectiveScope === "current" && activeRule ? activeRule.id : null,
          limit: 100,
        }),
        ctx.host.call("rpc", "nasPush.getBackupStats", {}),
      ]);
      setRuns(runList || []);
      setStats(bakStats || null);
    } catch (err) {
      ctx.host.toast("error", `读取推送历史失败: ${String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [ctx, activeRule?.id, effectiveScope]);

  useEffect(() => {
    setSelectedRunId(null);
    setItems([]);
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
      { className: "px-4 py-2.5 border-b border-vx-line bg-vx-surface flex items-center justify-between gap-3 flex-wrap shrink-0" },
      h(
        "div",
        { className: "flex items-center gap-3 text-[11.5px] flex-wrap" },
        activeRule &&
          h(SegmentedControl, {
            value: effectiveScope,
            onChange: setScope,
            options: [
              { value: "current", label: "当前规则" },
              { value: "all", label: "全部规则" },
            ],
          }),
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
            h("span", { className: "text-vx-ink-muted" }, "自定义备份："),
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
                      h("span", { className: "font-medium" }, run.ruleName || run.workspaceName),
                      h("span", { className: "vx-mono text-[10.5px] text-vx-ink-muted" }, formatTimeMs(run.createdMs)),
                      h("span", { className: "vx-mono text-[10.5px] text-vx-ink-muted" }, `${run.durationMs}ms`),
                    ),
                    h(
                      "div",
                      { className: "vx-mono text-[10.5px] text-vx-ink-muted truncate max-w-[540px]" },
                      run.localRoot ? `${run.localRoot} → ${run.targetRoot}` : `→ ${run.targetRoot}`,
                    ),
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

// ---------------------------------------------------------------------------
// Main Master-Detail View
// ---------------------------------------------------------------------------

function makeNasPushView(ctx) {
  return function NasPushView({ workspace }) {
    const icons = useLucideIcons();
    const [tab, setTab] = useState("push");
    const [workspaces, setWorkspaces] = useState(() => ctx.host.workspaces.list());
    const [rules, setRules] = useState([]);
    const [defaultBackupDir, setDefaultBackupDir] = useState("");
    const [activeRuleId, setActiveRuleId] = useState(() => {
      try {
        return localStorage.getItem(ACTIVE_RULE_STORAGE_KEY) || null;
      } catch {
        return null;
      }
    });

    const [probeMap, setProbeMap] = useState({});
    const [probingAll, setProbingAll] = useState(false);

    // Editor / Picker / Delete modals
    const [editorState, setEditorState] = useState({ open: false, rule: null, prefillWorkspace: null });
    const [pickerState, setPickerState] = useState({ open: false, rules: [], pendingAction: null });
    const [deleteTarget, setDeleteTarget] = useState(null);
    const [deleteClearBaseline, setDeleteClearBaseline] = useState(false);
    const [deleting, setDeleting] = useState(false);

    // Workbench runtime state for active rule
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
    const consumedReqIdRef = useRef(0);
    const activeRuleIdRef = useRef(activeRuleId);
    activeRuleIdRef.current = activeRuleId;

    useEffect(() => {
      const syncWs = () => setWorkspaces(ctx.host.workspaces.list());
      const sub = ctx.host.workspaces.subscribe(syncWs);
      return () => sub.dispose();
    }, [ctx]);

    const localWorkspaces = useMemo(
      () => workspaces.filter((w) => w.sourceKind === "local"),
      [workspaces],
    );

    const selectRuleId = useCallback((nextId) => {
      setActiveRuleId(nextId);
      try {
        if (nextId) localStorage.setItem(ACTIVE_RULE_STORAGE_KEY, nextId);
        else localStorage.removeItem(ACTIVE_RULE_STORAGE_KEY);
      } catch {}
    }, []);

    const loadRules = useCallback(
      async (opts) => {
        const wsHints = ctx.host.workspaces
          .list()
          .filter((w) => w.sourceKind === "local")
          .map((w) => ({ id: w.id, name: w.name, rootPath: getWorkspaceRoot(w) }));
        try {
          const res = await ctx.host.call("rpc", "nasPush.listRules", { workspaces: wsHints });
          const list = Array.isArray(res?.rules) ? res.rules : [];
          setRules(list);
          setDefaultBackupDir(res?.defaultBackupDir || "");

          const preferred = opts?.preferRuleId || activeRuleIdRef.current;
          if (preferred && list.some((r) => r.id === preferred)) {
            selectRuleId(preferred);
          } else if (list.length > 0) {
            const curWs = ctx.host.workspaces.list().find((w) => w.id === ctx.host.workspaces.activeId());
            const wsMatch = curWs
              ? list.find(
                  (r) =>
                    r.workspaceId === curWs.id ||
                    (r.localRoot && normalizeComparePath(r.localRoot) === normalizeComparePath(getWorkspaceRoot(curWs))),
                )
              : null;
            selectRuleId((wsMatch || list[0]).id);
          } else {
            selectRuleId(null);
          }
          return list;
        } catch (err) {
          ctx.host.toast("error", `读取推送规则失败: ${String(err)}`);
          return [];
        }
      },
      [ctx, selectRuleId],
    );

    useEffect(() => {
      void loadRules();
    }, [loadRules, localWorkspaces.length]);

    const activeRule = useMemo(
      () => rules.find((r) => r.id === activeRuleId) || null,
      [rules, activeRuleId],
    );

    const activeProbe = activeRule ? probeMap[activeRule.id] : null;
    const probingActive = activeProbe === "probing";

    const planRef = useRef(null);
    planRef.current = plan;

    // Clear stale plan when switching active rule
    useEffect(() => {
      if (planRef.current && planRef.current.ruleId !== activeRuleId) {
        setPlan(null);
        setSelected(new Set());
      }
      setLastExec(null);
    }, [activeRuleId]);

    const runPreview = useCallback(
      async (rule, opts) => {
        if (!rule) return;
        if (!rule.localRoot) {
          ctx.host.toast("error", "该规则尚未设置本地源目录，请先点击「编辑规则」补充路径");
          setEditorState({ open: true, rule, prefillWorkspace: null });
          return;
        }
        setScanning(true);
        setLastExec(null);
        try {
          const res = await ctx.host.call("rpc", "nasPush.previewPush", {
            ruleId: rule.id,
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
      },
      [ctx],
    );

    const runPreviewRef = useRef(runPreview);
    runPreviewRef.current = runPreview;
    const loadRulesRef = useRef(loadRules);
    loadRulesRef.current = loadRules;

    // Consume pending intents from Gallery toolbar / single-file context menu
    useEffect(() => {
      const consume = (incoming) => {
        const req = incoming ?? peekPending();
        if (!req || req.requestId <= consumedReqIdRef.current) return;
        consumedReqIdRef.current = req.requestId;
        void (async () => {
          const allWs = ctx.host.workspaces.list();
          const targetWs = allWs.find((w) => w.id === req.workspaceId) || null;
          const targetWsRootNorm = targetWs ? normalizeComparePath(getWorkspaceRoot(targetWs)) : "";
          const latestRules = await loadRulesRef.current();

          let matched = latestRules.filter(
            (r) =>
              r.workspaceId === req.workspaceId ||
              (targetWsRootNorm && r.localRoot && normalizeComparePath(r.localRoot) === targetWsRootNorm),
          );
          if (req.kind === "push_asset" && req.relPath && matched.length > 1) {
            const scoped = matched.filter((r) => inSubpathFilter(req.relPath, r.subpathFilter));
            if (scoped.length > 0) matched = scoped;
          }

          if (matched.length === 0) {
            setTab("push");
            setEditorState({ open: true, rule: null, prefillWorkspace: targetWs });
            ctx.host.toast(
              "info",
              targetWs
                ? `请先为「${targetWs.name}」配置一条目标 NAS 推送规则`
                : "请先新建一条 NAS 推送规则",
            );
          } else if (matched.length === 1) {
            selectRuleId(matched[0].id);
            setTab("push");
            await runPreviewRef.current(
              matched[0],
              req.kind === "push_asset" && req.relPath ? { relPaths: [req.relPath] } : undefined,
            );
          } else {
            setTab("push");
            setPickerState({
              open: true,
              rules: matched,
              pendingAction: {
                kind: req.kind,
                workspace: targetWs,
                relPaths: req.kind === "push_asset" && req.relPath ? [req.relPath] : null,
              },
            });
          }
          ackPending(req.requestId);
        })();
      };
      const d = ctx.host.events.on(PENDING_EVENT, (req) => consume(req));
      consume();
      return () => d.dispose();
    }, [ctx, selectRuleId]);

    const probeOneRule = useCallback(
      async (rule, quiet) => {
        if (!rule?.targetRoot) return null;
        setProbeMap((prev) => ({ ...prev, [rule.id]: "probing" }));
        try {
          const res = await ctx.host.call("rpc", "nasPush.checkWritable", { path: rule.targetRoot });
          setProbeMap((prev) => ({ ...prev, [rule.id]: res }));
          if (!quiet) {
            ctx.host.toast(
              res.writable ? "success" : "error",
              res.writable
                ? (res.exists ? `「${rule.name}」可写 (${res.latencyMs}ms)` : `「${rule.name}」祖先目录可写 (${res.latencyMs}ms)`)
                : (res.error || "目标不可写"),
            );
          }
          return res;
        } catch (err) {
          const fail = { writable: false, online: false, exists: false, latencyMs: 0, error: String(err) };
          setProbeMap((prev) => ({ ...prev, [rule.id]: fail }));
          if (!quiet) ctx.host.toast("error", `探活失败: ${String(err)}`);
          return fail;
        }
      },
      [ctx],
    );

    const handleProbeAll = async () => {
      if (rules.length === 0 || probingAll) return;
      setProbingAll(true);
      let okCount = 0;
      try {
        for (const r of rules) {
          const res = await probeOneRule(r, true);
          if (res?.writable) okCount++;
        }
        ctx.host.toast(
          okCount === rules.length ? "success" : "info",
          `全部探活完成：${okCount} / ${rules.length} 条规则可写`,
        );
      } finally {
        setProbingAll(false);
      }
    };

    const selectedItems = useMemo(
      () => (plan && activeRule && plan.ruleId === activeRule.id ? plan.items.filter((i) => selected.has(i.relPath)) : []),
      [plan, activeRule, selected],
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

    const executePushNow = async () => {
      if (!activeRule || selectedItems.length === 0) return;
      setConfirmOpen(false);
      const startedAt = Date.now();
      cancelRef.current = false;
      setPushing(true);
      setCancelling(false);
      setProgressPct(0);
      setProgressText("初始化推送批次…");

      let runId = null;
      try {
        const started = await ctx.host.call("rpc", "nasPush.beginRun", {
          ruleId: activeRule.id,
          triggerKind: selectedItems.length === 1 ? "manual_single" : "manual_batch",
          backupBeforeOverwrite: activeRule.backupBeforeOverwrite !== false,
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
            ruleId: activeRule.id,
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
        await loadRules({ preferRuleId: activeRule.id });
        await runPreview(activeRule);
      } catch (err) {
        ctx.host.toast("error", `执行推送失败: ${String(err)}`);
      } finally {
        setPushing(false);
        setCancelling(false);
        cancelRef.current = false;
      }
    };

    const handleCompare = async (item) => {
      if (!activeRule) return;
      setComparingPath(item.relPath);
      try {
        const localNorm = normalizeComparePath(activeRule.localRoot);
        const registeredWs = localWorkspaces.find(
          (w) =>
            (activeRule.workspaceId && w.id === activeRule.workspaceId && normalizeComparePath(getWorkspaceRoot(w)) === localNorm) ||
            normalizeComparePath(getWorkspaceRoot(w)) === localNorm,
        );
        const res = await ctx.host.call("rpc", "nasPush.prepareCompare", {
          ruleId: activeRule.id,
          registeredWorkspaceId: registeredWs ? registeredWs.id : "",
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

    const handleConfirmDelete = async () => {
      if (!deleteTarget) return;
      setDeleting(true);
      try {
        await ctx.host.call("rpc", "nasPush.removeRule", {
          ruleId: deleteTarget.id,
          clearBaseline: deleteClearBaseline,
        });
        ctx.host.toast("success", `已删除规则「${deleteTarget.name}」`);
        const wasActive = deleteTarget.id === activeRuleId;
        setDeleteTarget(null);
        setDeleteClearBaseline(false);
        if (wasActive) {
          setPlan(null);
          setSelected(new Set());
          setLastExec(null);
        }
        await loadRules();
      } catch (err) {
        ctx.host.toast("error", `删除规则失败: ${String(err)}`);
      } finally {
        setDeleting(false);
      }
    };

    const activePlan = plan && activeRule && plan.ruleId === activeRule.id ? plan : null;
    const PencilIcon = icons?.Pencil;
    const ActivityIcon = icons?.Activity;
    const PlusIcon = icons?.Plus;

    return h(
      "div",
      { className: "h-full flex flex-col bg-vx-ground text-vx-ink" },
      h(ViewHeader, {
        left: h(
          React.Fragment,
          null,
          h("span", { className: "vx-mono text-[10px] px-1.5 py-0.5 rounded-[4px] bg-vx-studio/15 text-vx-studio font-semibold" }, "PUSH"),
          h("span", { className: "vx-display text-[13px] font-semibold" }, "NAS 推送"),
          activeRule && h("span", { className: "text-[11.5px] text-vx-ink-muted truncate max-w-[320px]" }, `· ${activeRule.name}`),
          h("span", { className: "vx-mono text-[10px] px-1.5 py-0.5 rounded-[4px] border border-vx-line text-vx-ink-muted" }, `多规则 v2.1`),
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
      h(
        "div",
        { className: "flex-1 min-h-0 flex" },
        h(RuleSidebar, {
          rules,
          activeRuleId,
          probeMap,
          probingAll,
          pushing,
          icons,
          onSelect: (id) => {
            if (pushing && id !== activeRuleId) {
              ctx.host.toast("info", "当前正在推送，请等待完成或取消后再切换规则");
              return;
            }
            selectRuleId(id);
          },
          onCreate: () => setEditorState({ open: true, rule: null, prefillWorkspace: null }),
          onEdit: (rule) => setEditorState({ open: true, rule, prefillWorkspace: null }),
          onDelete: (rule) => {
            setDeleteClearBaseline(false);
            setDeleteTarget(rule);
          },
          onProbeAll: () => void handleProbeAll(),
        }),
        h(
          "div",
          { className: "flex-1 min-w-0 min-h-0 flex flex-col bg-vx-ground" },
          tab === "history"
            ? h(PushHistoryPanel, { ctx, activeRule })
            : !activeRule
              ? h(EmptyState, {
                  icon: h("span", { className: "vx-mono text-[11px] font-bold" }, "L→N"),
                  title: "还没有配置 NAS 推送规则",
                  description: "可配置多条「本地目录 → NAS 共享目录」安全推送规则，不依赖顶部当前工作区；同一本地目录也可推送至多个 NAS 目标或子目录。",
                  action: h(
                    Button,
                    {
                      variant: "studio",
                      size: "sm",
                      icon: PlusIcon ? h(PlusIcon, { className: "w-3.5 h-3.5" }) : undefined,
                      onClick: () => setEditorState({ open: true, rule: null, prefillWorkspace: workspace?.sourceKind === "local" ? workspace : null }),
                    },
                    "新建推送规则",
                  ),
                })
              : h(
                  React.Fragment,
                  null,
                  // Compact Rule Summary + Operations Header
                  h(
                    "div",
                    { className: "px-4 py-2.5 border-b border-vx-line bg-vx-surface flex flex-col gap-2 shrink-0" },
                    h(
                      "div",
                      { className: "flex items-center justify-between gap-3 flex-wrap" },
                      h(
                        "div",
                        { className: "min-w-0 flex-1 flex flex-col gap-1" },
                        h(
                          "div",
                          { className: "flex items-center gap-2 flex-wrap" },
                          h("span", { className: "vx-display text-[13px] font-semibold text-vx-ink truncate" }, activeRule.name),
                          activeRule.subpathFilter &&
                            h(StatusPill, { tone: "synced" }, `子目录 /${activeRule.subpathFilter}`),
                          h(
                            StatusPill,
                            { tone: activeRule.backupBeforeOverwrite !== false ? "neutral" : "pending" },
                            activeRule.backupBeforeOverwrite !== false
                              ? (activeRule.customBackupDir ? "覆盖前备份 · 自定义目录" : "覆盖前自动备份")
                              : "覆盖前备份已关闭",
                          ),
                          activeProbe &&
                            typeof activeProbe === "object" &&
                            h(
                              StatusPill,
                              { tone: activeProbe.writable ? "approved" : "rejected" },
                              activeProbe.writable
                                ? (activeProbe.exists ? `可写 ${activeProbe.latencyMs}ms` : `祖先可写 ${activeProbe.latencyMs}ms`)
                                : "不可写",
                            ),
                        ),
                        h(
                          "div",
                          { className: "vx-mono text-[11px] text-vx-ink-muted flex items-center gap-1.5 min-w-0 flex-wrap" },
                          h("span", { className: "text-vx-ink-soft truncate max-w-[44%]", title: activeRule.localRoot }, activeRule.localRoot || "（未设置本地目录）"),
                          h("span", { className: "text-vx-studio shrink-0" }, "→"),
                          h("span", { className: "text-vx-ink-soft truncate max-w-[48%]", title: activeRule.targetRoot }, activeRule.targetRoot),
                        ),
                      ),
                      h(
                        "div",
                        { className: "flex items-center gap-1.5 shrink-0 flex-wrap" },
                        h(
                          Button,
                          {
                            size: "sm",
                            variant: "ghost",
                            disabled: pushing,
                            icon: PencilIcon ? h(PencilIcon, { className: "w-3.5 h-3.5" }) : undefined,
                            onClick: () => setEditorState({ open: true, rule: activeRule, prefillWorkspace: null }),
                          },
                          "编辑规则",
                        ),
                        h(
                          Button,
                          {
                            size: "sm",
                            variant: "secondary",
                            disabled: probingActive || pushing,
                            icon: ActivityIcon ? h(ActivityIcon, { className: "w-3.5 h-3.5" }) : undefined,
                            onClick: () => void probeOneRule(activeRule, false),
                          },
                          probingActive ? "探活中…" : "可写探活",
                        ),
                        h(
                          Button,
                          {
                            size: "sm",
                            variant: "secondary",
                            disabled: scanning || pushing || !activeRule.localRoot,
                            onClick: () => void runPreview(activeRule, { strictHash: false }),
                          },
                          scanning ? "预检中…" : "预检变更",
                        ),
                        h(
                          Button,
                          {
                            size: "sm",
                            variant: "secondary",
                            disabled: scanning || pushing || !activeRule.localRoot,
                            onClick: () => void runPreview(activeRule, { strictHash: true }),
                          },
                          "严格校验",
                        ),
                        h(
                          Button,
                          {
                            size: "sm",
                            variant: "studio",
                            disabled: pushing || scanning || selectedItems.length === 0,
                            onClick: () => {
                              if (riskySelected.length > 0) setConfirmOpen(true);
                              else void executePushNow();
                            },
                          },
                          `执行推送 (${selectedItems.length})`,
                        ),
                      ),
                    ),
                    !activeRule.localRoot &&
                      h(
                        "div",
                        { className: "rounded-[6px] border border-vx-warn/40 bg-vx-warn/10 px-3 py-1.5 text-[11px] text-vx-warn flex items-center justify-between gap-2" },
                        h("span", null, "该规则关联的本地工作区已被移除，请点击「编辑规则」补充本地源目录路径。"),
                        h(Button, { size: "sm", variant: "secondary", onClick: () => setEditorState({ open: true, rule: activeRule, prefillWorkspace: null }) }, "去补充"),
                      ),
                    activeProbe &&
                      typeof activeProbe === "object" &&
                      !activeProbe.writable &&
                      activeProbe.error &&
                      h("div", { className: "text-[11px] text-[#fca5a5] break-all" }, `探活失败：${activeProbe.error}`),
                  ),
                  lastExec &&
                    h(
                      "div",
                      { className: "px-4 py-1.5 border-b border-vx-line bg-vx-elevated/50 text-[11px] vx-mono flex items-center justify-between gap-2 shrink-0 flex-wrap" },
                      h(
                        "span",
                        null,
                        `上次推送 (${lastExec.status})：新增 ${lastExec.addedCount} · 更新 ${lastExec.updatedCount} · 阻断 ${lastExec.conflictBlockedCount} · 失败 ${lastExec.failedCount} · ${formatBytes(lastExec.totalBytesTransferred)} (${lastExec.durationMs}ms)`,
                      ),
                      h("span", { className: "text-vx-ink-muted" }, `一致性级别：${lastExec.commitGuarantee}`),
                    ),
                  activePlan
                    ? h(PushPlanTable, {
                        plan: activePlan,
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
                          for (const it of activePlan.items) {
                            if (it.defaultSelected) next.add(it.relPath);
                          }
                          setSelected(next);
                        },
                        onClearSelection: () => setSelected(new Set()),
                        onCompare: (it) => void handleCompare(it),
                      })
                    : h(EmptyState, {
                        icon: h("span", { className: "vx-mono text-[11px] font-bold" }, "DIFF"),
                        title: `准备预检「${activeRule.name}」`,
                        description: "点击右上角「预检变更」查看三方基线差异、远端领先与冲突清单，确认勾选后再安全推送。",
                        action: h(
                          Button,
                          {
                            variant: "secondary",
                            size: "sm",
                            disabled: scanning || !activeRule.localRoot,
                            onClick: () => void runPreview(activeRule, { strictHash: false }),
                          },
                          scanning ? "预检中…" : "立即预检变更",
                        ),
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
                                onClick: () => {
                                  cancelRef.current = true;
                                  setCancelling(true);
                                },
                              },
                              cancelling ? "正在中止…" : "取消",
                            ),
                          )
                        : h("span", { className: "text-vx-ink-muted truncate" }, "默认不删除 NAS 文件 · 临时文件原子替换 · 覆盖前强制远端 SHA-256 校验"),
                    ),
                    h("div", { className: "vx-mono text-vx-ink-soft shrink-0" }, `已选 ${selectedItems.length} 项 · ${formatBytes(selectedBytes)}`),
                  ),
                ),
        ),
      ),
      // Modals
      h(RuleEditorModal, {
        open: editorState.open,
        ctx,
        initialRule: editorState.rule,
        prefillWorkspace: editorState.prefillWorkspace,
        localWorkspaces,
        defaultBackupDir,
        icons,
        onClose: () => setEditorState({ open: false, rule: null, prefillWorkspace: null }),
        onSaved: (savedRule, savedProbe) => {
          setEditorState({ open: false, rule: null, prefillWorkspace: null });
          if (savedProbe) {
            setProbeMap((prev) => ({ ...prev, [savedRule.id]: savedProbe }));
          }
          setPlan(null);
          setSelected(new Set());
          void loadRules({ preferRuleId: savedRule.id });
        },
      }),
      h(RulePickerModal, {
        open: pickerState.open,
        title: "选择目标推送规则",
        description: pickerState.pendingAction?.relPaths
          ? `该本地目录配置了多条规则，请选择要将 ${pickerState.pendingAction.relPaths[0]} 推送到哪一条：`
          : "该本地工作区配置了多条 NAS 推送规则，请选择要预检的目标规则：",
        rules: pickerState.rules,
        onCancel: () => setPickerState({ open: false, rules: [], pendingAction: null }),
        onCreateNew: () => {
          const ws = pickerState.pendingAction?.workspace || null;
          setPickerState({ open: false, rules: [], pendingAction: null });
          setEditorState({ open: true, rule: null, prefillWorkspace: ws });
        },
        onSelect: (chosen) => {
          const relPaths = pickerState.pendingAction?.relPaths || null;
          setPickerState({ open: false, rules: [], pendingAction: null });
          selectRuleId(chosen.id);
          void runPreview(chosen, relPaths ? { relPaths } : undefined);
        },
      }),
      h(ConfirmDialog, {
        open: deleteTarget !== null,
        title: `删除推送规则「${deleteTarget?.name || ""}」`,
        danger: true,
        busy: deleting,
        confirmText: deleting ? "删除中…" : "确认删除",
        description: h(
          "div",
          { className: "flex flex-col gap-2.5" },
          h("div", null, "仅移除此推送规则配置，不会删除本地源目录、NAS 远端文件或已有本地备份批次。"),
          deleteTarget &&
            h(
              "div",
              { className: "vx-mono text-[11px] text-vx-ink-muted rounded-[6px] bg-vx-ground border border-vx-line px-2.5 py-2 break-all" },
              `${deleteTarget.localRoot || "—"} → ${deleteTarget.targetRoot}`,
            ),
          h(Checkbox, {
            checked: deleteClearBaseline,
            onChange: setDeleteClearBaseline,
            label: "同时清除该规则的三方同步基线记录",
          }),
        ),
        onCancel: () => {
          if (!deleting) setDeleteTarget(null);
        },
        onConfirm: () => void handleConfirmDelete(),
      }),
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
            { className: activeRule?.backupBeforeOverwrite !== false ? "text-vx-ink-soft" : "text-[#fca5a5] font-medium" },
            activeRule?.backupBeforeOverwrite !== false
              ? `已开启覆盖前本地备份（根目录：${activeRule?.customBackupDir || defaultBackupDir}）`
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
      ctx.host.focusView("nas-push");
      ctx.host.events.emit(PENDING_EVENT, req);
    });

    ctx.registerIntent("nasPush.pushAsset", (raw) => {
      const payload = raw;
      if (!payload?.workspaceId || !payload?.relPath) return;
      const req = enqueuePending("push_asset", payload.workspaceId, payload.relPath);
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
      title: "NAS 推送：打开多规则推送工作台",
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
          ctx.host.focusView("nas-push");
          return;
        }
        await ctx.host.intents.invoke("nasPush.previewWorkspace", { workspaceId: wsId });
      },
    });
  },
};
