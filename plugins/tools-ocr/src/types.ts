export type OcrModelVariant = "mobile" | "server";

export interface OcrModelFileStatus {
  name: string;
  role: string;
  path: string;
  exists: boolean;
  sizeBytes: number;
  expectedBytes: number;
}

export interface OcrStatus {
  variant: OcrModelVariant;
  engineKey: string;
  modelsDir: string;
  ready: boolean;
  files: OcrModelFileStatus[];
  missingFiles: string[];
}

export interface OcrTextLine {
  text: string;
  confidence: number;
  x: number;
  y: number;
  w: number;
  h: number;
  pxBox: [number, number, number, number];
}

export interface OcrImageResult {
  sha256: string;
  engineKey: string;
  imageWidth: number;
  imageHeight: number;
  tiled: boolean;
  lines: OcrTextLine[];
  durationMs: number;
  createdAt: number;
}

export interface AssetEntry {
  assetRef: {
    workspaceId: string;
    relPath: string;
    revisionId?: string | null;
    contentHash?: string | null;
    locator:
      | { kind: "disk"; absPath: string }
      | { kind: "cas"; vaultId: string; sha256: string }
      | { kind: "virtual"; pluginId: string; uri: string };
  };
  kind: string;
  sizeBytes: number;
  width?: number | null;
  height?: number | null;
}

export type PluginContext = any;
