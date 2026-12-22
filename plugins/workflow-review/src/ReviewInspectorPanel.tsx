import { useCallback, useEffect, useRef, useState } from "react";
import { Check, CheckCheck, ClipboardCheck, X } from "lucide-react";
import { Button, InspectorSection, StatusPill, Textarea } from "@vexel/ui-kit";
import { pluginT, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type {
  InspectorPanelProps,
  PluginContext,
  ReviewRecordView,
  ReviewStatus,
  StatusTone,
} from "./types";
import { callReviewRpc } from "./reviewClient";
import { emitReviewLocalUpdates, onReviewLocalUpdates } from "./reviewEvents";

const STATUS_TONE: Record<ReviewStatus, StatusTone> = {
  pending: "pending",
  approved: "approved",
  rejected: "rejected",
  synced: "synced",
  ignored: "neutral",
};

export function makeReviewInspectorPanel(ctx: PluginContext) {
  return function ReviewInspectorPanel({ workspace, asset }: InspectorPanelProps) {
    const { t } = usePluginI18n(ctx, zhFallback);
    const [record, setRecord] = useState<ReviewRecordView | null>(null);
    const [note, setNote] = useState("");
    const [saving, setSaving] = useState(false);
    const reqSeqRef = useRef(0);

    const workspaceId = workspace?.id ?? "";
    const relPath = asset?.assetRef.relPath ?? "";
    const contentHash =
      asset?.assetRef.contentHash ??
      (asset ? `live:${asset.sizeBytes}:${asset.modifiedMs}` : "");

    const fetchSingle = useCallback(async () => {
      if (!workspaceId || !relPath) {
        setRecord(null);
        setNote("");
        return;
      }
      const seq = ++reqSeqRef.current;
      try {
        const hit = await callReviewRpc<ReviewRecordView | null>(ctx, "get", {
          workspaceId,
          relPath,
          contentHash,
        });
        if (seq !== reqSeqRef.current) return;
        setRecord(hit ?? null);
        setNote(hit?.humanNote ?? "");
      } catch {
        if (seq !== reqSeqRef.current) return;
        setRecord(null);
      }
    }, [workspaceId, relPath, contentHash]);

    useEffect(() => {
      if (!workspaceId || !relPath) {
        reqSeqRef.current += 1;
        setRecord(null);
        setNote("");
        return;
      }
      const timer = window.setTimeout(() => {
        void fetchSingle();
      }, 80);
      return () => {
        window.clearTimeout(timer);
      };
    }, [workspaceId, relPath, fetchSingle]);

    useEffect(() => {
      const sub = onReviewLocalUpdates(ctx, ({ workspaceId: wsId, records }) => {
        if (!workspaceId || !relPath || wsId !== workspaceId) return;
        const normalizedRel = relPath.replace(/\\/g, "/");
        const hit =
          records.find(
            (r) => r.relPath === normalizedRel && (r.contentHash === contentHash || !r.contentHash),
          ) ?? records.find((r) => r.relPath === normalizedRel);
        if (hit) {
          setRecord({
            workspaceId: hit.workspaceId,
            relPath: hit.relPath,
            contentHash: hit.contentHash,
            status: hit.status,
            humanNote: hit.humanNote,
            consumerNote: hit.consumerNote ?? "",
            actor: hit.actor,
            updatedMs: hit.updatedMs,
          });
          setNote(hit.humanNote);
        }
      });
      return () => sub.dispose();
    }, [workspaceId, relPath, contentHash]);

    if (!workspace || !asset) return null;

    const status: ReviewStatus = record?.status ?? "pending";
    const tone = STATUS_TONE[status];

    const setStatus = async (next: ReviewStatus) => {
      setSaving(true);
      try {
        const saved = await callReviewRpc<ReviewRecordView>(ctx, "set", {
          workspaceId: workspace.id,
          relPath,
          contentHash: record?.contentHash || contentHash,
          status: next,
          humanNote: note,
          actor: "human",
        });
        setRecord(saved);
        setNote(saved.humanNote ?? note);
        emitReviewLocalUpdates(ctx, workspace.id, [saved]);
        const statusLabel = pluginT(ctx, `status.${next}`, undefined, zhFallback);
        ctx.host.toast("success", `${relPath} → ${statusLabel}`);
      } catch (err) {
        ctx.host.toast(
          "error",
          pluginT(ctx, "inspector.saveFailed", { error: String(err) }, zhFallback),
        );
      } finally {
        setSaving(false);
      }
    };

    return (
      <InspectorSection
        title={t("inspector.title")}
        right={<StatusPill tone={tone}>{t(`status.${status}`)}</StatusPill>}
      >
        <div className="flex flex-col gap-2">
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder={t("inspector.notePlaceholder")}
            className="text-[11.5px]"
          />
          <div className="grid grid-cols-3 gap-1.5">
            <Button
              size="sm"
              variant="primary"
              disabled={saving}
              icon={<Check className="w-3 h-3" />}
              onClick={() => void setStatus("approved")}
            >
              {t("inspector.approveBtn")}
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={saving}
              icon={<X className="w-3 h-3" />}
              onClick={() => void setStatus("rejected")}
            >
              {t("inspector.rejectBtn")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={saving}
              icon={<CheckCheck className="w-3 h-3" />}
              onClick={() => void setStatus("synced")}
            >
              {t("inspector.syncBtn")}
            </Button>
          </div>
          <Button
            size="sm"
            variant="ghost"
            icon={<ClipboardCheck className="w-3 h-3" />}
            onClick={() => ctx.host.focusView("workflow-review")}
          >
            {t("inspector.openWorkbenchBtn")}
          </Button>
        </div>
      </InspectorSection>
    );
  };
}
