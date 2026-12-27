import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useLibraryQuery } from "./use-library-query";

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
  act(() => result.current.update({ q: "NES", tag: "tag" }));
  expect(new URLSearchParams(window.location.search).get("scanId")).toBe("current");
  act(() => result.current.update({ offset: 24 }, false));
  expect(new URLSearchParams(window.location.search).get("scanId")).toBe("current");
  expect(result.current.query).toMatchObject({ q: "NES", tagId: "tag", offset: 24 });
  expect(result.current.query).not.toHaveProperty("scanId");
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
