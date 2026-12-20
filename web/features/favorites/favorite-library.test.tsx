import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/components/toast-test-utils";
import type { Game } from "@/lib/api/types";
import { FavoriteLibrary } from "./favorite-library";

const mocks = vi.hoisted(() => ({
  phone: false,
  loadGames: vi.fn(),
  loadGameLetters: vi.fn(),
  GET: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: (url: string) => window.history.replaceState(null, "", url),
  }),
}));
vi.mock("@/lib/use-phone-layout", () => ({ usePhoneLayout: () => mocks.phone }));
vi.mock("@/features/library/api", async (original) => ({
  ...(await original<object>()),
  loadGames: mocks.loadGames,
  loadGameLetters: mocks.loadGameLetters,
}));
vi.mock("@/lib/api/client", () => ({
  api: { GET: mocks.GET },
  result: (response: { data: unknown }) => response.data,
}));

function makeFavorite(id: string, title: string, titleLetter: string): Game {
  return {
    id,
    version: 1,
    title,
    platformId: "gba",
    platformInstanceId: "dir-gba",
    directoryName: "GBA 汉化",
    titleLetter,
    sortName: "",
    description: "",
    developer: "",
    publisher: "",
    genre: "",
    players: null,
    releaseYear: 2003,
    status: "published",
    source: "server_import",
    contentHash: id,
    favorite: true,
    tags: [],
    media: [],
    createdAtMs: 1,
    updatedAtMs: 1,
    lastPlayedAtMs: null,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/favorites");
  mocks.phone = false;
  mocks.GET.mockResolvedValue({ data: { items: [], total: 30 } });
  mocks.loadGameLetters.mockResolvedValue([
    { letter: "A", offset: 0, count: 24, previews: [] },
    { letter: "Z", offset: 24, count: 6, previews: [] },
  ]);
  mocks.loadGames.mockImplementation(async (_kind, query: { offset: number }) => {
    if (query.offset >= 24) {
      return {
        items: [makeFavorite("fav-z", "最终幻想", "Z")],
        offset: query.offset,
        limit: 24,
        total: 30,
      };
    }
    return {
      items: [makeFavorite("fav-a", "Advance Wars", "A")],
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

it("shows letter index when sorted by title, jumps via window offset, and toggles compact list view", async () => {
  render(<FavoriteLibrary initial={{}} />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Advance Wars" })).toBeVisible());
  expect(screen.queryByRole("navigation", { name: "按字母跳转" })).toBeNull();

  fireEvent.change(screen.getByLabelText("排序方式"), { target: { value: "title" } });
  await waitFor(() => expect(screen.getByRole("navigation", { name: "按字母跳转" })).toBeVisible());
  expect(document.querySelector(".letter-section-heading")).toBeNull();
  expect(document.querySelector('[data-letter-heading="A"] .letter-card-badge')).toHaveTextContent("A");
  expect(mocks.loadGameLetters).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "Z" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "最终幻想" })).toBeVisible());
  expect(screen.queryByText("前面还有 24 款游戏")).toBeNull();
  expect(document.querySelector('[data-letter-heading="Z"]')).toHaveClass("is-letter-jump-target");
  expect(mocks.loadGameLetters).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "紧凑列表视图" }));
  expect(document.querySelector(".favorite-list-row")).not.toBeNull();
  expect(document.querySelector('.letter-section-heading[data-letter-heading="Z"]')).not.toBeNull();
});

it("omits unknown year text and keeps compact mobile toolbar folder sheet and sort controls", async () => {
  mocks.phone = true;
  mocks.loadGames.mockResolvedValue({
    items: [{ ...makeFavorite("fav-nodate", "无年份游戏", "W"), releaseYear: null }],
    offset: 0,
    limit: 24,
    total: 1,
  });

  render(<FavoriteLibrary initial={{}} />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "无年份游戏" })).toBeVisible());
  expect(screen.queryByText("年份未知")).toBeNull();
  expect(screen.getByText("GBA 汉化")).toBeVisible();
  expect(screen.getByLabelText("排序方式")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "全部收藏" }));
  expect(screen.getByRole("dialog", { name: "收藏导航" })).toBeVisible();
});
