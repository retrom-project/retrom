import type { ReactNode } from "react";
import { AppIcon } from "@/components/app-icon";
import { LibraryViewToggle } from "@/components/library-view-toggle";
import type { LibraryViewMode } from "@/lib/use-view-mode";

export function FavoriteFilters({
  phone,
  query,
  sort,
  selecting,
  viewMode,
  folderTrigger,
  onQuery,
  onSort,
  onViewMode,
  onToggle,
}: {
  phone: boolean;
  query: string;
  sort: "title" | "recent";
  selecting: boolean;
  viewMode: LibraryViewMode;
  folderTrigger?: ReactNode;
  onQuery: (value: string) => void;
  onSort: (value: "title" | "recent") => void;
  onViewMode: (value: LibraryViewMode) => void;
  onToggle: () => void;
}) {
  const searchShell = (
    <span className="favorite-search">
      <AppIcon name="search" />
      <input
        type="search"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        aria-label="搜索收藏"
        placeholder="输入游戏标题"
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur();
          }
        }}
      />
      {query ? (
        <button
          type="button"
          className="library-search-clear"
          aria-label="清空搜索"
          onClick={() => onQuery("")}
        >
          <AppIcon name="x" />
        </button>
      ) : null}
    </span>
  );

  const sortSelect = (
    <select
      value={sort}
      onChange={(event) =>
        onSort(event.target.value === "title" ? "title" : "recent")
      }
    >
      <option value="recent">最近游玩</option>
      <option value="title">游戏名称</option>
    </select>
  );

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
    </div>
  );
}
