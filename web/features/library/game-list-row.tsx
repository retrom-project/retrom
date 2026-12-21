"use client";
import type { Game } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { BrowserTime } from "@/components/browser-time";
import { GameListIdentity } from "@/components/game-list-identity";
import { FavoriteCollectionDialog } from "@/features/favorites/favorite-collection-dialog";
import { useGameCardActions } from "./use-game-card-actions";

export function GameListRow({
  game,
  href,
  returnTo,
  onOpen,
  onChange,
}: {
  game: Game;
  href?: string;
  returnTo?: string;
  onOpen?: (gameId: string) => void;
  onChange?: () => void;
}) {
  const { organizing, setOrganizing, busy, ids, target, remember, toggle } = useGameCardActions({
    game,
    href,
    returnTo,
    onOpen,
    onChange,
  });
  return (
    <article className="library-list-row" data-window-item={game.id}>
      <GameListIdentity game={game} href={target} onClick={remember} />
      <span className="library-list-played">
        <BrowserTime value={game.lastPlayedAtMs} format="compact" />
      </span>
      <div className="library-list-actions">
        {game.status === "published" ? (
          <button
            type="button"
            className={`library-list-action${game.favorite ? " is-favorite" : ""}`}
            disabled={busy}
            aria-label={game.favorite ? `取消收藏${game.title}` : `收藏${game.title}`}
            aria-pressed={game.favorite}
            onClick={() => void toggle()}
          >
            <AppIcon name="heart" />
          </button>
        ) : null}
        <button
          type="button"
          className="library-list-action"
          aria-label={`整理${game.title}的收藏夹`}
          onClick={() => setOrganizing(true)}
        >
          <AppIcon name="more" />
        </button>
      </div>
      {organizing ? (
        <FavoriteCollectionDialog
          ids={ids}
          onClose={() => setOrganizing(false)}
          onSaved={() => {
            setOrganizing(false);
            onChange?.();
          }}
        />
      ) : null}
    </article>
  );
}
