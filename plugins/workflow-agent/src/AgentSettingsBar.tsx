import { useState } from "react";
import { Button, Input, NumericField, Select, StatusPill } from "@vexel/ui-kit";
import { pluginT, usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type {
  AgentGlobalConfig,
  AgentIcons,
  AgentModelOption,
  AgentProfileConfig,
  AgentTestResult,
  AgentToolKind,
  AgentToolStatus,
} from "./types";

const EMPTY_PROFILE: AgentProfileConfig = {
  executablePath: "",
  model: "",
  reasoningEffort: "",
  extraArgs: "",
};

export function AgentSettingsBar({
  ctx,
  icons,
  config,
  tools,
  hasReviewView = true,
  onConfigChange,
  onSaveConfig,
  onRedetect,
}: {
  ctx: any;
  icons: AgentIcons;
  config: AgentGlobalConfig;
  tools: AgentToolStatus[];
  hasReviewView?: boolean;
  onConfigChange: (next: AgentGlobalConfig) => void;
  onSaveConfig: (next: AgentGlobalConfig) => Promise<void>;
  onRedetect: () => Promise<void>;
}) {
  const { t } = usePluginI18n(ctx, zhFallback);
  const CheckCircle2 = icons.CheckCircle2;
  const PlugZap = icons.PlugZap;
  const RefreshCw = icons.RefreshCw;
  const Save = icons.Save;
  const Sparkles = icons.Sparkles;
  const XCircle = icons.XCircle;

  const [models, setModels] = useState<AgentModelOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AgentTestResult | null>(null);

  const activeTool = config.activeTool;
  const activeProfile = config.profiles[activeTool] ?? EMPTY_PROFILE;

  const updateProfile = (patch: Partial<AgentProfileConfig>) => {
    const merged: AgentProfileConfig = { ...activeProfile, ...patch };
    onConfigChange({
      ...config,
      profiles: {
        ...config.profiles,
        [activeTool]: merged,
      },
    });
  };

  const handleFetchModels = async (tool: AgentToolKind) => {
    setLoadingModels(true);
    try {
      await onSaveConfig(config);
      const list = await ctx.host.call("rpc", "agent.fetchModels", { tool });
      setModels(Array.isArray(list) ? list : []);
      ctx.host.toast(
        "info",
        pluginT(
          ctx,
          "settings.toast.modelsLoaded",
          { tool, count: (list || []).length },
          zhFallback,
        ),
      );
    } catch (err) {
      ctx.host.toast(
        "error",
        pluginT(ctx, "settings.toast.modelsLoadFailed", { error: String(err) }, zhFallback),
      );
    } finally {
      setLoadingModels(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      await onSaveConfig(config);
      const res: AgentTestResult = await ctx.host.call("rpc", "agent.testTool", {
        tool: activeTool,
      });
      setTestResult(res);
      ctx.host.toast(
        res.ok ? "success" : "error",
        res.ok
          ? pluginT(
              ctx,
              "settings.toast.testSuccess",
              { tool: activeTool, durationMs: res.durationMs },
              zhFallback,
            )
          : pluginT(
              ctx,
              "settings.toast.testFailed",
              {
                tool: activeTool,
                error: res.error ?? pluginT(ctx, "common.unknownError", undefined, zhFallback),
              },
              zhFallback,
            ),
      );
    } catch (err) {
      ctx.host.toast(
        "error",
        pluginT(ctx, "settings.toast.testException", { error: String(err) }, zhFallback),
      );
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="rounded-[8px] border border-vx-line bg-vx-rail p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          {Sparkles && <Sparkles className="w-4 h-4 text-vx-studio" />}
          <h3 className="text-[13px] font-semibold text-vx-ink">{t("settings.title")}</h3>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            icon={RefreshCw ? <RefreshCw className="w-3.5 h-3.5" /> : undefined}
            onClick={() => void onRedetect()}
          >
            {t("settings.redetectBtn")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={testing}
            icon={PlugZap ? <PlugZap className="w-3.5 h-3.5" /> : undefined}
            onClick={() => void handleTest()}
          >
            {testing ? t("settings.testingBtn") : t("settings.testBtn")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={Save ? <Save className="w-3.5 h-3.5" /> : undefined}
            onClick={() => void onSaveConfig(config)}
          >
            {t("settings.saveBtn")}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
        {tools.map((tool) => {
          const selected = tool.tool === activeTool;
          return (
            <button
              key={tool.tool}
              type="button"
              onClick={() => {
                onConfigChange({ ...config, activeTool: tool.tool });
                setModels([]);
                setTestResult(null);
              }}
              title={tool.resolvedPath ?? t("settings.notFoundInPath")}
              className={`p-2.5 rounded-[6px] border text-left cursor-pointer transition-colors ${
                selected
                  ? "vx-agent-card-active"
                  : "border-vx-line bg-vx-surface hover:border-vx-line-strong"
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[12px] font-medium text-vx-ink truncate">
                  {tool.displayName}
                </span>
                {tool.installed
                  ? (CheckCircle2 ? <CheckCircle2 className="w-3.5 h-3.5 text-vx-ok shrink-0" /> : <span className="text-vx-ok text-[10px]">✓</span>)
                  : (XCircle ? <XCircle className="w-3.5 h-3.5 text-vx-ink-muted shrink-0" /> : <span className="text-vx-ink-muted text-[10px]">×</span>)}
              </div>
              <div className="vx-mono text-[10px] text-vx-ink-muted truncate mt-1">
                {tool.installed ? tool.resolvedPath : t("settings.notDetected")}
              </div>
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
        <label className="flex flex-col gap-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-vx-ink-muted">{t("settings.modelLabel")}</span>
            <button
              type="button"
              disabled={loadingModels}
              onClick={() => void handleFetchModels(activeTool)}
              className="text-[10.5px] vx-agent-link hover:underline cursor-pointer"
            >
              {loadingModels ? t("settings.loadingModels") : t("settings.fetchModels")}
            </button>
          </div>
          <Input
            list="vexel-agent-models"
            value={activeProfile.model}
            onChange={(e: any) => updateProfile({ model: e.target.value })}
            placeholder={t("settings.modelPlaceholder")}
            className="vx-mono"
          />
          <datalist id="vexel-agent-models">
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </datalist>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-vx-ink-muted">{t("settings.reasoningEffortLabel")}</span>
          <Select
            value={activeProfile.reasoningEffort}
            onChange={(e: any) => updateProfile({ reasoningEffort: e.target.value })}
            wrapperClassName="w-full"
          >
            <option value="">{t("settings.reasoningDefault")}</option>
            <option value="low">low</option>
            <option value="medium">medium</option>
            <option value="high">high</option>
            <option value="max">max</option>
          </Select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-vx-ink-muted">
            {t("settings.writebackLabel")}
            {!hasReviewView ? t("settings.writebackRequiresReview") : ""}
          </span>
          <Select
            value={config.writebackMode}
            disabled={!hasReviewView}
            onChange={(e: any) => onConfigChange({ ...config, writebackMode: e.target.value })}
            wrapperClassName="w-full"
          >
            <option value="advisory">{t("settings.writeback.advisory")}</option>
            <option value="mark_rejected">{t("settings.writeback.markRejected")}</option>
            <option value="auto_approve_low_risk">{t("settings.writeback.autoApproveLowRisk")}</option>
          </Select>
        </label>

        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-vx-ink-muted">{t("settings.timeoutLabel")}</span>
          <NumericField
            prefix="SEC"
            value={config.timeoutSecs}
            min={30}
            max={1800}
            step={30}
            onChange={(v: string) =>
              onConfigChange({ ...config, timeoutSecs: Math.max(30, Number(v) || 240) })
            }
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-vx-ink-muted">{t("settings.execPathLabel")}</span>
          <Input
            value={activeProfile.executablePath}
            onChange={(e: any) => updateProfile({ executablePath: e.target.value })}
            placeholder={t("settings.execPathPlaceholder")}
            className="vx-mono"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-vx-ink-muted">{t("settings.customPromptLabel")}</span>
          <Input
            value={config.customPrompt}
            onChange={(e: any) => onConfigChange({ ...config, customPrompt: e.target.value })}
            placeholder={t("settings.customPromptPlaceholder")}
          />
        </label>
      </div>

      {testResult && (
        <div className="rounded-[6px] border border-vx-line bg-vx-surface px-3 py-2 flex items-center justify-between gap-2 text-[11.5px] vx-mono">
          <div className="flex items-center gap-2 min-w-0">
            <StatusPill tone={testResult.ok ? "approved" : "rejected"}>
              {testResult.ok ? t("settings.testPass") : t("settings.testFail")}
            </StatusPill>
            <span className="text-vx-ink truncate">
              {testResult.ok ? testResult.output || "OK" : testResult.error}
            </span>
          </div>
          <span className="text-vx-ink-muted shrink-0">{testResult.durationMs}ms</span>
        </div>
      )}
    </div>
  );
}
