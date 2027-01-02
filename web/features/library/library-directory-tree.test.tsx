import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/components/toast-test-utils";
import type { Directory, Game } from "@/lib/api/types";
import {
  clearListScrollCache,
  requestListScrollRestore,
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

const PLATFORMS = ["nes", "snes", "gba", "gb", "nds", "psp", "psx", "arcade", "dos", "kirikiri"];

function makeDirectories(count: number): Directory[] {
  return Array.from({ length: count }, (_, index) => {
    const num = String(index + 1).padStart(2, "0");
    const platformId = PLATFORMS[index % PLATFORMS.length]!;
    return {
      id: `dir-${num}`,
      name: `测试目录 ${num}`,
      slug: `test-dir-${num}`,
      description: "",
      platformId,
      defaultCoreId: "mgba",
      coreIds: ["mgba"],
      enabled: true,
      gameCount: 5,
      version: 1,
    };
  });
}

function makeGame(id: string, title: string, dir: Directory): Game {
  return {
    id,
    version: 1,
    title,
    platformId: dir.platformId,
    platformInstanceId: dir.id,
    directoryName: dir.name,
    titleLetter: "T",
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

const directories = makeDirectories(24);

beforeEach(() => {
  clearListScrollCache();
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
    totalPublished: 120,
  });
  mocks.loadGameLetters.mockResolvedValue([{ letter: "T", offset: 0, count: 12 }]);
  mocks.loadGames.mockImplementation(
    async (_kind, query: { offset: number; platformInstanceId?: string }) => {
      const dir = directories.find((item) => item.id === query.platformInstanceId) ?? directories[0]!;
      return {
        items: [makeGame(`g-${dir.id}-1`, `Test Game ${dir.id}`, dir)],
        offset: query.offset,
        limit: 24,
        total: 12,
      };
    },
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("restores desktop directory tree scroll position, collapsed groups, and filter on breadcrumb return and popstate, but not on fresh navigation", async () => {
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });

  const first = render(<LibraryBrowser kind="library" initial={{ platformInstanceId: "dir-18" }} />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Test Game dir-18" })).toBeVisible());
  await waitFor(() => expect(document.querySelector('[data-tree-directory-id="dir-18"]')).not.toBeNull());

  const nav = screen.getByRole("navigation", { name: "游戏目录分类" });
  const firstGroupToggle = nav.querySelector<HTMLButtonElement>(".library-tree-group-toggle")!;
  fireEvent.click(firstGroupToggle);
  expect(firstGroupToggle).toHaveAttribute("aria-expanded", "false");

  nav.scrollTop = 460;
  fireEvent.click(screen.getByRole("link", { name: "Test Game dir-18" }));
  first.unmount();

  // Breadcrumb return restores scrollTop and collapsed groups.
  requestListScrollRestore("/library?platformInstanceId=dir-18");
  const returned = render(
    <LibraryBrowser kind="library" initial={{ platformInstanceId: "dir-18" }} />,
  );
  const returnedNav = screen.getByRole("navigation", { name: "游戏目录分类" });
  expect(returnedNav.scrollTop).toBe(460);
  expect(returnedNav.querySelector(".library-tree-group-toggle")).toHaveAttribute("aria-expanded", "false");
  returned.unmount();

  // Browser back (popstate) restores scrollTop and collapsed groups.
  window.history.replaceState(null, "", "/library?platformInstanceId=dir-18");
  window.dispatchEvent(new PopStateEvent("popstate"));
  const popped = render(
    <LibraryBrowser kind="library" initial={{ platformInstanceId: "dir-18" }} />,
  );
  const poppedNav = screen.getByRole("navigation", { name: "游戏目录分类" });
  expect(poppedNav.scrollTop).toBe(460);
  expect(poppedNav.querySelector(".library-tree-group-toggle")).toHaveAttribute("aria-expanded", "false");
  popped.unmount();

  // Fresh navigation starts at top with all groups expanded.
  const fresh = render(<LibraryBrowser kind="library" initial={{}} />);
  await waitFor(() => expect(document.querySelector('[data-tree-directory-id="dir-18"]')).not.toBeNull());
  const freshNav = screen.getByRole("navigation", { name: "游戏目录分类" });
  expect(freshNav.scrollTop).toBe(0);
  expect(freshNav.querySelector(".library-tree-group-toggle")).toHaveAttribute("aria-expanded", "true");
  fresh.unmount();

  raf.mockRestore();
  scrollTo.mockRestore();
});

it("waits for deferred directories on cold reload fallback before restoring directory tree scroll", async () => {
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });

  const first = render(<LibraryBrowser kind="library" initial={{}} />);
  await waitFor(() => expect(document.querySelector('[data-tree-directory-id="dir-20"]')).not.toBeNull());
  screen.getByRole("navigation", { name: "游戏目录分类" }).scrollTop = 520;
  fireEvent.click(screen.getByRole("link", { name: "Test Game dir-01" }));
  first.unmount();

  // Simulate full reload: drop memory caches while keeping sessionStorage.
  const persisted = window.sessionStorage.getItem("retrom.listScroll.snapshot");
  clearListScrollCache();
  clearViewCache();
  window.sessionStorage.setItem("retrom.listScroll.snapshot", persisted!);

  let resolveDirs!: (value: { items: Directory[] }) => void;
  mocks.loadDirectories.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveDirs = resolve;
      }),
  );

  requestListScrollRestore("/library");
  const reloaded = render(<LibraryBrowser kind="library" initial={{}} />);
  const reloadedNav = screen.getByRole("navigation", { name: "游戏目录分类" });
  expect(reloadedNav.scrollTop).toBe(0);

  resolveDirs({ items: directories });
  await waitFor(() => expect(reloadedNav.scrollTop).toBe(520));
  reloaded.unmount();

  raf.mockRestore();
  scrollTo.mockRestore();
});

it("aligns the anchored directory item even when earlier directories change height on return", async () => {
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  setCachedDirectories({ items: directories });

  let anchorDocTop = 640;
  const origRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains("library-tree-nav")) {
      return { x: 0, y: 120, top: 120, bottom: 520, left: 0, right: 208, width: 208, height: 400, toJSON: () => ({}) };
    }
    if (this.getAttribute("data-tree-directory-id") === "dir-18") {
      const nav = this.closest(".library-tree-nav");
      const scrollTop = nav ? nav.scrollTop : 0;
      const top = 120 + (anchorDocTop - scrollTop);
      return { x: 0, y: top, top, bottom: top + 36, left: 0, right: 192, width: 192, height: 36, toJSON: () => ({}) };
    }
    return origRect.call(this);
  };

  const first = render(<LibraryBrowser kind="library" initial={{ platformInstanceId: "dir-18" }} />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Test Game dir-18" })).toBeVisible());
  const firstNav = screen.getByRole("navigation", { name: "游戏目录分类" });
  firstNav.scrollTop = 480; // dir-18 sits at offset 640 - 480 = 160px from nav top.
  fireEvent.click(screen.getByRole("link", { name: "Test Game dir-18" }));
  first.unmount();

  // Suppose new directories were inserted above dir-18, shifting it down by +114px.
  anchorDocTop = 754;
  requestListScrollRestore("/library?platformInstanceId=dir-18");
  const returned = render(
    <LibraryBrowser kind="library" initial={{ platformInstanceId: "dir-18" }} />,
  );
  const returnedNav = screen.getByRole("navigation", { name: "游戏目录分类" });
  expect(returnedNav.scrollTop).toBe(594);
  const item = returnedNav.querySelector<HTMLElement>('[data-tree-directory-id="dir-18"]')!;
  expect(item.getBoundingClientRect().top - returnedNav.getBoundingClientRect().top).toBe(160);
  returned.unmount();

  HTMLElement.prototype.getBoundingClientRect = origRect;
  raf.mockRestore();
  scrollTo.mockRestore();
});

it("preserves directory tree scroll position across desktop collapse/expand and reveals offscreen active directory on fresh deep link", async () => {
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  setCachedDirectories({ items: directories });

  // Fresh deep-link to a directory located offscreen below the tree viewport.
  const origRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains("library-tree-nav")) {
      return { x: 0, y: 120, top: 120, bottom: 520, left: 0, right: 208, width: 208, height: 400, toJSON: () => ({}) };
    }
    if (this.getAttribute("data-tree-directory-id") === "dir-22") {
      const nav = this.closest(".library-tree-nav");
      const scrollTop = nav ? nav.scrollTop : 0;
      const top = 120 + (900 - scrollTop);
      return { x: 0, y: top, top, bottom: top + 36, left: 0, right: 192, width: 192, height: 36, toJSON: () => ({}) };
    }
    return origRect.call(this);
  };

  const view = render(<LibraryBrowser kind="library" initial={{ platformInstanceId: "dir-22" }} />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Test Game dir-22" })).toBeVisible());
  const nav = screen.getByRole("navigation", { name: "游戏目录分类" });
  // Centered: 900 - (400 - 36)/2 = 718, without scrolling window.
  expect(nav.scrollTop).toBe(718);
  expect(scrollTo).not.toHaveBeenCalled();

  // Scroll manually, collapse panel, then expand again: restores the manual scroll position.
  HTMLElement.prototype.getBoundingClientRect = origRect;
  nav.scrollTop = 310;
  fireEvent.click(screen.getByRole("button", { name: "收起目录树" }));
  expect(screen.queryByRole("navigation", { name: "游戏目录分类" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "展开目录树" }));
  const expandedNav = screen.getByRole("navigation", { name: "游戏目录分类" });
  expect(expandedNav.scrollTop).toBe(310);
  view.unmount();

  raf.mockRestore();
  scrollTo.mockRestore();
});
