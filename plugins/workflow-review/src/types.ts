export type ReviewStatus = "pending" | "approved" | "rejected" | "synced" | "ignored";

export type StatusTone = "pending" | "approved" | "rejected" | "synced" | "neutral" | "lint";

export interface Disposable {
  dispose(): void;
}

export type AssetLocator =
  | { kind: "disk"; absPath: string }
  | { kind: "cas"; vaultId: string; sha256: string }
  | { kind: "virtual"; pluginId: string; uri: string };

export interface AssetRef {
  workspaceId: string;
  relPath: string;
  revisionId?: string | null;
  contentHash?: string | null;
  locator: AssetLocator;
}

export interface AssetEntry {
  assetRef: AssetRef;
  kind: string;
  mimeType: string;
  sizeBytes: number;
  modifiedMs: number;
  width?: number | null;
  height?: number | null;
  metadataOnly: boolean;
  extra?: Record<string, unknown>;
}

export interface WorkspaceConfig {
  id: string;
  name: string;
  sourceKind: string;
  versionProvider?: string | null;
  settings: Record<string, unknown>;
}

export interface InspectorPanelProps {
  workspace: WorkspaceConfig | null;
  asset: AssetEntry | null;
}

export type PluginContext = any;

export interface ReviewQueueItem {
  relPath: string;
  prevRelPath?: string | null;
  change: string;
  contentHash: string;
  asset: AssetEntry;
  oldAsset?: AssetEntry | null;
  status: ReviewStatus;
  humanNote: string;
  consumerNote: string;
  actor: string;
  updatedMs: number;
}

export interface ReviewListStats {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
  synced: number;
  ignored: number;
}

export interface ReviewListResult {
  workspaceId: string;
  scope: string;
  stats: ReviewListStats;
  items: ReviewQueueItem[];
}

export interface ReviewRecordView {
  workspaceId: string;
  relPath: string;
  contentHash: string;
  status: ReviewStatus;
  humanNote: string;
  consumerNote: string;
  actor: string;
  updatedMs: number;
}

export interface ReportGenerateResult {
  format: string;
  title: string;
  itemCount: number;
  savedPath?: string | null;
  content: string;
}
