import {act, cleanup, renderHook} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import type {PlayerRuntimeV1} from "./runtime/contract";
import {usePlayerTouchGamepad} from "./use-player-touch-gamepad";

afterEach(cleanup);

function runtimeFor(initialEnabled = true) {
  let enabled = initialEnabled;
  const controls = {
    getState: () => ({enabled}),
    setEnabled: vi.fn(async (value: boolean) => {enabled = value;}),
  };
  const runtime = {getTouchGamepad: () => controls, subscribe: () => () => {}} as unknown as PlayerRuntimeV1;
  return {current: runtime};
}

it("retains the toolbar control while a background checkpoint is being captured", () => {
  const runtime = runtimeFor(true);
  const hook = renderHook(() => usePlayerTouchGamepad(runtime, "CHECKPOINTING", vi.fn(async () => {}), vi.fn()));
  expect(hook.result.current?.enabled).toBe(true);
});

it("applies the toggle live and persists the new value through the DB callback", async () => {
  const runtime = runtimeFor(true);
  const save = vi.fn(async () => {});
  const onError = vi.fn();
  const hook = renderHook(() => usePlayerTouchGamepad(runtime, "RUNNING", save, onError));
  expect(hook.result.current?.enabled).toBe(true);
  await act(async () => {await hook.result.current?.toggle();});
  expect(hook.result.current?.enabled).toBe(false);
  expect(save).toHaveBeenCalledExactlyOnceWith(false);
  await act(async () => {await hook.result.current?.toggle();});
  expect(hook.result.current?.enabled).toBe(true);
  expect(save).toHaveBeenLastCalledWith(true);
  expect(onError).not.toHaveBeenCalled();
});

it("does not save a preference when the runtime rejects the change", async () => {
  const runtime = runtimeFor(true);
  const save = vi.fn(async () => {});
  const onError = vi.fn();
  vi.mocked(runtime.current.getTouchGamepad!()!.setEnabled).mockRejectedValue(new Error("disconnected"));
  const hook = renderHook(() => usePlayerTouchGamepad(runtime, "RUNNING", save, onError));
  await act(async () => {await hook.result.current?.toggle();});
  expect(save).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalled();
});

it("keeps the live runtime change when cloud persistence fails and reports a warning", async () => {
  const runtime = runtimeFor(true);
  const save = vi.fn(async () => {throw new Error("offline");});
  const onError = vi.fn();
  const hook = renderHook(() => usePlayerTouchGamepad(runtime, "RUNNING", save, onError));
  await act(async () => {await hook.result.current?.toggle();});
  expect(hook.result.current?.enabled).toBe(false);
  await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringContaining("同步到云端失败")));
});
