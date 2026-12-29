"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ResourceState } from "@/components/resource-state";
import type { Game, Schema } from "@/lib/api/types";
import { useResource } from "@/lib/use-resource";
import { peekRouteScrollRestore, saveRouteScrollSnapshot } from "@/lib/list-scroll-cache";
import { rememberGameReturnPath } from "@/lib/return-path";
import { getCachedDiscover, seedGamePreview, setCachedDiscover } from "@/lib/view-cache";
import { loadDiscover } from "./home-data";
import { HomeGameRail } from "./home-sections";

function loadPhoneDiscover(signal?: AbortSignal) { return loadDiscover(6, signal); }
function loadDesktopDiscover(signal?: AbortSignal) { return loadDiscover(12, signal); }

export function HomeDiscover({
  phone = false,
  refreshKey = 0,
}: {
  phone?: boolean;
  refreshKey?: number;
}) {
  const scope = phone ? "phone" : "desktop";
  const cachedDiscover = getCachedDiscover(scope);
  const [preserveCachedOnReturn] = useState(
    () => cachedDiscover !== null && peekRouteScrollRestore("/") !== null,
  );
  const onSuccess = useCallback(
    (data: Schema<"GamePage">) => setCachedDiscover(scope, data),
    [scope],
  );
  const discover = useResource(phone ? loadPhoneDiscover : loadDesktopDiscover, {
    initialData: cachedDiscover,
    onSuccess,
    skipInitialLoad: preserveCachedOnReturn,
  });
  const handledRefreshRef = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey > handledRefreshRef.current) {
      handledRefreshRef.current = refreshKey;
      discover.reload();
    }
  }, [discover, refreshKey]);
  return (
    <section className={phone ? undefined : "home-layer"} aria-label="发现游戏">
      <div className={phone ? "phone-section-head" : "home-section-head"}>
        <h2>发现游戏</h2>
        <Link href="/library">查看全部</Link>
      </div>
      <ResourceState resource={discover}>
        {({ items }) => items.length ? (
          phone ? <div className="phone-game-grid">
            {items.map((game) => <PhoneGame key={game.id} game={game} />)}
          </div> : <HomeGameRail items={items.map((game) => ({ game, caption: game.directoryName }))} />
        ) : <div className="home-inline-empty">游戏库中还没有可展示的游戏。</div>}
      </ResourceState>
    </section>
  );
}

function PhoneGame({ game }: { game: Game }) {
  const cover = game.media.find((item) => item.kind === "cover");
  return (
    <Link
      className="phone-game-card"
      href={`/games/${game.id}`}
      onClick={() => {
        seedGamePreview(game);
        rememberGameReturnPath(game.id, "/");
        saveRouteScrollSnapshot("/", window.scrollY);
      }}
    >
      <div className="phone-game-poster">
        {cover ? <Image src={cover.url} fill unoptimized sizes="45vw" alt="" /> : <span>{game.title}</span>}
      </div>
      <strong>{game.title}</strong>
      <small>{game.directoryName}</small>
    </Link>
  );
}
