"use client";
import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import type { Game, Schema } from "@/lib/api/types";
import { useEdgeFadeRail } from "@/lib/use-edge-fade-rail";
import { coverThumbUrl } from "@/lib/media-url";
import { rememberGameReturnPath } from "@/lib/return-path";
import { seedGamePreview } from "@/lib/view-cache";
import { loadSimilarGames } from "@/features/library/api";

export function DetailSimilarGames({ gameId }: { gameId: string }) {
  const [excludeHack, setExcludeHack] = useState(true);
  const [state, setState] = useState<{
    gameId: string;
    data: Schema<"SimilarGamesResponse"> | null;
    everHadItems: boolean;
  }>({ gameId, data: null, everHadItems: false });
  const rail = useEdgeFadeRail<HTMLDivElement>();

  const activeData = state.gameId === gameId ? state.data : null;
  const everHadItems = state.gameId === gameId && state.everHadItems;

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    loadSimilarGames(gameId, { limit: 12, excludeHack }, controller.signal)
      .then((response) => {
        if (cancelled) {
          return;
        }
        setState((current) => ({
          gameId,
          data: response,
          everHadItems:
            (current.gameId === gameId && current.everHadItems) || response.items.length > 0,
        }));
      })
      .catch(() => {
        if (!cancelled) {
          setState((current) =>
            current.gameId === gameId ? current : { gameId, data: null, everHadItems: false },
          );
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [gameId, excludeHack]);

  if (!activeData || (activeData.items.length === 0 && !everHadItems)) {
    return null;
  }

  return (
    <section className="game-detail-similar" aria-label="相似游戏">
      <div className="game-detail-similar-head">
        <div>
          <h2>相似游戏</h2>
          <p>
            {activeData.source === "semantic"
              ? "基于 AI 语义向量推荐的相似作品"
              : "基于标签、厂商与类型推荐的相似作品"}
          </p>
        </div>
        <div className="game-detail-similar-toggle" role="group" aria-label="改版过滤">
          <button
            type="button"
            className={excludeHack ? "is-active" : undefined}
            aria-pressed={excludeHack}
            onClick={() => setExcludeHack(true)}
          >
            隐藏改版
          </button>
          <button
            type="button"
            className={!excludeHack ? "is-active" : undefined}
            aria-pressed={!excludeHack}
            onClick={() => setExcludeHack(false)}
          >
            包含改版
          </button>
        </div>
      </div>
      {activeData.items.length > 0 ? (
        <div ref={rail} className="game-detail-similar-rail edge-fade-rail">
          {activeData.items.map((item) => (
            <SimilarGameCard key={item.id} game={item} sourceGameId={gameId} />
          ))}
        </div>
      ) : (
        <div className="game-detail-saves-empty">
          当前筛选下暂无相似游戏，可切换「包含改版」查看更多。
        </div>
      )}
    </section>
  );
}

function SimilarGameCard({
  game,
  sourceGameId,
}: {
  game: Game;
  sourceGameId: string;
}) {
  const cover = game.media.find((media) => media.kind === "cover");
  const caption = [game.releaseYear, game.genre].filter(Boolean).join(" · ") || game.directoryName;
  return (
    <Link
      className="game-detail-similar-card"
      href={`/games/${game.id}`}
      prefetch={false}
      onClick={() => {
        seedGamePreview(game);
        rememberGameReturnPath(game.id, `/games/${sourceGameId}`);
      }}
    >
      <span className="game-detail-similar-cover">
        {cover ? (
          <Image src={coverThumbUrl(cover.url)} alt="" fill sizes="210px" unoptimized />
        ) : (
          <span className="game-detail-similar-placeholder">
            <small>{game.platformId}</small>
            <span>{game.title}</span>
          </span>
        )}
        <span className="game-detail-similar-platform">
          <span>{game.directoryName}</span>
        </span>
      </span>
      <span className="game-detail-similar-copy">
        <strong title={game.title}>{game.title}</strong>
        <small title={caption}>{caption}</small>
      </span>
    </Link>
  );
}
