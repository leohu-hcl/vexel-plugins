import type { AssetEntry, OcrImageResult, OcrModelVariant, OcrStatus } from "./types";

export function assetKeyOf(asset: AssetEntry): string {
  return `${asset.assetRef.workspaceId}:${asset.assetRef.relPath}`;
}

export interface OcrStoreSnapshot {
  ocrStatus: OcrStatus | null;
  ocrVariant: OcrModelVariant;
  ocrResultsMap: Record<string, OcrImageResult>;
  ocrSelectedIdx: number | null;
  ocrRunning: boolean;
  ocrDownloading: boolean;
  ocrError: string | null;
}

const listeners = new Set<() => void>();

let state: OcrStoreSnapshot = {
  ocrStatus: null,
  ocrVariant: "mobile",
  ocrResultsMap: {},
  ocrSelectedIdx: null,
  ocrRunning: false,
  ocrDownloading: false,
  ocrError: null,
};

function emit() {
  listeners.forEach((fn) => fn());
}

export const ocrStore = {
  get: () => state,
  subscribe: (fn: () => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  patch: (partial: Partial<OcrStoreSnapshot>) => {
    state = { ...state, ...partial };
    emit();
  },
  setOcrResult: (key: string, res: OcrImageResult) => {
    state = {
      ...state,
      ocrResultsMap: { ...state.ocrResultsMap, [key]: res },
      ocrSelectedIdx: null,
    };
    emit();
  },
};
