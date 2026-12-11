"use client";
import { useMemo, useState } from "react";
import type { Schema } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { HomePlatformArt } from "@/features/home/home-platform-art";
import { resolveCoreDisplayName, resolvePlatformDisplayName } from "@/lib/runtime-catalog";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { BiosRow, groupBiosByPlatform, needsAttention } from "./bios-row";
import type { BiosPlatformGroup } from "./bios-row";

type QuickFilter = "all" | "attention" | "optional" | "installed";

export function BiosList({
  items,
  catalog,
  onInstall,
  onRemove,
}: {
  items: Schema<"BiosRequirement">[];
  catalog: Schema<"RuntimeCatalog"> | null;
  onInstall: (key: string, file: File) => void;
  onRemove: (key: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [core, setCore] = useState("");
  const [state, setState] = useState("");
  const [required, setRequired] = useState("");
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const availableCores = useMemo(() => {
    const usedIds = new Set(items.flatMap((item) => item.coreIds));
    const list = (catalog?.cores ?? []).filter((entry) => usedIds.has(entry.id));
    if (list.length) {
      return list;
    }
    return [...usedIds].sort().map((id) => ({ id, name: id }));
  }, [items, catalog]);

  const counts = useMemo(() => ({
    total: items.length,
    attention: items.filter((item) => needsAttention(item)).length,
    optional: items.filter((item) => !item.required).length,
    installed: items.filter((item) => item.installed).length,
  }), [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return items.filter((item) => {
      if (quickFilter === "attention" && !needsAttention(item)) { return false; }
      if (quickFilter === "optional" && item.required) { return false; }
      if (quickFilter === "installed" && !item.installed) { return false; }
      if (core && !item.coreIds.includes(core)) { return false; }
      if (state && String(item.installed) !== state) { return false; }
      if (required && String(item.required) !== required) { return false; }
      if (!q) { return true; }
      const hay = [
        item.name,
        item.filename,
        ...item.coreIds,
        ...item.coreIds.map((id) => resolveCoreDisplayName(catalog, id)),
        ...item.platformIds,
        ...item.platformIds.map((id) => resolvePlatformDisplayName(catalog, id)),
      ].join(" ").toLocaleLowerCase();
      return hay.includes(q);
    });
  }, [items, catalog, quickFilter, core, state, required, query]);

  const forceExpand = Boolean(query.trim() || core || state || required || quickFilter !== "all");
  const sections = useMemo(() => {
    const attentionItems = filtered.filter((item) => needsAttention(item));
    const otherItems = filtered.filter((item) => !needsAttention(item));
    const result: { id: string; name: string; items: Schema<"BiosRequirement">[] }[] = [];
    if (quickFilter === "all" || quickFilter === "attention" || attentionItems.length > 0) {
      result.push({ id: "attention", name: "需要处理", items: attentionItems });
    }
    if (quickFilter !== "attention") {
      result.push({ id: "other", name: "已安装与可选项", items: otherItems });
    }
    return result;
  }, [filtered, quickFilter]);

  function toggleQuickFilter(next: QuickFilter) {
    setQuickFilter((current) => (current === next && next !== "all" ? "all" : next));
    setState("");
    setRequired("");
  }

  return (
    <>
      <BiosKpiStrip counts={counts} active={quickFilter} onSelect={toggleQuickFilter} />
      <BiosFilterBar
        query={query}
        core={core}
        state={state}
        required={required}
        cores={availableCores}
        onQuery={setQuery}
        onCore={setCore}
        onState={(value) => { setState(value); setQuickFilter("all"); }}
        onRequired={(value) => { setRequired(value); setQuickFilter("all"); }}
      />
      {sections.map((section) => (
        <BiosSection
          key={section.id}
          sectionId={section.id}
          title={section.name}
          items={section.items}
          catalog={catalog}
          forceExpand={forceExpand}
          expanded={expanded}
          onExpandedChange={setExpanded}
          onInstall={onInstall}
          onRemove={onRemove}
        />
      ))}
    </>
  );
}

function BiosKpiStrip({
  counts,
  active,
  onSelect,
}: {
  counts: { total: number; attention: number; optional: number; installed: number };
  active: QuickFilter;
  onSelect: (next: QuickFilter) => void;
}) {
  const cards: { id: QuickFilter; label: string; value: number; note: string; tone?: string }[] = [
    { id: "all", label: "依赖要求", value: counts.total, note: "运行声明中的共享要求" },
    { id: "attention", label: "需要处理", value: counts.attention, note: "缺失或成员校验未通过", tone: "has-danger" },
    { id: "optional", label: "可选文件", value: counts.optional, note: "以具体运行要求为准", tone: "has-warning" },
    { id: "installed", label: "当前已安装", value: counts.installed, note: "运行时检查内容与身份", tone: "has-success" },
  ];
  return (
    <div className="runtime-kpis" role="group" aria-label="运行依赖概览筛选">
      {cards.map((card) => (
        <button
          key={card.id}
          type="button"
          className={`runtime-kpi-card${card.tone ? ` ${card.tone}` : ""}${active === card.id ? " is-active" : ""}`}
          aria-pressed={active === card.id}
          onClick={() => onSelect(card.id)}
        >
          <small>{card.label}</small>
          <strong>{card.value}</strong>
          <p>{card.note}</p>
        </button>
      ))}
    </div>
  );
}

function BiosFilterBar({
  query,
  core,
  state,
  required,
  cores,
  onQuery,
  onCore,
  onState,
  onRequired,
}: {
  query: string;
  core: string;
  state: string;
  required: string;
  cores: { id: string; name: string }[];
  onQuery: (value: string) => void;
  onCore: (value: string) => void;
  onState: (value: string) => void;
  onRequired: (value: string) => void;
}) {
  const phone = usePhoneLayout();
  const [open, setOpen] = useState(false);
  const activeCount = (core ? 1 : 0) + (state ? 1 : 0) + (required ? 1 : 0);

  const selects = (
    <>
      <label>
        运行核心
        <select aria-label="运行核心" value={core} onChange={(event) => onCore(event.target.value)}>
          <option value="">全部核心</option>
          {cores.map((item) => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </select>
      </label>
      <label>
        文件状态
        <select aria-label="文件状态" value={state} onChange={(event) => onState(event.target.value)}>
          <option value="">所有状态</option>
          <option value="true">已安装</option>
          <option value="false">未安装</option>
        </select>
      </label>
      <label>
        要求类型
        <select aria-label="要求类型" value={required} onChange={(event) => onRequired(event.target.value)}>
          <option value="">全部要求</option>
          <option value="true">必需</option>
          <option value="false">可选</option>
        </select>
      </label>
    </>
  );

  if (phone) {
    return (
      <div className="runtime-toolbar-mobile">
        <div className="runtime-mobile-bar">
          <label className="runtime-search">
            <span className="sr-only">搜索文件或核心</span>
            <span className="search">
              <AppIcon name="search" />
              <input
                type="search"
                value={query}
                onChange={(event) => onQuery(event.target.value)}
                placeholder="搜索文件、平台或核心"
              />
            </span>
          </label>
          <button
            type="button"
            className="button secondary icon-only runtime-mobile-filter-trigger"
            aria-label="筛选运行依赖"
            aria-expanded={open}
            data-filter-count={activeCount > 0 ? String(activeCount) : undefined}
            onClick={() => setOpen((value) => !value)}
          >
            <AppIcon name="filter" />
          </button>
        </div>
        {open ? <div className="panel runtime-mobile-filters">{selects}</div> : null}
      </div>
    );
  }

  return (
    <div className="runtime-toolbar panel">
      <label className="runtime-search">
        搜索文件、平台或核心
        <span className="search">
          <AppIcon name="search" />
          <input
            type="search"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="例如 gba_bios.bin、Saturn 或 mGBA"
          />
        </span>
      </label>
      {selects}
    </div>
  );
}

function BiosSection({
  sectionId,
  title,
  items,
  catalog,
  forceExpand,
  expanded,
  onExpandedChange,
  onInstall,
  onRemove,
}: {
  sectionId: string;
  title: string;
  items: Schema<"BiosRequirement">[];
  catalog: Schema<"RuntimeCatalog"> | null;
  forceExpand: boolean;
  expanded: Record<string, boolean>;
  onExpandedChange: (updater: (current: Record<string, boolean>) => Record<string, boolean>) => void;
  onInstall: (key: string, file: File) => void;
  onRemove: (key: string) => void;
}) {
  const groups = useMemo(() => groupBiosByPlatform(items, catalog), [items, catalog]);
  const defaultOpen = groups.length <= 3 || (forceExpand && (groups.length <= 5 || items.length <= 20));

  function isGroupOpen(group: BiosPlatformGroup) {
    const key = `${sectionId}:${group.id}`;
    return key in expanded ? expanded[key] : defaultOpen;
  }

  const allOpen = groups.length > 0 && groups.every((group) => isGroupOpen(group));

  function toggleAll() {
    const nextState = !allOpen;
    onExpandedChange((current) => {
      const updated = { ...current };
      for (const group of groups) {
        updated[`${sectionId}:${group.id}`] = nextState;
      }
      return updated;
    });
  }

  function toggleOne(groupId: string) {
    const key = `${sectionId}:${groupId}`;
    const currentOpen = key in expanded ? expanded[key] : defaultOpen;
    onExpandedChange((current) => ({ ...current, [key]: !currentOpen }));
  }

  return (
    <section className="runtime-section">
      <div className="runtime-section-heading">
        <div className="runtime-section-title">
          <h2>{title}</h2>
          <span>{items.length} 项{groups.length > 1 ? ` · ${groups.length} 个平台` : ""}</span>
        </div>
        {groups.length > 1 ? (
          <button type="button" className="button secondary runtime-group-toggle-all" onClick={toggleAll}>
            {allOpen ? "收起全部" : "展开全部"}
          </button>
        ) : null}
      </div>
      {!items.length ? (
        <div className="runtime-inline-empty compact">
          <h2>暂无匹配项目</h2>
          <p>可调整搜索条件查看其他运行依赖要求。</p>
        </div>
      ) : (
        <div className="runtime-platform-groups">
          {groups.map((group) => {
            const open = isGroupOpen(group);
            return (
              <div className="runtime-platform-group" key={group.id}>
                <button
                  type="button"
                  className="runtime-platform-group-head"
                  aria-expanded={open}
                  onClick={() => toggleOne(group.id)}
                >
                  <span className="runtime-platform-group-main">
                    <AppIcon name="chevron-down" />
                    <span className="runtime-platform-group-art" aria-hidden="true">
                      <HomePlatformArt platformId={group.platformId} />
                    </span>
                    <strong>{group.label}</strong>
                  </span>
                  <span className="runtime-platform-group-meta">
                    {group.attentionCount > 0 ? <span className="status bad">缺 {group.attentionCount} 项</span> : null}
                    {group.installedCount > 0 ? <span className="status good">已装 {group.installedCount}</span> : null}
                    <small>共 {group.items.length} 项</small>
                  </span>
                </button>
                {open ? (
                  <div className="runtime-list">
                    {group.items.map((item) => (
                      <BiosRow
                        key={item.key}
                        item={item}
                        catalog={catalog}
                        onInstall={onInstall}
                        onRemove={onRemove}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
