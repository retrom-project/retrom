import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PageRequest } from "./use-infinite-resource";
import { useWindowedResource } from "./use-windowed-resource";

afterEach(cleanup);

const key = (item: { id: string }) => item.id;

function makePage(offset: number, limit = 24, total = 80) {
  const count = Math.min(limit, Math.max(0, total - offset));
  return {
    items: Array.from({ length: count }, (_, index) => ({ id: `g-${offset + index}` })),
    offset,
    limit,
    total,
  };
}

it("jumps directly to a far offset and prepends earlier pages on loadBefore", async () => {
  const loader = vi.fn(async ({ offset, limit }: PageRequest) => makePage(offset, limit));
  const { result } = renderHook(() => useWindowedResource(loader, key, 0));
  await waitFor(() => expect(result.current.data?.items).toHaveLength(24));
  expect(result.current.base).toBe(0);
  expect(result.current.hasBefore).toBe(false);

  let targetIndex: number | null = null;
  await act(async () => {
    targetIndex = await result.current.moveTo(50);
  });
  expect(targetIndex).toBe(0);
  expect(result.current.base).toBe(50);
  expect(result.current.hasBefore).toBe(true);
  expect(result.current.data?.items[0]?.id).toBe("g-50");

  // Re-jumping inside the loaded window with enough trailing items reuses the window without fetching.
  await act(async () => {
    targetIndex = await result.current.moveTo(55);
  });
  expect(targetIndex).toBe(5);
  expect(loader).toHaveBeenCalledTimes(2);

  let added = 0;
  await act(async () => {
    added = await result.current.loadBefore();
  });
  expect(added).toBe(24);
  expect(result.current.base).toBe(26);
  expect(result.current.data?.items[0]?.id).toBe("g-26");
  expect(result.current.data?.items).toHaveLength(48);
});

it("stays idle while disabled and loads once enabled", async () => {
  const loader = vi.fn(async ({ offset, limit }: PageRequest) => makePage(offset, limit, 10));
  const { result, rerender } = renderHook(
    ({ enabled }) => useWindowedResource(loader, key, 0, enabled),
    { initialProps: { enabled: false } },
  );
  expect(result.current.loading).toBe(false);
  expect(result.current.data).toBeNull();
  expect(loader).not.toHaveBeenCalled();

  rerender({ enabled: true });
  await waitFor(() => expect(result.current.data?.items).toHaveLength(10));
  expect(loader).toHaveBeenCalledTimes(1);
});

it("reopens at the new startOffset when resetKey changes", async () => {
  const loader = vi.fn(async ({ offset, limit }: PageRequest) => makePage(offset, limit));
  const { result, rerender } = renderHook(
    ({ startOffset, resetKey }) => useWindowedResource(loader, key, startOffset, true, resetKey),
    { initialProps: { startOffset: 48, resetKey: 0 } },
  );
  await waitFor(() => expect(result.current.base).toBe(48));

  rerender({ startOffset: 0, resetKey: 1 });
  await waitFor(() => expect(result.current.base).toBe(0));
  expect(loader.mock.calls.map(([req]) => req.offset)).toEqual([48, 0]);
});

it("hydrates synchronously from a snapshot restore without fetching until filters change", async () => {
  const loader = vi.fn(async ({ offset, limit }: PageRequest) => makePage(offset, limit));
  const snapshotPage = {
    items: Array.from({ length: 48 }, (_, index) => ({ id: `g-${index}` })),
    offset: 0,
    limit: 24,
    total: 80,
  };
  const { result, rerender } = renderHook(
    ({ currentLoader }) =>
      useWindowedResource(currentLoader, key, 0, true, 0, { kind: "snapshot", page: snapshotPage }),
    { initialProps: { currentLoader: loader } },
  );

  expect(result.current.loading).toBe(false);
  expect(result.current.data?.items).toHaveLength(48);
  expect(loader).not.toHaveBeenCalled();

  const nextLoader = vi.fn(async ({ offset, limit }: PageRequest) => makePage(offset, limit, 12));
  rerender({ currentLoader: nextLoader });
  await waitFor(() => expect(result.current.data?.items).toHaveLength(12));
  expect(nextLoader).toHaveBeenCalledTimes(1);
});

it("reloads multiple pages when restoring from a reload fallback target", async () => {
  const loader = vi.fn(async ({ offset, limit }: PageRequest) => makePage(offset, limit, 80));
  const { result } = renderHook(() =>
    useWindowedResource(loader, key, 0, true, 0, { kind: "reload", offset: 0, count: 48 }),
  );

  await waitFor(() => expect(result.current.data?.items).toHaveLength(48));
  expect(loader.mock.calls.map(([req]) => req.offset)).toEqual([0, 24]);
});
