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
  flat: boolean;
  trimTransparent: boolean;
  alignMultipleOf4: boolean;
  writeUnityMeta: boolean;
  backupBeforeOverwrite: boolean;
  autoMarkSynced: boolean;
  notifyWebhook: boolean;
}

export interface SyncPreviewItem {
  relPath: string;
  targetRelPath: string;
  targetAbsPath: string;
  targetExists: boolean;
  willProcessPng: boolean;
  hasUnityMeta: boolean;
  nineSlice?: [number, number, number, number] | null;
}

export interface SyncPreviewResult {
  workspaceId: string;
  targetRoot: string;
  totalItems: number;
  overwriteCount: number;
  newCount: number;
  metaPatchCount: number;
  items: SyncPreviewItem[];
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
