"use client";
import { useCallback, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { HomeFeatured } from "./home-sections";
import { HomeDiscover } from "./home-discover";
import type { HomeData } from "./home-data";
import type { Resource } from "@/lib/use-resource";
import { ResourceState } from "@/components/resource-state";
import { MobilePullToRefresh } from "@/components/mobile-pull-to-refresh";
import { AppIcon } from "@/components/app-icon";

export function PhoneHome({ home }: { home: Resource<HomeData> }) {
  const [query, setQuery] = useState("");
  const [discoverRefreshKey, setDiscoverRefreshKey] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  const handleRefresh = useCallback(() => {
    home.reload();
    setDiscoverRefreshKey((value) => value + 1);
  }, [home]);

  function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    inputRef.current?.blur();
    const trimmed = query.trim();
    router.push(trimmed ? `/library?q=${encodeURIComponent(trimmed)}` : "/library");
  }

  return (
    <div className="phone-home">
      <MobilePullToRefresh enabled onRefresh={handleRefresh} />
      <form className="phone-home-search" action="/library" onSubmit={handleSearch}>
        <AppIcon name="search" />
        <input
          ref={inputRef}
          type="search"
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          name="q"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="想玩什么？搜一下"
          aria-label="搜索游戏"
        />
        <button>搜索</button>
      </form>
      <section className="phone-continue">
        <h1>今天，玩点什么？</h1>
        <div className="phone-continue-card">
          <ResourceState resource={home}>
            {(data) => <HomeFeatured data={data} />}
          </ResourceState>
        </div>
      </section>
      <HomeDiscover phone refreshKey={discoverRefreshKey} />
    </div>
  );
}
