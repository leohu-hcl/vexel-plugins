import { pluginT } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type { AgentItemReviewRecord, AgentStreamEvent } from "./types";

const PREVIEW_ONLY_EXTS = new Set(["psd", "psb", "tga", "tif", "tiff", "exr", "svg"]);
const DIRECT_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "bmp", "gif"]);
const LARGE_IMAGE_BYTES = 4 * 1024 * 1024;

function cleanPath(p: string): string {
  const s = String(p || "").trim();
  if (s.startsWith("\\\\?\\UNC\\")) return "\\\\" + s.slice(8);
  if (s.startsWith("\\\\?\\")) return s.slice(4);
  return s;
}

function joinWsPath(root: string, rel: string): string {
  const cleanRoot = cleanPath(root).replace(/[\\/]+$/, "");
  if (!cleanRoot) return "";
  const sep = cleanRoot.includes("\\") ? "\\" : "/";
  const cleanRel = rel.replace(/^[/\\]+/, "").replace(/[/\\]+/g, sep);
  return `${cleanRoot}${sep}${cleanRel}`;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function fetchPreviewBase64(ctx: any, assetRef: any): Promise<{ base64: string; ext: string } | null> {
  try {
    const url = ctx.host.assetUrl("preview", assetRef);
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const ct = (resp.headers.get("content-type") || "").toLowerCase();
    const ext = ct.includes("jpeg") || ct.includes("jpg") ? "jpg" : ct.includes("webp") ? "webp" : "png";
    const buf = await resp.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > 8 * 1024 * 1024) return null;
    return { base64: arrayBufferToBase64(buf), ext };
  } catch {
    return null;
  }
}

export async function prepareAssetTargetPayload(
  ctx: any,
  workspace: any,
  asset: any,
  options?: { allowPreviewFetch?: boolean },
) {
  const relPath: string = asset.assetRef.relPath;
  const wsRoot = typeof workspace?.settings?.rootPath === "string" ? workspace.settings.rootPath : "";
  const loc = asset.assetRef.locator || {};
  const sha256 = loc.kind === "cas" && loc.sha256 ? String(loc.sha256) : undefined;
  const sourcePath =
    loc.kind === "disk" && loc.absPath
      ? cleanPath(loc.absPath)
      : wsRoot
        ? joinWsPath(wsRoot, relPath)
        : "";
  const ext = (relPath.split(".").pop() || "").toLowerCase();
  const sizeBytes = Number(asset.sizeBytes || 0);
  const contentHash =
    asset.assetRef.contentHash || sha256 || `live:${sizeBytes}`;

  let previewBase64: string | undefined;
  let previewExt: string | undefined;
  const needsPreview =
    PREVIEW_ONLY_EXTS.has(ext) ||
    (DIRECT_IMAGE_EXTS.has(ext) && sizeBytes > LARGE_IMAGE_BYTES);
  if (options?.allowPreviewFetch !== false && needsPreview) {
    const prev = await fetchPreviewBase64(ctx, asset.assetRef);
    if (prev) {
      previewBase64 = prev.base64;
      previewExt = prev.ext;
    }
  }

  return {
    relPath,
    contentHash,
    sha256,
    sourcePath,
    width: asset.width ?? null,
    height: asset.height ?? null,
    sizeBytes,
    previewBase64,
    previewExt,
  };
}

export async function runAsyncAgentJob<T>(
  ctx: any,
  startMethod: string,
  payload: Record<string, any>,
  onEvents?: (events: AgentStreamEvent[]) => void,
): Promise<T> {
  const started = await ctx.host.call("rpc", startMethod, payload);
  const runId: string = started.runId;
  let cursor = 0;

  while (true) {
    await new Promise((r) => window.setTimeout(r, 200));
    const poll = await ctx.host.call("rpc", "agent.pollRun", { runId, cursor });
    if (Array.isArray(poll.events) && poll.events.length > 0) {
      onEvents?.(poll.events);
    }
    cursor = Number(poll.nextCursor || cursor);
    if (poll.status === "done") {
      return poll.record as T;
    }
    if (poll.status === "cancelled" || poll.status === "error") {
      throw new Error(poll.error || pluginT(ctx, "errors.runFailed", undefined, zhFallback));
    }
  }
}

export async function maybeAutoWriteback(
  ctx: any,
  workspaceId: string,
  rec: AgentItemReviewRecord,
  writebackMode: string,
  hasReviewView: boolean,
): Promise<boolean> {
  if (!hasReviewView || !writebackMode || writebackMode === "advisory") return false;
  let status: "approved" | "rejected" | null = null;
  if (writebackMode === "mark_rejected" && rec.verdict === "reject") {
    status = "rejected";
  } else if (writebackMode === "auto_approve_low_risk") {
    if (rec.verdict === "approve" && rec.risk === "low") status = "approved";
    else if (rec.verdict === "reject") status = "rejected";
  }
  if (!status) return false;
  try {
    return await ctx.host.intents.invoke("review.applyVerdict", {
      workspaceId,
      relPath: rec.relPath,
      contentHash: rec.contentHash,
      status,
      humanNote: `[AI/${rec.tool}] ${rec.suggestedNote || rec.summary}`,
      actor: "agent",
    });
  } catch {
    return false;
  }
}
