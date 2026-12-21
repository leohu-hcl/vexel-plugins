export interface AssetRef {
  workspaceId: string;
  relPath: string;
  revisionId?: string | null;
  contentHash?: string | null;
  locator:
    | { kind: "disk"; absPath: string }
    | { kind: "cas"; vaultId: string; sha256: string }
    | { kind: "virtual"; pluginId: string; uri: string };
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

export interface InspectorPanelProps {
  workspace: any;
  asset: AssetEntry | null;
}

export type PluginContext = any;
