import { useEffect, useMemo, useRef } from "react";
import { Button, StatusPill } from "@vexel/ui-kit";
import { usePluginI18n } from "@vexel/plugin-i18n";
import zhFallback from "../locales/zh-CN.json";
import type { AgentIcons, AgentStreamEvent } from "./types";

export function AgentStreamConsole({
  ctx,
  icons,
  events,
  running,
  onCancel,
  onClear,
}: {
  ctx: any;
  icons: AgentIcons;
  events: AgentStreamEvent[];
  running: boolean;
  onCancel: () => void;
  onClear: () => void;
}) {
  const { t, locale, formatDate } = usePluginI18n(ctx, zhFallback);
  const Square = icons.Square;
  const Terminal = icons.Terminal;
  const Trash2 = icons.Trash2;
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [events.length]);

  const merged = useMemo(() => {
    const out: { kind: string; text: string; time: string }[] = [];
    for (const ev of events) {
      const time = formatDate(ev.timestampMs, {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      });
      const prev = out[out.length - 1];
      if (ev.kind === "text_delta" && prev && prev.kind === "text_delta") {
        prev.text += ev.text;
      } else {
        out.push({ kind: ev.kind, text: ev.text, time });
      }
    }
    return out;
  }, [events, locale, formatDate]);

  return (
    <div className="rounded-[8px] border border-vx-line bg-vx-rail overflow-hidden flex flex-col">
      <div className="px-3.5 py-2 border-b border-vx-line flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {Terminal && <Terminal className="w-3.5 h-3.5 text-vx-studio" />}
          <span className="text-[12px] font-medium text-vx-ink">{t("console.title")}</span>
          <StatusPill tone={running ? "pending" : "neutral"}>
            {running ? t("console.statusRunning") : t("console.statusIdle")}
          </StatusPill>
        </div>
        <div className="flex items-center gap-1.5">
          {running && (
            <Button
              size="sm"
              variant="danger"
              icon={Square ? <Square className="w-3 h-3" /> : undefined}
              onClick={onCancel}
            >
              {t("console.cancelBtn")}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={events.length === 0}
            icon={Trash2 ? <Trash2 className="w-3 h-3" /> : undefined}
            onClick={onClear}
          >
            {t("console.clearBtn")}
          </Button>
        </div>
      </div>

      <div className="vx-agent-console-body overflow-y-auto bg-vx-ground p-3 vx-mono text-[11px] flex flex-col gap-1">
        {merged.length === 0 ? (
          <div className="text-vx-ink-muted">{t("console.emptyHint")}</div>
        ) : (
          merged.map((line, i) => {
            const color =
              line.kind === "warning" || line.kind === "stderr"
                ? "text-vx-warn"
                : line.kind === "tool_start" || line.kind === "tool_done"
                  ? "vx-agent-link"
                  : line.kind === "usage"
                    ? "text-vx-ok"
                    : line.kind === "status"
                      ? "text-vx-ink-soft"
                      : "text-vx-ink whitespace-pre-wrap break-all";
            return (
              <div key={i} className={`leading-relaxed ${color}`}>
                <span className="text-vx-ink-muted mr-2">[{line.time}]</span>
                <span>{line.text}</span>
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>
    </div>
  );
}
