import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/components/toast-test-utils";
import type * as ApiClient from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import { requestListScrollRestore } from "@/lib/list-scroll-cache";
import { readGameReturnPath } from "@/lib/return-path";
import { AdminGameBrowser } from "./admin-game-browser";

const calls = vi.hoisted(() => ({ get: vi.fn(), games: vi.fn(), directories: vi.fn(), tags: vi.fn(), catalog: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin/reviews", useRouter: () => ({ replace: calls.replace }) }));
vi.mock("@/lib/api/client", async (original) => ({ ...await original<typeof ApiClient>(), api: { GET: calls.get } }));
vi.mock("@/features/library/api", () => ({
  loadGames: calls.games,
  loadDirectories: calls.directories,
  loadTags: calls.tags,
  loadCatalog: calls.catalog,
}));
const game: Schema<"Game"> = {
  id: "new", platformInstanceId: "directory", directoryName: "NES", platformId: "nes", title: "新扫描的游戏",
  titleLetter: "#", sortName: "", description: "", developer: "", publisher: "", genre: "", players: null, releaseYear: null,
  status: "pending_review", source: "server_import", version: 1, contentHash: "hash",
  tags: [], media: [], favorite: false, lastPlayedAtMs: null, createdAtMs: 1, updatedAtMs: 1,
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  calls.games.mockResolvedValue({ items: [], total: 0, offset: 0, limit: 24 });
  calls.directories.mockResolvedValue({ items: [] });
  calls.tags.mockResolvedValue({ items: [] });
  calls.catalog.mockResolvedValue({ platforms: [], cores: [], providers: [], bindings: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
it("refreshes the initially empty review list when the current scan imports games", async () => {
  const task = { id: "current", scanType: "game", status: "running", totalKnown: true, totalCount: 1, processedCount: 0, importedCount: 0, skippedCount: 0, failedCount: 0, error: null };
  calls.get.mockResolvedValueOnce({ data: { items: [task] }, response: new Response() })
    .mockResolvedValueOnce({ data: { items: [{ ...task, status: "completed", processedCount: 1, importedCount: 1 }] }, response: new Response() });
  await act(async () => { render(<AdminGameBrowser kind="review" initial={{ scanId: "current" }} />); });
  expect(screen.getByRole("heading", { name: "没有待审核的游戏" })).toBeVisible();
  calls.games.mockResolvedValue({ items: [game], total: 1, offset: 0, limit: 24 });
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByRole("link", { name: "新扫描的游戏" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "没有待审核的游戏" })).not.toBeInTheDocument();
  expect(calls.games.mock.calls.every((call) => !("scanId" in call[1]))).toBe(true);
});
it("does not fetch or display scan progress on a normal review-list visit", async () => {
  await act(async () => { render(<AdminGameBrowser kind="review" initial={{}} />); });
  expect(screen.queryByRole("region", { name: "当前游戏扫描" })).not.toBeInTheDocument();
  expect(calls.get).not.toHaveBeenCalled();
});
it("renders brand platform/core names, tag pills, and applies select filters immediately without an apply button", async () => {
  calls.directories.mockResolvedValue({
    items: [
      { id: "dir-snes", platformId: "snes", name: "超任精选", slug: "snes", description: "", coreIds: ["snes9x"], defaultCoreId: "snes9x", enabled: true, version: 1, gameCount: 1 },
    ],
  });
  calls.catalog.mockResolvedValue({
    platforms: [{ id: "snes", name: "Super Nintendo", shortName: "SNES" }],
    cores: [{ id: "snes9x", name: "Snes9x" }],
    providers: [],
    bindings: [],
  });
  calls.games.mockResolvedValue({
    items: [{
      ...game,
      id: "g-snes",
      platformInstanceId: "dir-snes",
      directoryName: "超任精选",
      platformId: "snes",
      title: "时空之轮",
      releaseYear: 1995,
      status: "published",
      tags: [{ id: "t1", name: "角色扮演", slug: "rpg" }],
    }],
    total: 1,
    offset: 0,
    limit: 24,
  });
  await act(async () => { render(<AdminGameBrowser kind="admin" initial={{}} />); });
  expect(screen.getByText("Super Nintendo · 1995")).toBeVisible();
  expect(screen.getByText("推荐 Snes9x")).toBeVisible();
  expect(screen.getByText("角色扮演")).toBeVisible();
  expect(screen.queryByRole("button", { name: "应用筛选" })).not.toBeInTheDocument();
  await act(async () => {
    fireEvent.change(screen.getByLabelText("游戏目录"), { target: { value: "dir-snes" } });
  });
  expect(calls.games).toHaveBeenLastCalledWith("admin", expect.objectContaining({ platformInstanceId: "dir-snes" }));
});

it("syncs admin tag select with URL tagId after async tags load", async () => {
  let resolveTags!: (value: { items: Array<{ id: string; name: string; version: number; gameCount: number }> }) => void;
  calls.tags.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveTags = resolve;
      }),
  );

  await act(async () => {
    render(<AdminGameBrowser kind="admin" initial={{ tagId: "t1" }} />);
  });
  const tagSelect = screen.getByLabelText("标签") as HTMLSelectElement;
  expect(tagSelect.value).toBe("");

  await act(async () => {
    resolveTags({ items: [{ id: "t1", name: "角色扮演", version: 1, gameCount: 1 }] });
  });
  expect(tagSelect.value).toBe("t1");
  expect(tagSelect.selectedOptions[0]?.textContent).toBe("角色扮演");
});

it("remembers filtered admin list return path and restores scroll position when returning from detail", async () => {
  calls.games.mockResolvedValue({
    items: [{ ...game, id: "g-65", title: "测试条目 65" }],
    total: 80,
    offset: 48,
    limit: 24,
  });
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  Object.defineProperty(window, "scrollY", { value: 1420, configurable: true, writable: true });

  let first!: ReturnType<typeof render>;
  await act(async () => {
    first = render(<AdminGameBrowser kind="review" initial={{ tagId: "t1", offset: "48" }} />);
  });
  fireEvent.click(screen.getByRole("link", { name: "测试条目 65" }));
  expect(readGameReturnPath("g-65")).toBe("/admin/reviews?offset=48&tagIds=t1");
  first.unmount();

  scrollTo.mockClear();
  requestListScrollRestore("/admin/reviews?offset=48&tagIds=t1");
  await act(async () => {
    render(<AdminGameBrowser kind="review" initial={{ tagId: "t1", offset: "48" }} />);
  });
  expect(scrollTo).toHaveBeenCalledWith(0, 1420);

  raf.mockRestore();
  scrollTo.mockRestore();
});
