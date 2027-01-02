"use client";
import { useCallback, useState } from "react";
import { AppIcon } from "@/components/app-icon";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { SyncedSelect } from "@/components/synced-select";
import type { Directory, Tag } from "@/lib/api/types";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { useSyncedSearch } from "@/lib/use-synced-search";
import type { LibrarySort } from "@/features/library/api";
import type { FilterValues } from "@/features/library/use-library-query";

function isAdminSort(value: string): value is LibrarySort {
  return value === "title" || value === "recent" || value === "relevance";
}

export function AdminGameFilters({
  values,
  total,
  directories,
  directoriesLoaded = false,
  tags,
  tagsLoaded = false,
  onApply,
  disabled,
}: {
  values: FilterValues;
  total: number | undefined;
  directories: Directory[];
  directoriesLoaded?: boolean;
  tags: Tag[];
  tagsLoaded?: boolean;
  onApply: (values: Partial<FilterValues>) => void;
  disabled: boolean;
}) {
  const phone = usePhoneLayout();
  const [sheetOpen, setSheetOpen] = useState(false);
  const commitQuery = useCallback((q: string) => onApply({ q }), [onApply]);
  const search = useSyncedSearch(values.q, commitQuery);
  const hasQuery = values.q.trim().length > 0;
  const defaultSort: LibrarySort = hasQuery ? "relevance" : "title";
  const selectedTag = values.tagIds[0] ?? "";
  const activeCount =
    (values.directory ? 1 : 0) +
    values.tagIds.length +
    values.excludeTagIds.length +
    (values.sort !== defaultSort ? 1 : 0);

  const selects = (
    <>
      <label>
        <span>游戏目录</span>
        <SyncedSelect
          ariaLabel="游戏目录"
          disabled={disabled}
          value={values.directory}
          options={directories}
          loaded={directoriesLoaded}
          emptyLabel="所有目录"
          unavailableLabel="当前目录不可用"
          onChange={(directory) => onApply({ directory })}
        />
      </label>
      <label>
        <span>标签</span>
        <SyncedSelect
          ariaLabel="标签"
          disabled={disabled}
          value={selectedTag}
          options={tags}
          loaded={tagsLoaded}
          emptyLabel="所有标签"
          unavailableLabel="已失效标签"
          onChange={(tagId) => onApply({ tagIds: tagId ? [tagId] : [] })}
        />
      </label>
      <label>
        <span>排列顺序</span>
        <select
          aria-label="排列顺序"
          disabled={disabled}
          value={values.sort}
          onChange={(event) => {
            if (isAdminSort(event.target.value)) {
              onApply({ sort: event.target.value });
            }
          }}
        >
          {hasQuery ? <option value="relevance">相关度</option> : null}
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
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                disabled={disabled}
                aria-label="搜索游戏"
                placeholder="输入游戏名称或标签"
                value={search.draft}
                onChange={(event) => search.setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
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
                  onClick={() =>
                    onApply({
                      directory: "",
                      tagIds: [],
                      excludeTagIds: [],
                      sort: defaultSort,
                      platform: "",
                    })
                  }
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
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            disabled={disabled}
            aria-label="搜索游戏"
            placeholder="输入游戏名称或标签"
            value={search.draft}
            onChange={(event) => search.setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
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
