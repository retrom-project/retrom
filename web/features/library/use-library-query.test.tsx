import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { readListFilters, useLibraryQuery } from "./use-library-query";

vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useRouter: () => ({
    replace: (url: string) => window.history.replaceState(null, "", url),
    push: (url: string) => window.history.pushState(null, "", url),
  }),
}));

it("preserves the review scan context across filters and pagination without sending it as a game filter", () => {
  window.history.replaceState(null, "", "/admin/reviews?scanId=current");
  const { result } = renderHook(() => useLibraryQuery({ scanId: "current" }));
  act(() => result.current.update({ q: "NES", tagIds: ["tag"] }));
  expect(new URLSearchParams(window.location.search).get("scanId")).toBe("current");
  expect(new URLSearchParams(window.location.search).getAll("tagIds")).toEqual(["tag"]);
  act(() => result.current.update({ offset: 24 }, false));
  expect(new URLSearchParams(window.location.search).get("scanId")).toBe("current");
  expect(result.current.query).toMatchObject({ q: "NES", tagIds: ["tag"], offset: 24, sort: "relevance" });
  expect(result.current.query).not.toHaveProperty("scanId");
});

it("merges legacy tagId with repeated tagIds, caps at 5, and serializes repeated tagIds and excludeTagIds", () => {
  window.history.replaceState(null, "", "/library");
  const parsed = readListFilters(
    new URLSearchParams("tagId=t-legacy&tagIds=t-1&tagIds=t-legacy&tagIds=t-2&excludeTagIds=t-hack"),
  );
  const { result } = renderHook(() => useLibraryQuery(parsed));

  expect(result.current.values.tagIds).toEqual(["t-1", "t-legacy", "t-2"]);
  expect(result.current.values.excludeTagIds).toEqual(["t-hack"]);
  expect(result.current.query).toMatchObject({
    tagIds: ["t-1", "t-legacy", "t-2"],
    excludeTagIds: ["t-hack"],
  });

  act(() =>
    result.current.update({
      tagIds: ["t-1", "t-2", "t-3", "t-4", "t-5", "t-6"],
      excludeTagIds: ["e-1", "e-2", "e-1"],
    }),
  );
  expect(result.current.values.tagIds).toEqual(["t-1", "t-2", "t-3", "t-4", "t-5"]);
  expect(result.current.values.excludeTagIds).toEqual(["e-1", "e-2"]);
  const params = new URLSearchParams(window.location.search);
  expect(params.getAll("tagIds")).toEqual(["t-1", "t-2", "t-3", "t-4", "t-5"]);
  expect(params.getAll("excludeTagIds")).toEqual(["e-1", "e-2"]);
  expect(params.get("tagId")).toBeNull();
});

it("defaults sort to relevance when q is non-empty, restores prior title/recent sort on clear, and serializes searchMode only for hybrid", () => {
  window.history.replaceState(null, "", "/library");
  const { result } = renderHook(() => useLibraryQuery({}));
  expect(result.current.values.sort).toBe("title");
  expect(result.current.values.searchMode).toBe("lexical");

  // Switch to recent before searching, then search -> defaults to relevance.
  act(() => result.current.update({ sort: "recent" }));
  expect(result.current.values.sort).toBe("recent");

  act(() => result.current.update({ q: "合金弹头" }));
  expect(result.current.values.sort).toBe("relevance");
  expect(result.current.values.searchMode).toBe("lexical");
  let params = new URLSearchParams(window.location.search);
  expect(params.get("q")).toBe("合金弹头");
  expect(params.get("sort")).toBeNull();
  expect(params.get("searchMode")).toBeNull();

  // Upgrade to hybrid -> serializes searchMode=hybrid.
  act(() => result.current.update({ searchMode: "hybrid" }));
  expect(result.current.values.searchMode).toBe("hybrid");
  expect(result.current.query.searchMode).toBe("hybrid");
  params = new URLSearchParams(window.location.search);
  expect(params.get("searchMode")).toBe("hybrid");

  // Explicit sort override while searching serializes sort=title.
  act(() => result.current.update({ sort: "title" }));
  params = new URLSearchParams(window.location.search);
  expect(params.get("sort")).toBe("title");

  // Switch back to relevance, then clear q -> falls back to recent (pre-search sort) and resets searchMode.
  act(() => result.current.update({ sort: "recent" }));
  act(() => result.current.update({ sort: "relevance" }));
  act(() => result.current.update({ q: "" }));
  expect(result.current.values.sort).toBe("recent");
  expect(result.current.values.searchMode).toBe("lexical");
  params = new URLSearchParams(window.location.search);
  expect(params.get("q")).toBeNull();
  expect(params.get("searchMode")).toBeNull();
  expect(params.get("sort")).toBe("recent");
});

it("reads initial relevance sort when URL has q without explicit sort", () => {
  window.history.replaceState(null, "", "/library?q=metal&searchMode=hybrid");
  const parsed = readListFilters(new URLSearchParams("q=metal&searchMode=hybrid"));
  const { result } = renderHook(() => useLibraryQuery(parsed));
  expect(result.current.values.sort).toBe("relevance");
  expect(result.current.values.searchMode).toBe("hybrid");
  expect(result.current.query).toMatchObject({
    q: "metal",
    sort: "relevance",
    searchMode: "hybrid",
  });
});

it("bumps navRevision only on external URL navigation, not on self-triggered updates", () => {
  window.history.replaceState(null, "", "/library");
  const { result, rerender } = renderHook(
    ({ initial }) => useLibraryQuery(initial),
    { initialProps: { initial: {} as Record<string, string> } },
  );
  expect(result.current.navRevision).toBe(0);

  act(() => result.current.update({ offset: 48 }, false));
  rerender({ initial: { offset: "48" } });
  expect(result.current.navRevision).toBe(0);
  expect(result.current.values.offset).toBe(48);

  // External Back navigation returns initial to empty filters.
  rerender({ initial: {} });
  expect(result.current.navRevision).toBe(1);
  expect(result.current.values.offset).toBe(0);
});

it("does not bump navRevision when useSearchParams echoes an offset committed via replaceOffset", () => {
  window.history.replaceState(null, "", "/library?platformInstanceId=dir-gba");
  const { result, rerender } = renderHook(
    ({ initial }) => useLibraryQuery(initial),
    { initialProps: { initial: { platformInstanceId: "dir-gba" } as Record<string, string> } },
  );
  expect(result.current.navRevision).toBe(0);

  act(() => result.current.replaceOffset(24));
  rerender({ initial: { platformInstanceId: "dir-gba", offset: "24" } });
  expect(result.current.navRevision).toBe(0);
  expect(result.current.values.offset).toBe(24);
});
