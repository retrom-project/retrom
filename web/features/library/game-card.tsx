"use client";
import Image from "next/image";
import Link from "next/link";
import type { Game } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { BrowserTime } from "@/components/browser-time";
import { FavoriteCollectionDialog } from "@/features/favorites/favorite-collection-dialog";
import { useGameCardActions } from "./use-game-card-actions";

export function GameCard({
  game,
  href,
  returnTo,
  onChange,
}: {
  game: Game;
  href?: string;
  returnTo?: string;
  onChange?: () => void;
}) {
  const { organizing, setOrganizing, busy, ids, target, cover, remember, toggle } = useGameCardActions({
    game,
    href,
    returnTo,
    onChange,
  });
  return (
    <article className="library-game-card" data-window-item={game.id}>
      <div className="library-game-cover">
        <Link href={target} aria-label={`打开${game.title}`} onClick={remember}>
          {cover ? (
            <Image
              src={cover.url}
              alt=""
              fill
              sizes="(max-width: 767px) 45vw, 240px"
              unoptimized
            />
          ) : (
            <div className="library-poster">
              <small>RETROM CLASSICS</small>
              <strong>{game.title}</strong>
              <span>{game.platformId}</span>
            </div>
          )}
          <span className="library-platform-tag">{game.platformId}</span>
          <div className="library-card-hover">
            <strong>查看游戏</strong>
          </div>
        </Link>
        <div className="favorite-actions favorite-actions-card">
          {game.status === "published" ? (
            <button
              className={`favorite-heart${game.favorite ? " is-favorite" : ""}`}
              disabled={busy}
              aria-label={game.favorite ? "取消收藏" : "收藏游戏"}
              aria-pressed={game.favorite}
              onClick={() => void toggle()}
            >
              <AppIcon name="heart" />
            </button>
          ) : null}
        </div>
      </div>
      <div className="library-game-body">
        <div className="library-game-title-row">
          <Link href={target} onClick={remember}>
            <h2 title={game.title}>{game.title}</h2>
          </Link>
          <button aria-label={`整理${game.title}的收藏夹`} onClick={() => setOrganizing(true)}>
            <AppIcon name="more" />
          </button>
        </div>
        <p>
          <span>{game.directoryName}</span>
          <span>{game.releaseYear || "年份未知"}</span>
        </p>
        <div className="library-game-played">
          <span>最近游玩</span>
          <strong><BrowserTime value={game.lastPlayedAtMs} format="compact" /></strong>
        </div>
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
