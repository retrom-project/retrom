import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { useRef } from "react";
import { useModalFocus } from "@/components/modal-focus";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GamepadFrameListener } from "@/features/immersive/gamepad-source";
import { browserGamepadSource } from "@/features/immersive/gamepad-source";
import { setActiveImmersiveGamepadIndex } from "@/features/immersive/active-gamepad";
import { runtimeFixture } from "./player-test-fixture";
import { usePlayerControls } from "./use-player-controls";

vi.mock("@/features/immersive/gamepad-source", () => ({
  browserGamepadSource: { subscribe: vi.fn() },
}));
afterEach(cleanup);
let frameListener: GamepadFrameListener;
beforeEach(() => {
  vi.clearAllMocks();
  setActiveImmersiveGamepadIndex(null);
  vi.mocked(browserGamepadSource.subscribe).mockImplementation((listener) => {
    frameListener = listener;
    return () => undefined;
  });
});

it.each([false, true])("keeps a standalone Select press in game input without opening UI (immersive=%s)", (immersive) => {
  const instance = runtimeFixture();
  vi.spyOn(instance, "getCapabilities").mockReturnValue({ ...instance.getCapabilities(), inputFilter: true });
  vi.spyOn(instance, "getInputCapabilities").mockReturnValue({ hostShortcuts: ["MENU"] });
  const filter = vi.spyOn(instance, "setInputFilter"), menu = vi.fn();
  const runtime = { current: instance };
  const { rerender } = renderHook(() => usePlayerControls(runtime, menu, vi.fn(), {
    suppressInput: false, menuOpen: false, immersive, dialogOpen: false, onCancel: vi.fn(), onFailure: vi.fn(),
  }));
  const pressed = frame(true, 0);
  act(() => frameListener(pressed));
  rerender();
  act(() => frameListener(frame(true, 1000)));
  act(() => frameListener(frame(false, 1100)));
  act(() => frameListener(frame(true, 1300)));
  expect(menu).not.toHaveBeenCalled();
  expect(filter).toHaveBeenLastCalledWith({ activeGamepadIndex: 2, suppressInput: false });
  expect(pressed.gamepads[0].buttons[8]).toEqual({ pressed: true, value: 1 });
  expect(browserGamepadSource.subscribe).toHaveBeenCalledOnce();
});

it("keeps Escape for the menu shortcut and leaves KeyP and Pause free for game bindings", () => {
  const instance = runtimeFixture();
  vi.spyOn(instance, "getInputCapabilities").mockReturnValue({ hostShortcuts: ["MENU"] });
  const menu = vi.fn(), pause = vi.fn();
  renderHook(() => usePlayerControls({ current: instance }, menu, pause, {
    suppressInput: false, menuOpen: false, immersive: false, dialogOpen: false, onCancel: vi.fn(), onFailure: vi.fn(),
  }));
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.keyDown(window, { code: "KeyP", key: "p" });
  fireEvent.keyDown(window, { code: "Pause", key: "Pause" });
  expect(menu).toHaveBeenCalledOnce();
  expect(pause).not.toHaveBeenCalled();
});

function frame(menuPressed: boolean, nowMs: number) {
  return {
    nowMs,
    suspended: false,
    gamepads: [
      {
        index: 2,
        connected: true,
        mapping: "standard",
        axes: [0, 0],
        buttons: Array.from({ length: 16 }, (_, index) => ({
          pressed: index === 8 && menuPressed,
          value: index === 8 && menuPressed ? 1 : 0,
        })),
      },
    ],
  };
}

it("does not toggle the background menu when an exit dialog owns Escape", () => {
  const instance = runtimeFixture();
  vi.spyOn(instance, "getInputCapabilities").mockReturnValue({ hostShortcuts: ["MENU"] });
  const menu = vi.fn();
  renderHook(() => usePlayerControls({ current: instance }, menu, vi.fn(), { suppressInput: true, menuOpen: false, immersive: false, dialogOpen: true, onCancel: vi.fn(), onFailure: vi.fn() }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(menu).not.toHaveBeenCalled();
});
it("reserves M and a repeated Select+Start chord for the immersive game menu", () => {
  const instance = runtimeFixture();
  vi.spyOn(instance, "getInputCapabilities").mockReturnValue({ hostShortcuts: ["MENU"] });
  const menu = vi.fn();
  renderHook(() => usePlayerControls({ current: instance }, menu, vi.fn(), { suppressInput: false, menuOpen: false, immersive: true, dialogOpen: false, onCancel: vi.fn(), onFailure: vi.fn() }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(menu).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "m" });
  expect(menu).toHaveBeenCalledOnce();
  function chord(pressed: boolean, now: number) { const value = frame(pressed, now); value.gamepads[0].buttons[9] = { pressed, value: pressed ? 1 : 0 }; act(() => frameListener(value)); }
  chord(true, 0); chord(false, 120); chord(true, 240);
  expect(menu).toHaveBeenCalledTimes(2);
});

it("sends B to the active nested editor dialog without closing the whole player overlay", () => {
  const instance = runtimeFixture();
  const outerCancel = vi.fn(), innerCancel = vi.fn();
  function NestedEditor() {
    const panel = useRef<HTMLDivElement>(null);
    useModalFocus({ open: true, locked: false, panel, onCancel: innerCancel });
    return <section role="dialog" aria-label="游戏修改"><div ref={panel} role="dialog" aria-label="选择地图"><input aria-label="查找地图" /></div></section>;
  }
  render(<NestedEditor />);
  setActiveImmersiveGamepadIndex(2);
  renderHook(() => usePlayerControls({ current: instance }, vi.fn(), vi.fn(), { suppressInput: true, menuOpen: false, immersive: true, dialogOpen: true, onCancel: outerCancel, onFailure: vi.fn() }));
  act(() => frameListener(frame(false, 0)));
  act(() => frameListener(frame(false, 120)));
  const cancel = frame(false, 121);
  cancel.gamepads[0].buttons[1] = { pressed: true, value: 1 };
  act(() => frameListener(cancel));
  expect(innerCancel).toHaveBeenCalledOnce();
  expect(outerCancel).not.toHaveBeenCalled();
});

it("keeps gamepad input suppressed while unfocused even when runtime state or overlay props update", () => {
  const instance = runtimeFixture();
  vi.spyOn(instance, "getCapabilities").mockReturnValue({ ...instance.getCapabilities(), inputFilter: true });
  vi.spyOn(instance, "getInputCapabilities").mockReturnValue({ hostShortcuts: ["MENU"] });
  const filter = vi.spyOn(instance, "setInputFilter");
  let focused = true;
  const hasFocusSpy = vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  try {
    const runtime = { current: instance };
    const { rerender } = renderHook(
      ({ suppressInput, state }: { suppressInput: boolean; state: string }) =>
        usePlayerControls(runtime, vi.fn(), vi.fn(), {
          suppressInput,
          state,
          menuOpen: false,
          immersive: false,
          dialogOpen: false,
          onCancel: vi.fn(),
          onFailure: vi.fn(),
        }),
      { initialProps: { suppressInput: false, state: "RUNNING" } },
    );

    // Observe focused frame first.
    act(() => frameListener(frame(false, 100)));
    expect(filter).toHaveBeenLastCalledWith({ activeGamepadIndex: null, suppressInput: false });

    // Switch focus to another window (e.g. 2P guest tab): frame.suspended arrives.
    focused = false;
    act(() => frameListener({ nowMs: 116, suspended: true, gamepads: [] }));
    expect(filter).toHaveBeenLastCalledWith({ activeGamepadIndex: null, suppressInput: true });

    // Overlay/state change while still unfocused must NOT lift suppression.
    rerender({ suppressInput: true, state: "RUNNING" });
    rerender({ suppressInput: false, state: "RUNNING" });
    expect(filter).toHaveBeenLastCalledWith({ activeGamepadIndex: null, suppressInput: true });

    // Focus returns: suppression lifts immediately.
    focused = true;
    act(() => frameListener(frame(false, 200)));
    expect(filter).toHaveBeenLastCalledWith({ activeGamepadIndex: null, suppressInput: false });
  } finally {
    hasFocusSpy.mockRestore();
  }
});

it("suppresses gamepad input immediately when transitioning MOUNTING -> RUNNING while unfocused from the start", () => {
  let state: "MOUNTING" | "RUNNING" = "MOUNTING";
  const instance = runtimeFixture("MOUNTING");
  vi.spyOn(instance, "getState").mockImplementation(() => state);
  vi.spyOn(instance, "getCapabilities").mockReturnValue({ ...instance.getCapabilities(), inputFilter: true });
  vi.spyOn(instance, "getInputCapabilities").mockReturnValue({ hostShortcuts: ["MENU"] });
  const filter = vi.spyOn(instance, "setInputFilter");
  let focused = false;
  const hasFocusSpy = vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  try {
    const runtime = { current: instance };
    const { rerender } = renderHook(
      ({ nextState }: { nextState: "MOUNTING" | "RUNNING" }) =>
        usePlayerControls(runtime, vi.fn(), vi.fn(), {
          suppressInput: false,
          state: nextState,
          menuOpen: false,
          immersive: false,
          dialogOpen: false,
          onCancel: vi.fn(),
          onFailure: vi.fn(),
        }),
      { initialProps: { nextState: "MOUNTING" as "MOUNTING" | "RUNNING" } },
    );

    // Suspended frame arrives while still MOUNTING (dropped because runtime isn't active yet).
    act(() => frameListener({ nowMs: 16, suspended: true, gamepads: [] }));
    expect(filter).not.toHaveBeenCalled();

    // Runtime reaches RUNNING while the window has never gained focus (e.g. user is focused on 2P).
    state = "RUNNING";
    rerender({ nextState: "RUNNING" });
    expect(filter).toHaveBeenLastCalledWith({ activeGamepadIndex: null, suppressInput: true });

    // Once the user focuses 1P, suppression lifts immediately.
    focused = true;
    act(() => frameListener(frame(false, 64)));
    expect(filter).toHaveBeenLastCalledWith({ activeGamepadIndex: null, suppressInput: false });
  } finally {
    hasFocusSpy.mockRestore();
  }
});
