import type { ReactNode } from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/components/toast-test-utils";
import type { Save } from "@/lib/api/types";
import { requestListScrollRestore } from "@/lib/list-scroll-cache";
import { readGameReturnPath } from "@/lib/return-path";
import { SaveManager } from "./save-manager";

const mocks = vi.hoisted(() => ({
  phone: false,
  GET: vi.fn(),
  loadRuntimeCatalog: vi.fn(),
}));

vi.mock("@/lib/use-phone-layout", () => ({ usePhoneLayout: () => mocks.phone }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("@/lib/api/client", () => ({
  api: { GET: mocks.GET, DELETE: vi.fn(), PATCH: vi.fn() },
  result: (response: { data: unknown }) => response.data,
  ApiError: class extends Error {},
}));
vi.mock("@/lib/runtime-catalog", () => ({
  loadRuntimeCatalog: mocks.loadRuntimeCatalog,
  loadRuntimeCatalogSummary: mocks.loadRuntimeCatalog,
  resolveCoreDisplayName: () => "Nestopia",
}));
vi.mock("@/features/player/draft-recovery", () => ({
  DraftRecovery: () => null,
}));
vi.mock("@/features/player/launch-button", () => ({
  LaunchButton: ({ children }: { children?: ReactNode }) => <button>{children ?? "从这里继续"}</button>,
}));

function makeSave(index: number): Save {
  const gameId = `game-${index}`;
  return {
    id: `save-${index}`,
    version: 1,
    name: `存档 ${index}`,
    kind: "checkpoint",
    sizeBytes: 4096,
    sha256: "a".repeat(64),
    screenshotUrl: "",
    restorable: true,
    restoreReason: "",
    restoreWarning: "",
    createdAtMs: 1_700_000_000_000 - index * 1000,
    updatedAtMs: 1_700_000_000_000 - index * 1000,
    extinfo: { coreId: "nestopia" },
    game: {
      id: gameId,
      title: `Save Game ${String(index).padStart(2, "0")}`,
      platformId: "nes",
      platformInstanceId: "dir-nes",
      directoryName: "NES / Famicom",
    },
  } as unknown as Save;
}

beforeEach(() => {
  mocks.phone = false;
  mocks.loadRuntimeCatalog.mockResolvedValue({ platforms: [], cores: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("restores loaded saves, filters, and scroll position on return from game detail", async () => {
  const pageOne = Array.from({ length: 24 }, (_, i) => makeSave(i));
  const pageTwo = Array.from({ length: 6 }, (_, i) => makeSave(24 + i));
  mocks.GET.mockImplementation(async (_path: string, opts: { params: { query: { offset: number; limit: number } } }) => {
    if (opts.params.query.limit === 10) {
      return { data: { items: [pageOne[0]], total: 30, gameCount: 30, offset: 0, limit: 10 } };
    }
    return {
      data: {
        items: opts.params.query.offset >= 24 ? pageTwo : pageOne,
        total: 30,
        gameCount: 30,
        offset: opts.params.query.offset,
        limit: 24,
      },
    };
  });

  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  Object.defineProperty(window, "scrollY", { value: 2450, configurable: true, writable: true });

  const first = render(<SaveManager />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Save Game 01" })).toBeVisible());
  fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Save Game 28" })).toBeVisible());

  const detailLinks = screen.getAllByRole("link", { name: "查看游戏详情" });
  // First link is inside SaveFeatured, followed by group links; group 28 is at index 29.
  fireEvent.click(detailLinks[29]);
  expect(readGameReturnPath("game-28")).toBe("/saves");
  first.unmount();
  mocks.GET.mockClear();

  requestListScrollRestore("/saves");
  render(<SaveManager />);
  expect(screen.getByRole("heading", { name: "Save Game 28" })).toBeVisible();
  expect(scrollTo).toHaveBeenCalledWith(0, 2450);
  // Only the lightweight latest featured loader runs; the paginated saves list is hydrated synchronously.
  expect(mocks.GET.mock.calls.every(([, opts]) => opts.params.query.limit === 10)).toBe(true);

  raf.mockRestore();
  scrollTo.mockRestore();
});

it("shows the mobile back-to-top button on saves after scrolling past one viewport", async () => {
  mocks.phone = true;
  mocks.GET.mockResolvedValue({ data: { items: [makeSave(0)], total: 1, gameCount: 1, offset: 0, limit: 24 } });
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true, writable: true });
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true, writable: true });

  render(<SaveManager />);
  await waitFor(() => expect(screen.getAllByRole("heading", { name: "Save Game 00" }).length).toBeGreaterThan(0));
  expect(screen.queryByRole("button", { name: "返回顶部" })).toBeNull();

  Object.defineProperty(window, "scrollY", { value: 900, configurable: true, writable: true });
  fireEvent.scroll(window);
  expect(screen.getByRole("button", { name: "返回顶部" })).toBeVisible();
});

it("waits for the latest featured save before restoring scroll on cold reload fallback", async () => {
  const pageOne = Array.from({ length: 24 }, (_, i) => makeSave(i));
  mocks.GET.mockImplementation(async (_path: string, opts: { params: { query: { limit: number } } }) => {
    if (opts.params.query.limit === 10) {
      return { data: { items: [pageOne[0]], total: 24, gameCount: 24, offset: 0, limit: 10 } };
    }
    return { data: { items: pageOne, total: 24, gameCount: 24, offset: 0, limit: 24 } };
  });

  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  Object.defineProperty(window, "scrollY", { value: 1800, configurable: true, writable: true });

  const first = render(<SaveManager />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Save Game 10" })).toBeVisible());
  fireEvent.click(screen.getAllByRole("link", { name: "查看游戏详情" })[11]);
  first.unmount();

  const persisted = window.sessionStorage.getItem("retrom.listScroll.snapshot");
  const { clearListScrollCache } = await import("@/lib/list-scroll-cache");
  const { clearViewCache } = await import("@/lib/view-cache");
  clearListScrollCache();
  clearViewCache();
  window.sessionStorage.setItem("retrom.listScroll.snapshot", persisted!);

  let resolveLatest!: (value: { data: { items: Save[]; total: number; gameCount: number; offset: number; limit: number } }) => void;
  mocks.GET.mockImplementation((_path: string, opts: { params: { query: { limit: number } } }) => {
    if (opts.params.query.limit === 10) {
      return new Promise((resolve) => {
        resolveLatest = resolve;
      });
    }
    return Promise.resolve({ data: { items: pageOne, total: 24, gameCount: 24, offset: 0, limit: 24 } });
  });

  scrollTo.mockClear();
  requestListScrollRestore("/saves");
  const reloaded = render(<SaveManager />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Save Game 10" })).toBeVisible());
  expect(scrollTo).not.toHaveBeenCalledWith(0, 1800);

  resolveLatest({ data: { items: [pageOne[0]], total: 24, gameCount: 24, offset: 0, limit: 10 } });
  await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 1800));
  reloaded.unmount();

  raf.mockRestore();
  scrollTo.mockRestore();
});
