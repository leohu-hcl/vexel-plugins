const shared = window.__VEXEL_SHARED__;
const { react: React, uiKit, loadIcons } = shared;
const { createElement: h, useCallback, useEffect, useMemo, useRef, useState } = React;
const {
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  Input,
  ResizablePane,
  SegmentedControl,
  Select,
  StatusPill,
  ViewHeader,
} = uiKit;

// ---------------------------------------------------------------------------
// Inline i18n helper (delegates to Vexel v2.1+ ctx.i18n, falls back on v2.0)
// ---------------------------------------------------------------------------

const FALLBACK_ZH = {
  "view.title": "NAS 推送",
  "view.shortLabel": "推送",
  "toolbar.pushToNas": "推送到 NAS",
  "assetAction.pushSingle": "推送此文件到 NAS",
  "command.open": "NAS 推送：打开多规则推送工作台",
  "command.previewCurrent": "NAS 推送：预检当前本地工作区变更",
  "command.category": "NAS 推送",
  "common.choose": "选择",
  "common.cancel": "取消",
  "common.refresh": "刷新",
  "common.gotIt": "知道了",
  "common.close": "关闭",
  "planStatus.added": "新增",
  "planStatus.modified": "安全更新",
  "planStatus.identical": "已一致",
  "planStatus.remote_ahead": "远端领先",
  "planStatus.conflict": "双方冲突",
  "planStatus.conflict_untracked": "同名冲突",
  "planStatus.remote_deleted_conflict": "远端已删",
  "planStatus.remote_only": "仅NAS存在",
  "runStatus.running": "执行中",
  "runStatus.completed": "已完成",
  "runStatus.partial_failed": "部分失败",
  "runStatus.cancelled": "已取消",
  "runStatus.interrupted": "异常中断",
  "header.title": "NAS 推送",
  "header.versionBadge": "多规则 v2.2",
  "header.tabPush": "预检与推送",
  "header.tabHistory": "历史与备份",
  "editor.errLocalRequired": "请先选择或填写本地源目录",
  "editor.errTargetRequired": "请先选择或填写目标 NAS 共享目录",
  "editor.updatedToast": "规则「{name}」已更新",
  "editor.createdToast": "已新建推送规则「{name}」",
  "editor.titleEdit": "编辑 NAS 推送规则",
  "editor.titleCreate": "新建 NAS 推送规则",
  "editor.directionBadge": "本地 (L) → NAS (N)",
  "editor.nameLabel": "规则名称",
  "editor.resetAutoName": "恢复默认「{name}」",
  "editor.namePlaceholder": "留空将按「本地目录 → NAS目录」自动命名",
  "editor.localSectionTitle": "本地源目录（L）",
  "editor.customLocalOption": "自定义本地目录（不限工作区）",
  "editor.workspaceOption": "工作区：{name}",
  "editor.localPathPlaceholder": "例如 D:\\ArtWork\\UI_Assets",
  "editor.pickLocalTitle": "选择本地源目录",
  "editor.localLinkedHint": "已关联本地工作区：画廊顶部「推送到 NAS」和右键单文件推送将自动匹配此规则。",
  "editor.localCustomHint": "支持直接选任意本地磁盘文件夹；同一本地目录可建多条规则指向不同 NAS 路径。",
  "editor.targetSectionTitle": "目标 NAS / SMB 共享目录（N）",
  "editor.pickTargetTitle": "选择目标 NAS 目录",
  "editor.probingBtn": "探活中…",
  "editor.probeBtn": "可写探活",
  "editor.probeWritable": "可写 · {ms}ms",
  "editor.probeAncestorWritable": "祖先可写（首次推送自动建目录）· {ms}ms",
  "editor.probeNotWritable": "不可写",
  "editor.subpathLabel": "子目录过滤（可选）",
  "editor.subpathPlaceholder": "留空=整个本地目录，如 gacha",
  "editor.backupLabel": "覆盖前自动备份旧版到本地",
  "editor.hideAdvanced": "收起高级选项（备份目录与忽略规则）",
  "editor.showAdvanced": "展开高级选项（自定义备份目录与忽略规则）",
  "editor.customBackupLabel": "自定义本地备份目录（留空=默认：{dir}）",
  "editor.defaultBackupFallback": "插件 .data/backups",
  "editor.customBackupPlaceholder": "仅支持本地磁盘绝对路径",
  "editor.pickBackupTitle": "选择自定义本地备份目录",
  "editor.ignoreGlobsLabel": "自定义忽略 Glob（每行一条，留空使用默认忽略列表）",
  "editor.savingBtn": "保存中…",
  "editor.saveEditBtn": "保存修改",
  "editor.createRuleBtn": "创建规则",
  "picker.title": "选择目标推送规则",
  "picker.descForFile": "该本地目录配置了多条规则，请选择要将 {path} 推送到哪一条：",
  "picker.descForWorkspace": "该本地工作区配置了多条 NAS 推送规则，请选择要预检的目标规则：",
  "picker.createNewBtn": "+ 新建推送规则",
  "sidebar.heading": "推送规则",
  "sidebar.probeAllTitle": "检测全部规则的 NAS 可写状态",
  "sidebar.probingShort": "探活中",
  "sidebar.probeShort": "探活",
  "sidebar.newBtn": "新建",
  "sidebar.filterPlaceholder": "筛选规则名或路径…",
  "sidebar.emptyTitle": "尚未创建推送规则",
  "sidebar.emptyDesc": "支持多对「本地目录 → NAS」，同一目录也可推多个目标",
  "sidebar.createFirstBtn": "+ 新建第一条规则",
  "sidebar.noMatches": "没有匹配的规则",
  "sidebar.dotProbing": "正在探活…",
  "sidebar.dotWritable": "可写 ({ms}ms)",
  "sidebar.dotNotWritable": "不可写: {error}",
  "sidebar.dotConnectFailed": "连接失败",
  "sidebar.dotUnprobed": "尚未探活",
  "sidebar.noLocalBase": "未设本地目录",
  "sidebar.editRuleTitle": "编辑规则",
  "sidebar.editShort": "改",
  "sidebar.deleteRuleTitle": "删除规则",
  "sidebar.deleteShort": "删",
  "sidebar.unsetPath": "(未设置)",
  "sidebar.needLocalDir": "需编辑补充本地目录",
  "sidebar.lastRunSummary": "{time} · +{added} ~{updated}",
  "sidebar.lastRunSummaryFailed": "{time} · +{added} ~{updated} 败{failed}",
  "sidebar.neverPushed": "尚未推送",
  "sidebar.noBackupBadge": "无备份",
  "sidebar.galleryLinkedBadge": "画廊联动",
  "plan.filterAll": "全部",
  "plan.filterAdded": "新增",
  "plan.filterModified": "更新",
  "plan.filterAttention": "需关注",
  "plan.filterRemoteOnly": "远端独有",
  "plan.filterIdentical": "已一致",
  "plan.selectSafeBtn": "勾选安全项",
  "plan.clearSelectionBtn": "清空勾选",
  "plan.searchPlaceholder": "筛选相对路径…",
  "plan.scanModeLabel": "扫描口径：",
  "plan.scanModeStrict": "严格全量 SHA-256",
  "plan.scanModeFast": "快速元数据候选",
  "plan.scanModeFastHint": "（实际覆写前仍会核验远端 SHA-256，如需字节级预检请点「严格校验」）",
  "plan.skippedSymlinks": "已跳过符号链接/联接点 {count} 项",
  "plan.recoveredJournals": "已自动恢复遗留提交日志 {count} 项",
  "plan.noMatchingFiles": "当前筛选条件下没有文件",
  "plan.dirCaseBlocked": "目录大小写或本地碰撞阻断：{path}",
  "plan.fileCaseWarning": "仅文件名大小写不同：远端为 {path}（强推两步对齐）",
  "plan.remoteAheadWarning": "本地未修改，但同事在 NAS 上已更新该文件；强推将覆盖回旧版",
  "plan.remoteOnlyGuard": "V1 护栏：保留 NAS 文件不自动删除",
  "plan.newTarget": "新建",
  "plan.preparingCompare": "准备中…",
  "plan.visualDiffBtn": "视觉 Diff",
  "plan.metaDiffBtn": "元信息",
  "history.loadFailed": "读取推送历史失败: {error}",
  "history.loadItemsFailed": "读取批次明细失败: {error}",
  "history.cleanDoneToast": "清理完成：移除 {runs} 个批次（{size}）",
  "history.cleanFailed": "清理备份失败: {error}",
  "history.scopeCurrent": "当前规则",
  "history.scopeAll": "全部规则",
  "history.defaultBackupLabel": "默认本地备份：",
  "history.defaultBackupStats": "{size} ({runs} 批次 / {files} 文件)",
  "history.customBackupLabel": "自定义备份：",
  "history.customBackupStats": "{size} ({runs} 批次)",
  "history.cleanOld30Btn": "清理 30 天前",
  "history.clearDefaultBtn": "清空默认备份",
  "history.empty": "暂无推送历史记录",
  "history.runStats": "+{added} ~{updated} 阻{blocked} 败{failed} · {size}",
  "history.openBackupFailed": "打开备份目录失败: {error}",
  "history.openBackupBtn": "打开备份",
  "history.backupScopeCustom": "自定义外部",
  "history.backupScopeDefault": "默认受控",
  "history.backupDirLine": "备份批次（{scope}）：{dir}",
  "history.itemBackedUp": "已备份",
  "history.confirmClean30Title": "确认清理 30 天前默认备份",
  "history.confirmCleanAllTitle": "确认清空全部默认备份",
  "history.confirmCleanDesc": "仅清理默认备份目录下的受控批次，正在推送中的批次会自动跳过，自定义外部目录不受影响。",
  "history.confirmCleanBtn": "确认清理",
  "workbench.loadRulesFailed": "读取推送规则失败: {error}",
  "workbench.missingLocalRootToast": "该规则尚未设置本地源目录，请先点击「编辑规则」补充路径",
  "workbench.previewFailed": "预检失败: {error}",
  "workbench.setupRuleForWsToast": "请先为「{name}」配置一条目标 NAS 推送规则",
  "workbench.setupRuleToast": "请先新建一条 NAS 推送规则",
  "workbench.probeWritableToast": "「{name}」可写 ({ms}ms)",
  "workbench.probeAncestorToast": "「{name}」祖先目录可写 ({ms}ms)",
  "workbench.probeNotWritableFallback": "目标不可写",
  "workbench.probeFailedToast": "探活失败: {error}",
  "workbench.probeAllDoneToast": "全部探活完成：{ok} / {total} 条规则可写",
  "workbench.initRunProgress": "初始化推送批次…",
  "workbench.pushDoneToast": "推送结束：新增 {added} · 更新 {updated} · 阻断 {blocked} · 失败 {failed}",
  "workbench.pushFailedToast": "执行推送失败: {error}",
  "workbench.compareLeftLabel": "NAS 远端当前版本",
  "workbench.compareRightLabel": "本地待推送版本",
  "workbench.compareFailedToast": "准备对比失败: {error}",
  "workbench.deletedRuleToast": "已删除规则「{name}」",
  "workbench.deleteRuleFailedToast": "删除规则失败: {error}",
  "workbench.cannotSwitchWhilePushing": "当前正在推送，请等待完成或取消后再切换规则",
  "workbench.emptyNoRuleTitle": "还没有配置 NAS 推送规则",
  "workbench.emptyNoRuleDesc": "可配置多条「本地目录 → NAS 共享目录」安全推送规则，不依赖顶部当前工作区；同一本地目录也可推送至多个 NAS 目标或子目录。",
  "workbench.newRuleBtn": "新建推送规则",
  "workbench.subpathPill": "子目录 /{path}",
  "workbench.backupCustomPill": "覆盖前备份 · 自定义目录",
  "workbench.backupAutoPill": "覆盖前自动备份",
  "workbench.backupDisabledPill": "覆盖前备份已关闭",
  "workbench.probeWritablePill": "可写 {ms}ms",
  "workbench.probeAncestorPill": "祖先可写 {ms}ms",
  "workbench.localUnset": "（未设置本地目录）",
  "workbench.editRuleBtn": "编辑规则",
  "workbench.previewingBtn": "预检中…",
  "workbench.previewBtn": "预检变更",
  "workbench.strictVerifyBtn": "严格校验",
  "workbench.executePushBtn": "执行推送 ({count})",
  "workbench.missingLocalBanner": "该规则关联的本地工作区已被移除，请点击「编辑规则」补充本地源目录路径。",
  "workbench.fixLocalBtn": "去补充",
  "workbench.probeFailedBanner": "探活失败：{error}",
  "workbench.lastExecSummary": "上次推送 ({status})：新增 {added} · 更新 {updated} · 阻断 {blocked} · 失败 {failed} · {size} ({ms}ms)",
  "workbench.commitGuarantee": "一致性级别：{level}",
  "workbench.readyPreviewTitle": "准备预检「{name}」",
  "workbench.readyPreviewDesc": "点击右上角「预检变更」查看三方基线差异、远端领先与冲突清单，确认勾选后再安全推送。",
  "workbench.previewNowBtn": "立即预检变更",
  "workbench.cancellingProgress": "正在中止（当前文件完成后停止）…",
  "workbench.cancellingBtn": "正在中止…",
  "workbench.footerSafetyHint": "默认不删除 NAS 文件 · 临时文件原子替换 · 覆盖前强制远端 SHA-256 校验",
  "workbench.selectedFooter": "已选 {count} 项 · {size}",
  "deleteModal.title": "删除推送规则「{name}」",
  "deleteModal.deletingBtn": "删除中…",
  "deleteModal.confirmBtn": "确认删除",
  "deleteModal.desc": "仅移除此推送规则配置，不会删除本地源目录、NAS 远端文件或已有本地备份批次。",
  "deleteModal.clearBaseline": "同时清除该规则的三方同步基线记录",
  "confirmPush.title": "确认强制覆盖需关注文件",
  "confirmPush.confirmBtn": "确认并执行推送",
  "confirmPush.riskyCount": "当前勾选包含 {count} 个冲突/远端领先/大小写差异文件",
  "confirmPush.remoteAheadWarn": "包含 {count} 个仅远端更新的文件，强制推送将把同事的最新版本回退为你的旧版。",
  "confirmPush.backupOnInfo": "已开启覆盖前本地备份（根目录：{dir}）",
  "confirmPush.backupOffWarn": "警告：当前已关闭本地备份，覆盖后旧版文件将不可恢复！",
  "confirmPush.smbRaceNote": "裸 SMB 共享无服务端原子锁，若其他同事在重命名瞬间同时写入仍存在极窄竞态窗口，建议保持本地备份开启。",
  "metaCompare.title": "非视觉资产元信息对比 · {path}",
  "metaCompare.localLine": "本地：{size} · {time} · {hash}",
  "metaCompare.remoteLine": "远端：{size} · {time} · {hash}",
};

function interpolate(tpl, params) {
  if (!params) return tpl;
  return String(tpl).replace(/\{([a-zA-Z0-9_.-]+)\}/g, (m, k) =>
    params[k] === undefined || params[k] === null ? m : String(params[k]),
  );
}

function createI18n(ctx) {
  const lookup = (key, fallbackText) =>
    fallbackText !== undefined ? fallbackText : (FALLBACK_ZH[key] ?? key);

  const fallbackT = (key, params, fallbackText) =>
    interpolate(lookup(key, fallbackText), params);

  const fallbackFormatDate = (input, options) => {
    const d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return typeof input === "string" ? input : "";
    try {
      return new Intl.DateTimeFormat("zh-CN", options).format(d);
    } catch {
      return d.toISOString();
    }
  };

  const fallbackFormatNumber = (value, options) => {
    try {
      return new Intl.NumberFormat("zh-CN", options).format(value);
    } catch {
      return String(value);
    }
  };

  const hasHostI18n = Boolean(ctx && ctx.i18n && typeof ctx.i18n.t === "function");

  const t = (key, params, fallbackText) =>
    hasHostI18n
      ? ctx.i18n.t(key, params, lookup(key, fallbackText))
      : fallbackT(key, params, fallbackText);

  const bind = (key, params, fallbackText) =>
    hasHostI18n && typeof ctx.i18n.bind === "function"
      ? ctx.i18n.bind(key, params, lookup(key, fallbackText))
      : fallbackT(key, params, fallbackText);

  const useTranslation = () => {
    if (hasHostI18n && typeof ctx.i18n.useTranslation === "function") {
      const res = ctx.i18n.useTranslation();
      return {
        locale: res.locale,
        t,
        formatDate: res.formatDate,
        formatNumber: res.formatNumber,
      };
    }
    return {
      locale: "zh-CN",
      t,
      formatDate: fallbackFormatDate,
      formatNumber: fallbackFormatNumber,
    };
  };

  return { t, bind, useTranslation };
}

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

function formatTimeMs(ms, formatDate) {
  if (!ms) return "—";
  if (typeof formatDate === "function") {
    return formatDate(ms, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  }
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function formatTimeShort(ms, formatDate) {
  if (!ms) return "";
  if (typeof formatDate === "function") {
    return formatDate(ms, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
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

const PLAN_STATUS_TONE = {
  added: "approved",
  modified: "synced",
  identical: "neutral",
  remote_ahead: "pending",
  conflict: "rejected",
  conflict_untracked: "rejected",
  remote_deleted_conflict: "pending",
  remote_only: "neutral",
};

const RUN_STATUS_TONE = {
  running: "synced",
  completed: "approved",
  partial_failed: "rejected",
  cancelled: "pending",
  interrupted: "rejected",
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
  i18n,
  initialRule,
  prefillWorkspace,
  localWorkspaces,
  defaultBackupDir,
  icons,
  onClose,
  onSaved,
}) {
  const { t } = i18n.useTranslation();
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
      setFormError(t("editor.errLocalRequired"));
      return;
    }
    if (!targetRoot.trim()) {
      setFormError(t("editor.errTargetRequired"));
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
      ctx.host.toast(
        "success",
        isEdit
          ? t("editor.updatedToast", { name: res.rule.name })
          : t("editor.createdToast", { name: res.rule.name }),
      );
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
        h("h2", { className: "vx-display text-[14px] font-semibold tracking-[-0.015em] text-vx-ink" }, isEdit ? t("editor.titleEdit") : t("editor.titleCreate")),
        h("span", { className: "vx-mono text-[10.5px] text-vx-ink-muted" }, t("editor.directionBadge")),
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
            h("span", { className: "text-[11.5px] text-vx-ink-soft font-medium" }, t("editor.nameLabel")),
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
                t("editor.resetAutoName", { name: autoName }),
              ),
          ),
          h(Input, {
            value: name,
            onChange: (e) => {
              setName(e.target.value);
              setNameEdited(e.target.value.trim().length > 0);
            },
            placeholder: autoName || t("editor.namePlaceholder"),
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
            h("span", { className: "text-[11.5px] text-vx-ink font-medium" }, t("editor.localSectionTitle")),
            localWorkspaces.length > 0 &&
              h(
                Select,
                {
                  size: "sm",
                  value: workspaceId,
                  onChange: (e) => handleSelectWorkspace(e.target.value),
                  wrapperClassName: "w-[220px]",
                },
                h("option", { value: "" }, t("editor.customLocalOption")),
                localWorkspaces.map((ws) =>
                  h("option", { key: ws.id, value: ws.id }, t("editor.workspaceOption", { name: ws.name })),
                ),
              ),
          ),
          h(
            "div",
            { className: "flex items-center gap-1.5" },
            h(Input, {
              value: localRoot,
              onChange: (e) => handleLocalRootChange(e.target.value),
              placeholder: t("editor.localPathPlaceholder"),
              className: "flex-1 vx-mono text-[11.5px]",
            }),
            h(
              Button,
              {
                size: "sm",
                variant: "secondary",
                icon: FolderIcon ? h(FolderIcon, { className: "w-3.5 h-3.5" }) : undefined,
                onClick: async () => {
                  const picked = await ctx.host.pickFolder(t("editor.pickLocalTitle"));
                  if (picked) handleLocalRootChange(picked);
                },
              },
              t("common.choose"),
            ),
          ),
          h(
            "div",
            { className: "text-[10.5px] text-vx-ink-muted" },
            workspaceId ? t("editor.localLinkedHint") : t("editor.localCustomHint"),
          ),
        ),
        // Target NAS directory
        h(
          "div",
          { className: "rounded-[7px] border border-vx-line bg-vx-surface/70 p-3 flex flex-col gap-2" },
          h("span", { className: "text-[11.5px] text-vx-ink font-medium" }, t("editor.targetSectionTitle")),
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
                  const picked = await ctx.host.pickFolder(t("editor.pickTargetTitle"));
                  if (picked) handleTargetRootChange(picked);
                },
              },
              t("common.choose"),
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
              probing ? t("editor.probingBtn") : t("editor.probeBtn"),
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
                  ? (probe.exists
                      ? t("editor.probeWritable", { ms: probe.latencyMs })
                      : t("editor.probeAncestorWritable", { ms: probe.latencyMs }))
                  : t("editor.probeNotWritable"),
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
            h("span", { className: "text-[11px] text-vx-ink-soft" }, t("editor.subpathLabel")),
            h(Input, {
              value: subpathFilter,
              onChange: (e) => handleSubpathChange(e.target.value),
              placeholder: t("editor.subpathPlaceholder"),
              className: "w-full vx-mono text-[11.5px]",
            }),
          ),
          h(
            "div",
            { className: "h-7 flex items-center" },
            h(Checkbox, {
              checked: backupEnabled,
              onChange: setBackupEnabled,
              label: t("editor.backupLabel"),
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
            showAdvanced ? t("editor.hideAdvanced") : t("editor.showAdvanced"),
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
                  t("editor.customBackupLabel", {
                    dir: defaultBackupDir || t("editor.defaultBackupFallback"),
                  }),
                ),
                h(
                  "div",
                  { className: "flex items-center gap-1.5" },
                  h(Input, {
                    value: customBackupDir,
                    onChange: (e) => setCustomBackupDir(e.target.value),
                    placeholder: t("editor.customBackupPlaceholder"),
                    className: "flex-1 vx-mono text-[11px]",
                  }),
                  h(
                    Button,
                    {
                      size: "sm",
                      variant: "secondary",
                      onClick: async () => {
                        const picked = await ctx.host.pickFolder(t("editor.pickBackupTitle"));
                        if (picked) setCustomBackupDir(cleanDisplayPath(picked));
                      },
                    },
                    t("common.choose"),
                  ),
                ),
              ),
              h(
                "div",
                { className: "flex flex-col gap-1" },
                h("span", { className: "text-vx-ink-muted" }, t("editor.ignoreGlobsLabel")),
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
        h(Button, { variant: "secondary", disabled: saving, onClick: onClose }, t("common.cancel")),
        h(
          Button,
          { variant: "studio", disabled: saving || !localRoot.trim() || !targetRoot.trim(), onClick: () => void handleSubmit() },
          saving ? t("editor.savingBtn") : isEdit ? t("editor.saveEditBtn") : t("editor.createRuleBtn"),
        ),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// Multi-Rule Picker Modal (when Gallery trigger matches 2+ rules)
// ---------------------------------------------------------------------------

function RulePickerModal({ open, i18n, title, description, rules, onSelect, onCreateNew, onCancel }) {
  const { t } = i18n.useTranslation();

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
        h(Button, { size: "sm", variant: "ghost", onClick: onCreateNew }, t("picker.createNewBtn")),
        h(Button, { size: "sm", variant: "secondary", onClick: onCancel }, t("common.cancel")),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// Left Rules Sidebar
// ---------------------------------------------------------------------------

function RuleSidebar({
  i18n,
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
  const { t, formatDate } = i18n.useTranslation();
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

  const sidebarChildren = [
    h(
      "div",
      { className: "px-3 py-2.5 border-b border-vx-line flex items-center justify-between gap-2 shrink-0" },
      h(
        "div",
        { className: "flex items-center gap-1.5 min-w-0" },
        h("span", { className: "vx-display text-[12px] font-semibold text-vx-ink" }, t("sidebar.heading")),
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
              title: t("sidebar.probeAllTitle"),
              icon: ActivityIcon ? h(ActivityIcon, { className: `w-3 h-3 ${probingAll ? "animate-pulse text-vx-studio" : ""}` }) : undefined,
              onClick: onProbeAll,
            },
            probingAll ? t("sidebar.probingShort") : t("sidebar.probeShort"),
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
          t("sidebar.newBtn"),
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
          placeholder: t("sidebar.filterPlaceholder"),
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
            h("div", { className: "text-[11.5px] text-vx-ink-soft" }, t("sidebar.emptyTitle")),
            h("div", { className: "text-[10.5px] text-vx-ink-muted leading-relaxed" }, t("sidebar.emptyDesc")),
            h(Button, { size: "sm", variant: "secondary", onClick: onCreate }, t("sidebar.createFirstBtn")),
          )
        : filteredRules.length === 0
          ? h("div", { className: "py-8 text-center text-[11px] text-vx-ink-muted" }, t("sidebar.noMatches"))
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
                ? t("sidebar.dotProbing")
                : probeEntry && typeof probeEntry === "object"
                  ? probeEntry.writable
                    ? t("sidebar.dotWritable", { ms: probeEntry.latencyMs })
                    : t("sidebar.dotNotWritable", {
                        error: probeEntry.error || t("sidebar.dotConnectFailed"),
                      })
                  : t("sidebar.dotUnprobed");

              const lr = rule.lastRun;
              const localBase = extractFolderBaseName(rule.localRoot) || t("sidebar.noLocalBase");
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
                        title: t("sidebar.editRuleTitle"),
                        onClick: (e) => {
                          e.stopPropagation();
                          onEdit(rule);
                        },
                        className: "p-1 rounded-[4px] text-vx-ink-muted hover:text-vx-ink hover:bg-white/[0.08] cursor-pointer disabled:opacity-40",
                      },
                      PencilIcon ? h(PencilIcon, { className: "w-3 h-3" }) : h("span", { className: "text-[10px]" }, t("sidebar.editShort")),
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        disabled: pushing,
                        title: t("sidebar.deleteRuleTitle"),
                        onClick: (e) => {
                          e.stopPropagation();
                          onDelete(rule);
                        },
                        className: "p-1 rounded-[4px] text-vx-ink-muted hover:text-[#fca5a5] hover:bg-vx-danger/15 cursor-pointer disabled:opacity-40",
                      },
                      TrashIcon ? h(TrashIcon, { className: "w-3 h-3" }) : h("span", { className: "text-[10px]" }, t("sidebar.deleteShort")),
                    ),
                  ),
                ),
                h(
                  "div",
                  {
                    className: "mt-1 vx-mono text-[10.5px] text-vx-ink-muted truncate flex items-center gap-1",
                    title: `${rule.localRoot || t("sidebar.unsetPath")} → ${rule.targetRoot}`,
                  },
                  h("span", { className: "truncate" }, `${localBase} → ${targetBase}`),
                  rule.subpathFilter &&
                    h("span", { className: "px-1 rounded-[3px] bg-vx-studio/15 text-vx-studio text-[9.5px] shrink-0" }, `/${rule.subpathFilter}`),
                ),
                h(
                  "div",
                  { className: "mt-1.5 flex items-center justify-between gap-1 text-[10px]" },
                  !rule.localRoot
                    ? h("span", { className: "text-vx-warn font-medium" }, t("sidebar.needLocalDir"))
                    : lr
                      ? h(
                          "span",
                          { className: `vx-mono truncate ${lr.failedCount > 0 ? "text-[#fca5a5]" : "text-vx-ink-muted"}` },
                          lr.failedCount > 0
                            ? t("sidebar.lastRunSummaryFailed", {
                                time: formatTimeShort(lr.createdMs, formatDate),
                                added: lr.addedCount,
                                updated: lr.updatedCount,
                                failed: lr.failedCount,
                              })
                            : t("sidebar.lastRunSummary", {
                                time: formatTimeShort(lr.createdMs, formatDate),
                                added: lr.addedCount,
                                updated: lr.updatedCount,
                              }),
                        )
                      : h("span", { className: "text-vx-ink-muted" }, t("sidebar.neverPushed")),
                  !rule.backupBeforeOverwrite
                    ? h("span", { className: "text-vx-warn shrink-0" }, t("sidebar.noBackupBadge"))
                    : rule.workspaceId
                      ? h("span", { className: "text-vx-ink-muted/75 shrink-0" }, t("sidebar.galleryLinkedBadge"))
                      : null,
                ),
              );
            }),
    ),
  ];

  return ResizablePane
    ? h(
        ResizablePane,
        {
          side: "right",
          defaultWidth: 272,
          minWidth: 200,
          maxWidth: 460,
          storageKey: "vexel.pane.nasPushRules",
          className: "border-r border-vx-line bg-vx-rail",
        },
        ...sidebarChildren,
      )
    : h(
        "aside",
        { className: "w-[272px] shrink-0 border-r border-vx-line bg-vx-rail flex flex-col min-h-0" },
        ...sidebarChildren,
      );
}

// ---------------------------------------------------------------------------
// Dry-run Push Plan Table
// ---------------------------------------------------------------------------

function PushPlanTable({
  i18n,
  plan,
  selected,
  busy,
  comparingPath,
  onToggleItem,
  onSelectSafe,
  onClearSelection,
  onCompare,
}) {
  const { t } = i18n.useTranslation();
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
    { id: "all", label: t("plan.filterAll"), count: plan.items.length },
    { id: "added", label: t("plan.filterAdded"), count: plan.addedCount },
    { id: "modified", label: t("plan.filterModified"), count: plan.modifiedCount },
    { id: "attention", label: t("plan.filterAttention"), count: attentionCount },
    { id: "remote_only", label: t("plan.filterRemoteOnly"), count: plan.remoteOnlyCount },
    { id: "identical", label: t("plan.filterIdentical"), count: plan.identicalCount },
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
        h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: onSelectSafe }, t("plan.selectSafeBtn")),
        h(Button, { size: "sm", variant: "ghost", disabled: busy || selected.size === 0, onClick: onClearSelection }, t("plan.clearSelectionBtn")),
        h(Input, {
          value: query,
          onChange: (e) => setQuery(e.target.value),
          placeholder: t("plan.searchPlaceholder"),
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
        t("plan.scanModeLabel"),
        h(
          "strong",
          { className: "text-vx-ink-soft ml-0.5" },
          plan.hashMode === "strict_hash" ? t("plan.scanModeStrict") : t("plan.scanModeFast"),
        ),
        plan.hashMode === "fast_metadata" && t("plan.scanModeFastHint"),
      ),
      plan.skippedSymlinkCount > 0 &&
        h("span", { className: "text-vx-warn" }, t("plan.skippedSymlinks", { count: plan.skippedSymlinkCount })),
      plan.recoveredJournalCount > 0 &&
        h("span", { className: "text-vx-studio" }, t("plan.recoveredJournals", { count: plan.recoveredJournalCount })),
    ),
    h(
      "div",
      { className: "flex-1 min-h-0 overflow-y-auto divide-y divide-vx-line/60" },
      filtered.length === 0
        ? h("div", { className: "py-12 text-center text-[12px] text-vx-ink-muted" }, t("plan.noMatchingFiles"))
        : filtered.map((item) => {
            const tone = PLAN_STATUS_TONE[item.status] || "neutral";
            const statusLabel = PLAN_STATUS_TONE[item.status]
              ? t(`planStatus.${item.status}`)
              : item.status;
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
                h(StatusPill, { tone }, statusLabel),
                h(
                  "div",
                  { className: "min-w-0 flex-1" },
                  h("div", { className: "vx-mono text-[11.5px] text-vx-ink truncate", title: item.relPath }, item.relPath),
                  isDirMismatch &&
                    item.caseMismatchRemotePath &&
                    h("div", { className: "text-[10.5px] text-[#fca5a5] truncate" }, t("plan.dirCaseBlocked", { path: item.caseMismatchRemotePath })),
                  isFnMismatch &&
                    item.caseMismatchRemotePath &&
                    h("div", { className: "text-[10.5px] text-vx-warn truncate" }, t("plan.fileCaseWarning", { path: item.caseMismatchRemotePath })),
                  item.status === "remote_ahead" &&
                    h("div", { className: "text-[10.5px] text-vx-warn" }, t("plan.remoteAheadWarning")),
                  item.status === "remote_only" &&
                    h("div", { className: "text-[10.5px] text-vx-ink-muted" }, t("plan.remoteOnlyGuard")),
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
                  item.remoteExists ? formatBytes(item.remoteSizeBytes) : t("plan.newTarget"),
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
                    comparingPath === item.relPath
                      ? t("plan.preparingCompare")
                      : item.isVisualAsset
                        ? t("plan.visualDiffBtn")
                        : t("plan.metaDiffBtn"),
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

function PushHistoryPanel({ ctx, i18n, activeRule }) {
  const { t, formatDate } = i18n.useTranslation();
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
      ctx.host.toast("error", i18n.t("history.loadFailed", { error: String(err) }));
    } finally {
      setLoading(false);
    }
  }, [ctx, i18n, activeRule?.id, effectiveScope]);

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
      ctx.host.toast("error", t("history.loadItemsFailed", { error: String(err) }));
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
        t("history.cleanDoneToast", {
          runs: rep.removedRuns,
          size: formatBytes(rep.reclaimedBytes),
        }),
      );
      await loadData();
    } catch (err) {
      ctx.host.toast("error", t("history.cleanFailed", { error: String(err) }));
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
              { value: "current", label: t("history.scopeCurrent") },
              { value: "all", label: t("history.scopeAll") },
            ],
          }),
        h(
          "div",
          null,
          h("span", { className: "text-vx-ink-muted" }, t("history.defaultBackupLabel")),
          h(
            "span",
            { className: "vx-mono text-vx-ink ml-1" },
            stats
              ? t("history.defaultBackupStats", {
                  size: formatBytes(stats.defaultBackupBytes),
                  runs: stats.defaultBackupRuns,
                  files: stats.defaultBackupFiles,
                })
              : "—",
          ),
        ),
        stats &&
          stats.customBackupRuns > 0 &&
          h(
            "div",
            null,
            h("span", { className: "text-vx-ink-muted" }, t("history.customBackupLabel")),
            h(
              "span",
              { className: "vx-mono text-vx-ink ml-1" },
              t("history.customBackupStats", {
                size: formatBytes(stats.customBackupBytes),
                runs: stats.customBackupRuns,
              }),
            ),
          ),
      ),
      h(
        "div",
        { className: "flex items-center gap-2" },
        h(Button, { size: "sm", variant: "secondary", disabled: loading, onClick: () => void loadData() }, t("common.refresh")),
        h(
          Button,
          { size: "sm", variant: "secondary", disabled: cleaning || !stats || stats.defaultBackupRuns === 0, onClick: () => setConfirmMode("old30") },
          t("history.cleanOld30Btn"),
        ),
        h(
          Button,
          { size: "sm", variant: "danger", disabled: cleaning || !stats || stats.defaultBackupRuns === 0, onClick: () => setConfirmMode("all") },
          t("history.clearDefaultBtn"),
        ),
      ),
    ),
    h(
      "div",
      { className: "flex-1 min-h-0 overflow-y-auto divide-y divide-vx-line/60" },
      runs.length === 0
        ? h("div", { className: "py-16 text-center text-[12px] text-vx-ink-muted" }, t("history.empty"))
        : runs.map((run) => {
            const tone = RUN_STATUS_TONE[run.status] || "neutral";
            const statusLabel = RUN_STATUS_TONE[run.status]
              ? t(`runStatus.${run.status}`)
              : run.status;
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
                  h(StatusPill, { tone }, statusLabel),
                  h(
                    "div",
                    { className: "min-w-0" },
                    h(
                      "div",
                      { className: "text-[12px] text-vx-ink flex items-center gap-2 flex-wrap" },
                      h("span", { className: "font-medium" }, run.ruleName || run.workspaceName),
                      h("span", { className: "vx-mono text-[10.5px] text-vx-ink-muted" }, formatTimeMs(run.createdMs, formatDate)),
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
                    t("history.runStats", {
                      added: run.addedCount,
                      updated: run.updatedCount,
                      blocked: run.conflictBlockedCount,
                      failed: run.failedCount,
                      size: formatBytes(run.totalBytesTransferred),
                    }),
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
                            ctx.host.toast("error", t("history.openBackupFailed", { error: String(err) }));
                          });
                        },
                      },
                      t("history.openBackupBtn"),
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
                      t("history.backupDirLine", {
                        scope:
                          run.backupScope === "custom"
                            ? t("history.backupScopeCustom")
                            : t("history.backupScopeDefault"),
                        dir: run.backupDir,
                      }),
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
                          `${it.status}${it.backedUp ? ` · ${t("history.itemBackedUp")}` : ""}${it.error ? ` · ${it.error}` : ""}`,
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
      title: confirmMode === "old30" ? t("history.confirmClean30Title") : t("history.confirmCleanAllTitle"),
      description: t("history.confirmCleanDesc"),
      confirmText: t("history.confirmCleanBtn"),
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

function makeNasPushView(ctx, i18n) {
  return function NasPushView({ workspace }) {
    const { t, formatDate } = i18n.useTranslation();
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
          ctx.host.toast("error", i18n.t("workbench.loadRulesFailed", { error: String(err) }));
          return [];
        }
      },
      [ctx, i18n, selectRuleId],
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
          ctx.host.toast("error", i18n.t("workbench.missingLocalRootToast"));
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
          ctx.host.toast("error", i18n.t("workbench.previewFailed", { error: String(err) }));
        } finally {
          setScanning(false);
        }
      },
      [ctx, i18n],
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
                ? i18n.t("workbench.setupRuleForWsToast", { name: targetWs.name })
                : i18n.t("workbench.setupRuleToast"),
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
    }, [ctx, i18n, selectRuleId]);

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
                ? (res.exists
                    ? i18n.t("workbench.probeWritableToast", { name: rule.name, ms: res.latencyMs })
                    : i18n.t("workbench.probeAncestorToast", { name: rule.name, ms: res.latencyMs }))
                : (res.error || i18n.t("workbench.probeNotWritableFallback")),
            );
          }
          return res;
        } catch (err) {
          const fail = { writable: false, online: false, exists: false, latencyMs: 0, error: String(err) };
          setProbeMap((prev) => ({ ...prev, [rule.id]: fail }));
          if (!quiet) ctx.host.toast("error", i18n.t("workbench.probeFailedToast", { error: String(err) }));
          return fail;
        }
      },
      [ctx, i18n],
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
          t("workbench.probeAllDoneToast", { ok: okCount, total: rules.length }),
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
      setProgressText(t("workbench.initRunProgress"));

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
          t("workbench.pushDoneToast", {
            added: fin.addedCount,
            updated: fin.updatedCount,
            blocked: fin.conflictBlockedCount,
            failed: fin.failedCount,
          }),
        );
        await loadRules({ preferRuleId: activeRule.id });
        await runPreview(activeRule);
      } catch (err) {
        ctx.host.toast("error", t("workbench.pushFailedToast", { error: String(err) }));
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
            leftLabel: t("workbench.compareLeftLabel"),
            rightLabel: t("workbench.compareRightLabel"),
            title: item.relPath,
          });
        } else {
          setMetaCompare(res);
        }
      } catch (err) {
        ctx.host.toast("error", t("workbench.compareFailedToast", { error: String(err) }));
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
        ctx.host.toast("success", t("workbench.deletedRuleToast", { name: deleteTarget.name }));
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
        ctx.host.toast("error", t("workbench.deleteRuleFailedToast", { error: String(err) }));
      } finally {
        setDeleting(false);
      }
    };

    const activePlan = plan && activeRule && plan.ruleId === activeRule.id ? plan : null;
    const PencilIcon = icons?.Pencil;
    const ActivityIcon = icons?.Activity;
    const PlusIcon = icons?.Plus;

    const lastExecStatusLabel = lastExec
      ? (RUN_STATUS_TONE[lastExec.status] ? t(`runStatus.${lastExec.status}`) : lastExec.status)
      : "";

    return h(
      "div",
      { className: "h-full flex flex-col bg-vx-ground text-vx-ink" },
      h(ViewHeader, {
        left: h(
          React.Fragment,
          null,
          h("span", { className: "vx-mono text-[10px] px-1.5 py-0.5 rounded-[4px] bg-vx-studio/15 text-vx-studio font-semibold" }, "PUSH"),
          h("span", { className: "vx-display text-[13px] font-semibold" }, t("header.title")),
          activeRule && h("span", { className: "text-[11.5px] text-vx-ink-muted truncate max-w-[320px]" }, `· ${activeRule.name}`),
          h("span", { className: "vx-mono text-[10px] px-1.5 py-0.5 rounded-[4px] border border-vx-line text-vx-ink-muted" }, t("header.versionBadge")),
        ),
        right: h(SegmentedControl, {
          value: tab,
          onChange: setTab,
          options: [
            { value: "push", label: t("header.tabPush") },
            { value: "history", label: t("header.tabHistory") },
          ],
        }),
      }),
      h(
        "div",
        { className: "flex-1 min-h-0 flex" },
        h(RuleSidebar, {
          i18n,
          rules,
          activeRuleId,
          probeMap,
          probingAll,
          pushing,
          icons,
          onSelect: (id) => {
            if (pushing && id !== activeRuleId) {
              ctx.host.toast("info", t("workbench.cannotSwitchWhilePushing"));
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
            ? h(PushHistoryPanel, { ctx, i18n, activeRule })
            : !activeRule
              ? h(EmptyState, {
                  icon: h("span", { className: "vx-mono text-[11px] font-bold" }, "L→N"),
                  title: t("workbench.emptyNoRuleTitle"),
                  description: t("workbench.emptyNoRuleDesc"),
                  action: h(
                    Button,
                    {
                      variant: "studio",
                      size: "sm",
                      icon: PlusIcon ? h(PlusIcon, { className: "w-3.5 h-3.5" }) : undefined,
                      onClick: () => setEditorState({ open: true, rule: null, prefillWorkspace: workspace?.sourceKind === "local" ? workspace : null }),
                    },
                    t("workbench.newRuleBtn"),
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
                            h(StatusPill, { tone: "synced" }, t("workbench.subpathPill", { path: activeRule.subpathFilter })),
                          h(
                            StatusPill,
                            { tone: activeRule.backupBeforeOverwrite !== false ? "neutral" : "pending" },
                            activeRule.backupBeforeOverwrite !== false
                              ? (activeRule.customBackupDir ? t("workbench.backupCustomPill") : t("workbench.backupAutoPill"))
                              : t("workbench.backupDisabledPill"),
                          ),
                          activeProbe &&
                            typeof activeProbe === "object" &&
                            h(
                              StatusPill,
                              { tone: activeProbe.writable ? "approved" : "rejected" },
                              activeProbe.writable
                                ? (activeProbe.exists
                                    ? t("workbench.probeWritablePill", { ms: activeProbe.latencyMs })
                                    : t("workbench.probeAncestorPill", { ms: activeProbe.latencyMs }))
                                : t("editor.probeNotWritable"),
                            ),
                        ),
                        h(
                          "div",
                          { className: "vx-mono text-[11px] text-vx-ink-muted flex items-center gap-1.5 min-w-0 flex-wrap" },
                          h("span", { className: "text-vx-ink-soft truncate max-w-[44%]", title: activeRule.localRoot }, activeRule.localRoot || t("workbench.localUnset")),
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
                          t("workbench.editRuleBtn"),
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
                          probingActive ? t("editor.probingBtn") : t("editor.probeBtn"),
                        ),
                        h(
                          Button,
                          {
                            size: "sm",
                            variant: "secondary",
                            disabled: scanning || pushing || !activeRule.localRoot,
                            onClick: () => void runPreview(activeRule, { strictHash: false }),
                          },
                          scanning ? t("workbench.previewingBtn") : t("workbench.previewBtn"),
                        ),
                        h(
                          Button,
                          {
                            size: "sm",
                            variant: "secondary",
                            disabled: scanning || pushing || !activeRule.localRoot,
                            onClick: () => void runPreview(activeRule, { strictHash: true }),
                          },
                          t("workbench.strictVerifyBtn"),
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
                          t("workbench.executePushBtn", { count: selectedItems.length }),
                        ),
                      ),
                    ),
                    !activeRule.localRoot &&
                      h(
                        "div",
                        { className: "rounded-[6px] border border-vx-warn/40 bg-vx-warn/10 px-3 py-1.5 text-[11px] text-vx-warn flex items-center justify-between gap-2" },
                        h("span", null, t("workbench.missingLocalBanner")),
                        h(Button, { size: "sm", variant: "secondary", onClick: () => setEditorState({ open: true, rule: activeRule, prefillWorkspace: null }) }, t("workbench.fixLocalBtn")),
                      ),
                    activeProbe &&
                      typeof activeProbe === "object" &&
                      !activeProbe.writable &&
                      activeProbe.error &&
                      h("div", { className: "text-[11px] text-[#fca5a5] break-all" }, t("workbench.probeFailedBanner", { error: activeProbe.error })),
                  ),
                  lastExec &&
                    h(
                      "div",
                      { className: "px-4 py-1.5 border-b border-vx-line bg-vx-elevated/50 text-[11px] vx-mono flex items-center justify-between gap-2 shrink-0 flex-wrap" },
                      h(
                        "span",
                        null,
                        t("workbench.lastExecSummary", {
                          status: lastExecStatusLabel,
                          added: lastExec.addedCount,
                          updated: lastExec.updatedCount,
                          blocked: lastExec.conflictBlockedCount,
                          failed: lastExec.failedCount,
                          size: formatBytes(lastExec.totalBytesTransferred),
                          ms: lastExec.durationMs,
                        }),
                      ),
                      h("span", { className: "text-vx-ink-muted" }, t("workbench.commitGuarantee", { level: lastExec.commitGuarantee })),
                    ),
                  activePlan
                    ? h(PushPlanTable, {
                        i18n,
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
                        title: t("workbench.readyPreviewTitle", { name: activeRule.name }),
                        description: t("workbench.readyPreviewDesc"),
                        action: h(
                          Button,
                          {
                            variant: "secondary",
                            size: "sm",
                            disabled: scanning || !activeRule.localRoot,
                            onClick: () => void runPreview(activeRule, { strictHash: false }),
                          },
                          scanning ? t("workbench.previewingBtn") : t("workbench.previewNowBtn"),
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
                            h("span", { className: "vx-mono text-vx-ink-soft truncate" }, cancelling ? t("workbench.cancellingProgress") : `${progressPct}% · ${progressText}`),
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
                              cancelling ? t("workbench.cancellingBtn") : t("common.cancel"),
                            ),
                          )
                        : h("span", { className: "text-vx-ink-muted truncate" }, t("workbench.footerSafetyHint")),
                    ),
                    h(
                      "div",
                      { className: "vx-mono text-vx-ink-soft shrink-0" },
                      t("workbench.selectedFooter", {
                        count: selectedItems.length,
                        size: formatBytes(selectedBytes),
                      }),
                    ),
                  ),
                ),
        ),
      ),
      // Modals
      h(RuleEditorModal, {
        open: editorState.open,
        ctx,
        i18n,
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
        i18n,
        title: t("picker.title"),
        description: pickerState.pendingAction?.relPaths
          ? t("picker.descForFile", { path: pickerState.pendingAction.relPaths[0] })
          : t("picker.descForWorkspace"),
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
        title: t("deleteModal.title", { name: deleteTarget?.name || "" }),
        danger: true,
        busy: deleting,
        confirmText: deleting ? t("deleteModal.deletingBtn") : t("deleteModal.confirmBtn"),
        description: h(
          "div",
          { className: "flex flex-col gap-2.5" },
          h("div", null, t("deleteModal.desc")),
          deleteTarget &&
            h(
              "div",
              { className: "vx-mono text-[11px] text-vx-ink-muted rounded-[6px] bg-vx-ground border border-vx-line px-2.5 py-2 break-all" },
              `${deleteTarget.localRoot || "—"} → ${deleteTarget.targetRoot}`,
            ),
          h(Checkbox, {
            checked: deleteClearBaseline,
            onChange: setDeleteClearBaseline,
            label: t("deleteModal.clearBaseline"),
          }),
        ),
        onCancel: () => {
          if (!deleting) setDeleteTarget(null);
        },
        onConfirm: () => void handleConfirmDelete(),
      }),
      h(ConfirmDialog, {
        open: confirmOpen,
        title: t("confirmPush.title"),
        danger: true,
        confirmText: t("confirmPush.confirmBtn"),
        description: h(
          "div",
          { className: "flex flex-col gap-2" },
          h("div", { className: "text-vx-warn font-medium" }, t("confirmPush.riskyCount", { count: riskySelected.length })),
          remoteAheadSelectedCount > 0 &&
            h("div", { className: "text-[#fca5a5] font-medium" }, t("confirmPush.remoteAheadWarn", { count: remoteAheadSelectedCount })),
          h(
            "div",
            { className: activeRule?.backupBeforeOverwrite !== false ? "text-vx-ink-soft" : "text-[#fca5a5] font-medium" },
            activeRule?.backupBeforeOverwrite !== false
              ? t("confirmPush.backupOnInfo", { dir: activeRule?.customBackupDir || defaultBackupDir })
              : t("confirmPush.backupOffWarn"),
          ),
          h("div", { className: "text-[11px] text-vx-ink-muted border-t border-vx-line pt-2" }, t("confirmPush.smbRaceNote")),
        ),
        onCancel: () => setConfirmOpen(false),
        onConfirm: () => void executePushNow(),
      }),
      h(ConfirmDialog, {
        open: metaCompare !== null,
        title: t("metaCompare.title", { path: metaCompare?.relPath ?? "" }),
        confirmText: t("common.gotIt"),
        cancelText: t("common.close"),
        onCancel: () => setMetaCompare(null),
        onConfirm: () => setMetaCompare(null),
        description:
          metaCompare?.metaDiff &&
          h(
            "div",
            { className: "vx-mono text-[11px] space-y-1.5" },
            h("div", null, metaCompare.message),
            h(
              "div",
              null,
              t("metaCompare.localLine", {
                size: formatBytes(metaCompare.metaDiff.localSizeBytes),
                time: formatTimeMs(metaCompare.metaDiff.localModifiedMs, formatDate),
                hash: metaCompare.metaDiff.localSha256Prefix ?? "—",
              }),
            ),
            h(
              "div",
              null,
              t("metaCompare.remoteLine", {
                size: formatBytes(metaCompare.metaDiff.remoteSizeBytes),
                time: formatTimeMs(metaCompare.metaDiff.remoteModifiedMs, formatDate),
                hash: metaCompare.metaDiff.remoteSha256Prefix ?? "—",
              }),
            ),
          ),
      }),
    );
  };
}

export default {
  async activate(ctx) {
    const i18n = createI18n(ctx);
    let iconEl = h("span", { className: "vx-mono text-[10px] font-bold" }, "NAS");
    try {
      const icons = await loadIcons();
      if (icons?.UploadCloud) iconEl = h(icons.UploadCloud, { className: "w-4 h-4" });
    } catch {
      // Fallback text badge if icon chunk fails
    }

    ctx.registerActivityRail({
      id: "nas-push",
      title: i18n.bind("view.title"),
      shortLabel: i18n.bind("view.shortLabel"),
      roles: ["publisher"],
      handlesIntents: ["nasPush.openView"],
      icon: iconEl,
      order: 40,
      renderView: makeNasPushView(ctx, i18n),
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
      Component: function NasPushGalleryTrigger({ workspace }) {
        const { t } = i18n.useTranslation();
        return h(
          Button,
          {
            variant: "secondary",
            size: "sm",
            onClick: () => {
              void ctx.host.intents.invoke("nasPush.previewWorkspace", { workspaceId: workspace.id });
            },
          },
          t("toolbar.pushToNas"),
        );
      },
    });

    ctx.registerAssetAction({
      id: "nas-push.push-single",
      label: i18n.bind("assetAction.pushSingle"),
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
      title: i18n.bind("command.open"),
      category: i18n.bind("command.category"),
      run: () => ctx.host.focusView("nas-push"),
    });

    const runPreviewCurrent = async () => {
      const wsId = ctx.host.workspaces.activeId();
      if (!wsId) {
        ctx.host.focusView("nas-push");
        return;
      }
      await ctx.host.intents.invoke("nasPush.previewWorkspace", { workspaceId: wsId });
    };

    ctx.registerCommand({
      id: "nasPush.previewCurrent",
      title: i18n.bind("command.previewCurrent"),
      category: i18n.bind("command.category"),
      run: runPreviewCurrent,
    });

    ctx.registerMenuItem?.({
      id: "nasPush.menu.previewCurrent",
      menu: "plugins",
      group: "nas-push",
      order: 40,
      label: i18n.bind("command.previewCurrent"),
      icon: iconEl,
      run: runPreviewCurrent,
    });
  },
};
