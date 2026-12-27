"use client";
import type { Game } from "@/lib/api/types";
import { hapticTick } from "@/lib/haptics";
import { rememberGameReturnPath } from "@/lib/return-path";
import { seedGamePreview } from "@/lib/view-cache";
import { AppIcon } from "@/components/app-icon";
import { GameListIdentity } from "@/components/game-list-identity";

export function FavoriteListRow({
  game,
  returnTo,
  selecting,
  selected,
  onOpen,
  onSelect,
  onOrganize,
  onRemove,
}: {
  game: Game;
  returnTo?: string;
  selecting: boolean;
  selected: boolean;
  onOpen?: (gameId: string) => void;
  onSelect: () => void;
  onOrganize: () => void;
  onRemove: () => void;
}) {
  const target = `/games/${game.id}`;
  const remember = () => {
    seedGamePreview(game);
    rememberGameReturnPath(game.id, returnTo);
    onOpen?.(game.id);
  };
  return (
    <article
      className={`library-list-row favorite-list-row${selected ? " is-selected" : ""}`}
      data-window-item={game.id}
    >
      {selecting ? (
        <button
          type="button"
          className={`favorite-list-select${selected ? " is-selected" : ""}`}
          aria-label={`选择${game.title}`}
          aria-pressed={selected}
          onClick={onSelect}
        >
          {selected ? "✓" : "○"}
        </button>
      ) : null}
      <GameListIdentity game={game} href={target} onClick={remember} />
      {!selecting ? (
        <div className="library-list-actions">
          <button
            type="button"
            className="library-list-action is-favorite"
            aria-label={`取消收藏${game.title}`}
            onClick={() => {
              hapticTick(12);
              onRemove();
            }}
          >
            <AppIcon name="heart" />
          </button>
          <button
            type="button"
            className="library-list-action"
            aria-label={`整理${game.title}的收藏夹`}
            onClick={onOrganize}
          >
            <AppIcon name="more" />
          </button>
        </div>
      ) : null}
    </article>
  );
}
