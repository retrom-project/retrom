import {act, cleanup, renderHook} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import type {PlayerRuntimeV1, RuntimeStateV1, RuntimeTouchStickModeV1} from "./runtime/contract";
import {usePlayerTouchStick} from "./use-player-touch-stick";

afterEach(cleanup);

function runtimeWith(initialMode: RuntimeTouchStickModeV1 | null) {
  let mode = initialMode;
  const controls = initialMode ? {
    getState: () => ({mode: mode!}),
    setMode: vi.fn(async (next: RuntimeTouchStickModeV1) => {mode = next;}),
  } : null;
  return {current: {
    subscribe: () => () => undefined,
    getTouchStick: () => controls,
  } as unknown as PlayerRuntimeV1};
}

it("switches stick mode live without restarting and persists through the DB callback", async () => {
  const runtime = runtimeWith("FLOATING");
  const save = vi.fn(async () => {});
  const onError = vi.fn();
  const {result} = renderHook(() => usePlayerTouchStick(runtime, "RUNNING", save, onError));
  expect(result.current?.mode).toBe("FLOATING");
  await act(async () => {await result.current!.toggle();});
  expect(result.current?.mode).toBe("FIXED");
  expect(save).toHaveBeenCalledExactlyOnceWith("FIXED");
  await act(async () => {await result.current!.toggle();});
  expect(result.current?.mode).toBe("FLOATING");
  expect(save).toHaveBeenLastCalledWith("FLOATING");
  expect(onError).not.toHaveBeenCalled();
});

it("is absent without an on-screen stick or before running", () => {
  const save = vi.fn(async () => {});
  const {result} = renderHook(() => usePlayerTouchStick(runtimeWith("FIXED"), "RUNNING", save, vi.fn()));
  expect(result.current?.mode).toBe("FIXED");
  for (const [mode, state] of [[null, "RUNNING"], ["FLOATING", "MOUNTING"]] as const) {
    const {result: absent} = renderHook(() => usePlayerTouchStick(runtimeWith(mode), state as RuntimeStateV1, save, vi.fn()));
    expect(absent.current).toBeNull();
  }
});

it("does not save when runtime rejects the live switch", async () => {
  const runtime = runtimeWith("FLOATING");
  const save = vi.fn(async () => {});
  const onError = vi.fn();
  vi.mocked(runtime.current.getTouchStick!()!.setMode).mockRejectedValue(new Error("failed"));
  const {result} = renderHook(() => usePlayerTouchStick(runtime, "RUNNING", save, onError));
  await act(async () => {await result.current!.toggle();});
  expect(result.current?.mode).toBe("FLOATING");
  expect(save).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalled();
});
