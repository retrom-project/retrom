"use client";
import Image from "next/image";
import Link from "next/link";
import type { Game } from "@/lib/api/types";
import { hapticTick } from "@/lib/haptics";
import { rememberGameReturnPath } from "@/lib/return-path";
import { seedGamePreview } from "@/lib/view-cache";
import { AppIcon } from "@/components/app-icon";

export function FavoriteCard({
  game,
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
  returnTo?: string;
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
  const cover = game.media.find((media) => media.kind === "cover");
  const target = `/games/${game.id}`;
  const remember = () => {
    seedGamePreview(game);
    rememberGameReturnPath(game.id, returnTo);
    onOpen?.(game.id);
  };
  return (
    <article
      className={`favorite-game-card${isJumpTarget ? " is-letter-jump-target" : ""}`}
      data-window-item={game.id}
      data-letter-heading={anchorLetter}
      data-letter-highlight-phase={isJumpTarget ? String(highlightPhase ?? 0) : undefined}
    >
      <div className="favorite-game-cover">
        <Link href={target} prefetch={false} aria-label={`打开${game.title}`} onClick={remember}>
          {cover ? (
            <Image
              src={cover.url}
              alt=""
              fill
              unoptimized
              sizes="(max-width: 767px) 45vw, 280px"
            />
          ) : (
            <div className="favorite-poster">
              <small>RETROM CLASSICS</small>
              <strong>{game.title}</strong>
              <span>{game.platformId}</span>
            </div>
          )}
          <span>查看游戏</span>
        </Link>
        {anchorLetter ? (
          <span
            className="letter-card-badge letter-card-badge-overlay"
            aria-label={`字母 ${anchorLetter} 起始`}
          >
            <span className="letter-card-badge-glyph">{anchorLetter}</span>
          </span>
        ) : null}
        {selecting ? (
          <button
            type="button"
            className={`favorite-select${selected ? " is-selected" : ""}`}
            aria-label={`选择${game.title}`}
            aria-pressed={selected}
            onClick={onSelect}
          >
            {selected ? "✓" : "○"}
          </button>
        ) : (
          <div className="favorite-actions-favorite-card">
            <button
              type="button"
              className="favorite-heart is-favorite"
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
              className="favorite-manage"
              aria-label={`整理${game.title}的收藏夹`}
              onClick={onOrganize}
            >
              <AppIcon name="more" />
            </button>
          </div>
        )}
      </div>
      <div className="favorite-game-body">
        <Link href={target} prefetch={false} onClick={remember}>
          <h3>{game.title}</h3>
        </Link>
        <p>
          <span>{game.directoryName}</span>
          {game.releaseYear ? <span className="favorite-game-year">{game.releaseYear}</span> : null}
        </p>
      </div>
    </article>
  );
}
