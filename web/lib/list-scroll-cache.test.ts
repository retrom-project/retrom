import { beforeEach, expect, it } from "vitest";
import {
  captureActiveScrollSnapshot,
  clearListScrollCache,
  finishDirectoryLandingScrollRestore,
  finishListScrollRestore,
  finishRouteScrollRestore,
  hasDirectoryLandingScrollSnapshot,
  hasListScrollSnapshot,
  normalizeListHref,
  peekDirectoryLandingScrollRestore,
  peekListScrollRestore,
  peekRouteScrollRestore,
  registerActiveScrollCapture,
  removeCachedListGame,
  requestDirectoryLandingScrollRestore,
  requestListScrollRestore,
  saveDirectoryLandingScroll,
  saveListScrollSnapshot,
  saveRouteScrollSnapshot,
  updateCachedListGameFavorite,
} from "./list-scroll-cache";

function makePage(ids: string[], offset = 0, total = 100) {
  return {
    items: ids.map((id) => ({ id, favorite: false })),
    offset,
    limit: 24,
    total,
  };
}

beforeEach(() => {
  clearListScrollCache();
  window.history.replaceState(null, "", "/library");
});

it("normalizes query parameter ordering when matching snapshots", () => {
  expect(normalizeListHref("/library?tagId=t1&q=mario")).toBe("/library?q=mario&tagId=t1");
  saveListScrollSnapshot({
    href: "/library?tagId=t1&q=mario",
    page: makePage(["g-1", "g-2"]),
    scrollY: 1420,
    gameId: "g-2",
    viewMode: "grid",
  });

  expect(hasListScrollSnapshot("/library?q=mario&tagId=t1")).toBe(true);
  // Without an explicit back request or popstate, fresh navigation does not restore.
  expect(peekListScrollRestore("/library?q=mario&tagId=t1")).toBeNull();

  requestListScrollRestore("/library?q=mario&tagId=t1");
  const restored = peekListScrollRestore("/library?q=mario&tagId=t1");
  expect(restored).toEqual(
    expect.objectContaining({
      kind: "snapshot",
      scrollY: 1420,
      gameId: "g-2",
      viewMode: "grid",
    }),
  );

  finishListScrollRestore("/library?q=mario&tagId=t1");
  expect(peekListScrollRestore("/library?q=mario&tagId=t1")).toBeNull();
});

it("activates restore automatically on browser popstate to a snapshotted route", () => {
  saveListScrollSnapshot({
    href: "/library?platformInstanceId=dir-1",
    page: makePage(["g-1", "g-2"]),
    scrollY: 2100,
    gameId: "g-2",
    viewMode: "list",
  });

  window.history.replaceState(null, "", "/library?platformInstanceId=dir-1");
  window.dispatchEvent(new PopStateEvent("popstate"));

  const restored = peekListScrollRestore("/library?platformInstanceId=dir-1");
  expect(restored?.kind).toBe("snapshot");
  expect(restored?.scrollY).toBe(2100);
});

it("falls back to sessionStorage reload metadata when in-memory cache was cleared by a full page reload", () => {
  saveListScrollSnapshot({
    href: "/library",
    page: makePage(Array.from({ length: 72 }, (_, i) => `g-${i}`), 24, 300),
    scrollY: 3250,
    gameId: "g-50",
    anchorTop: 286,
    viewMode: "grid",
  });

  // Simulate an in-memory reset after window.location.reload() while sessionStorage remains.
  const persisted = window.sessionStorage.getItem("retrom.listScroll.snapshot");
  clearListScrollCache();
  window.sessionStorage.setItem("retrom.listScroll.snapshot", persisted!);

  expect(hasListScrollSnapshot("/library")).toBe(true);
  requestListScrollRestore("/library");
  expect(peekListScrollRestore("/library")).toEqual({
    kind: "reload",
    href: "/library",
    offset: 24,
    count: 72,
    scrollY: 3250,
    gameId: "g-50",
    fallbackGameId: "g-51",
    anchorTop: 286,
    viewMode: "grid",
  });
});

it("preserves long paginated depth above 240 items on reload fallback and tracks distinct game neighbors for saves", () => {
  saveListScrollSnapshot({
    href: "/library?tagId=tag-hack",
    page: makePage(Array.from({ length: 336 }, (_, i) => `g-${i}`), 0, 500),
    scrollY: 27324,
    gameId: "g-320",
    anchorTop: 385,
    viewMode: "list",
  });

  const persisted = window.sessionStorage.getItem("retrom.listScroll.snapshot");
  clearListScrollCache();
  window.sessionStorage.setItem("retrom.listScroll.snapshot", persisted!);

  requestListScrollRestore("/library?tagId=tag-hack");
  expect(peekListScrollRestore("/library?tagId=tag-hack")).toEqual({
    kind: "reload",
    href: "/library?tagId=tag-hack",
    offset: 0,
    count: 336,
    scrollY: 27324,
    gameId: "g-320",
    fallbackGameId: "g-321",
    anchorTop: 385,
    viewMode: "list",
  });

  // Save lists contain multiple save records per game; neighbor lookup resolves the next distinct gameId.
  saveListScrollSnapshot({
    href: "/saves",
    page: {
      items: [
        { id: "save-1", game: { id: "game-1" } },
        { id: "save-2", game: { id: "game-1" } },
        { id: "save-3", game: { id: "game-2" } },
      ],
      offset: 0,
      limit: 24,
      total: 3,
    },
    scrollY: 420,
    gameId: "game-1",
    anchorTop: 180,
    viewMode: "list",
  });
  requestListScrollRestore("/saves");
  const savesRestore = peekListScrollRestore("/saves");
  expect(savesRestore?.fallbackGameId).toBe("game-2");
  expect(savesRestore?.anchorTop).toBe(180);
});

it("syncs favorite toggles and game removals across cached library and favorites snapshots", () => {
  saveListScrollSnapshot({
    href: "/library",
    page: makePage(["g-1", "g-2"], 0, 2),
    scrollY: 800,
    gameId: "g-1",
    viewMode: "grid",
  });
  saveListScrollSnapshot({
    href: "/favorites",
    page: {
      items: [
        { id: "g-1", favorite: true },
        { id: "g-2", favorite: true },
      ],
      offset: 0,
      limit: 24,
      total: 2,
    },
    scrollY: 600,
    gameId: "g-1",
    viewMode: "grid",
  });

  updateCachedListGameFavorite("g-1", false);
  requestListScrollRestore("/library");
  const lib = peekListScrollRestore<{ items: { id: string; favorite: boolean }[]; offset: number; limit: number; total: number }>("/library");
  expect(lib?.kind === "snapshot" && lib.page.items[0]?.favorite).toBe(false);

  requestListScrollRestore("/favorites");
  const fav = peekListScrollRestore<{ items: { id: string }[]; offset: number; limit: number; total: number }>("/favorites");
  expect(fav?.kind === "snapshot" && fav.page.items.map((x) => x.id)).toEqual(["g-2"]);
  expect(fav?.kind === "snapshot" && fav.page.total).toBe(1);

  removeCachedListGame("g-2");
  requestListScrollRestore("/library");
  const libAfterWithdraw = peekListScrollRestore<{ items: { id: string }[]; offset: number; limit: number; total: number }>("/library");
  expect(libAfterWithdraw?.kind === "snapshot" && libAfterWithdraw.page.items.map((x) => x.id)).toEqual(["g-1"]);
  expect(libAfterWithdraw?.kind === "snapshot" && libAfterWithdraw.page.total).toBe(1);
});

it("evicts oldest snapshots beyond LRU capacity", () => {
  for (let i = 1; i <= 4; i += 1) {
    saveListScrollSnapshot({
      href: `/library?q=item-${i}`,
      page: makePage([`g-${i}`]),
      scrollY: i * 100,
      gameId: `g-${i}`,
      viewMode: "grid",
    });
  }
  expect(hasListScrollSnapshot("/library?q=item-1")).toBe(false);
  expect(hasListScrollSnapshot("/library?q=item-4")).toBe(true);
});

it("removes nested game entries from recent and saves snapshots when a game is withdrawn", () => {
  saveListScrollSnapshot({
    href: "/recent",
    page: {
      items: [{ game: { id: "g-1" }, lastPlayedAtMs: 1 }, { game: { id: "g-2" }, lastPlayedAtMs: 2 }],
      offset: 0,
      limit: 24,
      total: 2,
    },
    meta: { sort: "title" },
    scrollY: 700,
    gameId: "g-1",
    viewMode: "list",
  });

  removeCachedListGame("g-1");
  requestListScrollRestore("/recent");
  const restored = peekListScrollRestore<{
    items: Array<{ game: { id: string } }>;
    offset: number;
    limit: number;
    total: number;
  }>("/recent");
  expect(restored?.kind).toBe("snapshot");
  expect(restored?.kind === "snapshot" && restored.page.items.map((x) => x.game.id)).toEqual(["g-2"]);
  expect(restored?.kind === "snapshot" && restored.meta).toEqual({ sort: "title" });
});

it("persists mobile directory landing scroll independently from game list snapshots and restores on request or reload", () => {
  saveDirectoryLandingScroll({ scrollY: 1180, directoryId: "dir-gba", viewportWidth: 390, anchorTop: 240 });
  saveListScrollSnapshot({
    href: "/library?platformInstanceId=dir-gba",
    page: makePage(["g-1", "g-2"]),
    scrollY: 1850,
    gameId: "g-2",
    viewMode: "grid",
  });

  expect(hasDirectoryLandingScrollSnapshot()).toBe(true);
  expect(peekDirectoryLandingScrollRestore()).toBeNull();

  requestDirectoryLandingScrollRestore();
  expect(peekDirectoryLandingScrollRestore()).toEqual({
    scrollY: 1180,
    directoryId: "dir-gba",
    viewportWidth: 390,
    anchorTop: 240,
  });

  finishDirectoryLandingScrollRestore();
  expect(peekDirectoryLandingScrollRestore()).toBeNull();

  const persisted = window.sessionStorage.getItem("retrom.libraryLandingScroll.snapshot");
  expect(persisted).not.toBeNull();
  clearListScrollCache();
  window.sessionStorage.setItem("retrom.libraryLandingScroll.snapshot", persisted!);

  expect(hasDirectoryLandingScrollSnapshot()).toBe(true);
  requestDirectoryLandingScrollRestore();
  expect(peekDirectoryLandingScrollRestore()).toEqual({
    scrollY: 1180,
    directoryId: "dir-gba",
    viewportWidth: 390,
    anchorTop: 240,
  });
});

it("activates directory landing restore on popstate to /library but not on scoped library URLs", () => {
  saveDirectoryLandingScroll({ scrollY: 940, directoryId: "dir-nes", viewportWidth: 390 });

  window.history.replaceState(null, "", "/library?platformInstanceId=dir-nes");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(peekDirectoryLandingScrollRestore()).toBeNull();

  window.history.replaceState(null, "", "/library");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(peekDirectoryLandingScrollRestore()).toEqual({
    scrollY: 940,
    directoryId: "dir-nes",
    viewportWidth: 390,
  });
});

it("persists route scroll snapshots (e.g. Home) for request/popstate/reload and dispatches active capture callbacks", () => {
  saveRouteScrollSnapshot("/", 990);
  expect(hasListScrollSnapshot("/")).toBe(true);
  expect(peekRouteScrollRestore("/")).toBeNull();

  requestListScrollRestore("/");
  expect(peekRouteScrollRestore("/")).toEqual({ href: "/", scrollY: 990 });
  finishRouteScrollRestore("/");
  expect(peekRouteScrollRestore("/")).toBeNull();

  const persisted = window.sessionStorage.getItem("retrom.routeScroll.snapshot");
  clearListScrollCache();
  window.sessionStorage.setItem("retrom.routeScroll.snapshot", persisted!);
  window.history.replaceState(null, "", "/");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(peekRouteScrollRestore("/")).toEqual({ href: "/", scrollY: 990 });

  let captured = 0;
  const unregister = registerActiveScrollCapture(() => {
    captured += 1;
  });
  captureActiveScrollSnapshot();
  expect(captured).toBe(1);
  unregister();
  captureActiveScrollSnapshot();
  expect(captured).toBe(1);
});

it("persists and restores desktop directory tree scroll state across memory snapshots, popstate, and sessionStorage reload fallback", () => {
  saveListScrollSnapshot({
    href: "/library?platformInstanceId=dir-20",
    page: makePage(["g-1", "g-2"]),
    scrollY: 0,
    gameId: "g-1",
    viewMode: "grid",
    directoryTree: {
      scrollTop: 432.6,
      anchorDirectoryId: "dir-20",
      anchorOffset: 156.4,
      collapsedGroups: ["console", "console", ""],
      filterText: "GBA",
    },
  });

  requestListScrollRestore("/library?platformInstanceId=dir-20");
  const fromMemory = peekListScrollRestore("/library?platformInstanceId=dir-20");
  expect(fromMemory?.kind).toBe("snapshot");
  expect(fromMemory?.directoryTree).toEqual({
    scrollTop: 433,
    anchorDirectoryId: "dir-20",
    anchorOffset: 156,
    collapsedGroups: ["console"],
    filterText: "GBA",
  });

  const persisted = window.sessionStorage.getItem("retrom.listScroll.snapshot");
  expect(persisted).not.toBeNull();
  clearListScrollCache();
  window.sessionStorage.setItem("retrom.listScroll.snapshot", persisted!);

  window.history.replaceState(null, "", "/library?platformInstanceId=dir-20");
  window.dispatchEvent(new PopStateEvent("popstate"));
  const fromReload = peekListScrollRestore("/library?platformInstanceId=dir-20");
  expect(fromReload?.kind).toBe("reload");
  expect(fromReload?.directoryTree).toEqual({
    scrollTop: 433,
    anchorDirectoryId: "dir-20",
    anchorOffset: 156,
    collapsedGroups: ["console"],
    filterText: "GBA",
  });
});
