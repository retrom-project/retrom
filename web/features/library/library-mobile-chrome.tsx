"use client";
import type { Directory, Schema } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { LibraryViewToggle } from "@/components/library-view-toggle";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import type { LibraryViewMode } from "@/lib/use-view-mode";
import type { LibrarySort } from "./api";
import { LibraryDirectoryTree } from "./library-directory-tree";
import { LibraryFilterFields } from "./library-filter-fields";
import type { DirectoryTreeScrollController } from "./use-directory-tree-scroll";
import type { FilterValues } from "./use-library-query";

export function LibrarySheets({
  filtersOpen,
  tabletTreeOpen,
  values,
  directories,
  directoriesLoaded,
  treeScroll,
  tags,
  tagsLoaded,
  onCloseFilters,
  onCloseTabletTree,
  onSheetDirectory,
  onTreeDirectory,
  onAddTag,
  onRemoveTag,
  onAddExcludeTag,
  onRemoveExcludeTag,
  onToggleHideHack,
  onSort,
}: {
  filtersOpen: boolean;
  tabletTreeOpen: boolean;
  values: FilterValues;
  directories: Directory[];
  directoriesLoaded: boolean;
  treeScroll?: DirectoryTreeScrollController;
  tags: Schema<"Tag">[];
  tagsLoaded: boolean;
  onCloseFilters: () => void;
  onCloseTabletTree: () => void;
  onSheetDirectory: (value: string) => void;
  onTreeDirectory: (value: string) => void;
  onAddTag: (id: string) => void;
  onRemoveTag: (id: string) => void;
  onAddExcludeTag: (id: string) => void;
  onRemoveExcludeTag: (id: string) => void;
  onToggleHideHack: () => void;
  onSort: (value: LibrarySort) => void;
}) {
  return (
    <>
      <ResponsiveSheet open={filtersOpen} title="筛选游戏" onClose={onCloseFilters}>
        <div className="library-filter-sheet">
          <LibraryFilterFields
            directory={values.directory}
            tagIds={values.tagIds}
            excludeTagIds={values.excludeTagIds}
            sort={values.sort}
            hasQuery={values.q.trim().length > 0}
            directories={directories}
            directoriesLoaded={directoriesLoaded}
            tags={tags}
            tagsLoaded={tagsLoaded}
            showSelectedChips
            onDirectory={onSheetDirectory}
            onAddTag={onAddTag}
            onRemoveTag={onRemoveTag}
            onAddExcludeTag={onAddExcludeTag}
            onRemoveExcludeTag={onRemoveExcludeTag}
            onToggleHideHack={onToggleHideHack}
            onSort={onSort}
          />
        </div>
        <button className="button" onClick={onCloseFilters}>
          完成筛选
        </button>
      </ResponsiveSheet>
      <ResponsiveSheet
        open={tabletTreeOpen}
        title="游戏目录"
        placement="left"
        onClose={onCloseTabletTree}
      >
        <LibraryDirectoryTree
          directories={directories}
          directoriesLoaded={directoriesLoaded}
          selected={values.directory}
          showHeader={false}
          scrollController={treeScroll}
          onSelect={onTreeDirectory}
        />
      </ResponsiveSheet>
    </>
  );
}

export function MobileScopeBar({
  title,
  total,
  viewMode,
  onViewMode,
  onBack,
}: {
  title: string;
  total?: number;
  viewMode: LibraryViewMode;
  onViewMode: (mode: LibraryViewMode) => void;
  onBack: () => void;
}) {
  return (
    <div className="library-mobile-scope">
      <button type="button" className="library-mobile-back" onClick={onBack}>
        <AppIcon name="arrow-left" />
        <span>全部目录</span>
      </button>
      <div className="library-mobile-scope-title">
        <strong title={title}>{title}</strong>
        {typeof total === "number" ? <small>{total} 款</small> : null}
      </div>
      <LibraryViewToggle mode={viewMode} onChange={onViewMode} />
    </div>
  );
}
