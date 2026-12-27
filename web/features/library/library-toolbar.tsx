"use client";
import { useEffect, useRef } from "react";
import type { Directory, Schema } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { LibraryViewToggle } from "@/components/library-view-toggle";
import type { LibraryViewMode } from "@/lib/use-view-mode";
import { LibraryFilterFields } from "./library-filter-fields";

export function LibraryToolbar({
  searchInput,
  onSearchChange,
  onSearchClear,
  directory,
  platform,
  platformName,
  tag,
  sort,
  directories,
  directoriesLoaded,
  tags,
  tagsLoaded,
  viewMode,
  onViewMode,
  phone,
  showDirectoryLanding,
  treeCollapsed,
  onExpandTree,
  onOpenTabletTree,
  onOpenMobileFilters,
  mobileFilterCount,
  filtersOpen,
  onDirectory,
  onClearPlatform,
  canExpandSearch = false,
  onExpandSearch,
  onTag,
  onSort,
  filterError,
}: {
  searchInput: string;
  onSearchChange: (value: string) => void;
  onSearchClear: () => void;
  directory: string;
  platform: string;
  platformName: string;
  tag: string;
  sort: "title" | "recent";
  directories: Directory[];
  directoriesLoaded?: boolean;
  tags: Schema<"Tag">[];
  tagsLoaded?: boolean;
  viewMode: LibraryViewMode;
  onViewMode: (next: LibraryViewMode) => void;
  phone: boolean;
  showDirectoryLanding: boolean;
  treeCollapsed: boolean;
  onExpandTree: () => void;
  onOpenTabletTree: () => void;
  onOpenMobileFilters: () => void;
  mobileFilterCount: number;
  filtersOpen: boolean;
  onDirectory: (value: string) => void;
  onClearPlatform: () => void;
  canExpandSearch?: boolean;
  onExpandSearch?: () => void;
  onTag: (value: string) => void;
  onSort: (value: "title" | "recent") => void;
  filterError?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (phone) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [phone]);

  const activeDirectory = directories.find((item) => item.id === directory);

  return (
    <div className="library-toolbar">
      <div className="library-tool-row">
        {!phone && treeCollapsed ? (
          <button
            type="button"
            className="button secondary library-tree-expand-trigger"
            aria-label="展开目录树"
            onClick={onExpandTree}
          >
            <AppIcon name="folder" />
            <span>{activeDirectory?.name ?? "游戏目录"}</span>
          </button>
        ) : null}
        {!phone ? (
          <button
            type="button"
            className="button secondary library-tablet-tree-trigger"
            aria-label="选择游戏目录"
            onClick={onOpenTabletTree}
          >
            <AppIcon name="folder" />
            <span>{activeDirectory?.name ?? "全部目录"}</span>
          </button>
        ) : null}
        <label className="library-search">
          <AppIcon name="search" />
          <input
            ref={inputRef}
            type="search"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            value={searchInput}
            aria-label="搜索游戏"
            placeholder={
              activeDirectory && !showDirectoryLanding
                ? `在「${activeDirectory.name}」中搜索…`
                : "搜索游戏名称…"
            }
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
          />
          {searchInput ? (
            <button
              type="button"
              className="library-search-clear"
              aria-label="清空搜索"
              onClick={onSearchClear}
            >
              <AppIcon name="x" />
            </button>
          ) : null}
        </label>
        <div className="library-desktop-filter">
          <LibraryFilterFields
            directory={directory}
            tag={tag}
            sort={sort}
            directories={directories}
            directoriesLoaded={directoriesLoaded}
            tags={tags}
            tagsLoaded={tagsLoaded}
            showDirectory={false}
            onDirectory={onDirectory}
            onTag={onTag}
            onSort={onSort}
          />
          <LibraryViewToggle mode={viewMode} onChange={onViewMode} />
        </div>
        <button
          type="button"
          className="button secondary library-mobile-filter-trigger"
          aria-label="筛选游戏"
          aria-expanded={filtersOpen}
          data-filter-count={mobileFilterCount > 0 ? String(mobileFilterCount) : undefined}
          onClick={onOpenMobileFilters}
        >
          <AppIcon name="filter" />
        </button>
      </div>
      <LibraryActiveChips
        platform={platform}
        platformName={platformName}
        searchInput={searchInput}
        canExpandSearch={canExpandSearch}
        onClearPlatform={onClearPlatform}
        onExpandSearch={onExpandSearch}
      />
      {filterError ? <p role="alert">{filterError}</p> : null}
    </div>
  );
}

function LibraryActiveChips({
  platform,
  platformName,
  searchInput,
  canExpandSearch,
  onClearPlatform,
  onExpandSearch,
}: {
  platform: string;
  platformName: string;
  searchInput: string;
  canExpandSearch: boolean;
  onClearPlatform: () => void;
  onExpandSearch?: () => void;
}) {
  const showExpand = canExpandSearch && Boolean(onExpandSearch);
  if (!platform && !showExpand) {
    return null;
  }
  return (
    <div className="library-active-chips">
      {platform ? (
        <span className="library-active-chip">
          平台：{platformName || platform}
          <button type="button" aria-label="清除平台筛选" onClick={onClearPlatform}>
            <AppIcon name="x" />
          </button>
        </span>
      ) : null}
      {showExpand ? (
        <button type="button" className="library-expand-search" onClick={onExpandSearch}>
          在全部目录中搜“{searchInput}”
        </button>
      ) : null}
    </div>
  );
}
