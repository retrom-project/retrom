import { describe, expect, it } from "vitest";
import type { HomeData } from "@/features/home/home-data";
import type { Game, Schema } from "@/lib/api/types";
import {
  clearViewCache,
  getCachedDirectories,
  getCachedGameDetail,
  getCachedHome,
  getSeededGamePreview,
  removeCachedGameDetail,
  seedGamePreview,
  setCachedDirectories,
  setCachedGameDetail,
  setCachedHome,
  syncViewCacheScope,
  updateCachedGameDetailFavorite,
} from "./view-cache";

function makeGame(id: string, favorite = false): Game {
  return {
    id,
    platformInstanceId: "dir-nes",
    directoryName: "Nintendo Entertainment System",
    platformId: "nes",
    title: `Game ${id}`,
    titleLetter: "G",
    sortName: "",
    description: "",
    developer: "",
    publisher: "",
    genre: "",
    players: null,
    releaseYear: 1990,
    status: "published",
    source: "server_import",
    version: 1,
    contentHash: `hash-${id}`,
    tags: [],
    media: [],
    favorite,
    lastPlayedAtMs: null,
    createdAtMs: 1,
    updatedAtMs: 1,
  };
}

function makeHome(gameId: string): HomeData {
  return {
    recent: [],
    saves: [],
    favorites: [makeGame(gameId, true)],
    directories: [
      {
        id: "dir-nes",
        platformId: "nes",
        name: "NES",
        slug: "nes",
        description: "",
        defaultCoreId: "fceumm",
        coreIds: ["fceumm"],
        enabled: true,
        version: 1,
        gameCount: 1,
      },
    ],
    summary: { gameCount: 1, saveCount: 0 },
    featured: null,
  };
}

function makeDetail(id: string, favorite = false): Schema<"GameDetail"> {
  return {
    game: makeGame(id, favorite),
    files: [],
    coreIds: ["fceumm"],
    defaultCoreId: "fceumm",
    saves: [],
    favoriteFolderIds: [],
    runtimeConfig: { content: { kind: "SINGLE_FILE", entryFile: `${id}.nes` } },
  };
}

describe("view-cache", () => {
  it("persists and hydrates home and directories strictly within matching user and allowNsfw scope", () => {
    syncViewCacheScope("user-1", false);
    const home = makeHome("g-1");
    setCachedHome(home);
    expect(window.localStorage.getItem("retrom.viewCache.v1")).toContain("user-1");

    // Simulate a cold reload: preserve localStorage while resetting memory via mismatched/re-saved snapshot.
    const saved = window.localStorage.getItem("retrom.viewCache.v1")!;
    clearViewCache();
    window.localStorage.setItem("retrom.viewCache.v1", saved);

    // Same user & allowNsfw hydrates immediately.
    syncViewCacheScope("user-1", false);
    expect(getCachedHome()?.favorites[0]?.id).toBe("g-1");
    expect(getCachedDirectories()?.items[0]?.id).toBe("dir-nes");

    // Changing allowNsfw discards cached data and purges localStorage.
    syncViewCacheScope("user-1", true);
    expect(getCachedHome()).toBeNull();
    expect(getCachedDirectories()).toBeNull();
    expect(window.localStorage.getItem("retrom.viewCache.v1")).toBeNull();

    // Switching users never leaks previous user data.
    setCachedDirectories({ items: home.directories });
    syncViewCacheScope("user-2", true);
    expect(getCachedDirectories()).toBeNull();
    expect(window.localStorage.getItem("retrom.viewCache.v1")).toBeNull();
  });

  it("clears persisted snapshots on sign-out and ignores expired snapshots", () => {
    syncViewCacheScope("user-1", false);
    setCachedHome(makeHome("g-1"));
    syncViewCacheScope(null, false);
    expect(getCachedHome()).toBeNull();
    expect(window.localStorage.getItem("retrom.viewCache.v1")).toBeNull();

    window.localStorage.setItem(
      "retrom.viewCache.v1",
      JSON.stringify({
        userId: "user-1",
        allowNsfw: false,
        savedAtMs: Date.now() - 25 * 60 * 60 * 1000,
        home: makeHome("expired"),
        directories: null,
      }),
    );
    syncViewCacheScope("user-1", false);
    expect(getCachedHome()).toBeNull();
    expect(window.localStorage.getItem("retrom.viewCache.v1")).toBeNull();
  });

  it("stores bounded LRU game previews and details, patching favorites and removals", () => {
    for (let index = 0; index < 18; index += 1) {
      seedGamePreview(makeGame(`p-${index}`));
      setCachedGameDetail(makeDetail(`d-${index}`));
    }
    expect(getSeededGamePreview("p-0")).toBeNull();
    expect(getSeededGamePreview("p-17")?.id).toBe("p-17");
    expect(getCachedGameDetail("d-0")).toBeNull();
    expect(getCachedGameDetail("d-17")?.game.favorite).toBe(false);

    updateCachedGameDetailFavorite("d-17", true);
    expect(getCachedGameDetail("d-17")?.game.favorite).toBe(true);
    expect(getSeededGamePreview("d-17")?.favorite).toBe(true);

    removeCachedGameDetail("d-17");
    expect(getCachedGameDetail("d-17")).toBeNull();
    expect(getSeededGamePreview("d-17")).toBeNull();
  });
});
