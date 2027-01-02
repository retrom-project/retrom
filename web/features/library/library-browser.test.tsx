import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/components/toast-test-utils";
import type { Directory, Game } from "@/lib/api/types";
import {
  requestDirectoryLandingScrollRestore,
  requestListScrollRestore,
  saveDirectoryLandingScroll,
} from "@/lib/list-scroll-cache";
import { clearViewCache, setCachedDirectories } from "@/lib/view-cache";
import { LibraryBrowser } from "./library-browser";

const mocks = vi.hoisted(() => ({
  phone: false,
  loadGames: vi.fn(),
  loadGameLetters: vi.fn(),
  loadDirectories: vi.fn(),
  loadCatalog: vi.fn(),
  loadTags: vi.fn(),
  loadSearchCapabilities: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/library",
  useRouter: () => ({
    replace: (url: string) => window.history.replaceState(null, "", url),
    push: (url: string) => window.history.pushState(null, "", url),
  }),
}));
vi.mock("@/lib/use-phone-layout", () => ({ usePhoneLayout: () => mocks.phone }));
vi.mock("./api", async (original) => ({
  ...(await original<object>()),
  loadGames: mocks.loadGames,
  loadGameLetters: mocks.loadGameLetters,
  loadDirectories: mocks.loadDirectories,
  loadCatalog: mocks.loadCatalog,
  loadTags: mocks.loadTags,
  loadSearchCapabilities: mocks.loadSearchCapabilities,
}));

const directories: Directory[] = [
  {
    id: "dir-gba",
    name: "GBA 汉化",
    slug: "gba",
    description: "",
    platformId: "gba",
    defaultCoreId: "mgba",
    coreIds: ["mgba"],
    enabled: true,
    gameCount: 30,
    version: 1,
  },
  {
    id: "dir-nes",
    name: "红白机经典",
    slug: "nes",
    description: "",
    platformId: "nes",
    defaultCoreId: "fceumm",
    coreIds: ["fceumm"],
    enabled: true,
    gameCount: 15,
    version: 1,
  },
];

function makeGame(id: string, title: string, titleLetter: string, dir: Directory): Game {
  return {
    id,
    version: 1,
    title,
    platformId: dir.platformId,
    platformInstanceId: dir.id,
    directoryName: dir.name,
    titleLetter,
    sortName: "",
    description: "",
    developer: "",
    publisher: "",
    genre: "",
    players: null,
    releaseYear: 2001,
    status: "published",
    source: "server_import",
    contentHash: id,
    favorite: false,
    tags: [],
    media: [],
    createdAtMs: 1,
    updatedAtMs: 1,
    lastPlayedAtMs: null,
  };
}

beforeEach(() => {
  clearViewCache();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/library");
  mocks.phone = false;
  mocks.loadDirectories.mockResolvedValue({ items: directories });
  mocks.loadCatalog.mockResolvedValue({ platforms: [], cores: [] });
  mocks.loadTags.mockResolvedValue({ items: [] });
  mocks.loadSearchCapabilities.mockResolvedValue({
    semanticAvailable: false,
    indexedCount: 0,
    totalPublished: 30,
  });
  mocks.loadGameLetters.mockResolvedValue([
    { letter: "A", offset: 0, count: 24 },
    { letter: "S", offset: 24, count: 6 },
  ]);
  mocks.loadGames.mockImplementation(async (_kind, query: { offset: number; platformInstanceId?: string }) => {
    const dir = directories.find((item) => item.id === query.platformInstanceId) ?? directories[0];
    if (query.offset >= 24) {
      return {
        items: [makeGame("g-s", "塞尔达传说", "S", dir)],
        offset: query.offset,
        limit: 24,
        total: 30,
      };
    }
    return {
      items: [makeGame("g-a", "Advance Wars", "A", dir)],
      offset: 0,
      limit: 24,
      total: 30,
    };
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("shows grouped directory cards on mobile landing without fetching games until a directory is selected", async () => {
  mocks.phone = true;
  render(<LibraryBrowser kind="library" initial={{}} />);

  await waitFor(() => expect(screen.getByRole("button", { name: /GBA 汉化/u })).toBeVisible());
  expect(screen.getByRole("button", { name: /红白机经典/u })).toBeVisible();
  expect(mocks.loadGames).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: /GBA 汉化/u }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Advance Wars" })).toBeVisible());
  expect(mocks.loadGames).toHaveBeenCalledWith(
    "library",
    expect.objectContaining({ platformInstanceId: "dir-gba", offset: 0 }),
    expect.any(AbortSignal),
  );

  fireEvent.click(screen.getByRole("button", { name: "S" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "塞尔达传说" })).toBeVisible());
  expect(screen.queryByText("前面还有 24 款游戏")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "全部目录" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /全部游戏/u })).toBeVisible());
});

it("shows floating directory panel, flicker-free horizontal letter jump, and grid/list toggle on desktop", async () => {
  mocks.phone = false;
  render(<LibraryBrowser kind="library" initial={{}} />);

  await waitFor(() => expect(screen.getByRole("heading", { name: "Advance Wars" })).toBeVisible());
  const panel = screen.getByRole("complementary", { name: "游戏目录" });
  expect(panel).toBeVisible();
  expect(document.querySelector(".library-section-head")).toBeNull();
  expect(document.querySelector(".letter-section-heading")).toBeNull();
  expect(document.querySelector('[data-letter-heading="A"] .letter-card-badge')).toHaveTextContent("A");
  expect(mocks.loadGameLetters).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "S" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "塞尔达传说" })).toBeVisible());
  expect(screen.queryByText("前面还有 24 款游戏")).toBeNull();
  expect(mocks.loadGameLetters).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("navigation", { name: "按字母跳转" })).toBeVisible();
  const sCard = document.querySelector('[data-letter-heading="S"]')!;
  expect(sCard).toHaveClass("is-letter-jump-target");
  const firstPhase = sCard.getAttribute("data-letter-highlight-phase");
  fireEvent.click(screen.getByRole("button", { name: "S" }));
  await waitFor(() =>
    expect(document.querySelector('[data-letter-heading="S"]')?.getAttribute("data-letter-highlight-phase")).not.toBe(
      firstPhase,
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "收起目录树" }));
  expect(screen.queryByRole("complementary", { name: "游戏目录" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "展开目录树" }));
  expect(screen.getByRole("complementary", { name: "游戏目录" })).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "紧凑列表视图" }));
  expect(document.querySelector(".library-game-list")).not.toBeNull();
  expect(document.querySelector(".library-list-row")).not.toBeNull();
  expect(document.querySelector('.letter-section-heading[data-letter-heading="S"]')).not.toBeNull();
});

it("hides letter navigation and group badges when total matching games is below 24", async () => {
  mocks.phone = false;
  const sparseLetters = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];
  mocks.loadGameLetters.mockResolvedValue(
    sparseLetters.map((letter, offset) => ({ letter, offset, count: 1 })),
  );
  mocks.loadGames.mockResolvedValue({
    items: sparseLetters.map((letter) => makeGame(`g-${letter}`, `${letter} Game`, letter, directories[0])),
    offset: 0,
    limit: 24,
    total: sparseLetters.length,
  });

  render(<LibraryBrowser kind="library" initial={{}} />);

  await waitFor(() => expect(screen.getByRole("heading", { name: "A Game" })).toBeVisible());
  expect(screen.queryByRole("navigation", { name: "按字母跳转" })).toBeNull();
  expect(document.querySelector(".letter-section-heading")).toBeNull();
  expect(document.querySelector(".letter-card-badge")).toBeNull();
});

it("hydrates legacy tagId, supports multi-tag include/exclude chips, quick hide-hack toggle, and hides LetterIndex on relevance sort", async () => {
  let resolveTags!: (value: {
    items: Array<{ id: string; name: string; nsfw?: boolean; version: number; gameCount: number }>;
  }) => void;
  mocks.loadTags.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveTags = resolve;
      }),
  );

  render(<LibraryBrowser kind="library" initial={{ tagId: "tag-rpg" }} />);

  expect(screen.getByText("标签：加载中…")).toBeVisible();

  resolveTags({
    items: [
      { id: "tag-act", name: "动作", version: 1, gameCount: 10 },
      { id: "tag-rpg", name: "角色扮演", version: 1, gameCount: 5 },
      { id: "tag-hack-uuid", name: "Hack", version: 1, gameCount: 8 },
    ],
  });

  await waitFor(() => expect(screen.getByText("标签：角色扮演")).toBeVisible());

  const includeSelect = screen.getByRole("combobox", { name: "包含标签" });
  fireEvent.change(includeSelect, { target: { value: "tag-act" } });
  await waitFor(() =>
    expect(mocks.loadGames).toHaveBeenLastCalledWith(
      "library",
      expect.objectContaining({ tagIds: ["tag-rpg", "tag-act"] }),
      expect.any(AbortSignal),
    ),
  );
  expect(screen.getByText("标签：动作")).toBeVisible();

  // Dynamic "隐藏 Hack" button toggles the active Hack tag UUID into excludeTagIds.
  const hideHackButton = screen.getByRole("button", { name: "隐藏 Hack" });
  fireEvent.click(hideHackButton);
  await waitFor(() =>
    expect(mocks.loadGames).toHaveBeenLastCalledWith(
      "library",
      expect.objectContaining({
        tagIds: ["tag-rpg", "tag-act"],
        excludeTagIds: ["tag-hack-uuid"],
      }),
      expect.any(AbortSignal),
    ),
  );
  expect(hideHackButton).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("排除：Hack")).toBeVisible();

  // Remove one include tag chip and verify directory switch preserves remaining tags.
  fireEvent.click(screen.getByRole("button", { name: "移除包含标签 动作" }));
  fireEvent.click(screen.getByRole("button", { name: /红白机经典/u }));
  await waitFor(() =>
    expect(mocks.loadGames).toHaveBeenLastCalledWith(
      "library",
      expect.objectContaining({
        platformInstanceId: "dir-nes",
        tagIds: ["tag-rpg"],
        excludeTagIds: ["tag-hack-uuid"],
      }),
      expect.any(AbortSignal),
    ),
  );

  // Searching switches default sort to relevance and hides LetterIndex.
  const searchInput = screen.getByRole("searchbox", { name: "搜索游戏" });
  fireEvent.change(searchInput, { target: { value: "塞尔达" } });
  fireEvent.keyDown(searchInput, { key: "Enter" });
  await waitFor(() =>
    expect(mocks.loadGames).toHaveBeenLastCalledWith(
      "library",
      expect.objectContaining({ q: "塞尔达", sort: "relevance" }),
      expect.any(AbortSignal),
    ),
  );
  expect(screen.queryByRole("navigation", { name: "按字母跳转" })).toBeNull();
});

it("triggers progressive hybrid search on Enter, displays active AI chip, allows switching back to lexical, and shows degraded notice", async () => {
  mocks.loadSearchCapabilities.mockResolvedValue({
    semanticAvailable: true,
    indexedCount: 30,
    totalPublished: 30,
  });
  mocks.loadGames.mockImplementation(
    async (_kind, query: { q: string; searchMode?: string }) => ({
      items: [makeGame("g-ms", "合金弹头", "H", directories[0])],
      offset: 0,
      limit: 24,
      total: 1,
      searchMeta:
        query.searchMode === "hybrid"
          ? {
              requestedMode: "hybrid",
              effectiveMode: query.q === "degraded" ? "lexical" : "hybrid",
              degraded: query.q === "degraded",
              tookMs: 14,
            }
          : undefined,
    }),
  );

  render(<LibraryBrowser kind="library" initial={{}} />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "合金弹头" })).toBeVisible());

  const input = screen.getByRole("searchbox", { name: "搜索游戏" });
  fireEvent.change(input, { target: { value: "Metal Slug" } });
  expect(screen.getByRole("button", { name: "AI 语义搜索" })).toBeVisible();

  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() =>
    expect(mocks.loadGames).toHaveBeenLastCalledWith(
      "library",
      expect.objectContaining({ q: "Metal Slug", searchMode: "hybrid", sort: "relevance" }),
      expect.any(AbortSignal),
    ),
  );
  expect(await screen.findByText("✨ 已启用 AI 语义扩展")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "仅关键词" }));
  await waitFor(() =>
    expect(mocks.loadGames).toHaveBeenLastCalledWith(
      "library",
      expect.objectContaining({ q: "Metal Slug", searchMode: "lexical" }),
      expect.any(AbortSignal),
    ),
  );
  expect(screen.queryByText("✨ 已启用 AI 语义扩展")).toBeNull();

  fireEvent.change(input, { target: { value: "degraded" } });
  fireEvent.click(screen.getByRole("button", { name: "AI 语义搜索" }));
  expect(await screen.findByText("语义服务暂不可用，当前展示多字段关键词结果")).toBeVisible();
});

it("loads the runtime catalog on demand only when a platform filter is active", async () => {
  mocks.loadCatalog.mockResolvedValue({
    platforms: [{ id: "nes", name: "NES / Famicom" }],
    cores: [],
  });
  const { unmount } = render(<LibraryBrowser kind="library" initial={{}} />);
  await waitFor(() => expect(mocks.loadGames).toHaveBeenCalled());
  expect(mocks.loadCatalog).not.toHaveBeenCalled();

  unmount();
  render(<LibraryBrowser kind="library" initial={{ platformId: "nes" }} />);
  await waitFor(() => expect(mocks.loadCatalog).toHaveBeenCalledOnce());
  expect(await screen.findByText("平台：NES / Famicom")).toBeVisible();
});

it("restores loaded items and scroll position when returning via detail breadcrumb or browser back, but not on fresh navigation", async () => {
  const pageOne = Array.from({ length: 24 }, (_, index) =>
    makeGame(`g-${index}`, `Game ${String(index).padStart(2, "0")}`, "A", directories[0]),
  );
  const pageTwo = Array.from({ length: 24 }, (_, index) =>
    makeGame(`g-${24 + index}`, `Game ${String(24 + index).padStart(2, "0")}`, "S", directories[0]),
  );
  mocks.loadGames.mockImplementation(async (_kind, query: { offset: number }) => ({
    items: query.offset >= 24 ? pageTwo : pageOne,
    offset: query.offset,
    limit: 24,
    total: 48,
  }));

  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  Object.defineProperty(window, "scrollY", { value: 1850, configurable: true, writable: true });

  const first = render(<LibraryBrowser kind="library" initial={{}} />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Game 00" })).toBeVisible());
  fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Game 40" })).toBeVisible());

  fireEvent.click(screen.getByRole("link", { name: "Game 40" }));
  first.unmount();
  mocks.loadGames.mockClear();

  requestListScrollRestore("/library");
  const returned = render(<LibraryBrowser kind="library" initial={{}} />);
  expect(screen.getByRole("heading", { name: "Game 40" })).toBeVisible();
  expect(mocks.loadGames).not.toHaveBeenCalled();
  expect(scrollTo).toHaveBeenCalledWith(0, 1850);
  returned.unmount();

  scrollTo.mockClear();
  window.history.replaceState(null, "", "/library");
  window.dispatchEvent(new PopStateEvent("popstate"));
  const popped = render(<LibraryBrowser kind="library" initial={{}} />);
  expect(screen.getByRole("heading", { name: "Game 40" })).toBeVisible();
  expect(mocks.loadGames).not.toHaveBeenCalled();
  expect(scrollTo).toHaveBeenCalledWith(0, 1850);
  popped.unmount();

  scrollTo.mockClear();
  render(<LibraryBrowser kind="library" initial={{}} />);
  await waitFor(() => expect(mocks.loadGames).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("heading", { name: "Game 40" })).toBeNull();
  expect(scrollTo).not.toHaveBeenCalledWith(0, 1850);

  raf.mockRestore();
  scrollTo.mockRestore();
});

it("restores mobile directory landing scroll position on scope back, popstate back, and after returning from game detail", async () => {
  mocks.phone = true;
  const pageOne = Array.from({ length: 24 }, (_, index) =>
    makeGame(`g-${index}`, `Game ${String(index).padStart(2, "0")}`, "A", directories[0]),
  );
  const pageTwo = Array.from({ length: 24 }, (_, index) =>
    makeGame(`g-${24 + index}`, `Game ${String(24 + index).padStart(2, "0")}`, "S", directories[0]),
  );
  mocks.loadGames.mockImplementation(async (_kind, query: { offset: number }) => ({
    items: query.offset >= 24 ? pageTwo : pageOne,
    offset: query.offset,
    limit: 24,
    total: 48,
  }));

  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  Object.defineProperty(window, "innerWidth", { value: 390, configurable: true, writable: true });
  Object.defineProperty(window, "scrollY", { value: 1120, configurable: true, writable: true });

  const view = render(<LibraryBrowser kind="library" initial={{}} />);
  await waitFor(() => expect(screen.getByRole("button", { name: /GBA 汉化/u })).toBeVisible());

  fireEvent.click(screen.getByRole("button", { name: /GBA 汉化/u }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Game 00" })).toBeVisible());
  expect(scrollTo).toHaveBeenCalledWith(0, 0);

  scrollTo.mockClear();
  window.scrollY = 420;
  fireEvent.click(screen.getByRole("button", { name: "全部目录" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /GBA 汉化/u })).toBeVisible());
  expect(scrollTo).toHaveBeenCalledWith(0, 1120);

  scrollTo.mockClear();
  window.scrollY = 1480;
  fireEvent.click(screen.getByRole("button", { name: /红白机经典/u }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Game 00" })).toBeVisible());
  view.rerender(<LibraryBrowser kind="library" initial={{ platformInstanceId: "dir-nes" }} />);

  scrollTo.mockClear();
  window.scrollY = 0;
  window.history.replaceState(null, "", "/library");
  window.dispatchEvent(new PopStateEvent("popstate"));
  view.rerender(<LibraryBrowser kind="library" initial={{}} />);
  await waitFor(() => expect(screen.getByRole("button", { name: /红白机经典/u })).toBeVisible());
  expect(scrollTo).toHaveBeenCalledWith(0, 1480);

  // Enter directory -> load more -> open game detail (unmounts browser) -> return to directory -> return to landing.
  window.scrollY = 1480;
  fireEvent.click(screen.getByRole("button", { name: /GBA 汉化/u }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Game 00" })).toBeVisible());
  fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Game 40" })).toBeVisible());
  window.scrollY = 1850;
  fireEvent.click(screen.getByRole("link", { name: "Game 40" }));
  view.unmount();
  mocks.loadGames.mockClear();

  scrollTo.mockClear();
  requestListScrollRestore("/library?platformInstanceId=dir-gba");
  const returnedDir = render(<LibraryBrowser kind="library" initial={{ platformInstanceId: "dir-gba" }} />);
  expect(screen.getByRole("heading", { name: "Game 40" })).toBeVisible();
  expect(scrollTo).toHaveBeenCalledWith(0, 1850);
  await waitFor(() => expect(screen.getByRole("button", { name: "全部目录" })).toBeVisible());

  scrollTo.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "全部目录" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /GBA 汉化/u })).toBeVisible());
  expect(scrollTo).toHaveBeenCalledWith(0, 1480);
  returnedDir.unmount();

  // Fresh navigation to /library does not restore the previous landing position.
  scrollTo.mockClear();
  render(<LibraryBrowser kind="library" initial={{}} />);
  await waitFor(() => expect(screen.getByRole("button", { name: /GBA 汉化/u })).toBeVisible());
  expect(scrollTo).not.toHaveBeenCalledWith(0, 1480);

  raf.mockRestore();
  scrollTo.mockRestore();
});

it("waits for directories to load before restoring landing scroll, falls back to card on width change, and resets to top without snapshot", async () => {
  mocks.phone = true;
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  Object.defineProperty(window, "innerWidth", { value: 390, configurable: true, writable: true });
  Object.defineProperty(window, "scrollY", { value: 640, configurable: true, writable: true });

  // Entering a directory directly (e.g. from Home) and tapping "全部目录" resets scroll to top.
  const directDir = render(<LibraryBrowser kind="library" initial={{ platformInstanceId: "dir-gba" }} />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Advance Wars" })).toBeVisible());
  fireEvent.click(screen.getByRole("button", { name: "全部目录" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /GBA 汉化/u })).toBeVisible());
  expect(scrollTo).toHaveBeenCalledWith(0, 0);
  directDir.unmount();

  // Deferred directories load (cold cache after full reload): scroll only after cards are mounted.
  clearViewCache();
  scrollTo.mockClear();
  let resolveDirs!: (value: { items: Directory[] }) => void;
  mocks.loadDirectories.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveDirs = resolve;
      }),
  );
  saveDirectoryLandingScroll({ scrollY: 980, directoryId: "dir-nes", viewportWidth: 390 });
  requestDirectoryLandingScrollRestore();
  const deferred = render(<LibraryBrowser kind="library" initial={{}} />);
  expect(screen.getByRole("status")).toHaveTextContent("正在加载游戏目录");
  expect(scrollTo).not.toHaveBeenCalledWith(0, 980);

  resolveDirs({ items: directories });
  await waitFor(() => expect(screen.getByRole("button", { name: /红白机经典/u })).toBeVisible());
  expect(scrollTo).toHaveBeenCalledWith(0, 980);
  deferred.unmount();

  // Width change fallback (e.g. orientation change): scrolls clicked directory card into view.
  scrollTo.mockClear();
  const scrollIntoView = vi.fn();
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  window.innerWidth = 844;
  requestDirectoryLandingScrollRestore();
  const rotated = render(<LibraryBrowser kind="library" initial={{}} />);
  await waitFor(() => expect(screen.getByRole("button", { name: /红白机经典/u })).toBeVisible());
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
  expect(scrollTo).not.toHaveBeenCalledWith(0, 980);
  rotated.unmount();

  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  raf.mockRestore();
  scrollTo.mockRestore();
});

it("renders mobile directory cards immediately from view cache while revalidating in the background", async () => {
  mocks.phone = true;
  setCachedDirectories({ items: directories });
  let resolveRefresh!: (value: { items: Directory[] }) => void;
  mocks.loadDirectories.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }),
  );

  render(<LibraryBrowser kind="library" initial={{}} />);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("button", { name: /GBA 汉化/u })).toHaveTextContent("30 款游戏");

  resolveRefresh({
    items: directories.map((item) => (item.id === "dir-gba" ? { ...item, gameCount: 31 } : item)),
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /GBA 汉化/u })).toHaveTextContent("31 款游戏"),
  );
});

it("aligns the clicked card anchor on mobile tag-list return even when offscreen intrinsic heights shift scrollY", async () => {
  mocks.phone = true;
  const pageOne = Array.from({ length: 24 }, (_, index) =>
    makeGame(`g-${index}`, `Hack ${String(index).padStart(2, "0")}`, "A", directories[0]),
  );
  const pageTwo = Array.from({ length: 24 }, (_, index) =>
    makeGame(`g-${24 + index}`, `Hack ${String(24 + index).padStart(2, "0")}`, "S", directories[0]),
  );
  mocks.loadGames.mockImplementation(async (_kind, query: { offset: number }) => ({
    items: query.offset >= 24 ? pageTwo : pageOne,
    offset: query.offset,
    limit: 24,
    total: 48,
  }));

  let simulatedScrollY = 38246;
  let cardDocTop = 38246 + 286;
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => simulatedScrollY,
    set: (value: number) => {
      simulatedScrollY = value;
    },
  });
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation((_x, y) => {
    if (typeof y === "number") {
      simulatedScrollY = y;
    }
  });
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  const origRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.getAttribute("data-window-item") === "g-40") {
      const top = cardDocTop - simulatedScrollY;
      return { x: 0, y: top, top, bottom: top + 273, left: 0, right: 166, width: 166, height: 273, toJSON: () => ({}) };
    }
    return origRect.call(this);
  };

  const first = render(<LibraryBrowser kind="library" initial={{ tagId: "tag-hack" }} />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Hack 00" })).toBeVisible());
  fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Hack 40" })).toBeVisible());
  fireEvent.click(screen.getByRole("link", { name: "Hack 40" }));
  first.unmount();

  // Simulate remount where offscreen cards above g-40 inflate by +1800px before layout settles.
  simulatedScrollY = 0;
  cardDocTop = 38246 + 286 + 1800;
  scrollTo.mockClear();
  requestListScrollRestore("/library?tagIds=tag-hack");
  const returned = render(<LibraryBrowser kind="library" initial={{ tagId: "tag-hack" }} />);
  expect(screen.getByRole("heading", { name: "Hack 40" })).toBeVisible();
  expect(simulatedScrollY).toBe(38246 + 1800);
  const restoredCard = document.querySelector('[data-window-item="g-40"]')!;
  expect(restoredCard.getBoundingClientRect().top).toBe(286);
  returned.unmount();

  HTMLElement.prototype.getBoundingClientRect = origRect;
  raf.mockRestore();
  scrollTo.mockRestore();
});

it("waits for async letter headings on cold reload fallback before applying scroll restoration", async () => {
  mocks.phone = true;
  const pageOne = Array.from({ length: 24 }, (_, index) =>
    makeGame(`g-${index}`, `Hack ${String(index).padStart(2, "0")}`, "A", directories[0]),
  );
  mocks.loadGames.mockResolvedValue({
    items: pageOne,
    offset: 0,
    limit: 24,
    total: 48,
  });

  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  Object.defineProperty(window, "scrollY", { value: 920, configurable: true, writable: true });

  const first = render(<LibraryBrowser kind="library" initial={{ tagId: "tag-hack" }} />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Hack 10" })).toBeVisible());
  fireEvent.click(screen.getByRole("link", { name: "Hack 10" }));
  first.unmount();

  // Simulate full reload: drop in-memory snapshot while keeping sessionStorage metadata.
  const persisted = window.sessionStorage.getItem("retrom.listScroll.snapshot");
  const { clearListScrollCache } = await import("@/lib/list-scroll-cache");
  clearListScrollCache();
  window.sessionStorage.setItem("retrom.listScroll.snapshot", persisted!);

  let resolveLetters!: (value: Array<{ letter: string; offset: number; count: number }>) => void;
  mocks.loadGameLetters.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveLetters = resolve;
      }),
  );

  scrollTo.mockClear();
  requestListScrollRestore("/library?tagIds=tag-hack");
  const reloaded = render(<LibraryBrowser kind="library" initial={{ tagId: "tag-hack" }} />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Hack 10" })).toBeVisible());
  expect(scrollTo).not.toHaveBeenCalledWith(0, 920);

  resolveLetters([
    { letter: "A", offset: 0, count: 24 },
    { letter: "S", offset: 24, count: 24 },
  ]);
  await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 920));
  reloaded.unmount();

  raf.mockRestore();
  scrollTo.mockRestore();
});
