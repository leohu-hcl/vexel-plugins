import type { PluginContext } from "./types";

let cachedLegacyReviewDir: string | null | undefined;

export async function getLegacyReviewDir(ctx: PluginContext): Promise<string | undefined> {
  if (cachedLegacyReviewDir === undefined) {
    try {
      const base = await ctx.host.getStorageDir();
      if (base) {
        const sep = base.includes("\\") ? "\\" : "/";
        cachedLegacyReviewDir = `${base.replace(/[\\/]+$/, "")}${sep}reviews`;
      } else {
        cachedLegacyReviewDir = null;
      }
    } catch {
      cachedLegacyReviewDir = null;
    }
  }
  return cachedLegacyReviewDir || undefined;
}

export async function callReviewRpc<T>(
  ctx: PluginContext,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const legacyReviewDir = await getLegacyReviewDir(ctx);
  return ctx.host.call<T>("rpc", `review.${method}`, {
    ...params,
    ...(legacyReviewDir ? { legacyReviewDir } : {}),
  });
}

export interface CollectedEntriesResponse {
  workspaceId: string;
  workspaceName: string;
  scope: string;
  items: unknown[];
}

export async function collectEntriesForReview(
  ctx: PluginContext,
  params: {
    workspaceId: string;
    revId?: string;
    fromRev?: string;
    toRev?: string;
    preferSnapshot?: boolean;
    includeResolvedPaths?: boolean;
  },
): Promise<CollectedEntriesResponse> {
  return ctx.host.call<CollectedEntriesResponse>("asset", "collectEntries", {
    includeResolvedPaths: true,
    ...params,
  });
}
