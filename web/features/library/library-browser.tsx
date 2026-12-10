"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Directory, Schema } from "@/lib/api/types";
import { PageHeader, EmptyState } from "@/components/ui";
import { AppIcon } from "@/components/app-icon";
import { ResourceState } from "@/components/resource-state";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { LetterIndex } from "@/components/letter-index";
import { LibraryViewToggle } from "@/components/library-view-toggle";
import { MobileBackToTop } from "@/components/mobile-back-to-top";
import { WindowedGameCollection } from "@/components/windowed-game-collection";
import type { PageRequest } from "@/lib/use-infinite-resource";
import { useResource } from "@/lib/use-resource";
import { useWindowedResource, type WindowedResource } from "@/lib/use-windowed-resource";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useLibraryTreeCollapsed, useLibraryViewMode, type LibraryViewMode } from "@/lib/use-view-mode";
import { useLetterJump } from "@/lib/use-letter-jump";
import type { TitleLetter } from "@/lib/letter-sections";
import { AdminGameBrowser } from "@/features/games/admin-game-browser";
import { FolderManager } from "@/features/favorites/folder-manager";
import { loadCatalog, loadDirectories, loadGameLetters, loadGames, loadTags } from "./api";
import { GameCard } from "./game-card";
import { GameListRow } from "./game-list-row";
import { LibraryFilterFields } from "./library-filter-fields";
import { LibraryDirectoryCards } from "./library-directory-cards";
import { LibraryDirectoryTree } from "./library-directory-tree";
import { FloatingDirectoryPanel } from "./floating-directory-panel";
import { useLibraryQuery, type FilterValues, type ListFilters } from "./use-library-query";
export type { ListFilters } from "./use-library-query";
import { LibraryToolbar } from "./library-toolbar";

export type LibraryKind = "library" | "favorites" | "admin" | "review";

export function LibraryBrowser({
  kind = "library",
  initial = {},
}: {
  kind?: LibraryKind;
  initial?: ListFilters;
}) {
  return kind === "admin" || kind === "review" ? (
    <AdminGameBrowser kind={kind} initial={initial} />
  ) : (
    <PublicLibraryBrowser kind={kind} initial={initial} />
  );
}

function useSyncedSearch(value: string, onCommit: (next: string) => void) {
  const [sync, setSync] = useState({ synced: value, draft: value });
  if (sync.synced !== value) {
    setSync({ synced: value, draft: value });
  }
  const debounced = useDebouncedValue(sync.draft, 220);
  useEffect(() => {
    if (debounced !== value) {
      onCommit(debounced);
    }
  }, [debounced, value, onCommit]);
  const setDraft = useCallback((draft: string) => {
    setSync((current) => ({ ...current, draft }));
  }, []);
  const reset = useCallback(() => {
    setSync({ synced: "", draft: "" });
  }, []);
  return { draft: sync.draft, setDraft, reset };
}

function useLibraryTaxonomy(directoryId: string, platformId: string) {
  const directories = useResource(loadDirectories);
  const catalog = useResource(loadCatalog);
  const tags = useResource(loadTags);
  const directoryList = directories.data?.items ?? [];
  const tagList = tags.data?.items ?? [];
  const selectedDirectory = directoryList.find((item) => item.id === directoryId);
  const platformName = catalog.data?.platforms.find((item) => item.id === platformId)?.name ?? "";
  const filterError = [directories.error, tags.error, catalog.error].find(Boolean);
  return { directories, directoryList, tagList, selectedDirectory, platformName, filterError };
}

function useLibraryData(
  kind: "library" | "favorites",
  values: FilterValues,
  listEnabled: boolean,
  navRevision: number,
  collectionRef: React.RefObject<HTMLDivElement | null>,
  onOffsetChange: (offset: number) => void,
) {
  const { q, directory, platform, tag, folder, sort } = values;
  const filterParams = useMemo(
    () => buildFilterParams(q, directory, platform, tag, folder, sort),
    [q, directory, platform, tag, folder, sort],
  );
  const gamesLoader = useCallback(
    ({ offset, limit, signal }: PageRequest) =>
      loadGames(kind, { ...filterParams, offset, limit }, signal),
    [kind, filterParams],
  );
  const games = useWindowedResource(gamesLoader, gameKey, values.offset, listEnabled, navRevision);

  const lettersEnabled = listEnabled && sort === "title";
  const letterParams = useMemo(
    () => buildLetterParams(q, directory, platform, tag, folder),
    [q, directory, platform, tag, folder],
  );
  const lettersLoader = useCallback(
    (signal?: AbortSignal) =>
      lettersEnabled ? loadGameLetters(kind, letterParams, signal) : Promise.resolve([]),
    [kind, lettersEnabled, letterParams],
  );
  const lettersResource = useResource(lettersLoader);
  const letters = useMemo(
    () => (lettersEnabled ? (lettersResource.data ?? []) : []),
    [lettersEnabled, lettersResource.data],
  );

  const items = games.data?.items ?? [];
  const jump = useLetterJump({
    enabled: lettersEnabled,
    letters,
    firstItemLetter: items[0]?.titleLetter ?? "",
    base: games.base,
    itemCount: items.length,
    containerRef: collectionRef,
    moveTo: games.moveTo,
    onOffsetChange,
  });

  const taxonomy = useLibraryTaxonomy(directory, platform);
  const showLetterRail = lettersEnabled && letters.length >= 2 && (games.data?.total ?? 0) > 0;
  return { games, letters, showLetterRail, jump, ...taxonomy };
}

function PublicLibraryBrowser({
  kind = "library",
  initial = {},
}: {
  kind?: "library" | "favorites";
  initial?: ListFilters;
}) {
  const { values, update, replaceOffset, currentHref, navRevision } = useLibraryQuery(initial);
  const phone = usePhoneLayout();
  const [viewMode, setViewMode] = useLibraryViewMode();
  const [treeCollapsed, setTreeCollapsed] = useLibraryTreeCollapsed();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [tabletTreeOpen, setTabletTreeOpen] = useState(false);

  const commitQuery = useCallback((q: string) => update({ q }), [update]);
  const search = useSyncedSearch(values.q, commitQuery);
  const showDirectoryLanding = isDirectoryLanding(kind, phone, values);
  const collectionRef = useRef<HTMLDivElement>(null);
  const state = useLibraryData(
    kind,
    values,
    !showDirectoryLanding,
    navRevision,
    collectionRef,
    replaceOffset,
  );

  const showFloatingTree = kind === "library" && !phone && !treeCollapsed;
  const selectDirectory = (directoryId: string, push = false) => {
    setTabletTreeOpen(false);
    update({ directory: directoryId, platform: "", all: false }, true, { push });
  };
  const expandAllDirectories = useCallback(
    () => update({ directory: "", platform: "", all: true }),
    [update],
  );
  const returnToDirectoryLanding = () => {
    search.reset();
    update({ directory: "", platform: "", q: "", tag: "", sort: "title", all: false }, true, { push: true });
  };

  return (
    <div className="page-layout-library">
      <PageHeader
        title={kind === "favorites" ? "我的收藏" : "游戏库"}
        description="按游戏目录、标签与字母索引快速定位想玩的游戏。"
      />
      {kind === "favorites" ? (
        <FolderManager
          selected={values.folder}
          onSelect={(value) => update({ folder: value })}
          onChange={state.games.reload}
        />
      ) : null}
      {showFloatingTree ? (
        <FloatingDirectoryPanel onCollapse={() => setTreeCollapsed(true)}>
          <LibraryDirectoryTree
            directories={state.directoryList}
            selected={values.directory}
            showHeader={false}
            onSelect={(id) => selectDirectory(id, false)}
          />
        </FloatingDirectoryPanel>
      ) : null}
      <div className="library-workspace">
        <div className={`library-main${phone && state.showLetterRail ? " has-letter-rail" : ""}`}>
          {phone && !showDirectoryLanding ? (
            <MobileScopeBar
              title={scopeTitle(state.selectedDirectory, values.q)}
              total={state.games.data?.total}
              viewMode={viewMode}
              onViewMode={setViewMode}
              onBack={returnToDirectoryLanding}
            />
          ) : null}
          <LibraryToolbar
            searchInput={search.draft}
            onSearchChange={search.setDraft}
            onSearchClear={() => {
              search.reset();
              update({ q: "" });
            }}
            directory={values.directory}
            platform={values.platform}
            platformName={state.platformName}
            tag={values.tag}
            sort={values.sort}
            directories={state.directoryList}
            tags={state.tagList}
            viewMode={viewMode}
            onViewMode={setViewMode}
            phone={phone}
            showDirectoryLanding={showDirectoryLanding}
            treeCollapsed={treeCollapsed}
            onExpandTree={() => setTreeCollapsed(false)}
            onOpenTabletTree={() => setTabletTreeOpen(true)}
            onOpenMobileFilters={() => setFiltersOpen(true)}
            mobileFilterCount={countMobileFilters(values)}
            filtersOpen={filtersOpen}
            onDirectory={(value) => selectDirectory(value, false)}
            onClearPlatform={() => update({ platform: "" })}
            canExpandSearch={Boolean(values.q && values.directory)}
            onExpandSearch={expandAllDirectories}
            onTag={(value) => update({ tag: value })}
            onSort={(value) => update({ sort: value })}
            filterError={state.filterError}
          />
          {showDirectoryLanding ? (
            <LibraryDirectoryCards
              directories={state.directoryList}
              loading={state.directories.loading}
              error={state.directories.error}
              onSelectDirectory={(id) => selectDirectory(id, true)}
              onSelectAll={() => update({ all: true, directory: "", platform: "" }, true, { push: true })}
            />
          ) : (
            <LibraryResults
              phone={phone}
              games={state.games}
              letters={state.letters}
              activeLetter={state.jump.activeLetter}
              showLetterRail={state.showLetterRail}
              viewMode={viewMode}
              returnTo={currentHref(state.games.base)}
              collectionRef={collectionRef}
              selectedDirectory={state.selectedDirectory}
              values={values}
              onJump={(offset, letter) => void state.jump.jumpToLetter(offset, letter)}
              onExpandSearch={expandAllDirectories}
            />
          )}
        </div>
      </div>
      <LibrarySheets
        filtersOpen={filtersOpen}
        tabletTreeOpen={tabletTreeOpen}
        values={values}
        directories={state.directoryList}
        tags={state.tagList}
        onCloseFilters={() => setFiltersOpen(false)}
        onCloseTabletTree={() => setTabletTreeOpen(false)}
        onSheetDirectory={(value) => update({ directory: value, platform: "", all: !value })}
        onTreeDirectory={(id) => selectDirectory(id, false)}
        onTag={(value) => update({ tag: value })}
        onSort={(value) => update({ sort: value })}
      />
      <MobileBackToTop enabled={phone} />
    </div>
  );
}

function LibrarySheets({
  filtersOpen,
  tabletTreeOpen,
  values,
  directories,
  tags,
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
  tags: Schema<"Tag">[];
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
            tags={tags}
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

function LibraryResults({
  phone,
  games,
  letters,
  activeLetter,
  showLetterRail,
  viewMode,
  returnTo,
  collectionRef,
  selectedDirectory,
  values,
  onJump,
  onExpandSearch,
}: {
  phone: boolean;
  games: WindowedResource<Schema<"GamePage">>;
  letters: readonly TitleLetter[];
  activeLetter: string;
  showLetterRail: boolean;
  viewMode: LibraryViewMode;
  returnTo: string;
  collectionRef: React.RefObject<HTMLDivElement | null>;
  selectedDirectory: Directory | undefined;
  values: FilterValues;
  onJump: (offset: number, letter: string) => void;
  onExpandSearch: () => void;
}) {
  const canExpand = Boolean(values.q && values.directory);
  return (
    <>
      {!phone && showLetterRail ? (
        <LetterIndex letters={letters} current={activeLetter} variant="horizontal" onPick={onJump} />
      ) : null}
      <ResourceState resource={games}>
        {(data) =>
          data.items.length ? (
            <WindowedGameCollection
              items={data.items}
              total={data.total}
              base={games.base}
              hasMore={games.hasMore}
              loadingMore={games.loadingMore}
              moreError={games.moreError}
              loadMore={games.loadMore}
              viewMode={viewMode}
              gridClassName="library-game-grid"
              listClassName="library-game-list"
              showLetterHeadings={showLetterRail}
              letters={letters}
              containerRef={collectionRef}
              renderItem={(game) =>
                viewMode === "list" ? (
                  <GameListRow key={game.id} game={game} returnTo={returnTo} onChange={games.reload} />
                ) : (
                  <GameCard key={game.id} game={game} returnTo={returnTo} onChange={games.reload} />
                )
              }
            />
          ) : (
            <EmptyState
              title="没有找到游戏"
              description={
                canExpand
                  ? `「${selectedDirectory?.name ?? "当前目录"}」中没有匹配“${values.q}”的游戏。`
                  : "调整搜索与筛选条件后再试。"
              }
              action={
                canExpand ? (
                  <button type="button" className="button secondary" onClick={onExpandSearch}>
                    在全部目录中搜索“{values.q}”
                  </button>
                ) : undefined
              }
            />
          )
        }
      </ResourceState>
      {phone && showLetterRail ? (
        <LetterIndex letters={letters} current={activeLetter} variant="vertical" onPick={onJump} />
      ) : null}
    </>
  );
}

function MobileScopeBar({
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

function buildFilterParams(
  q: string,
  directory: string,
  platform: string,
  tag: string,
  folder: string,
  sort: "title" | "recent",
) {
  return {
    q,
    platformInstanceId: directory || undefined,
    platformId: platform || undefined,
    tagId: tag || undefined,
    folderId: folder && folder !== "unclassified" ? folder : undefined,
    unclassified: folder === "unclassified" || undefined,
    sort,
  };
}

function buildLetterParams(
  q: string,
  directory: string,
  platform: string,
  tag: string,
  folder: string,
) {
  return {
    q: q || undefined,
    platformInstanceId: directory || undefined,
    platformId: platform || undefined,
    tagId: tag || undefined,
    folderId: folder && folder !== "unclassified" ? folder : undefined,
    unclassified: folder === "unclassified" || undefined,
  };
}

function isDirectoryLanding(kind: "library" | "favorites", phone: boolean, values: FilterValues) {
  return (
    kind === "library" &&
    phone &&
    !values.directory &&
    !values.platform &&
    !values.q &&
    !values.tag &&
    !values.all &&
    values.sort === "title" &&
    values.offset === 0
  );
}

function scopeTitle(directory: Directory | undefined, q: string) {
  if (directory) {
    return directory.name;
  }
  if (q) {
    return `搜索“${q}”`;
  }
  return "所有游戏";
}

function countMobileFilters(values: FilterValues) {
  return Number(Boolean(values.tag)) + Number(values.sort !== "title");
}

function gameKey(game: Schema<"Game">) {
  return game.id;
}
