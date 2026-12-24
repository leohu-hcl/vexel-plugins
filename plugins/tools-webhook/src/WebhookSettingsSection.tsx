import { useCallback, useEffect, useMemo, useState } from "react";
import { Bell, Save, Send, Trash2 } from "lucide-react";
import { Button, Checkbox, Input, SegmentedControl, Select, StatusPill } from "@vexel/ui-kit";
import { pluginT, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";

export type WebhookKind = "feishu" | "we_com" | "ding_talk" | "generic";

export interface WebhookConfig {
  enabled: boolean;
  kind: WebhookKind;
  url: string;
}

export interface WebhookSendResult {
  ok: boolean;
  skipped?: boolean;
  statusCode: number;
  responseBody: string;
  error?: string | null;
}

interface DeliveryLogEntry {
  id: string;
  workspaceId: string | null;
  source: string;
  kind: WebhookKind;
  title: string;
  ok: boolean;
  statusCode: number;
  error?: string | null;
  createdMs: number;
}

const DEFAULT_CFG: WebhookConfig = {
  enabled: false,
  kind: "feishu",
  url: "",
};

export function WebhookSettingsSection({
  ctx,
  busy: hostBusy,
  setBusy: setHostBusy,
}: {
  ctx: any;
  busy?: boolean;
  setBusy?: (b: boolean) => void;
}) {
  const { t, formatDate } = usePluginI18n(ctx, zhFallback);
  const [workspaces, setWorkspaces] = useState<any[]>(() =>
    ctx.host.workspaces.list().filter((w: any) => w.sourceKind !== "adhoc"),
  );
  const [activeWsId, setActiveWsId] = useState<string | null>(() => ctx.host.workspaces.activeId());
  const [scopeMode, setScopeMode] = useState<"global" | "workspace">("global");
  const [targetWsId, setTargetWsId] = useState<string>("");
  const [cfg, setCfg] = useState<WebhookConfig>(DEFAULT_CFG);
  const [hasWorkspaceOverride, setHasWorkspaceOverride] = useState(false);
  const [logs, setLogs] = useState<DeliveryLogEntry[]>([]);
  const [localBusy, setLocalBusy] = useState(false);

  useEffect(() => {
    const sync = () => {
      const list = ctx.host.workspaces.list().filter((w: any) => w.sourceKind !== "adhoc");
      setWorkspaces(list);
      setActiveWsId(ctx.host.workspaces.activeId());
    };
    const sub = ctx.host.workspaces.subscribe(sync);
    return () => sub.dispose();
  }, [ctx]);

  useEffect(() => {
    if (!targetWsId) {
      const preferred =
        workspaces.find((w) => w.id === activeWsId)?.id ?? workspaces[0]?.id ?? "";
      if (preferred) setTargetWsId(preferred);
    }
  }, [workspaces, activeWsId, targetWsId]);

  const effectiveScopeWsId = scopeMode === "workspace" ? targetWsId || null : null;

  const selectedWorkspaceName = useMemo(
    () => workspaces.find((w) => w.id === targetWsId)?.name ?? targetWsId,
    [workspaces, targetWsId],
  );

  const loadState = useCallback(async () => {
    try {
      const [res, recent] = await Promise.all([
        ctx.host.call("rpc", "webhook.getConfig", {
          ...(effectiveScopeWsId ? { workspaceId: effectiveScopeWsId } : {}),
        }),
        ctx.host.call("rpc", "webhook.listLogs", { limit: 6 }),
      ]);
      if (effectiveScopeWsId) {
        let wsCfg: WebhookConfig | null = res?.workspace ?? null;
        // One-time seamless migration from pre-v3.0 `vexel.workflow.review` workspace config
        if (
          !wsCfg &&
          typeof ctx.host.intents.request === "function" &&
          ctx.host.intents.canHandle("review.queryLegacyConfig")
        ) {
          try {
            const legacy = await ctx.host.intents.request<{ webhook?: WebhookConfig } | null>(
              "review.queryLegacyConfig",
              { workspaceId: effectiveScopeWsId },
            );
            if (legacy.handled && legacy.result?.webhook?.url) {
              wsCfg = {
                enabled: Boolean(legacy.result.webhook.enabled),
                kind: legacy.result.webhook.kind || "feishu",
                url: legacy.result.webhook.url,
              };
              await ctx.host.call("rpc", "webhook.setConfig", {
                workspaceId: effectiveScopeWsId,
                config: wsCfg,
              });
            }
          } catch {
            // optional migration
          }
        }
        setHasWorkspaceOverride(Boolean(wsCfg));
        setCfg(wsCfg ?? res?.global ?? DEFAULT_CFG);
      } else {
        setHasWorkspaceOverride(false);
        setCfg(res?.global ?? DEFAULT_CFG);
      }
      setLogs(Array.isArray(recent) ? recent : []);
    } catch {
      setCfg(DEFAULT_CFG);
    }
  }, [ctx, effectiveScopeWsId]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const setAllBusy = (next: boolean) => {
    setLocalBusy(next);
    setHostBusy?.(next);
  };

  const handleSave = async () => {
    setAllBusy(true);
    try {
      await ctx.host.call("rpc", "webhook.setConfig", {
        ...(effectiveScopeWsId ? { workspaceId: effectiveScopeWsId } : {}),
        config: cfg,
      });
      if (effectiveScopeWsId) setHasWorkspaceOverride(true);
      ctx.host.toast("success", pluginT(ctx, "webhook.savedToast", undefined, zhFallback));
    } catch (err) {
      ctx.host.toast(
        "error",
        pluginT(ctx, "webhook.saveFailedToast", { error: String(err) }, zhFallback),
      );
    } finally {
      setAllBusy(false);
    }
  };

  const handleClearOverride = async () => {
    if (!effectiveScopeWsId) return;
    setAllBusy(true);
    try {
      const res = await ctx.host.call("rpc", "webhook.setConfig", {
        workspaceId: effectiveScopeWsId,
        clearWorkspaceOverride: true,
      });
      setHasWorkspaceOverride(false);
      setCfg(res?.global ?? DEFAULT_CFG);
      ctx.host.toast("info", pluginT(ctx, "webhook.clearedOverrideToast", undefined, zhFallback));
    } catch (err) {
      ctx.host.toast(
        "error",
        pluginT(ctx, "webhook.saveFailedToast", { error: String(err) }, zhFallback),
      );
    } finally {
      setAllBusy(false);
    }
  };

  const handleTest = async () => {
    setAllBusy(true);
    try {
      await ctx.host.call("rpc", "webhook.setConfig", {
        ...(effectiveScopeWsId ? { workspaceId: effectiveScopeWsId } : {}),
        config: cfg,
      });
      const label = effectiveScopeWsId
        ? selectedWorkspaceName
        : pluginT(ctx, "webhook.scopeGlobal", undefined, zhFallback);
      const res = (await ctx.host.call("rpc", "webhook.send", {
        ...(effectiveScopeWsId ? { workspaceId: effectiveScopeWsId } : {}),
        configOverride: cfg,
        source: "test",
        title: pluginT(ctx, "webhook.testTitle", { name: label }, zhFallback),
        markdown: pluginT(ctx, "webhook.testBody", { name: label }, zhFallback),
      })) as WebhookSendResult;
      if (res.ok) {
        ctx.host.toast(
          "success",
          pluginT(ctx, "webhook.testSuccessToast", { code: res.statusCode }, zhFallback),
        );
      } else {
        ctx.host.toast(
          "error",
          pluginT(
            ctx,
            "webhook.testFailedToast",
            { error: res.error ?? `HTTP ${res.statusCode}` },
            zhFallback,
          ),
        );
      }
      await loadState();
    } catch (err) {
      ctx.host.toast(
        "error",
        pluginT(ctx, "webhook.testErrorToast", { error: String(err) }, zhFallback),
      );
    } finally {
      setAllBusy(false);
    }
  };

  const disabled = Boolean(hostBusy || localBusy);

  return (
    <div className="rounded-[8px] border border-vx-line bg-vx-surface p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <div className="text-[12.5px] font-semibold text-vx-ink flex items-center gap-1.5">
            <Bell className="w-3.5 h-3.5 text-vx-studio" />
            {t("webhook.heading")}
          </div>
          <div className="text-[11px] text-vx-ink-muted mt-0.5">{t("webhook.desc")}</div>
        </div>
        <SegmentedControl
          value={scopeMode}
          onChange={setScopeMode}
          options={[
            { value: "global", label: t("webhook.scopeGlobal") },
            { value: "workspace", label: t("webhook.scopeWorkspace") },
          ]}
        />
      </div>

      {scopeMode === "workspace" && (
        <div className="flex items-center justify-between gap-2 flex-wrap">
          {workspaces.length === 0 ? (
            <span className="text-[11px] text-vx-ink-muted">{t("webhook.noWorkspaces")}</span>
          ) : (
            <>
              <Select
                value={targetWsId}
                onChange={(e) => setTargetWsId(e.target.value)}
                wrapperClassName="min-w-[200px]"
              >
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
              <div className="flex items-center gap-2">
                <StatusPill tone={hasWorkspaceOverride ? "approved" : "neutral"}>
                  {hasWorkspaceOverride
                    ? t("webhook.overrideActive")
                    : t("webhook.inheritingGlobal")}
                </StatusPill>
                {hasWorkspaceOverride && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    icon={<Trash2 className="w-3 h-3" />}
                    onClick={() => void handleClearOverride()}
                  >
                    {t("webhook.clearOverrideBtn")}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <Checkbox
          checked={cfg.enabled}
          onChange={(checked) => setCfg((c) => ({ ...c, enabled: checked }))}
          label={t("webhook.enabledLabel")}
        />
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <Select
          value={cfg.kind}
          onChange={(e) => setCfg((c) => ({ ...c, kind: e.target.value as WebhookKind }))}
          wrapperClassName="shrink-0"
        >
          <option value="feishu">{t("webhook.kindFeishu")}</option>
          <option value="we_com">{t("webhook.kindWeCom")}</option>
          <option value="ding_talk">{t("webhook.kindDingTalk")}</option>
          <option value="generic">{t("webhook.kindGeneric")}</option>
        </Select>
        <Input
          value={cfg.url}
          onChange={(e) => setCfg((c) => ({ ...c, url: e.target.value }))}
          placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
          className="flex-1 min-w-[220px] vx-mono"
        />
      </div>

      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={disabled || (scopeMode === "workspace" && !targetWsId)}
          icon={<Save className="w-3.5 h-3.5" />}
          onClick={() => void handleSave()}
        >
          {t("webhook.saveBtn")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled || !cfg.url.trim()}
          icon={<Send className="w-3.5 h-3.5" />}
          onClick={() => void handleTest()}
        >
          {t("webhook.testBtn")}
        </Button>
      </div>

      {logs.length > 0 && (
        <div className="border-t border-vx-line pt-2.5 flex flex-col gap-1">
          <div className="text-[10.5px] text-vx-ink-muted">{t("webhook.recentLogs")}</div>
          {logs.slice(0, 4).map((l) => (
            <div
              key={l.id}
              className="flex items-center justify-between gap-2 text-[11px] vx-mono text-vx-ink-soft"
            >
              <span className="truncate">{l.title}</span>
              <span className="shrink-0 flex items-center gap-1.5">
                <StatusPill tone={l.ok ? "approved" : "rejected"}>
                  {l.ok ? `HTTP ${l.statusCode}` : t("webhook.logFailed")}
                </StatusPill>
                <span className="text-vx-ink-muted">
                  {formatDate(l.createdMs, { hour: "2-digit", minute: "2-digit" })}
                </span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
