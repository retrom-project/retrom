import type { ReactNode } from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/components/toast-test-utils";
import type { Schema } from "@/lib/api/types";
import { requestListScrollRestore } from "@/lib/list-scroll-cache";
import { readGameReturnPath } from "@/lib/return-path";
import { RecentHistory } from "./recent-history";

const mocks = vi.hoisted(() => ({
  phone: false,
  GET: vi.fn(),
  loadDirectories: vi.fn(),
}));

vi.mock("@/lib/use-phone-layout", () => ({ usePhoneLayout: () => mocks.phone }));
vi.mock("@/lib/api/client", () => ({
  api: { GET: mocks.GET },
  result: (response: { data: unknown }) => response.data,
}));
vi.mock("@/features/library/api", () => ({
  loadDirectories: mocks.loadDirectories,
}));
vi.mock("@/features/player/launch-button", () => ({
  LaunchButton: ({
    children,
    variant,
  }: {
    children?: ReactNode;
    variant?: string;
  }) => <button data-variant={variant ?? "primary"}>{children ?? "开始游戏"}</button>,
}));

function makeRecent(id: string, title: string): Schema<"RecentGame"> {
  return {
    lastPlayedAtMs: 1_700_000_000_000,
    game: {
      id,
      version: 1,
      title,
      platformId: "nes",
      platformInstanceId: "dir-nes",
      directoryName: "NES / Famicom",
      titleLetter: "A",
      sortName: "",
      description: "",
      developer: "",
      publisher: "",
      genre: "",
      players: null,
      releaseYear: 1993,
      status: "published",
      source: "server_import",
      contentHash: "a".repeat(64),
      favorite: false,
      tags: [],
      media: [],
      createdAtMs: 0,
      updatedAtMs: 0,
      lastPlayedAtMs: 1_700_000_000_000,
    },
  };
}

beforeEach(() => {
  mocks.phone = false;
  mocks.loadDirectories.mockResolvedValue({
    items: [{ id: "dir-nes", name: "NES / Famicom" }],
  });
  mocks.GET.mockResolvedValue({
    data: {
      items: [makeRecent("g1", "FC原人"), makeRecent("g2", "阿拉丁")],
      total: 2,
      offset: 0,
      limit: 24,
    },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("highlights only the first recent game launch action as primary without a reset button", async () => {
  render(<RecentHistory />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "FC原人" })).toBeVisible());
  const launches = screen.getAllByRole("button", { name: "开始游戏" });
  expect(launches).toHaveLength(2);
  expect(launches[0]).toHaveAttribute("data-variant", "primary");
  expect(launches[1]).toHaveAttribute("data-variant", "secondary");

  fireEvent.change(screen.getByRole("combobox", { name: "排序" }), { target: { value: "title" } });
  expect(screen.getByRole("combobox", { name: "排序" })).toHaveValue("title");
  expect(screen.queryByRole("button", { name: "重置" })).toBeNull();
});

it("collapses mobile recent filters behind a toggle button with active count", async () => {
  mocks.phone = true;
  render(<RecentHistory />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "FC原人" })).toBeVisible());
  const toggle = screen.getByRole("button", { name: "筛选记录" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("combobox", { name: "游戏目录" })).toBeNull();

  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  fireEvent.change(screen.getByRole("combobox", { name: "排序" }), { target: { value: "title" } });
  expect(toggle).toHaveAttribute("data-filter-count", "1");
  expect(screen.queryByRole("button", { name: "重置筛选" })).toBeNull();

  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true, writable: true });
  Object.defineProperty(window, "scrollY", { value: 900, configurable: true, writable: true });
  fireEvent.scroll(window);
  expect(screen.getByRole("button", { name: "返回顶部" })).toBeVisible();
});

it("restores loaded recent games, filters, and scroll position on return from game detail", async () => {
  const pageOne = Array.from({ length: 24 }, (_, i) => makeRecent(`g-${i}`, `Recent ${String(i).padStart(2, "0")}`));
  const pageTwo = Array.from({ length: 6 }, (_, i) => makeRecent(`g-${24 + i}`, `Recent ${String(24 + i).padStart(2, "0")}`));
  mocks.GET.mockImplementation(async (_path: string, opts: { params: { query: { offset: number } } }) => ({
    data: {
      items: opts.params.query.offset >= 24 ? pageTwo : pageOne,
      total: 30,
      offset: opts.params.query.offset,
      limit: 24,
    },
  }));

  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  Object.defineProperty(window, "scrollY", { value: 1320, configurable: true, writable: true });

  const first = render(<RecentHistory />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Recent 00" })).toBeVisible());
  fireEvent.change(screen.getByRole("combobox", { name: "排序" }), { target: { value: "title" } });
  await waitFor(() => expect(mocks.GET).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Recent 28" })).toBeVisible());

  fireEvent.click(screen.getAllByRole("link", { name: "Recent 28" })[0]);
  expect(readGameReturnPath("g-28")).toBe("/recent");
  first.unmount();
  mocks.GET.mockClear();

  requestListScrollRestore("/recent");
  render(<RecentHistory />);
  expect(screen.getByRole("heading", { name: "Recent 28" })).toBeVisible();
  expect(screen.getByRole("combobox", { name: "排序" })).toHaveValue("title");
  expect(mocks.GET).not.toHaveBeenCalled();
  expect(scrollTo).toHaveBeenCalledWith(0, 1320);

  raf.mockRestore();
  scrollTo.mockRestore();
});
