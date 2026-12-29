import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Directory, Game } from "@/lib/api/types";
import { clearViewCache, getCachedDirectories } from "@/lib/view-cache";
import { clearListScrollCache, requestListScrollRestore } from "@/lib/list-scroll-cache";
import type { HomeData } from "./home-data";
import { HomePage } from "./home-page";

const mocks = vi.hoisted(() => ({
  phone: true,
  push: vi.fn(),
  loadHome: vi.fn(),
  loadDiscover: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@/lib/use-phone-layout", () => ({ usePhoneLayout: () => mocks.phone }));
vi.mock("@/features/immersive/entry-dialog", () => ({ ImmersiveEntryDialog: () => null }));
vi.mock("./immersive-home-entry", () => ({ ImmersiveHomeEntry: () => null }));
vi.mock("@/features/player/launch-button", () => ({
  LaunchButton: ({ children }: { children: React.ReactNode }) => <button type="button">{children}</button>,
}));
vi.mock("./home-data", () => ({
  loadHome: mocks.loadHome,
  loadDiscover: mocks.loadDiscover,
}));

const sampleDir: Directory = {
  id: "dir-gba",
  name: "GBA 汉化",
  slug: "gba",
  description: "",
  platformId: "gba",
  defaultCoreId: "mgba",
  coreIds: ["mgba"],
  enabled: true,
  gameCount: 12,
  version: 1,
};

function makeGame(id: string, title: string): Game {
  return {
    id,
    version: 1,
    title,
    platformId: "gba",
    platformInstanceId: sampleDir.id,
    directoryName: sampleDir.name,
    titleLetter: "A",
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
    lastPlayedAtMs: 1000,
  };
}

function makeHomeData(title: string): HomeData {
  const game = makeGame("g-featured", title);
  const recent = { game, lastPlayedAtMs: 1000 };
  return {
    recent: [recent],
    saves: [],
    favorites: [],
    directories: [sampleDir],
    summary: { gameCount: 12, saveCount: 0 },
    featured: { recent },
  };
}

beforeEach(() => {
  mocks.phone = true;
  mocks.push.mockReset();
  mocks.loadHome.mockReset();
  mocks.loadDiscover.mockReset();
  clearViewCache();
  clearListScrollCache();
});

afterEach(() => {
  cleanup();
});

it("starts mobile discovery in parallel with home load, seeds directory cache, and renders cached home immediately on revisit", async () => {
  let resolveHome!: (value: HomeData) => void;
  let resolveDiscover!: (value: { items: Game[]; total: number; offset: number; limit: number }) => void;
  mocks.loadHome.mockImplementationOnce(() => new Promise((resolve) => { resolveHome = resolve; }));
  mocks.loadDiscover.mockImplementationOnce(() => new Promise((resolve) => { resolveDiscover = resolve; }));

  const first = render(<HomePage />);
  // Search bar, heading, and discovery request are active immediately before loadHome resolves.
  expect(screen.getByRole("heading", { name: "今天，玩点什么？" })).toBeVisible();
  expect(screen.getByRole("searchbox", { name: "搜索游戏" })).toBeVisible();
  expect(mocks.loadHome).toHaveBeenCalledTimes(1);
  expect(mocks.loadDiscover).toHaveBeenCalledTimes(1);

  resolveHome(makeHomeData("黄金太阳"));
  resolveDiscover({ items: [makeGame("g-d1", "火焰纹章")], total: 1, offset: 0, limit: 6 });

  await waitFor(() => expect(screen.getByRole("heading", { name: "黄金太阳" })).toBeVisible());
  await waitFor(() => expect(screen.getByRole("link", { name: /火焰纹章/u })).toBeVisible());
  expect(getCachedDirectories()).toEqual({ items: [sampleDir] });

  // Submitting mobile search uses SPA router navigation.
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索游戏" }), { target: { value: " 塞尔达 " } });
  fireEvent.submit(screen.getByRole("searchbox", { name: "搜索游戏" }).closest("form")!);
  expect(mocks.push).toHaveBeenCalledWith("/library?q=%E5%A1%9E%E5%B0%94%E8%BE%BE");

  first.unmount();

  // Revisit renders cached hero + discovery immediately on frame 0 without loading spinner while refreshing in background.
  let resolveSecondHome!: (value: HomeData) => void;
  let resolveSecondDiscover!: (value: { items: Game[]; total: number; offset: number; limit: number }) => void;
  mocks.loadHome.mockImplementationOnce(() => new Promise((resolve) => { resolveSecondHome = resolve; }));
  mocks.loadDiscover.mockImplementationOnce(() => new Promise((resolve) => { resolveSecondDiscover = resolve; }));

  render(<HomePage />);
  expect(screen.queryByText("正在加载…")).toBeNull();
  expect(screen.getByRole("heading", { name: "黄金太阳" })).toBeVisible();
  expect(screen.getByRole("link", { name: /火焰纹章/u })).toBeVisible();

  resolveSecondHome(makeHomeData("星之卡比"));
  resolveSecondDiscover({ items: [makeGame("g-d2", "逆转裁判")], total: 1, offset: 0, limit: 6 });
  await waitFor(() => expect(screen.getByRole("heading", { name: "星之卡比" })).toBeVisible());
  await waitFor(() => expect(screen.getByRole("link", { name: /逆转裁判/u })).toBeVisible());
});

it("saves home scroll position before opening a game and restores it on return navigation", async () => {
  mocks.phone = false;
  const homeData: HomeData = {
    ...makeHomeData("黄金太阳"),
    favorites: [makeGame("g-fav", "火焰纹章")],
  };
  mocks.loadHome.mockResolvedValue(homeData);
  mocks.loadDiscover.mockResolvedValue({ items: [], total: 0, offset: 0, limit: 12 });

  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  Object.defineProperty(window, "scrollY", { value: 990, configurable: true, writable: true });

  const first = render(<HomePage />);
  await waitFor(() => expect(screen.getByRole("link", { name: /火焰纹章/u })).toBeVisible());
  fireEvent.click(screen.getByRole("link", { name: /火焰纹章/u }));
  first.unmount();

  scrollTo.mockClear();
  requestListScrollRestore("/");
  const returned = render(<HomePage />);
  await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 990));
  returned.unmount();

  scrollTo.mockClear();
  render(<HomePage />);
  await waitFor(() => expect(screen.getByRole("link", { name: /火焰纹章/u })).toBeVisible());
  expect(scrollTo).not.toHaveBeenCalledWith(0, 990);

  raf.mockRestore();
  scrollTo.mockRestore();
});

it("keeps cached mobile discovery cards stable when returning to home from a game detail", async () => {
  mocks.phone = true;
  mocks.loadHome.mockResolvedValue(makeHomeData("黄金太阳"));
  mocks.loadDiscover.mockResolvedValue({
    items: [makeGame("g-d1", "火焰纹章"), makeGame("g-d2", "逆转裁判")],
    total: 2,
    offset: 0,
    limit: 6,
  });

  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  Object.defineProperty(window, "scrollY", { value: 987, configurable: true, writable: true });

  const first = render(<HomePage />);
  await waitFor(() => expect(screen.getByRole("link", { name: /火焰纹章/u })).toBeVisible());
  expect(mocks.loadDiscover).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("link", { name: /火焰纹章/u }));
  first.unmount();

  mocks.loadDiscover.mockClear();
  scrollTo.mockClear();
  requestListScrollRestore("/");
  const returned = render(<HomePage />);
  await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 987));
  expect(screen.getByRole("link", { name: /火焰纹章/u })).toBeVisible();
  expect(screen.getByRole("link", { name: /逆转裁判/u })).toBeVisible();
  expect(mocks.loadDiscover).not.toHaveBeenCalled();

  returned.unmount();
  raf.mockRestore();
  scrollTo.mockRestore();
});
