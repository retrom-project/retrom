"use client";
import type { Directory, Schema } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { LibraryViewToggle } from "@/components/library-view-toggle";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import type { LibraryViewMode } from "@/lib/use-view-mode";
import { LibraryDirectoryTree } from "./library-directory-tree";
import { LibraryFilterFields } from "./library-filter-fields";
import type { FilterValues } from "./use-library-query";

export function LibrarySheets({
  filtersOpen,
  tabletTreeOpen,
  values,
  directories,
  directoriesLoaded,
  tags,
  tagsLoaded,
  onCloseFilters,
  onCloseTabletTree,
  onSheetDirectory,
  onTreeDirectory,
  onTag,
  onSort,
}: {
  filtersOpen: boolean;
  tabletTreeOpen: boolean;
  values: FilterValues;
  directories: Directory[];
  directoriesLoaded: boolean;
  tags: Schema<"Tag">[];
  tagsLoaded: boolean;
  onCloseFilters: () => void;
  onCloseTabletTree: () => void;
  onSheetDirectory: (value: string) => void;
  onTreeDirectory: (value: string) => void;
  onTag: (value: string) => void;
  onSort: (value: "title" | "recent") => void;
}) {
  return (
    <>
      <ResponsiveSheet open={filtersOpen} title="筛选游戏" onClose={onCloseFilters}>
        <div className="library-filter-sheet">
          <LibraryFilterFields
            directory={values.directory}
            tag={values.tag}
            sort={values.sort}
            directories={directories}
            directoriesLoaded={directoriesLoaded}
            tags={tags}
            tagsLoaded={tagsLoaded}
            onDirectory={onSheetDirectory}
            onTag={onTag}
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
          selected={values.directory}
          showHeader={false}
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
