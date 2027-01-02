"use client";
import { useCallback, useMemo, useRef, useState } from "react";
import type { Directory, Schema } from "@/lib/api/types";
import { PageHeader } from "@/components/ui";
import { MobileBackToTop } from "@/components/mobile-back-to-top";
import { MobilePullToRefresh } from "@/components/mobile-pull-to-refresh";
import type { PageRequest } from "@/lib/use-infinite-resource";
import { useResource } from "@/lib/use-resource";
import {
  getCachedDirectories,
  getCachedTags,
  setCachedDirectories,
  setCachedTags,
} from "@/lib/view-cache";
import { useWindowedResource } from "@/lib/use-windowed-resource";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { useLibraryTreeCollapsed, useLibraryViewMode, type LibraryViewMode } from "@/lib/use-view-mode";
import { useLetterJump } from "@/lib/use-letter-jump";
import {
  useDirectoryLandingScroll,
  useListScrollRestoreSync,
  useListScrollRestoreTarget,
} from "@/lib/use-list-scroll-restore";
import { shouldShowLetterIndex } from "@/lib/letter-sections";
import { AdminGameBrowser } from "@/features/games/admin-game-browser";
import { FolderManager } from "@/features/favorites/folder-manager";
import {
  loadCatalog,
  loadDirectories,
  loadGameLetters,
  loadGames,
  loadTags,
  type LibrarySort,
} from "./api";
import { LibraryDirectoryCards } from "./library-directory-cards";
import { LibraryDirectoryTree } from "./library-directory-tree";
import { FloatingDirectoryPanel } from "./floating-directory-panel";
import {
  useLibraryDirectoryTreeScroll,
  type DirectoryTreeScrollController,
} from "./use-directory-tree-scroll";
import { findHackTag } from "./library-filter-fields";
import { LibrarySheets, MobileScopeBar } from "./library-mobile-chrome";
import { LibraryResults } from "./library-results";
import {
  MAX_TAG_FILTERS,
  isDirectoryLanding,
  leavesDirectoryLanding,
  useLibraryQuery,
  type FilterValues,
  type LibrarySearchMode,
  type ListFilters,
} from "./use-library-query";
export type { ListFilters } from "./use-library-query";
import { useProgressiveSearch } from "./use-progressive-search";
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

function useLibraryTaxonomy(directoryId: string, platformId: string) {
  const directories = useResource(loadDirectories, {
    initialData: getCachedDirectories(),
    onSuccess: setCachedDirectories,
  });
  const catalogLoader = useCallback(
    () => (platformId ? loadCatalog() : Promise.resolve(null)),
    [platformId],
  );
  const catalog = useResource(catalogLoader);
  const tags = useResource(loadTags, {
    initialData: getCachedTags(),
    onSuccess: setCachedTags,
  });
  const directoryList = directories.data?.items ?? [];
  const tagList = tags.data?.items ?? [];
  const selectedDirectory = directoryList.find((item) => item.id === directoryId);
  const platformName = catalog.data?.platforms.find((item) => item.id === platformId)?.name ?? "";
  const filterError = [directories.error, tags.error, platformId ? catalog.error : ""].find(Boolean);
  return {
    directories,
    tags,
    directoryList,
    directoriesLoaded: directories.data !== null,
    tagList,
    tagsLoaded: tags.data !== null,
    selectedDirectory,
    platformName,
    filterError,
  };
}

function useLibraryData(
  kind: "library" | "favorites",
  values: FilterValues,
  listEnabled: boolean,
  navRevision: number,
  viewMode: LibraryViewMode,
  currentHref: (offsetOverride?: number) => string,
  collectionRef: React.RefObject<HTMLDivElement | null>,
  onOffsetChange: (offset: number) => void,
) {
  const { q, directory, platform, tagIds, excludeTagIds, searchMode, folder, sort } = values;
  const restore = useListScrollRestoreTarget<Schema<"GamePage">>(currentHref(values.offset), listEnabled);
  const treeScroll = useLibraryDirectoryTreeScroll(restore.restoreTarget?.directoryTree ?? null);
  const filterParams = useMemo(
    () => buildFilterParams(q, directory, platform, tagIds, excludeTagIds, searchMode, folder, sort),
    [q, directory, platform, tagIds, excludeTagIds, searchMode, folder, sort],
  );
  const gamesLoader = useCallback(
    ({ offset, limit, signal }: PageRequest) =>
      loadGames(kind, { ...filterParams, offset, limit }, signal),
    [kind, filterParams],
  );
  const games = useWindowedResource(
    gamesLoader,
    gameKey,
    values.offset,
    listEnabled,
    navRevision,
    restore.windowRestore,
  );

  const lettersEnabled = listEnabled && sort === "title";
  const letterParams = useMemo(
    () => buildLetterParams(q, directory, platform, tagIds, excludeTagIds, folder),
    [q, directory, platform, tagIds, excludeTagIds, folder],
  );
  const lettersLoader = useCallback(
    (signal?: AbortSignal) =>
      lettersEnabled ? loadGameLetters(kind, letterParams, signal) : Promise.resolve([]),
    [kind, lettersEnabled, letterParams],
  );
  const lettersResource = useResource(lettersLoader);
  const letters = useMemo(
    () => (lettersEnabled ? (lettersResource.data ?? restore.initialLetters ?? []) : []),
    [lettersEnabled, lettersResource.data, restore.initialLetters],
  );

  const lettersPending =
    lettersEnabled && lettersResource.loading && restore.initialLetters === null;
  const captureBeforeNavigate = useListScrollRestoreSync({
    restoreTarget: restore.restoreTarget,
    href: currentHref(games.base),
    viewMode,
    enabled: listEnabled,
    page: games.data,
    letters,
    captureDirectoryTree: treeScroll.capture,
    loading: games.loading || lettersPending,
    containerRef: collectionRef,
  });

  const items = games.data?.items ?? [];
  const showLetterRail = shouldShowLetterIndex(lettersEnabled, letters, games.data?.total ?? 0);
  const jump = useLetterJump({
    enabled: showLetterRail,
    letters,
    firstItemLetter: items[0]?.titleLetter ?? "",
    base: games.base,
    itemCount: items.length,
    containerRef: collectionRef,
    moveTo: games.moveTo,
    onOffsetChange,
  });

  const taxonomy = useLibraryTaxonomy(directory, platform);
  return { games, letters, showLetterRail, jump, captureBeforeNavigate, treeScroll, ...taxonomy };
}

function useTagFilterActions(
  values: FilterValues,
  tagList: Schema<"Tag">[],
  updateFromView: (changes: Partial<FilterValues>) => void,
) {
  const addTag = useCallback(
    (id: string) => {
      if (!id || values.tagIds.includes(id) || values.tagIds.length >= MAX_TAG_FILTERS) {
        return;
      }
      updateFromView({
        tagIds: [...values.tagIds, id],
        excludeTagIds: values.excludeTagIds.filter((item) => item !== id),
      });
    },
    [updateFromView, values.excludeTagIds, values.tagIds],
  );
  const removeTag = useCallback(
    (id: string) => updateFromView({ tagIds: values.tagIds.filter((item) => item !== id) }),
    [updateFromView, values.tagIds],
  );
  const addExcludeTag = useCallback(
    (id: string) => {
      if (!id || values.excludeTagIds.includes(id) || values.excludeTagIds.length >= MAX_TAG_FILTERS) {
        return;
      }
      updateFromView({
        excludeTagIds: [...values.excludeTagIds, id],
        tagIds: values.tagIds.filter((item) => item !== id),
      });
    },
    [updateFromView, values.excludeTagIds, values.tagIds],
  );
  const removeExcludeTag = useCallback(
    (id: string) =>
      updateFromView({ excludeTagIds: values.excludeTagIds.filter((item) => item !== id) }),
    [updateFromView, values.excludeTagIds],
  );
  const toggleHideHack = useCallback(() => {
    const hackTag = findHackTag(tagList);
    if (!hackTag) {
      return;
    }
    if (values.excludeTagIds.includes(hackTag.id)) {
      removeExcludeTag(hackTag.id);
    } else {
      addExcludeTag(hackTag.id);
    }
  }, [addExcludeTag, removeExcludeTag, tagList, values.excludeTagIds]);

  return { addTag, removeTag, addExcludeTag, removeExcludeTag, toggleHideHack };
}

function LibrarySidePanels({
  kind,
  phone,
  treeCollapsed,
  values,
  directoryList,
  directoriesLoaded,
  treeScroll,
  onSelectFolder,
  onReloadGames,
  onCollapseTree,
  onSelectDirectory,
}: {
  kind: "library" | "favorites";
  phone: boolean;
  treeCollapsed: boolean;
  values: FilterValues;
  directoryList: Directory[];
  directoriesLoaded: boolean;
  treeScroll: DirectoryTreeScrollController;
  onSelectFolder: (value: string) => void;
  onReloadGames: () => void;
  onCollapseTree: () => void;
  onSelectDirectory: (id: string) => void;
}) {
  return (
    <>
      {kind === "favorites" ? (
        <FolderManager
          selected={values.folder}
          onSelect={onSelectFolder}
          onChange={onReloadGames}
        />
      ) : null}
      {kind === "library" && !phone && !treeCollapsed ? (
        <FloatingDirectoryPanel onCollapse={onCollapseTree}>
          <LibraryDirectoryTree
            directories={directoryList}
            directoriesLoaded={directoriesLoaded}
            selected={values.directory}
            showHeader={false}
            scrollController={treeScroll}
            onSelect={onSelectDirectory}
          />
        </FloatingDirectoryPanel>
      ) : null}
    </>
  );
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

  const showDirectoryLanding = isDirectoryLanding(kind, phone, values);
  const { captureBeforeLeave, prepareReturnToLanding } =
    useDirectoryLandingScroll(showDirectoryLanding);
  const updateFromView = useCallback(
    (changes: Partial<FilterValues>, resetPage = true, options?: { push?: boolean }) => {
      if (showDirectoryLanding && leavesDirectoryLanding(changes)) {
        captureBeforeLeave(changes.directory ?? "");
      }
      update(changes, resetPage, options);
    },
    [captureBeforeLeave, showDirectoryLanding, update],
  );

  const collectionRef = useRef<HTMLDivElement>(null);
  const state = useLibraryData(
    kind,
    values,
    !showDirectoryLanding,
    navRevision,
    viewMode,
    currentHref,
    collectionRef,
    replaceOffset,
  );

  const commitSearch = useCallback(
    (q: string, searchMode: LibrarySearchMode) => updateFromView({ q, searchMode }),
    [updateFromView],
  );
  const upgradeHybrid = useCallback(() => updateFromView({ searchMode: "hybrid" }), [updateFromView]);
  const switchLexical = useCallback(() => updateFromView({ searchMode: "lexical" }), [updateFromView]);
  const search = useProgressiveSearch({
    q: values.q,
    searchMode: values.searchMode,
    total: state.games.data?.total,
    loading: state.games.loading,
    dataLoaded: !showDirectoryLanding && state.games.data !== null && !state.games.error,
    searchMeta: state.games.data?.searchMeta,
    onCommit: commitSearch,
    onUpgradeHybrid: upgradeHybrid,
    onSwitchLexical: switchLexical,
  });
  const tagActions = useTagFilterActions(values, state.tagList, updateFromView);

  const selectDirectory = (directoryId: string, push = false) => {
    setTabletTreeOpen(false);
    updateFromView({ directory: directoryId, platform: "", all: false }, true, { push });
  };
  const expandAllDirectories = useCallback(
    () => update({ directory: "", platform: "", all: true }),
    [update],
  );
  const returnToDirectoryLanding = () => {
    search.reset();
    prepareReturnToLanding();
    update(
      {
        directory: "",
        platform: "",
        q: "",
        tagIds: [],
        excludeTagIds: [],
        searchMode: "lexical",
        sort: "title",
        all: false,
      },
      true,
      { push: true },
    );
  };
  const handlePullRefresh = useCallback(() => {
    state.directories.reload();
    state.tags.reload();
    if (!showDirectoryLanding) {
      state.games.reload();
    }
  }, [showDirectoryLanding, state.directories, state.games, state.tags]);

  const showMobileScope = phone && !showDirectoryLanding;
  const mainClassName = `library-main${phone && state.showLetterRail ? " has-letter-rail" : ""}`;

  return (
    <div className="page-layout-library">
      <MobilePullToRefresh enabled={phone} onRefresh={handlePullRefresh} />
      <PageHeader
        title={kind === "favorites" ? "我的收藏" : "游戏库"}
        description="按游戏目录、标签与字母索引快速定位想玩的游戏。"
      />
      <LibrarySidePanels
        kind={kind}
        phone={phone}
        treeCollapsed={treeCollapsed}
        values={values}
        directoryList={state.directoryList}
        directoriesLoaded={state.directoriesLoaded}
        treeScroll={state.treeScroll}
        onSelectFolder={(value) => update({ folder: value })}
        onReloadGames={state.games.reload}
        onCollapseTree={() => setTreeCollapsed(true)}
        onSelectDirectory={(id) => selectDirectory(id, false)}
      />
      <div className="library-workspace">
        <div className={mainClassName}>
          {showMobileScope ? (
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
            committedQuery={values.q}
            onSearchChange={search.setDraft}
            onSearchSubmit={search.submitHybrid}
            onSearchClear={search.clear}
            showAiButton={search.showAiButton}
            aiActive={search.showHybridChip}
            showHybridChip={search.showHybridChip}
            showDegradedNotice={search.showDegradedNotice}
            onSwitchLexical={search.switchToLexical}
            directory={values.directory}
            platform={values.platform}
            platformName={state.platformName}
            tagIds={values.tagIds}
            excludeTagIds={values.excludeTagIds}
            sort={values.sort}
            directories={state.directoryList}
            directoriesLoaded={state.directoriesLoaded}
            tags={state.tagList}
            tagsLoaded={state.tagsLoaded}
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
            onAddTag={tagActions.addTag}
            onRemoveTag={tagActions.removeTag}
            onAddExcludeTag={tagActions.addExcludeTag}
            onRemoveExcludeTag={tagActions.removeExcludeTag}
            onToggleHideHack={tagActions.toggleHideHack}
            onSort={(value) => updateFromView({ sort: value })}
            filterError={state.filterError}
          />
          {showDirectoryLanding ? (
            <LibraryDirectoryCards
              directories={state.directoryList}
              loading={state.directories.loading}
              error={state.directories.error}
              onSelectDirectory={(id) => selectDirectory(id, true)}
              onSelectAll={() => updateFromView({ all: true, directory: "", platform: "" }, true, { push: true })}
            />
          ) : (
            <LibraryResults
              phone={phone}
              games={state.games}
              letters={state.letters}
              activeLetter={state.jump.activeLetter}
              highlightedLetter={state.jump.highlightedLetter}
              highlightPhase={state.jump.highlightPhase}
              showLetterRail={state.showLetterRail}
              viewMode={viewMode}
              returnTo={currentHref(state.games.base)}
              collectionRef={collectionRef}
              selectedDirectory={state.selectedDirectory}
              values={values}
              onOpenGame={state.captureBeforeNavigate}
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
        directoriesLoaded={state.directoriesLoaded}
        treeScroll={state.treeScroll}
        tags={state.tagList}
        tagsLoaded={state.tagsLoaded}
        onCloseFilters={() => setFiltersOpen(false)}
        onCloseTabletTree={() => setTabletTreeOpen(false)}
        onSheetDirectory={(value) => updateFromView({ directory: value, platform: "", all: !value })}
        onTreeDirectory={(id) => selectDirectory(id, false)}
        onAddTag={tagActions.addTag}
        onRemoveTag={tagActions.removeTag}
        onAddExcludeTag={tagActions.addExcludeTag}
        onRemoveExcludeTag={tagActions.removeExcludeTag}
        onToggleHideHack={tagActions.toggleHideHack}
        onSort={(value) => updateFromView({ sort: value })}
      />
      <MobileBackToTop enabled={phone} />
    </div>
  );
}

function buildFilterParams(
  q: string,
  directory: string,
  platform: string,
  tagIds: string[],
  excludeTagIds: string[],
  searchMode: LibrarySearchMode,
  folder: string,
  sort: LibrarySort,
) {
  return {
    q,
    platformInstanceId: directory || undefined,
    platformId: platform || undefined,
    tagIds: tagIds.length > 0 ? tagIds : undefined,
    excludeTagIds: excludeTagIds.length > 0 ? excludeTagIds : undefined,
    searchMode: q.trim() ? searchMode : undefined,
    folderId: folder && folder !== "unclassified" ? folder : undefined,
    unclassified: folder === "unclassified" || undefined,
    sort,
  };
}

function buildLetterParams(
  q: string,
  directory: string,
  platform: string,
  tagIds: string[],
  excludeTagIds: string[],
  folder: string,
) {
  return {
    q: q || undefined,
    platformInstanceId: directory || undefined,
    platformId: platform || undefined,
    tagIds: tagIds.length > 0 ? tagIds : undefined,
    excludeTagIds: excludeTagIds.length > 0 ? excludeTagIds : undefined,
    folderId: folder && folder !== "unclassified" ? folder : undefined,
    unclassified: folder === "unclassified" || undefined,
  };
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
  const defaultSort: LibrarySort = values.q.trim() ? "relevance" : "title";
  return (
    values.tagIds.length +
    values.excludeTagIds.length +
    Number(values.sort !== defaultSort)
  );
}

function gameKey(game: Schema<"Game">) {
  return game.id;
}
