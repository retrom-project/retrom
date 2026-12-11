"use client";
import { useCallback, useState } from "react";
import { AppIcon } from "@/components/app-icon";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import type { Directory, Tag } from "@/lib/api/types";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { useSyncedSearch } from "@/lib/use-synced-search";
import type { FilterValues } from "@/features/library/use-library-query";

export function AdminGameFilters({
  values,
  total,
  directories,
  tags,
  onApply,
  disabled,
}: {
  values: FilterValues;
  total: number | undefined;
  directories: Directory[];
  tags: Tag[];
  onApply: (values: Partial<FilterValues>) => void;
  disabled: boolean;
}) {
  const phone = usePhoneLayout();
  const [sheetOpen, setSheetOpen] = useState(false);
  const commitQuery = useCallback((q: string) => onApply({ q }), [onApply]);
  const search = useSyncedSearch(values.q, commitQuery);
  const activeCount = (values.directory ? 1 : 0) + (values.tag ? 1 : 0) + (values.sort !== "title" ? 1 : 0);

  const selects = (
    <>
      <label>
        <span>游戏目录</span>
        <select
          aria-label="游戏目录"
          disabled={disabled}
          value={values.directory}
          onChange={(event) => onApply({ directory: event.target.value })}
        >
          <option value="">所有目录</option>
          {directories.map((directory) => (
            <option key={directory.id} value={directory.id}>{directory.name}</option>
          ))}
        </select>
      </label>
      <label>
        <span>标签</span>
        <select
          aria-label="标签"
          disabled={disabled}
          value={values.tag}
          onChange={(event) => onApply({ tag: event.target.value })}
        >
          <option value="">所有标签</option>
          {tags.map((tag) => (
            <option key={tag.id} value={tag.id}>{tag.name}</option>
          ))}
        </select>
      </label>
      <label>
        <span>排列顺序</span>
        <select
          aria-label="排列顺序"
          disabled={disabled}
          value={values.sort}
          onChange={(event) => onApply({ sort: event.target.value === "recent" ? "recent" : "title" })}
        >
          <option value="title">名称排序</option>
          <option value="recent">最近游玩</option>
        </select>
      </label>
    </>
  );

  if (phone) {
    return (
      <div className="admin-game-toolbar-mobile">
        <div className="admin-game-mobile-bar">
          <label className="admin-game-search">
            <span className="sr-only">搜索游戏</span>
            <span>
              <AppIcon name="search" />
              <input
                type="search"
                disabled={disabled}
                aria-label="搜索游戏"
                placeholder="输入游戏名称或标签"
                value={search.draft}
                onChange={(event) => search.setDraft(event.target.value)}
              />
            </span>
          </label>
          <button
            type="button"
            className="button secondary icon-only admin-mobile-filter-trigger"
            disabled={disabled}
            aria-label="筛选游戏"
            aria-expanded={sheetOpen}
            data-filter-count={activeCount > 0 ? String(activeCount) : undefined}
            onClick={() => setSheetOpen(true)}
          >
            <AppIcon name="filter" />
          </button>
        </div>
        <div className="admin-game-mobile-meta">
          <p>共 <strong>{total ?? "—"}</strong> 款游戏</p>
        </div>
        <ResponsiveSheet
          open={sheetOpen}
          title="筛选游戏"
          description="按目录、标签和排序缩小列表范围。"
          onClose={() => setSheetOpen(false)}
        >
          <div className="admin-game-mobile-sheet-fields">
            {selects}
            <div className="admin-game-mobile-sheet-actions">
              {activeCount > 0 ? (
                <button
                  type="button"
                  className="button secondary"
                  disabled={disabled}
                  onClick={() => onApply({ directory: "", tag: "", sort: "title", platform: "" })}
                >
                  清除筛选
                </button>
              ) : null}
              <button type="button" className="button" onClick={() => setSheetOpen(false)}>
                完成筛选
              </button>
            </div>
          </div>
        </ResponsiveSheet>
      </div>
    );
  }

  return (
    <div className="admin-game-toolbar">
      <label className="admin-game-search">
        <span>搜索游戏</span>
        <span>
          <AppIcon name="search" />
          <input
            type="search"
            disabled={disabled}
            aria-label="搜索游戏"
            placeholder="输入游戏名称或标签"
            value={search.draft}
            onChange={(event) => search.setDraft(event.target.value)}
          />
        </span>
      </label>
      {selects}
      <div className="admin-game-count">
        <p>共 <strong>{total ?? "—"}</strong> 款</p>
      </div>
    </div>
  );
}
