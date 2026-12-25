export interface WorkspaceConfig {
  id: string;
  name: string;
  sourceKind: string;
  versionProvider?: string | null;
  settings: Record<string, unknown>;
}

export type PluginContext = any;

export interface PathMappingRule {
  sourcePrefix: string;
  targetPrefix: string;
}

export interface ExportSyncConfig {
  targetRoot: string;
  mappings: PathMappingRule[];
  onlyMapped: boolean;
  skipNonAscii: boolean;
  excludeGlobs: string[];
  flat: boolean;
  trimTransparent: boolean;
  alignMultipleOf4: boolean;
  writeUnityMeta: boolean;
  backupBeforeOverwrite: boolean;
  autoMarkSynced: boolean;
  notifyWebhook: boolean;
}

export type PreviewChangeKind =
  | "new"
  | "overwrite"
  | "identical"
  | "rename_unity"
  | "moved_target";

export interface RenameCandidate {
  targetRelPath: string;
  targetAbsPath: string;
  matchKind: "exact_hash_renamed" | "exact_hash_moved" | "moved_same_name" | "similar_name";
  confidence: number;
  targetSizeBytes: number;
  suggestedSourcePrefix: string;
  suggestedTargetPrefix: string;
}

export interface SuggestedMappingRule {
  sourcePrefix: string;
  targetPrefix: string;
  matchCount: number;
  ruleKind: "wildcard_rename" | "wildcard_move" | "exact_file";
  samplePaths: string[];
}

export interface SyncPreviewItem {
  relPath: string;
  sourcePath: string;
  targetRelPath: string;
  targetAbsPath: string;
  targetExists: boolean;
  changeKind: PreviewChangeKind;
  sourceSizeBytes: number;
  targetSizeBytes?: number | null;
  isVisual: boolean;
  willProcessPng: boolean;
  hasUnityMeta: boolean;
  nineSlice?: [number, number, number, number] | null;
  renameCandidates?: RenameCandidate[];
}

export interface SyncPreviewResult {
  workspaceId: string;
  targetRoot: string;
  totalItems: number;
  overwriteCount: number;
  newCount: number;
  identicalCount?: number;
  renameCount?: number;
  movedCount?: number;
  renameCandidateCount?: number;
  metaPatchCount: number;
  skippedUnmappedCount?: number;
  skippedIgnoredCount?: number;
  suggestedMappings?: SuggestedMappingRule[];
  items: SyncPreviewItem[];
}

export interface RenameMetaItemOutcome {
  relPath: string;
  contentHash: string;
  oldTargetAbsPath: string;
  newTargetAbsPath: string;
  status: "renamed" | "dedup_same_target" | "failed";
  metaRenamed: boolean;
  contentUpdated: boolean;
  unityMetaPatched: boolean;
  error?: string | null;
}

export interface RenameMetaResult {
  workspaceId: string;
  targetRoot: string;
  renamedCount: number;
  metaRenamedCount: number;
  contentUpdatedCount: number;
  unityMetaPatchedCount: number;
  dedupCount: number;
  failedCount: number;
  backupDir?: string | null;
  markedSyncedPaths: string[];
  items: RenameMetaItemOutcome[];
}

export interface SyncItemOutcome {
  relPath: string;
  contentHash: string;
  targetAbsPath: string;
  status: string;
  unityMetaUpdated: boolean;
  trimmedOrPadded: boolean;
  error?: string | null;
}

export interface SyncExecutionResult {
  workspaceId: string;
  targetRoot: string;
  exportedCount: number;
  overwrittenCount: number;
  skippedIdenticalCount: number;
  skippedUnmappedCount?: number;
  skippedIgnoredCount?: number;
  failedCount: number;
  unityMetaUpdatedCount: number;
  backupDir?: string | null;
  markedSyncedPaths: string[];
  items: SyncItemOutcome[];
}

export interface SyncHistoryEntry {
  id: string;
  workspaceId: string;
  targetRoot: string;
  exportedCount: number;
  overwrittenCount: number;
  skippedIdenticalCount: number;
  failedCount: number;
  unityMetaUpdatedCount: number;
  backupDir?: string | null;
  createdMs: number;
}

export interface ReviewRecordLite {
  relPath: string;
  contentHash: string;
  status: string;
  humanNote: string;
  updatedMs: number;
}

export type SyncSourceScope =
  | "approved"
  | "pending"
  | "synced"
  | "all"
  | "diff"
  | "custom";

export interface UnityBridgeStatus {
  isUnityProject: boolean;
  projectRoot: string | null;
  bridgeScriptPath: string | null;
  bridgeInstalled: boolean;
  bridgeVersion: number | null;
  latestBridgeVersion: number;
  needsUpdate: boolean;
  unityOpen: boolean;
  bridgeAlive: boolean;
  unityPid: number | null;
  unityVersion: string | null;
}

export interface InstallUnityBridgeResult {
  installed: boolean;
  scriptPath: string;
  refreshTriggered: boolean;
  status: UnityBridgeStatus;
}

export interface UnityLocateResult {
  ok: boolean;
  code:
    | "ok"
    | "not_unity_project"
    | "outside_assets"
    | "bridge_not_installed"
    | "unity_not_running"
    | "asset_not_found"
    | "timeout_or_compiling"
    | string;
  assetPath?: string | null;
  message: string;
  focusedWindow: boolean;
}

export interface UnityRefreshResult {
  ok: boolean;
  code: string;
  message: string;
}
