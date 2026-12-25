import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Folder,
  FolderTree,
  Plus,
  Trash2,
} from "lucide-react";
import { Button, Input, SegmentedControl, StatusPill } from "@vexel/ui-kit";
import type { PathMappingRule } from "./types";

type GroupMode = "source" | "target";

interface IndexedRule {
  idx: number;
  rule: PathMappingRule;
}

interface SubGroup {
  key: string;
  label: string;
  items: IndexedRule[];
}

interface RuleGroup {
  key: string;
  label: string;
  summary: string;
  items: IndexedRule[];
  subGroups: SubGroup[];
  isDraft?: boolean;
  quickAddSourcePrefix?: string;
  quickAddTargetPrefix?: string;
}

function cleanPath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

function sourceTopSegment(src: string): string {
  const c = cleanPath(src);
  if (!c) return "";
  const idx = c.indexOf("/");
  return idx >= 0 ? c.slice(0, idx) : c;
}

function sourceSecondSegment(src: string): string | null {
  const c = cleanPath(src);
  const parts = c.split("/").filter(Boolean);
  if (parts.length >= 2) {
    // Only form a nested subgroup if there's an actual deeper folder segment (not just a leaf filename/wildcard)
    return parts[1];
  }
  return null;
}

function targetGroupKey(dst: string): string {
  const c = cleanPath(dst);
  if (!c) return "";
  // Strip trailing file/wildcard segment if the last segment has an extension or '*'
  const parts = c.split("/").filter(Boolean);
  if (parts.length > 1) {
    const last = parts[parts.length - 1];
    if (last.includes("*") || last.includes(".")) {
      return parts.slice(0, -1).join("/");
    }
  }
  // Group deep Unity sub-buckets like `Fonts/Bitmap/Match/BattleBombNum` under `Fonts/Bitmap/Match`
  if (parts.length >= 4) {
    return parts.slice(0, 3).join("/");
  }
  return parts.join("/");
}

export function MappingRulesTree({
  mappings,
  onChange,
  t,
}: {
  mappings: PathMappingRule[];
  onChange: (next: PathMappingRule[]) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const [groupMode, setGroupMode] = useState<GroupMode>("source");
  // Multi-rule groups are collapsed by default; track explicitly expanded keys (and force-expanded keys on add)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // Keep newly-added top-level draft rows pinned inline while typing so inputs never lose focus mid-keystroke
  const [pinnedDrafts, setPinnedDrafts] = useState<number[]>([]);

  const updateRule = (idx: number, patch: Partial<PathMappingRule>) => {
    onChange(mappings.map((m, i) => (i === idx ? { ...m, ...patch } : m)));
  };

  const removeRule = (idx: number) => {
    setPinnedDrafts((prev) =>
      prev.filter((i) => i !== idx).map((i) => (i > idx ? i - 1 : i)),
    );
    onChange(mappings.filter((_, i) => i !== idx));
  };

  const addRule = (initial: PathMappingRule, expandKeys: string[] = [], pinAsDraft = false) => {
    const newIdx = mappings.length;
    onChange([...mappings, initial]);
    if (pinAsDraft) {
      setPinnedDrafts((prev) => [...prev, newIdx]);
    }
    if (expandKeys.length > 0) {
      setExpanded((prev) => {
        const next = { ...prev };
        for (const k of expandKeys) next[k] = true;
        return next;
      });
    }
  };

  const groups: RuleGroup[] = useMemo(() => {
    const pinnedSet = new Set(pinnedDrafts);
    const indexed: IndexedRule[] = mappings.map((rule, idx) => ({ idx, rule }));
    const drafts = indexed.filter(
      ({ idx, rule }) =>
        pinnedSet.has(idx) || (!rule.sourcePrefix.trim() && !rule.targetPrefix.trim()),
    );
    const active = indexed.filter(
      ({ idx, rule }) =>
        !pinnedSet.has(idx) && Boolean(rule.sourcePrefix.trim() || rule.targetPrefix.trim()),
    );

    const out: RuleGroup[] = [];

    if (groupMode === "source") {
      const byTop = new Map<string, IndexedRule[]>();
      for (const item of active) {
        const top = sourceTopSegment(item.rule.sourcePrefix) || "__root__";
        const list = byTop.get(top) ?? [];
        list.push(item);
        byTop.set(top, list);
      }

      for (const [top, list] of byTop.entries()) {
        const distinctTargets = Array.from(
          new Set(list.map((it) => cleanPath(it.rule.targetPrefix)).filter(Boolean)),
        );
        const summary =
          distinctTargets.length === 1
            ? `→ ${distinctTargets[0]}`
            : distinctTargets.length > 1
              ? t("sync.groupTargetCount", { count: distinctTargets.length })
              : "";

        // Detect nested 2nd-level subfolders (only create a collapsible subgroup if a 2nd-level folder owns >= 2 rules)
        const bySecond = new Map<string, IndexedRule[]>();
        for (const it of list) {
          const sec = sourceSecondSegment(it.rule.sourcePrefix);
          const key = sec ? `${top}/${sec}` : "__direct__";
          const sub = bySecond.get(key) ?? [];
          sub.push(it);
          bySecond.set(key, sub);
        }

        const directItems: IndexedRule[] = [];
        const subGroups: SubGroup[] = [];
        for (const [subKey, subItems] of bySecond.entries()) {
          if (subKey !== "__direct__" && subItems.length >= 2) {
            // Check that at least one entry has a deeper 3rd segment (true hierarchy like `character-all/growth/growth_UP`)
            const hasNested = subItems.some(
              (it) => cleanPath(it.rule.sourcePrefix).split("/").length >= 3,
            );
            if (hasNested) {
              subGroups.push({
                key: `src-sub:${subKey}`,
                label: subKey,
                items: subItems,
              });
              continue;
            }
          }
          directItems.push(...subItems);
        }

        out.push({
          key: `src:${top}`,
          label: top === "__root__" ? t("sync.groupRootFallback") : top,
          summary,
          items: directItems,
          subGroups,
          quickAddSourcePrefix: top === "__root__" ? "" : `${top}/`,
          quickAddTargetPrefix: distinctTargets.length === 1 ? distinctTargets[0] : "",
        });
      }
    } else {
      // Group by Unity target path
      const byTarget = new Map<string, IndexedRule[]>();
      for (const item of active) {
        const tk = targetGroupKey(item.rule.targetPrefix) || "__empty_target__";
        const list = byTarget.get(tk) ?? [];
        list.push(item);
        byTarget.set(tk, list);
      }

      for (const [tk, list] of byTarget.entries()) {
        const distinctSources = Array.from(
          new Set(list.map((it) => sourceTopSegment(it.rule.sourcePrefix)).filter(Boolean)),
        );
        const summary =
          distinctSources.length > 0
            ? t("sync.groupSourceSummary", {
                sources: distinctSources.slice(0, 3).join(", "),
                more:
                  distinctSources.length > 3
                    ? ` +${distinctSources.length - 3}`
                    : "",
              })
            : "";

        out.push({
          key: `dst:${tk}`,
          label: tk === "__empty_target__" ? t("sync.groupUnsetTarget") : tk,
          summary,
          items: list,
          subGroups: [],
          quickAddSourcePrefix: "",
          quickAddTargetPrefix: tk === "__empty_target__" ? "" : tk,
        });
      }
    }

    if (drafts.length > 0) {
      out.push({
        key: "__drafts__",
        label: t("sync.groupNewDraft"),
        summary: "",
        items: drafts,
        subGroups: [],
        isDraft: true,
      });
    }

    return out;
  }, [mappings, groupMode, pinnedDrafts, t]);

  const collapsibleKeys = useMemo(() => {
    const keys: string[] = [];
    for (const g of groups) {
      const total = g.items.length + g.subGroups.reduce((s, sg) => s + sg.items.length, 0);
      if (!g.isDraft && total > 1) {
        keys.push(g.key);
        for (const sg of g.subGroups) keys.push(sg.key);
      }
    }
    return keys;
  }, [groups]);

  const anyExpanded = collapsibleKeys.some((k) => Boolean(expanded[k]));

  const toggleKey = (key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleAll = () => {
    const nextVal = !anyExpanded;
    const next: Record<string, boolean> = {};
    for (const k of collapsibleKeys) next[k] = nextVal;
    setExpanded(next);
  };

  const renderRuleRow = ({ idx, rule }: IndexedRule, indent = false) => (
    <div
      key={idx}
      className={`flex items-center gap-2 ${indent ? "pl-5" : ""}`}
    >
      <Input
        value={rule.sourcePrefix}
        onChange={(e) => updateRule(idx, { sourcePrefix: e.target.value })}
        placeholder={t("sync.sourcePrefixPlaceholder")}
        className="flex-1 vx-mono text-[11.5px]"
      />
      <span className="text-vx-ink-muted shrink-0">→</span>
      <Input
        value={rule.targetPrefix}
        onChange={(e) => updateRule(idx, { targetPrefix: e.target.value })}
        placeholder={t("sync.targetPrefixPlaceholder")}
        className="flex-1 vx-mono text-[11.5px]"
      />
      <Button
        size="sm"
        variant="ghost"
        icon={<Trash2 className="w-3.5 h-3.5" />}
        onClick={() => removeRule(idx)}
      />
    </div>
  );

  return (
    <div className="border-t border-vx-line pt-2.5 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] text-vx-ink-muted inline-flex items-center gap-1.5">
            <FolderTree className="w-3 h-3 text-vx-studio" />
            {t("sync.mappingsHeading")}
            {mappings.length > 0 && (
              <span className="vx-mono text-vx-ink-soft">({mappings.length})</span>
            )}
          </span>
          {mappings.length > 1 && (
            <SegmentedControl
              value={groupMode}
              onChange={(v) => {
                setGroupMode(v);
                setExpanded({});
                setPinnedDrafts([]);
              }}
              options={[
                { value: "source", label: t("sync.groupBySource") },
                { value: "target", label: t("sync.groupByTarget") },
              ]}
            />
          )}
        </div>
        <div className="flex items-center gap-1">
          {collapsibleKeys.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              icon={
                anyExpanded ? (
                  <ChevronsDownUp className="w-3 h-3" />
                ) : (
                  <ChevronsUpDown className="w-3 h-3" />
                )
              }
              onClick={toggleAll}
            >
              {anyExpanded ? t("sync.collapseAllGroupsBtn") : t("sync.expandAllGroupsBtn")}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon={<Plus className="w-3 h-3" />}
            onClick={() => addRule({ sourcePrefix: "", targetPrefix: "" }, [], true)}
          >
            {t("sync.addMappingBtn")}
          </Button>
        </div>
      </div>

      {groups.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {groups.map((g) => {
            const totalCount =
              g.items.length + g.subGroups.reduce((s, sg) => s + sg.items.length, 0);

            // Draft rows or single-rule groups render cleanly inline without extra fold wrapper
            if (g.isDraft || totalCount === 1) {
              return (
                <div key={g.key} className="flex flex-col gap-1.5">
                  {g.items.map((it) => renderRuleRow(it, false))}
                </div>
              );
            }

            const isOpen = Boolean(expanded[g.key]);
            return (
              <div
                key={g.key}
                className="rounded-[6px] border border-vx-line bg-vx-surface/60 overflow-hidden"
              >
                <div className="px-2.5 py-1.5 flex items-center justify-between gap-2 hover:bg-white/[0.03] transition-colors">
                  <button
                    type="button"
                    onClick={() => toggleKey(g.key)}
                    className="min-w-0 flex-1 flex items-center gap-2 text-left cursor-pointer"
                  >
                    {isOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-vx-ink-muted shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-vx-ink-muted shrink-0" />
                    )}
                    <Folder className="w-3.5 h-3.5 text-vx-studio shrink-0" />
                    <span className="vx-mono text-[11.5px] font-medium text-vx-ink truncate">
                      {g.label}
                    </span>
                    <StatusPill tone="neutral" className="shrink-0">
                      {t("sync.groupRuleCount", { count: totalCount })}
                    </StatusPill>
                    {g.summary && (
                      <span className="vx-mono text-[10.5px] text-vx-ink-muted truncate">
                        {g.summary}
                      </span>
                    )}
                  </button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title={t("sync.addInGroupTitle")}
                    icon={<Plus className="w-3 h-3" />}
                    onClick={() =>
                      addRule(
                        {
                          sourcePrefix: g.quickAddSourcePrefix ?? "",
                          targetPrefix: g.quickAddTargetPrefix ?? "",
                        },
                        [g.key],
                      )
                    }
                  />
                </div>

                {isOpen && (
                  <div className="px-2.5 pb-2.5 pt-1.5 border-t border-vx-line/70 flex flex-col gap-1.5">
                    {g.items.map((it) => renderRuleRow(it, false))}

                    {g.subGroups.map((sg) => {
                      const subOpen = Boolean(expanded[sg.key]);
                      return (
                        <div
                          key={sg.key}
                          className="rounded-[5px] border border-vx-line/80 bg-vx-ground/45 overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() => toggleKey(sg.key)}
                            className="w-full px-2.5 py-1 flex items-center gap-1.5 text-left hover:bg-white/[0.03] cursor-pointer"
                          >
                            {subOpen ? (
                              <ChevronDown className="w-3 h-3 text-vx-ink-muted shrink-0" />
                            ) : (
                              <ChevronRight className="w-3 h-3 text-vx-ink-muted shrink-0" />
                            )}
                            <Folder className="w-3 h-3 text-vx-ink-soft shrink-0" />
                            <span className="vx-mono text-[11px] text-vx-ink-soft truncate">
                              {sg.label}
                            </span>
                            <span className="vx-mono text-[10px] text-vx-ink-muted shrink-0">
                              ({sg.items.length})
                            </span>
                          </button>
                          {subOpen && (
                            <div className="px-2 pb-2 pt-1.5 border-t border-vx-line/60 flex flex-col gap-1.5">
                              {sg.items.map((it) => renderRuleRow(it, false))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
