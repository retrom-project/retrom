import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useResource } from "./use-resource";

it("renders initialData immediately without loading state, updates on background success, and preserves data on background error", async () => {
  let resolveFirst!: (value: { count: number }) => void;
  const loader = vi
    .fn<() => Promise<{ count: number }>>()
    .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
    .mockRejectedValueOnce(new Error("网络波动"));
  const onSuccess = vi.fn();

  const { result } = renderHook(() =>
    useResource(loader, { initialData: { count: 10 }, onSuccess }),
  );

  expect(result.current.loading).toBe(false);
  expect(result.current.data).toEqual({ count: 10 });
  expect(result.current.error).toBe("");

  await act(async () => {
    resolveFirst({ count: 12 });
  });
  await waitFor(() => expect(result.current.data).toEqual({ count: 12 }));
  expect(onSuccess).toHaveBeenCalledWith({ count: 12 });

  act(() => result.current.reload());
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
  expect(result.current.data).toEqual({ count: 12 });
  expect(result.current.error).toBe("");
});

it("reports errors when no cached data is available", async () => {
  const loader = vi.fn<() => Promise<{ count: number }>>().mockRejectedValueOnce(new Error("读取失败"));
  const { result } = renderHook(() => useResource(loader));

  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.data).toBeNull();
  expect(result.current.error).toBe("读取失败");
});
