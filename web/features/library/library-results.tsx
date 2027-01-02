"use client";
import type { Directory, Schema } from "@/lib/api/types";
import { EmptyState } from "@/components/ui";
import { ResourceState } from "@/components/resource-state";
import { LetterIndex } from "@/components/letter-index";
import { WindowedGameCollection } from "@/components/windowed-game-collection";
import type { WindowedResource } from "@/lib/use-windowed-resource";
import type { LibraryViewMode } from "@/lib/use-view-mode";
import type { TitleLetter } from "@/lib/letter-sections";
import { GameCard } from "./game-card";
import { GameListRow } from "./game-list-row";
import type { FilterValues } from "./use-library-query";

export function LibraryResults({
  phone,
  games,
  letters,
  activeLetter,
  highlightedLetter,
  highlightPhase,
  showLetterRail,
  viewMode,
  returnTo,
  collectionRef,
  selectedDirectory,
  values,
  onOpenGame,
  onJump,
  onExpandSearch,
}: {
  phone: boolean;
  games: WindowedResource<Schema<"GamePage">>;
  letters: readonly TitleLetter[];
  activeLetter: string;
  highlightedLetter: string;
  highlightPhase: 0 | 1;
  showLetterRail: boolean;
  viewMode: LibraryViewMode;
  returnTo: string;
  collectionRef: React.RefObject<HTMLDivElement | null>;
  selectedDirectory: Directory | undefined;
  values: FilterValues;
  onOpenGame: (gameId: string) => void;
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
              highlightedLetter={highlightedLetter}
              highlightPhase={highlightPhase}
              containerRef={collectionRef}
              renderItem={(game, meta) =>
                viewMode === "list" ? (
                  <GameListRow
                    key={game.id}
                    game={game}
                    returnTo={returnTo}
                    onOpen={onOpenGame}
                    onChange={games.reload}
                  />
                ) : (
                  <GameCard
                    key={game.id}
                    game={game}
                    returnTo={returnTo}
                    anchorLetter={meta?.anchorLetter}
                    isJumpTarget={meta?.isJumpTarget}
                    highlightPhase={meta?.highlightPhase}
                    onOpen={onOpenGame}
                    onChange={games.reload}
                  />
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
