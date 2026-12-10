"use client";
import { useState } from "react";
import { AppIcon } from "@/components/app-icon";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { SaveGameFilter } from "./save-game-filter";
export type SaveFiltersValue = {
  q: string;
  gameId: string;
  kind: "" | "checkpoint" | "game_save";
  sort: "recent" | "title";
};
export function SaveFilters({
  value,
  total,
  onChange,
}: {
  value: SaveFiltersValue;
  total: number | undefined;
  onChange: (value: SaveFiltersValue) => void;
}) {
  const phone = usePhoneLayout();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeCount = (value.gameId ? 1 : 0) + (value.kind ? 1 : 0) + (value.sort !== "recent" ? 1 : 0);
  const resetFilters = () => onChange({ q: value.q, gameId: "", kind: "", sort: "recent" });

  if (phone) {
    return (
      <section className="save-library-toolbar is-phone" aria-label="筛选存档">
        <div className="save-mobile-bar">
          <label className="save-library-search">
            <span>
              <AppIcon name="search" />
              <input
                type="search"
                value={value.q}
                aria-label="搜索存档"
                placeholder="搜索游戏或存档名称"
                onChange={(event) => onChange({ ...value, q: event.target.value })}
              />
            </span>
          </label>
          <button
            type="button"
            className="button secondary icon-only save-mobile-filter-trigger"
            aria-label="筛选存档"
            aria-expanded={filtersOpen}
            data-filter-count={activeCount > 0 ? String(activeCount) : undefined}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <AppIcon name="filter" />
          </button>
        </div>
        {filtersOpen ? (
          <div className="panel save-mobile-filters">
            <SaveGameFilter
              gameId={value.gameId}
              onChange={(gameId) => onChange({ ...value, gameId })}
            />
            <div className="save-mobile-filter-pair">
              <SaveKindSelect value={value} onChange={onChange} />
              <SaveSortSelect value={value} onChange={onChange} />
            </div>
          </div>
        ) : null}
        <div className="save-mobile-meta">
          <p>当前共 <strong>{total ?? "—"}</strong> 份</p>
          {activeCount > 0 ? (
            <button type="button" className="save-filter-reset" onClick={resetFilters}>
              重置筛选
            </button>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <section className="save-library-toolbar" aria-label="筛选存档">
      <label className="save-library-search">
        <span>搜索</span>
        <span>
          <AppIcon name="search" />
          <input
            type="search"
            value={value.q}
            aria-label="搜索存档"
            placeholder="搜索游戏或存档名称"
            onChange={(event) => onChange({ ...value, q: event.target.value })}
          />
        </span>
      </label>
      <SaveGameFilter
        gameId={value.gameId}
        onChange={(gameId) => onChange({ ...value, gameId })}
      />
      <SaveKindSelect value={value} onChange={onChange} />
      <SaveSortSelect value={value} onChange={onChange} />
      <div className="save-library-count">
        <p>当前共 <strong>{total ?? "—"}</strong> 份</p>
        {activeCount > 0 ? (
          <button type="button" className="save-filter-reset" onClick={resetFilters}>
            重置
          </button>
        ) : null}
      </div>
    </section>
  );
}

function SaveKindSelect({
  value,
  onChange,
}: {
  value: SaveFiltersValue;
  onChange: (value: SaveFiltersValue) => void;
}) {
  return (
    <label>
      <span>存档类型</span>
      <select
        value={value.kind}
        onChange={(event) =>
          onChange({ ...value, kind: saveKind(event.target.value) })
        }
      >
        <option value="">全部类型</option>
        <option value="checkpoint">即时存档</option>
        <option value="game_save">游戏内存档</option>
      </select>
    </label>
  );
}

function SaveSortSelect({
  value,
  onChange,
}: {
  value: SaveFiltersValue;
  onChange: (value: SaveFiltersValue) => void;
}) {
  return (
    <label>
      <span>排列</span>
      <select
        value={value.sort}
        onChange={(event) =>
          onChange({
            ...value,
            sort: event.target.value === "title" ? "title" : "recent",
          })
        }
      >
        <option value="recent">最近保存优先</option>
        <option value="title">游戏名称</option>
      </select>
    </label>
  );
}

function saveKind(value: string): SaveFiltersValue["kind"] {
  return value === "game_save" || value === "checkpoint" ? value : "";
}
