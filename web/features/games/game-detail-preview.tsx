"use client";
import Image from "next/image";
import Link from "next/link";
import type { Game } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { requestListScrollRestore } from "@/lib/list-scroll-cache";
import { useHasListScrollSnapshot } from "@/lib/use-list-scroll-restore";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { returnBackLabel, useGameReturnPath } from "@/lib/return-path";

export function GameDetailPreview({
  game,
  returnTo,
}: {
  game: Game;
  returnTo?: string;
}) {
  const cover = game.media.find((media) => media.kind === "cover");
  const phone = usePhoneLayout();
  const backHref = useGameReturnPath(game.id, returnTo);
  const backLabel = `返回${returnBackLabel(backHref)}`;
  const restoreOnBack = useHasListScrollSnapshot(backHref, true);
  return (
    <div className="game-detail-content" data-detail-preview="true">
      <nav className="game-detail-breadcrumb" aria-label="返回导航">
        <Link
          href={backHref}
          scroll={!restoreOnBack}
          onClick={() => requestListScrollRestore(backHref)}
        >
          <AppIcon name="arrow-left" />
          {backLabel}
        </Link>
      </nav>
      <section className="game-detail-hero">
        <div className="game-detail-poster-shell">
          <div className="game-detail-media">
            <div className="game-detail-poster">
              {cover ? (
                <Image
                  src={cover.url}
                  alt={`${game.title}封面`}
                  fill
                  loading="eager"
                  unoptimized
                  sizes="260px"
                />
              ) : (
                <div className="game-detail-media-placeholder">
                  <span>{game.title}</span>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="game-detail-main">
          <div className="game-detail-eyebrow-row">
            <Link
              className="game-detail-eyebrow"
              href={`/library?platformInstanceId=${encodeURIComponent(game.platformInstanceId)}`}
              title={`在游戏库中查看「${game.directoryName}」`}
            >
              <span>{game.directoryName}</span>
            </Link>
            <div className="favorite-actions favorite-actions-detail">
              <button
                type="button"
                className={`favorite-heart${game.favorite ? " is-favorite" : ""}`}
                aria-label={game.favorite ? "取消收藏" : "收藏游戏"}
                aria-pressed={game.favorite}
                disabled
              >
                <AppIcon name="heart" />
              </button>
              <button
                type="button"
                className="detail-share-button"
                aria-label="复制游戏链接"
                disabled
              >
                <AppIcon name="share" />
              </button>
            </div>
          </div>
          <div className="game-detail-title-row">
            <h1 className="game-detail-title edge-fade-rail" title={game.title}>
              <span>{game.title}</span>
            </h1>
          </div>
          <div className="game-detail-tags edge-fade-rail" data-empty={game.tags.length === 0 ? "true" : undefined}>
            {game.tags.map((tag) => (
              <Link
                className="status neutral"
                href={`/library?tagId=${encodeURIComponent(tag.id)}`}
                title={tag.name}
                key={tag.id}
              >
                {tag.name}
              </Link>
            ))}
          </div>
          {phone ? (
            <div className="phone-detail-launch" role="status" aria-live="polite">
              <button type="button" className="phone-launch-options" disabled>
                <AppIcon name="settings" />
                <span>启动选项</span>
              </button>
              <button type="button" className="button" disabled>
                <AppIcon name="play" />
                正在准备启动选项…
              </button>
            </div>
          ) : (
            <div className="game-detail-preview-launch" role="status" aria-live="polite">
              <button type="button" className="button" disabled>
                <AppIcon name="play" />
                正在准备启动选项…
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
