"use client";
import { useCallback, useMemo, useRef } from "react";
import { useHorizontalWheel } from "@/lib/use-horizontal-wheel";
import { PageHeader, EmptyState } from "@/components/ui";
import { ResourceState } from "@/components/resource-state";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { LetterIndex } from "@/components/letter-index";
import { MobileBackToTop } from "@/components/mobile-back-to-top";
import { MobilePullToRefresh } from "@/components/mobile-pull-to-refresh";
import { WindowedGameCollection } from "@/components/windowed-game-collection";
import type { PageRequest } from "@/lib/use-infinite-resource";
import { useResource } from "@/lib/use-resource";
import { useWindowedResource } from "@/lib/use-windowed-resource";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { useLibraryViewMode, type LibraryViewMode } from "@/lib/use-view-mode";
import { useLetterJump } from "@/lib/use-letter-jump";
import { useListScrollRestoreSync, useListScrollRestoreTarget } from "@/lib/use-list-scroll-restore";
import { shouldShowLetterIndex } from "@/lib/letter-sections";
import { loadGameLetters, loadGames, type LibrarySort } from "@/features/library/api";
import type { Game, Schema } from "@/lib/api/types";
import type { LibrarySearchMode, ListFilters } from "@/features/library/use-library-query";
import { useProgressiveSearch } from "@/features/library/use-progressive-search";
import { FavoriteFilters } from "./favorite-filters";
import { FolderManager } from "./folder-manager";
import { FavoriteCard } from "./favorite-card";
import { FavoriteListRow } from "./favorite-list-row";
import { FavoriteCollectionDialog } from "./favorite-collection-dialog";
import {
  favoritesHref,
  toFavoriteFilter,
  toFavoriteLetters,
  useFavoriteFilterState,
  useFavoriteSelection,
} from "./use-favorite-library";

function useFavoriteData(
  query: string,
  searchMode: LibrarySearchMode,
  folder: string,
  sort: LibrarySort,
  initialOffset: number,
  viewMode: LibraryViewMode,
  collectionRef: React.RefObject<HTMLDivElement | null>,
  onOffsetChange: (offset: number) => void,
) {
  const initialHref = favoritesHref({ q: query, searchMode, folder, sort, offset: initialOffset });
  const restore = useListScrollRestoreTarget<Schema<"GamePage">>(initialHref, true);
  const filterParams = useMemo(
    () => toFavoriteFilter(query, searchMode, folder, sort),
    [query, searchMode, folder, sort],
  );
  const loader = useCallback(
    ({ offset, limit, signal }: PageRequest) =>
      loadGames("favorites", { ...filterParams, offset, limit }, signal),
    [filterParams],
  );
  const games = useWindowedResource(loader, gameKey, initialOffset, true, 0, restore.windowRestore);

  const lettersEnabled = sort === "title";
  const letterParams = useMemo(() => toFavoriteLetters(query, folder), [query, folder]);
  const lettersLoader = useCallback(
    (signal?: AbortSignal) =>
      lettersEnabled ? loadGameLetters("favorites", letterParams, signal) : Promise.resolve([]),
    [lettersEnabled, letterParams],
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
    href: favoritesHref({ q: query, searchMode, folder, sort, offset: games.base }),
    viewMode,
    enabled: true,
    page: games.data,
    letters,
    loading: games.loading || lettersPending,
    containerRef: collectionRef,
  });

  const showLetterRail =
    shouldShowLetterIndex(lettersEnabled, letters, games.data?.total ?? 0) &&
    (games.data?.items.length ?? 0) > 0;
  const jump = useLetterJump({
    enabled: showLetterRail,
    letters,
    firstItemLetter: games.data?.items[0]?.titleLetter ?? "",
    base: games.base,
    itemCount: games.data?.items.length ?? 0,
    containerRef: collectionRef,
    moveTo: games.moveTo,
    onOffsetChange,
  });

  const reload = useCallback(() => {
    games.reload();
    lettersResource.reload();
  }, [games, lettersResource]);

  return { games, letters, reload, showLetterRail, jump, captureBeforeNavigate };
}

export function FavoriteLibrary({ initial }: { initial: ListFilters }) {
  const batchRail = useHorizontalWheel<HTMLDivElement>();
  const phone = usePhoneLayout();
  const [viewMode, setViewMode] = useLibraryViewMode();
  const initialOffset = Math.max(0, Number(initial.offset) || 0);
  const collectionRef = useRef<HTMLDivElement>(null);

  const filters = useFavoriteFilterState(initial);
  const { games, letters, reload, showLetterRail, jump, captureBeforeNavigate } = useFavoriteData(
    filters.query,
    filters.searchMode,
    filters.folder,
    filters.sort,
    initialOffset,
    viewMode,
    collectionRef,
    filters.handleOffsetChange,
  );
  const sel = useFavoriteSelection(reload, games.reload);

  const handleCommitSearch = useCallback(
    (nextQ: string, nextMode: LibrarySearchMode) =>
      filters.commitSearch(nextQ, nextMode, sel.clearSelection),
    [filters, sel.clearSelection],
  );
  const upgradeHybrid = useCallback(() => {
    filters.setSearchMode("hybrid");
    filters.syncUrl({ searchMode: "hybrid", offset: 0 });
  }, [filters]);
  const switchLexical = useCallback(() => {
    filters.setSearchMode("lexical");
    filters.syncUrl({ searchMode: "lexical", offset: 0 });
  }, [filters]);

  const search = useProgressiveSearch({
    q: filters.query,
    searchMode: filters.searchMode,
    total: games.data?.total,
    loading: games.loading,
    dataLoaded: games.data !== null && !games.error,
    searchMeta: games.data?.searchMeta,
    onCommit: handleCommitSearch,
    onUpgradeHybrid: upgradeHybrid,
    onSwitchLexical: switchLexical,
  });
  const returnTo = favoritesHref({
    q: filters.query,
    searchMode: filters.searchMode,
    folder: filters.folder,
    sort: filters.sort,
    offset: games.base,
  });

  return (
    <div className={`favorite-page${phone && showLetterRail ? " has-letter-rail" : ""}`}>
      <MobilePullToRefresh enabled={phone} onRefresh={() => { reload(); sel.bumpRevision(); }} />
      <PageHeader
        title="我的收藏"
        description="整理喜欢的游戏，按收藏夹分类，随时找到下一款想玩的游戏。"
        actions={
          !phone ? (
            <p className="favorite-head-summary">
              <strong>{games.data?.total ?? "—"}</strong> 款收藏
            </p>
          ) : undefined
        }
      />
      <FolderManager
        selected={filters.folder}
        revision={sel.revision}
        onSelect={(value) => {
          filters.selectFolder(value);
          sel.clearSelection();
        }}
        onChange={reload}
        renderToolbar={(folderTrigger) => (
          <FavoriteFilters
            phone={phone}
            query={search.draft}
            hasQuery={filters.query.trim().length > 0}
            sort={filters.sort}
            selecting={sel.selecting}
            viewMode={viewMode}
            folderTrigger={folderTrigger}
            showAiButton={search.showAiButton}
            aiActive={search.showHybridChip}
            showHybridChip={search.showHybridChip}
            showDegradedNotice={search.showDegradedNotice}
            onQuery={(value) => {
              search.setDraft(value);
              sel.clearSelection();
            }}
            onSearchSubmit={search.submitHybrid}
            onSearchClear={search.clear}
            onSwitchLexical={search.switchToLexical}
            onSort={(value) => {
              filters.selectSort(value);
              sel.clearSelection();
            }}
            onViewMode={setViewMode}
            onToggle={() => {
              sel.setSelecting(!sel.selecting);
              sel.clearSelection();
            }}
          />
        )}
      />
      {!phone && showLetterRail ? (
        <LetterIndex
          letters={letters}
          current={jump.activeLetter}
          variant="horizontal"
          onPick={(offset, letter) => void jump.jumpToLetter(offset, letter)}
        />
      ) : null}
      <ResourceState resource={games}>
        {(data) =>
          data.items.length ? (
            <>
              <WindowedGameCollection
                items={data.items}
                total={data.total}
                base={games.base}
                hasMore={games.hasMore}
                loadingMore={games.loadingMore}
                moreError={games.moreError}
                loadMore={games.loadMore}
                viewMode={viewMode}
                gridClassName={`favorite-game-grid${sel.selecting ? " is-selecting" : ""}`}
                listClassName={`library-game-list favorite-game-list${sel.selecting ? " is-selecting" : ""}`}
                showLetterHeadings={showLetterRail}
                letters={letters}
                highlightedLetter={jump.highlightedLetter}
                highlightPhase={jump.highlightPhase}
                containerRef={collectionRef}
                renderItem={(game, meta) => (
                  <FavoriteItem
                    key={game.id}
                    game={game}
                    viewMode={viewMode}
                    returnTo={returnTo}
                    anchorLetter={meta?.anchorLetter}
                    isJumpTarget={meta?.isJumpTarget}
                    highlightPhase={meta?.highlightPhase}
                    selecting={sel.selecting}
                    selected={sel.selected.includes(game.id)}
                    onOpen={captureBeforeNavigate}
                    onSelect={() => sel.choose(game.id)}
                    onOrganize={() => sel.setOrganizing([game.id])}
                    onRemove={() => sel.remove([game.id])}
                  />
                )}
              />
              {sel.selecting ? (
                <FavoriteBatchBar
                  batchRail={batchRail}
                  selectedCount={sel.selected.length}
                  busy={sel.busy}
                  onSelectLoaded={() => sel.setSelected(data.items.map((game) => game.id))}
                  onOrganize={() => sel.setOrganizing(sel.selected)}
                  onClearFolders={sel.clearFolders}
                  onRemove={() => sel.setRemoving(sel.selected)}
                />
              ) : null}
            </>
          ) : (
            <EmptyState
              title="还没有收藏游戏"
              description="点击游戏卡片上的爱心，收藏喜欢的游戏。"
            />
          )
        }
      </ResourceState>
      {phone && showLetterRail ? (
        <LetterIndex
          letters={letters}
          current={jump.activeLetter}
          variant="vertical"
          onPick={(offset, letter) => void jump.jumpToLetter(offset, letter)}
        />
      ) : null}
      <MobileBackToTop enabled={phone} />
      <FavoriteDialogs
        organizing={sel.organizing}
        removing={sel.removing}
        busy={sel.busy}
        onCloseOrganizing={() => sel.setOrganizing(null)}
        onSaved={sel.changed}
        onCancelRemoving={() => sel.setRemoving(null)}
        onConfirmRemoving={() => sel.remove()}
      />
    </div>
  );
}

function FavoriteItem({
  game,
  viewMode,
  returnTo,
  anchorLetter,
  isJumpTarget,
  highlightPhase,
  selecting,
  selected,
  onOpen,
  onSelect,
  onOrganize,
  onRemove,
}: {
  game: Game;
  viewMode: "grid" | "list";
  returnTo: string;
  anchorLetter?: string;
  isJumpTarget?: boolean;
  highlightPhase?: 0 | 1;
  selecting: boolean;
  selected: boolean;
  onOpen?: (gameId: string) => void;
  onSelect: () => void;
  onOrganize: () => void;
  onRemove: () => void;
}) {
  if (viewMode === "list") {
    return (
      <FavoriteListRow
        game={game}
        returnTo={returnTo}
        selecting={selecting}
        selected={selected}
        onOpen={onOpen}
        onSelect={onSelect}
        onOrganize={onOrganize}
        onRemove={onRemove}
      />
    );
  }
  return (
    <FavoriteCard
      game={game}
      returnTo={returnTo}
      anchorLetter={anchorLetter}
      isJumpTarget={isJumpTarget}
      highlightPhase={highlightPhase}
      selecting={selecting}
      selected={selected}
      onOpen={onOpen}
      onSelect={onSelect}
      onOrganize={onOrganize}
      onRemove={onRemove}
    />
  );
}

function FavoriteBatchBar({
  batchRail,
  selectedCount,
  busy,
  onSelectLoaded,
  onOrganize,
  onClearFolders,
  onRemove,
}: {
  batchRail: React.Ref<HTMLDivElement>;
  selectedCount: number;
  busy: boolean;
  onSelectLoaded: () => void;
  onOrganize: () => void;
  onClearFolders: () => void;
  onRemove: () => void;
}) {
  return (
    <div ref={batchRail} className="favorite-batch">
      <strong>已选 {selectedCount} 款</strong>
      <button onClick={onSelectLoaded}>全选已加载</button>
      <button disabled={!selectedCount || busy} className="is-primary" onClick={onOrganize}>
        加入收藏夹
      </button>
      <button disabled={!selectedCount || busy} onClick={onClearFolders}>
        设为未分类
      </button>
      <button disabled={!selectedCount || busy} className="is-danger" onClick={onRemove}>
        取消收藏
      </button>
    </div>
  );
}

function FavoriteDialogs({
  organizing,
  removing,
  busy,
  onCloseOrganizing,
  onSaved,
  onCancelRemoving,
  onConfirmRemoving,
}: {
  organizing: string[] | null;
  removing: string[] | null;
  busy: boolean;
  onCloseOrganizing: () => void;
  onSaved: () => void;
  onCancelRemoving: () => void;
  onConfirmRemoving: () => void;
}) {
  return (
    <>
      {organizing ? (
        <FavoriteCollectionDialog ids={organizing} onClose={onCloseOrganizing} onSaved={onSaved} />
      ) : null}
      <ConfirmDialog
        open={!!removing}
        title="取消收藏"
        description={`确认取消收藏这 ${removing?.length ?? 0} 款游戏？`}
        confirmLabel="取消收藏"
        tone="danger"
        busy={busy}
        onCancel={onCancelRemoving}
        onConfirm={onConfirmRemoving}
      />
    </>
  );
}

function gameKey(game: Game) {
  return game.id;
}
