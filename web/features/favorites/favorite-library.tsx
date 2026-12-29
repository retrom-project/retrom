"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useHorizontalWheel } from "@/lib/use-horizontal-wheel";
import { useToast } from "@/components/toast-provider";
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
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useLibraryViewMode, type LibraryViewMode } from "@/lib/use-view-mode";
import { useLetterJump } from "@/lib/use-letter-jump";
import { useListScrollRestoreSync, useListScrollRestoreTarget } from "@/lib/use-list-scroll-restore";
import { shouldShowLetterIndex } from "@/lib/letter-sections";
import { loadGameLetters, loadGames, toggleFavorite } from "@/features/library/api";
import type { Game, Schema } from "@/lib/api/types";
import type { ListFilters } from "@/features/library/library-browser";
import { FavoriteFilters } from "./favorite-filters";
import { FolderManager } from "./folder-manager";
import { FavoriteCard } from "./favorite-card";
import { FavoriteListRow } from "./favorite-list-row";
import { FavoriteCollectionDialog } from "./favorite-collection-dialog";

function useFavoriteData(
  query: string,
  folder: string,
  sort: "recent" | "title",
  initialOffset: number,
  viewMode: LibraryViewMode,
  collectionRef: React.RefObject<HTMLDivElement | null>,
  onOffsetChange: (offset: number) => void,
) {
  const initialHref = favoritesHref({ q: query, folder, sort, offset: initialOffset });
  const restore = useListScrollRestoreTarget<Schema<"GamePage">>(initialHref, true);
  const filterParams = useMemo(() => toFavoriteFilter(query, folder, sort), [query, folder, sort]);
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
    href: favoritesHref({ q: query, folder, sort, offset: games.base }),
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

  return { games, letters, lettersResource, reload, showLetterRail, jump, captureBeforeNavigate };
}

export function FavoriteLibrary({ initial }: { initial: ListFilters }) {
  const batchRail = useHorizontalWheel<HTMLDivElement>();
  const phone = usePhoneLayout();
  const [viewMode, setViewMode] = useLibraryViewMode();
  const [queryInput, setQueryInput] = useState(initial.q ?? "");
  const query = useDebouncedValue(queryInput, 220);
  const [folder, setFolder] = useState(initial.folderId ?? "");
  const [sort, setSort] = useState<"recent" | "title">(initial.sort === "title" ? "title" : "recent");
  const initialOffset = Math.max(0, Number(initial.offset) || 0);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [organizing, setOrganizing] = useState<string[] | null>(null);
  const [removing, setRemoving] = useState<string[] | null>(null);
  const { notify } = useToast();
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const router = useRouter();
  const collectionRef = useRef<HTMLDivElement>(null);

  const syncUrl = useCallback(
    (next: { q?: string; folder?: string; sort?: "recent" | "title"; offset?: number }) => {
      router.replace(
        favoritesHref({
          q: next.q ?? query,
          folder: next.folder ?? folder,
          sort: next.sort ?? sort,
          offset: next.offset ?? 0,
        }),
        { scroll: false },
      );
    },
    [query, folder, sort, router],
  );

  const lastSyncedQuery = useRef(initial.q ?? "");
  useEffect(() => {
    if (query === lastSyncedQuery.current) {
      return;
    }
    lastSyncedQuery.current = query;
    syncUrl({ q: query, offset: 0 });
  }, [query, syncUrl]);

  const handleOffsetChange = useCallback(
    (offset: number) => {
      const url = favoritesHref({ q: query, folder, sort, offset });
      window.history.replaceState(window.history.state, "", url);
    },
    [query, folder, sort],
  );
  const { games, letters, reload, showLetterRail, jump, captureBeforeNavigate } = useFavoriteData(
    query,
    folder,
    sort,
    initialOffset,
    viewMode,
    collectionRef,
    handleOffsetChange,
  );
  const returnTo = favoritesHref({ q: query, folder, sort, offset: games.base });

  function changed() {
    reload();
    setRevision((value) => value + 1);
    setSelected([]);
    setSelecting(false);
    setOrganizing(null);
    setRemoving(null);
  }

  async function runMutation(action: () => Promise<void>, successMessage: string, errorFallback: string) {
    setBusy(true);
    try {
      await action();
      notify({ tone: "good", message: successMessage });
      changed();
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : errorFallback });
      games.reload();
    } finally {
      setBusy(false);
    }
  }

  function remove(ids = removing) {
    if (!ids) {
      return;
    }
    void runMutation(
      () => Promise.all(ids.map((id) => toggleFavorite(id, false))).then(() => undefined),
      `已取消 ${ids.length} 款游戏的收藏`,
      "取消收藏失败，请重试。",
    );
  }

  function clearFolders() {
    void runMutation(
      () => Promise.all(selected.map((id) => toggleFavorite(id, true, []))).then(() => undefined),
      `已将 ${selected.length} 款游戏移至未分类`,
      "整理失败，请重试。",
    );
  }

  function choose(id: string) {
    setSelected((values) =>
      values.includes(id) ? values.filter((value) => value !== id) : [...values, id],
    );
  }

  return (
    <div className={`favorite-page${phone && showLetterRail ? " has-letter-rail" : ""}`}>
      <MobilePullToRefresh enabled={phone} onRefresh={() => { reload(); setRevision((v) => v + 1); }} />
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
        selected={folder}
        revision={revision}
        onSelect={(value) => {
          setFolder(value);
          setSelected([]);
          syncUrl({ folder: value, offset: 0 });
        }}
        onChange={reload}
        renderToolbar={(folderTrigger) => (
          <FavoriteFilters
            phone={phone}
            query={queryInput}
            sort={sort}
            selecting={selecting}
            viewMode={viewMode}
            folderTrigger={folderTrigger}
            onQuery={(value) => {
              setQueryInput(value);
              setSelected([]);
            }}
            onSort={(value) => {
              setSort(value);
              setSelected([]);
              syncUrl({ sort: value, offset: 0 });
            }}
            onViewMode={setViewMode}
            onToggle={() => {
              setSelecting(!selecting);
              setSelected([]);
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
                gridClassName={`favorite-game-grid${selecting ? " is-selecting" : ""}`}
                listClassName={`library-game-list favorite-game-list${selecting ? " is-selecting" : ""}`}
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
                    selecting={selecting}
                    selected={selected.includes(game.id)}
                    onOpen={captureBeforeNavigate}
                    onSelect={() => choose(game.id)}
                    onOrganize={() => setOrganizing([game.id])}
                    onRemove={() => remove([game.id])}
                  />
                )}
              />
              {selecting ? (
                <FavoriteBatchBar
                  batchRail={batchRail}
                  selectedCount={selected.length}
                  busy={busy}
                  onSelectLoaded={() => setSelected(data.items.map((game) => game.id))}
                  onOrganize={() => setOrganizing(selected)}
                  onClearFolders={clearFolders}
                  onRemove={() => setRemoving(selected)}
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
        organizing={organizing}
        removing={removing}
        busy={busy}
        onCloseOrganizing={() => setOrganizing(null)}
        onSaved={changed}
        onCancelRemoving={() => setRemoving(null)}
        onConfirmRemoving={() => remove()}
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

function toFavoriteFilter(q: string, folder: string, sort: "recent" | "title") {
  return {
    q,
    folderId: folder && folder !== "unclassified" ? folder : undefined,
    unclassified: folder === "unclassified" || undefined,
    sort,
  };
}

function toFavoriteLetters(q: string, folder: string) {
  return {
    q: q || undefined,
    folderId: folder && folder !== "unclassified" ? folder : undefined,
    unclassified: folder === "unclassified" || undefined,
  };
}

function favoritesHref({
  q,
  folder,
  sort,
  offset,
}: {
  q: string;
  folder: string;
  sort: "recent" | "title";
  offset: number;
}) {
  const params = new URLSearchParams();
  if (q) {
    params.set("q", q);
  }
  if (folder) {
    params.set("folderId", folder);
  }
  if (sort === "title") {
    params.set("sort", "title");
  }
  if (offset > 0) {
    params.set("offset", String(offset));
  }
  const search = params.toString();
  return search ? `/favorites?${search}` : "/favorites";
}

function gameKey(game: Game) {
  return game.id;
}
