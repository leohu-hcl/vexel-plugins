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

export type LintSeverity = "error" | "warning" | "info";

export interface LintRules {
  maxFileSizeKb: number;
  requireEvenDimensions: boolean;
  requireMultipleOf4: boolean;
  maxResolution: number;
  maxTransparentMarginPct: number;
  forbidNonAsciiFilename: boolean;
  forbidSpacesOrSpecialChars: boolean;
  skipLintGlobs: string[];
  alignExemptGlobs: string[];
}

export interface LintIssue {
  relPath: string;
  ruleCode: string;
  severity: LintSeverity;
  message: string;
  detail: string;
}

export interface FormatBucket {
  ext: string;
  count: number;
  totalBytes: number;
}

export interface HeavyAssetItem {
  relPath: string;
  sizeBytes: number;
  width?: number | null;
  height?: number | null;
  ext: string;
}

export interface DuplicateGroup {
  contentHash: string;
  sizeBytes: number;
  wastedBytes: number;
  paths: string[];
}

export interface AssetGovernanceSummary {
  totalFiles: number;
  totalBytes: number;
  checkedFiles: number;
  skippedFiles: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  healthScore: number;
  duplicateGroupCount: number;
  duplicateWastedBytes: number;
  formatBreakdown: FormatBucket[];
  largestFiles: HeavyAssetItem[];
  duplicateGroups: DuplicateGroup[];
}

export interface LintGovernanceReport {
  workspaceId: string;
  rules: LintRules;
  summary: AssetGovernanceSummary;
  issues: LintIssue[];
}

export interface CollectedItem {
  change: string;
  prevRelPath?: string | null;
  contentHash: string;
  sourcePath?: string | null;
  asset: AssetEntry;
  oldAsset?: AssetEntry | null;
}
