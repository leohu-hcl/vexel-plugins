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

export interface ScopedDirEntry {
  name: string;
  relPath: string;
  isDir: boolean;
  sizeBytes: number;
  modifiedMs: number;
}

export interface ViewerProps {
  asset: AssetEntry;
  compareAsset?: AssetEntry | null;
  streamUrl: (kind: "thumb" | "preview" | "raw", ref: AssetRef) => string;
}

export interface InspectorPanelProps {
  workspace: any;
  asset: AssetEntry | null;
}

export interface CanvasToolOverlayProps {
  asset: AssetEntry;
  zoom: number;
  active: boolean;
  naturalWidth: number;
  naturalHeight: number;
  imageEl: HTMLImageElement | null;
  streamUrl: (kind: "thumb" | "preview" | "raw", ref: AssetRef) => string;
  onClose?: () => void;
}

export type PluginContext = any;

export type LargeCacheState = "cached" | "stale" | "uncached";

export interface LargeCacheProgressEvent {
  transferId: string;
  workspaceId: string;
  relPath: string;
  copiedBytes: number;
  totalBytes: number;
  percent: number;
  bytesPerSec: number;
  phase: "copying" | "finalizing" | "done" | "up_to_date" | "error" | string;
}

export interface LargeFileCacheResult {
  status: "downloaded" | "updated" | "up_to_date" | string;
  entry: AssetEntry;
  oldShaRemoved: boolean;
  freedBytes: number;
  durationMs: number;
}

export interface PsdLayerInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  visible: boolean;
  selfVisible?: boolean;
  opacity: number;
  blendMode?: string;
  groupPath?: string[];
  clippingMask?: boolean;
}

export interface PsdInspectResult {
  width: number;
  height: number;
  version: number;
  channels: number;
  depth: number;
  colorMode: string;
  hasAlpha: boolean;
  fileSizeBytes: number;
  layerCount: number;
  layers: PsdLayerInfo[];
  previewSource: "composite" | "embedded_thumb" | "none" | string;
  layersParsed?: boolean;
  canToggleLayers?: boolean;
  layersTruncated?: boolean;
}

export interface PsdRenderLayersResult {
  width: number;
  height: number;
  renderedLayerCount: number;
  durationMs: number;
  renderedAsset: AssetRef;
}
