"use client";
import { useEffect, useRef, type RefObject } from "react";
import type { Directory, Schema } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { LibraryViewToggle } from "@/components/library-view-toggle";
import type { LibraryViewMode } from "@/lib/use-view-mode";
import type { LibrarySort } from "./api";
import { LibraryFilterFields, TagFilterChipItems } from "./library-filter-fields";
import {
  ProgressiveSearchField,
  ProgressiveSearchStatusChips,
} from "./search-bar-controls";

function useSlashSearchShortcut(
  phone: boolean,
  inputRef: RefObject<HTMLInputElement | null>,
) {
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
  }, [phone, inputRef]);
}

function LibraryDirectoryTriggers({
  phone,
  treeCollapsed,
  activeDirectoryName,
  onExpandTree,
  onOpenTabletTree,
}: {
  phone: boolean;
  treeCollapsed: boolean;
  activeDirectoryName?: string;
  onExpandTree: () => void;
  onOpenTabletTree: () => void;
}) {
  if (phone) {
    return null;
  }
  return (
    <>
      {treeCollapsed ? (
        <button
          type="button"
          className="button secondary library-tree-expand-trigger"
          aria-label="展开目录树"
          onClick={onExpandTree}
        >
          <AppIcon name="folder" />
          <span>{activeDirectoryName ?? "游戏目录"}</span>
        </button>
      ) : null}
      <button
        type="button"
        className="button secondary library-tablet-tree-trigger"
        aria-label="选择游戏目录"
        onClick={onOpenTabletTree}
      >
        <AppIcon name="folder" />
        <span>{activeDirectoryName ?? "全部目录"}</span>
      </button>
    </>
  );
}

export function LibraryToolbar(props: {
  searchInput: string;
  committedQuery: string;
  onSearchChange: (value: string) => void;
  onSearchSubmit: () => void;
  onSearchClear: () => void;
  showAiButton?: boolean;
  aiActive?: boolean;
  showHybridChip?: boolean;
  showDegradedNotice?: boolean;
  onSwitchLexical?: () => void;
  directory: string;
  platform: string;
  platformName: string;
  tagIds: string[];
  excludeTagIds: string[];
  sort: LibrarySort;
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
  onAddTag: (id: string) => void;
  onRemoveTag: (id: string) => void;
  onAddExcludeTag: (id: string) => void;
  onRemoveExcludeTag: (id: string) => void;
  onToggleHideHack: () => void;
  onSort: (value: LibrarySort) => void;
  filterError?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useSlashSearchShortcut(props.phone, inputRef);

  const activeDirectory = props.directories.find((item) => item.id === props.directory);
  const placeholder =
    activeDirectory && !props.showDirectoryLanding
      ? `在「${activeDirectory.name}」中搜索…`
      : "搜索标题、拼音、厂商、简介…";

  return (
    <div className="library-toolbar">
      <div className="library-tool-row">
        <LibraryDirectoryTriggers
          phone={props.phone}
          treeCollapsed={props.treeCollapsed}
          activeDirectoryName={activeDirectory?.name}
          onExpandTree={props.onExpandTree}
          onOpenTabletTree={props.onOpenTabletTree}
        />
        <label className="library-search">
          <ProgressiveSearchField
            inputRef={inputRef}
            value={props.searchInput}
            ariaLabel="搜索游戏"
            placeholder={placeholder}
            showAiButton={Boolean(props.showAiButton)}
            aiActive={Boolean(props.aiActive)}
            onChange={props.onSearchChange}
            onSubmit={props.onSearchSubmit}
            onClear={props.onSearchClear}
          />
        </label>
        <div className="library-desktop-filter">
          <LibraryFilterFields
            directory={props.directory}
            tagIds={props.tagIds}
            excludeTagIds={props.excludeTagIds}
            sort={props.sort}
            hasQuery={props.committedQuery.trim().length > 0}
            directories={props.directories}
            directoriesLoaded={props.directoriesLoaded}
            tags={props.tags}
            tagsLoaded={props.tagsLoaded}
            showDirectory={false}
            onDirectory={props.onDirectory}
            onAddTag={props.onAddTag}
            onRemoveTag={props.onRemoveTag}
            onAddExcludeTag={props.onAddExcludeTag}
            onRemoveExcludeTag={props.onRemoveExcludeTag}
            onToggleHideHack={props.onToggleHideHack}
            onSort={props.onSort}
          />
          <LibraryViewToggle mode={props.viewMode} onChange={props.onViewMode} />
        </div>
        <button
          type="button"
          className="button secondary library-mobile-filter-trigger"
          aria-label="筛选游戏"
          aria-expanded={props.filtersOpen}
          data-filter-count={props.mobileFilterCount > 0 ? String(props.mobileFilterCount) : undefined}
          onClick={props.onOpenMobileFilters}
        >
          <AppIcon name="filter" />
        </button>
      </div>
      <LibraryActiveChips
        platform={props.platform}
        platformName={props.platformName}
        tagIds={props.tagIds}
        excludeTagIds={props.excludeTagIds}
        tags={props.tags}
        tagsLoaded={Boolean(props.tagsLoaded)}
        searchInput={props.searchInput}
        canExpandSearch={Boolean(props.canExpandSearch)}
        showHybridChip={Boolean(props.showHybridChip)}
        showDegradedNotice={Boolean(props.showDegradedNotice)}
        onSwitchLexical={props.onSwitchLexical}
        onClearPlatform={props.onClearPlatform}
        onRemoveTag={props.onRemoveTag}
        onRemoveExcludeTag={props.onRemoveExcludeTag}
        onExpandSearch={props.onExpandSearch}
      />
      {props.filterError ? <p role="alert">{props.filterError}</p> : null}
    </div>
  );
}

function LibraryActiveChips({
  platform,
  platformName,
  tagIds,
  excludeTagIds,
  tags,
  tagsLoaded,
  searchInput,
  canExpandSearch,
  showHybridChip,
  showDegradedNotice,
  onSwitchLexical,
  onClearPlatform,
  onRemoveTag,
  onRemoveExcludeTag,
  onExpandSearch,
}: {
  platform: string;
  platformName: string;
  tagIds: string[];
  excludeTagIds: string[];
  tags: Schema<"Tag">[];
  tagsLoaded: boolean;
  searchInput: string;
  canExpandSearch: boolean;
  showHybridChip: boolean;
  showDegradedNotice: boolean;
  onSwitchLexical?: () => void;
  onClearPlatform: () => void;
  onRemoveTag: (id: string) => void;
  onRemoveExcludeTag: (id: string) => void;
  onExpandSearch?: () => void;
}) {
  const showExpand = canExpandSearch && Boolean(onExpandSearch);
  if (
    !platform &&
    !showExpand &&
    tagIds.length === 0 &&
    excludeTagIds.length === 0 &&
    !showHybridChip &&
    !showDegradedNotice
  ) {
    return null;
  }
  return (
    <div className="library-active-chips">
      <ProgressiveSearchStatusChips
        showHybridChip={showHybridChip}
        showDegradedNotice={showDegradedNotice}
        onSwitchLexical={onSwitchLexical}
      />
      {platform ? (
        <span className="library-active-chip">
          平台：{platformName || platform}
          <button type="button" aria-label="清除平台筛选" onClick={onClearPlatform}>
            <AppIcon name="x" />
          </button>
        </span>
      ) : null}
      <TagFilterChipItems
        tagIds={tagIds}
        excludeTagIds={excludeTagIds}
        tags={tags}
        tagsLoaded={tagsLoaded}
        includePrefix="标签"
        onRemoveTag={onRemoveTag}
        onRemoveExcludeTag={onRemoveExcludeTag}
      />
      {showExpand ? (
        <button type="button" className="library-expand-search" onClick={onExpandSearch}>
          在全部目录中搜“{searchInput}”
        </button>
      ) : null}
    </div>
  );
}
