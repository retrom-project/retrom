import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Schema } from "@/lib/api/types";
import { clearViewCache } from "@/lib/view-cache";
import { useProgressiveSearch } from "./use-progressive-search";
import type { LibrarySearchMode } from "./use-library-query";

const mocks = vi.hoisted(() => ({
  loadSearchCapabilities: vi.fn(),
}));

vi.mock("./api", async (original) => ({
  ...(await original<object>()),
  loadSearchCapabilities: mocks.loadSearchCapabilities,
}));

beforeEach(() => {
  clearViewCache();
  vi.useFakeTimers();
  mocks.loadSearchCapabilities.mockResolvedValue({
    semanticAvailable: true,
    indexedCount: 100,
    totalPublished: 100,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useProgressiveSearch", () => {
  it("debounces typing strictly in lexical mode and upgrades to hybrid on explicit Enter/AI submit", async () => {
    const onCommit = vi.fn();
    const onUpgradeHybrid = vi.fn();
    const onSwitchLexical = vi.fn();

    const { result } = renderHook(
      (props: {
        q: string;
        searchMode: LibrarySearchMode;
        total: number | undefined;
        loading: boolean;
        dataLoaded: boolean;
      }) =>
        useProgressiveSearch({
          ...props,
          onCommit,
          onUpgradeHybrid,
          onSwitchLexical,
        }),
      {
        initialProps: {
          q: "",
          searchMode: "lexical" as LibrarySearchMode,
          total: 10,
          loading: false,
          dataLoaded: true,
        },
      },
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.semanticAvailable).toBe(true);

    act(() => result.current.setDraft("合金弹头"));
    expect(result.current.showAiButton).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenLastCalledWith("合金弹头", "lexical");

    // Explicit submit immediately commits hybrid without waiting for debounce.
    act(() => result.current.setDraft("Metal Slug"));
    act(() => result.current.submitHybrid());
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenLastCalledWith("Metal Slug", "hybrid");

    // Debounce timer must have been cancelled so lexical does not overwrite hybrid.
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it("auto-upgrades to hybrid after 380ms on 0 lexical hits and respects manual lexical override", async () => {
    const onCommit = vi.fn();
    const onUpgradeHybrid = vi.fn();
    const onSwitchLexical = vi.fn();

    const { result, rerender } = renderHook(
      (props: {
        q: string;
        searchMode: LibrarySearchMode;
        total: number | undefined;
        loading: boolean;
        dataLoaded: boolean;
        searchMeta?: Schema<"SearchMeta">;
      }) =>
        useProgressiveSearch({
          ...props,
          onCommit,
          onUpgradeHybrid,
          onSwitchLexical,
        }),
      {
        initialProps: {
          q: "Metal Slug",
          searchMode: "lexical" as LibrarySearchMode,
          total: 0,
          loading: false,
          dataLoaded: true,
          searchMeta: undefined as Schema<"SearchMeta"> | undefined,
        },
      },
    );

    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      vi.advanceTimersByTime(379);
    });
    expect(onUpgradeHybrid).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onUpgradeHybrid).toHaveBeenCalledTimes(1);

    // Simulate parent entering hybrid mode, then user clicking "仅关键词".
    rerender({
      q: "Metal Slug",
      searchMode: "hybrid",
      total: 3,
      loading: false,
      dataLoaded: true,
      searchMeta: { requestedMode: "hybrid", effectiveMode: "hybrid", degraded: false, tookMs: 12 },
    });
    expect(result.current.showHybridChip).toBe(true);
    expect(result.current.showDegradedNotice).toBe(false);

    act(() => result.current.switchToLexical());
    expect(onSwitchLexical).toHaveBeenCalledTimes(1);

    // Returning to lexical with 0 hits must NOT re-trigger auto-fallback for the same query.
    rerender({
      q: "Metal Slug",
      searchMode: "lexical",
      total: 0,
      loading: false,
      dataLoaded: true,
      searchMeta: undefined,
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(onUpgradeHybrid).toHaveBeenCalledTimes(1);
  });

  it("shows degraded notice instead of active hybrid chip when backend degrades semantic search", async () => {
    const { result } = renderHook(() =>
      useProgressiveSearch({
        q: "催泪短篇",
        searchMode: "hybrid",
        total: 2,
        loading: false,
        dataLoaded: true,
        searchMeta: { requestedMode: "hybrid", effectiveMode: "lexical", degraded: true, tookMs: 4 },
        onCommit: vi.fn(),
        onUpgradeHybrid: vi.fn(),
        onSwitchLexical: vi.fn(),
      }),
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.showDegradedNotice).toBe(true);
    expect(result.current.showHybridChip).toBe(false);
  });

  it("never exposes AI button or auto-upgrades when semanticAvailable is false", async () => {
    mocks.loadSearchCapabilities.mockResolvedValueOnce({
      semanticAvailable: false,
      indexedCount: 0,
      totalPublished: 100,
    });
    const onCommit = vi.fn();
    const onUpgradeHybrid = vi.fn();

    const { result } = renderHook(() =>
      useProgressiveSearch({
        q: "Metal Slug",
        searchMode: "lexical",
        total: 0,
        loading: false,
        dataLoaded: true,
        onCommit,
        onUpgradeHybrid,
        onSwitchLexical: vi.fn(),
      }),
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.semanticAvailable).toBe(false);
    expect(result.current.showAiButton).toBe(false);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(onUpgradeHybrid).not.toHaveBeenCalled();

    act(() => result.current.setDraft("Castlevania"));
    act(() => result.current.submitHybrid());
    expect(onCommit).toHaveBeenCalledWith("Castlevania", "lexical");
  });
});
