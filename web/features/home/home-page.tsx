"use client";
import Link from "next/link";
import { ImmersiveEntryDialog } from "@/features/immersive/entry-dialog";
import { ImmersiveHomeEntry } from "./immersive-home-entry";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { PhoneHome } from "./phone-home";
import { HomeDiscover } from "./home-discover";
import { loadHome } from "./home-data";
import { useResource } from "@/lib/use-resource";
import { useRouteScrollRestore } from "@/lib/use-list-scroll-restore";
import { getCachedHome, setCachedHome } from "@/lib/view-cache";
import { PageHeader } from "@/components/ui";
import { ResourceState } from "@/components/resource-state";
import { AppIcon } from "@/components/app-icon";
import {
  HomeFeatured,
  HomeFavorites,
  HomeRecent,
  HomeDirectories,
  featuredGameId,
} from "./home-sections";
export function HomePage() {
  const home = useResource(loadHome, {
    initialData: getCachedHome(),
    onSuccess: setCachedHome,
  });
  useRouteScrollRestore("/", Boolean(home.data));
  const phone = usePhoneLayout();
  if (phone) {
    return (
      <><ImmersiveEntryDialog /><PhoneHome home={home} /></>
    );
  }
  return (
    <><ImmersiveEntryDialog /><div className="home-page">
      <PageHeader
        title="今天，玩点什么？"
        description="继续上次的冒险，或挑选你的下一款游戏。"
        actions={
          <>
            <form className="home-search" action="/library">
              <AppIcon name="search" />
              <input name="q" placeholder="搜索游戏…" aria-label="搜索游戏" />
            </form>
            <ImmersiveHomeEntry />
          </>
        }
      />
      <ResourceState resource={home}>
        {(data) => (
          <>
            <section className="home-layer">
              <HomeFeatured data={data} />
            </section>
            <HomeRecent
              recent={data.recent.filter(
                (item) => item.game.id !== featuredGameId(data),
              )}
            />
            <HomeDiscover />
            <HomeFavorites games={data.favorites} />
            <HomeDirectories directories={data.directories} />
            <section
              className="home-layer home-summary"
              aria-label="资料库概况"
            >
              <span>
                资料库 <strong>{data.summary.gameCount}</strong> 款游戏
              </span>
              <span>
                <strong>{data.summary.saveCount}</strong> 份存档
              </span>
              <Link href="/library">浏览游戏库</Link>
            </section>
          </>
        )}
      </ResourceState>
    </div></>
  );
}
