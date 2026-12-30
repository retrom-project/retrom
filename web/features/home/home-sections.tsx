import { useEdgeFadeRail } from "@/lib/use-edge-fade-rail";
import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import type { Directory, Game, Schema } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { BrandMark } from "@/components/brand-mark";
import { LaunchButton } from "@/features/player/launch-button";
import { BrowserTime } from "@/components/browser-time";
import { saveRouteScrollSnapshot } from "@/lib/list-scroll-cache";
import { rememberGameReturnPath } from "@/lib/return-path";
import { seedGamePreview } from "@/lib/view-cache";
import { HomePlatformArt } from "./home-platform-art";
import { HomeFeaturedMedia } from "./home-featured-media";
import type { HomeData } from "./home-data";
export function featuredGameId(data: Schema<"Home">) {
  return data.recent[0]?.game.id;
}
export function HomeFeatured({ data }: { data: HomeData }) {
  const featured = data.featured;
  if (!featured) {
    return (
      <article className="panel home-featured-panel home-featured-empty">
        <div className="home-featured-copy">
          <p className="home-featured-kicker">
            <AppIcon name="gamepad-retro" />
            <span>你的下一场冒险</span>
          </p>
          <h2>挑一款，开始冒险。</h2>
          <p className="home-featured-intro">
            玩过的游戏会留在这里，方便下次回来。
          </p>
          <div className="home-featured-actions">
            <Link className="button" href="/library">
              浏览游戏库
            </Link>
          </div>
        </div>
      </article>
    );
  }
  const { recent, save } = featured;
  const game = recent.game;
  return (
    <article className="panel home-featured-panel">
      <HomeFeaturedMedia key={`${game.id}:${save?.id}:${save?.version}`} game={game} save={save} />
      <div className="home-featured-copy">
        <p className="home-featured-kicker">
          <AppIcon name="history" />
          <span>{save ? "继续上次的冒险" : "最近玩过"}</span>
        </p>
        <h2 title={game.title}>{game.title}</h2>
        <div className="home-featured-meta">
          <span className="home-featured-platform">
            <span>{game.directoryName}</span>
          </span>
          <span>
            {save ? <>{save.kind === "checkpoint" ? "即时存档" : "游戏内存档"} · <BrowserTime value={save.updatedAtMs} /></>
              : <>上次游玩 · <BrowserTime value={recent.lastPlayedAtMs} /></>}
          </span>
        </div>
        <div className="home-featured-actions">
          <LaunchButton
            gameId={game.id}
            saveId={save?.id} restoreWarning={save?.restoreWarning}
            coreId={save?.extinfo.coreId}
            disabled={save ? !save.restorable : false}
            returnTo="/"
          >
            {save?.restoreWarning === "core_changed" ? null : <AppIcon name="play" />}
            {save ? "从存档继续" : <span className="home-launch-label">
              <span className="home-launch-label-sizer" aria-hidden="true">从存档继续</span>
              <span>新的开始</span>
            </span>}
          </LaunchButton>
          <div className="home-featured-secondary-actions">
            <Link
              className="button secondary"
              href={`/games/${game.id}`}
              prefetch={false}
              onClick={() => openHomeGame(game)}
            >
              查看游戏详情
            </Link>
            <Link
              className="button secondary"
              href={`/saves?gameId=${game.id}`}
              prefetch={false}
              onClick={() => saveRouteScrollSnapshot("/", window.scrollY)}
            >
              查看存档
            </Link>
          </div>
        </div>
        <p className="home-launch-note" data-tone={launchNoteTone(save)}>
          {launchNote(save)}
        </p>
      </div>
    </article>
  );
}
function launchNoteTone(save: Schema<"Save"> | undefined): "bad" | "warn" | undefined {
  if (save && !save.restorable) { return "bad"; }
  if (save?.restoreWarning === "core_changed") { return "warn"; }
  return undefined;
}
function launchNote(save: Schema<"Save"> | undefined) {
  if (save && !save.restorable) { return "最新存档暂不可恢复，可在“查看存档”中查看详情。"; }
  if (save?.restoreWarning === "core_changed") { return "核心版本已变化，确认后尝试恢复。"; }
  if (save?.kind === "game_save") { return "启动后请在游戏内读取进度。"; }
  return save ? "本次将从存档位置启动" : "本次将启动全新游戏";
}
export function HomeRecent({ recent }: { recent: Schema<"RecentGame">[] }) {
  return (
    <section className="home-layer">
      <div className="home-section-head">
        <h2>最近玩过</h2>
        <Link href="/recent">查看全部</Link>
      </div>
      {recent.length ? (
        <HomeGameRail items={recent.map((item) => ({
          game: item.game, caption: <BrowserTime value={item.lastPlayedAtMs} />,
        }))} />
      ) : (
        <div className="home-inline-empty">最近玩过的游戏会出现在这里。</div>
      )}
    </section>
  );
}
export function HomeGameRail({ items }: { items: { game: Game; caption: ReactNode }[] }) {
  const rail = useEdgeFadeRail<HTMLDivElement>();
  return (
    <div ref={rail} className="home-horizontal-rail edge-fade-rail home-recent-rail">
      {items.map(({ game, caption }) => (
        <Link
          className="home-recent-card"
          key={game.id}
          href={`/games/${game.id}`}
          prefetch={false}
          onClick={() => openHomeGame(game)}
        >
          <span className="home-recent-cover">
            <Cover game={game} />
            <span className="home-poster-platform"><span>{game.directoryName}</span></span>
          </span>
          <span className="home-recent-copy">
            <strong title={game.title}>{game.title}</strong>
            <small>{caption}</small>
          </span>
        </Link>
      ))}
    </div>
  );
}
export function HomeFavorites({ games }: { games: Game[] }) {
  const favoritesRail = useEdgeFadeRail<HTMLDivElement>();
  return (
    <section className="home-layer home-favorites">
      <div className="home-favorites-head">
        <h2>一直喜欢的</h2>
        <Link href="/favorites">查看全部</Link>
      </div>
      <div className="home-favorites-body">
        {games.length ? (
          <div ref={favoritesRail} className="home-favorites-list edge-fade-rail">
            {games.slice(0, 3).map((game) => (
              <Link
                className="home-favorite-game"
                key={game.id}
                href={`/games/${game.id}`}
                prefetch={false}
                onClick={() => openHomeGame(game)}
              >
                <span className="home-favorite-cover">
                  {game.media.some((media) => media.kind === "cover") ? (
                    <Cover game={game} />
                  ) : (
                    <BrandMark variant="glyph" className="home-favorite-cover-fallback" />
                  )}
                </span>
                <span className="home-favorite-copy">
                  <strong>{game.title}</strong>
                  <small>{game.directoryName}</small>
                </span>
              </Link>
            ))}
          </div>
        ) : (
          <div className="home-favorites-empty">
            <AppIcon name="heart" />
            <div>
              <strong>把喜欢的游戏留在这里</strong>
              <p>在游戏卡片上点亮爱心，下次从这里出发。</p>
              <Link href="/library">浏览游戏库</Link>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
export function HomeDirectories({ directories }: { directories: Directory[] }) {
  const platformRail = useEdgeFadeRail<HTMLDivElement>();
  const populatedDirectories = directories.filter((directory) => directory.gameCount > 0);
  if (!populatedDirectories.length) { return null; }
  return (
    <section className="home-layer">
      <div className="home-section-head">
        <h2>换个平台逛逛</h2>
        <Link href="/library">浏览全部</Link>
      </div>
      <div ref={platformRail} className="home-horizontal-rail edge-fade-rail home-platform-rail">
        {populatedDirectories.map((directory) => (
          <article className="home-platform-card" key={directory.id}>
            <Link
              href={`/library?platformInstanceId=${encodeURIComponent(directory.id)}`}
              prefetch={false}
              onClick={() => saveRouteScrollSnapshot("/", window.scrollY)}
            >
              <HomePlatformArt key={directory.platformId} platformId={directory.platformId} />
              <span>
                <strong>{directory.name}</strong>
                <small>{directory.gameCount} 款游戏</small>
              </span>
            </Link>
          </article>
        ))}
      </div>
    </section>
  );
}
function openHomeGame(game: Game) {
  seedGamePreview(game);
  rememberGameReturnPath(game.id, "/");
  saveRouteScrollSnapshot("/", window.scrollY);
}
function Cover({ game }: { game: Game }) {
  const cover = game.media.find((media) => media.kind === "cover");
  return cover ? (
    <Image src={cover.url} alt="" fill sizes="240px" unoptimized />
  ) : (
    <span className="home-poster-placeholder">
      <small>{game.platformId}</small>
      <span>{game.title}</span>
    </span>
  );
}
