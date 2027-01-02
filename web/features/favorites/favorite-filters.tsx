import type { ReactNode } from "react";
import { LibraryViewToggle } from "@/components/library-view-toggle";
import type { LibrarySort } from "@/features/library/api";
import {
  ProgressiveSearchField,
  ProgressiveSearchStatusChips,
} from "@/features/library/search-bar-controls";
import type { LibraryViewMode } from "@/lib/use-view-mode";

function isFavoriteSort(value: string): value is LibrarySort {
  return value === "title" || value === "recent" || value === "relevance";
}

export function FavoriteFilters({
  phone,
  query,
  hasQuery,
  sort,
  selecting,
  viewMode,
  folderTrigger,
  showAiButton = false,
  aiActive = false,
  showHybridChip = false,
  showDegradedNotice = false,
  onQuery,
  onSearchSubmit,
  onSearchClear,
  onSwitchLexical,
  onSort,
  onViewMode,
  onToggle,
}: {
  phone: boolean;
  query: string;
  hasQuery: boolean;
  sort: LibrarySort;
  selecting: boolean;
  viewMode: LibraryViewMode;
  folderTrigger?: ReactNode;
  showAiButton?: boolean;
  aiActive?: boolean;
  showHybridChip?: boolean;
  showDegradedNotice?: boolean;
  onQuery: (value: string) => void;
  onSearchSubmit: () => void;
  onSearchClear: () => void;
  onSwitchLexical: () => void;
  onSort: (value: LibrarySort) => void;
  onViewMode: (value: LibraryViewMode) => void;
  onToggle: () => void;
}) {
  const searchShell = (
    <span className="favorite-search">
      <ProgressiveSearchField
        value={query}
        ariaLabel="搜索收藏"
        placeholder="搜索标题、拼音、厂商、简介…"
        showAiButton={showAiButton}
        aiActive={aiActive}
        onChange={onQuery}
        onSubmit={onSearchSubmit}
        onClear={onSearchClear}
      />
    </span>
  );

  const sortSelect = (
    <select
      aria-label="排序方式"
      value={sort}
      onChange={(event) => {
        if (isFavoriteSort(event.target.value)) {
          onSort(event.target.value);
        }
      }}
    >
      {hasQuery ? <option value="relevance">相关度</option> : null}
      <option value="recent">最近游玩</option>
      <option value="title">游戏名称</option>
    </select>
  );

  const statusChips =
    showHybridChip || showDegradedNotice ? (
      <div className="library-active-chips favorite-search-chips">
        <ProgressiveSearchStatusChips
          showHybridChip={showHybridChip}
          showDegradedNotice={showDegradedNotice}
          onSwitchLexical={onSwitchLexical}
        />
      </div>
    ) : null;

  if (phone) {
    return (
      <div className="favorite-toolbar is-phone">
        <div className="favorite-mobile-row">
          <label className="favorite-mobile-search">
            <span className="sr-only">搜索收藏</span>
            {searchShell}
          </label>
          <LibraryViewToggle mode={viewMode} onChange={onViewMode} />
        </div>
        <div className="favorite-mobile-controls">
          {folderTrigger}
          <label className="favorite-mobile-sort">
            <span className="sr-only">排序方式</span>
            {sortSelect}
          </label>
          <button type="button" className="button secondary" onClick={onToggle}>
            {selecting ? "结束整理" : "批量整理"}
          </button>
        </div>
        {statusChips}
      </div>
    );
  }

  return (
    <div className="favorite-toolbar">
      {folderTrigger ? (
        <div className="favorite-toolbar-folder">
          <span>收藏夹</span>
          {folderTrigger}
        </div>
      ) : null}
      <label className="favorite-toolbar-search">
        搜索收藏
        {searchShell}
      </label>
      <label className="favorite-toolbar-sort">
        排序方式
        {sortSelect}
      </label>
      <div className="favorite-toolbar-actions">
        <LibraryViewToggle mode={viewMode} onChange={onViewMode} />
        <button type="button" className="button secondary" onClick={onToggle}>
          {selecting ? "结束整理" : "批量整理"}
        </button>
      </div>
      {statusChips}
    </div>
  );
}
