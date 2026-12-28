"use client";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import type { PlayerRuntimeV1 } from "./runtime/contract";
import { browserGamepadSource } from "@/features/immersive/gamepad-source";
import {
  getActiveImmersiveGamepadIndex,
  setActiveImmersiveGamepadIndex,
} from "@/features/immersive/active-gamepad";
import {
  buttonPressed,
  GamepadClaimModel,
  NavigationInputModel,
} from "@/features/immersive/input-model";
import type { GamepadSnapshot } from "@/features/immersive/input-model";
import { ImmersiveChordDetector } from "./immersive-controls";
import { navigatePlayerMenu } from "./player-menu-navigation";

type ControlConfig = {
  state?: string;
  suppressInput: boolean;
  onFailure: (message: string) => void;
  menuOpen: boolean;
  immersive: boolean;
  dialogOpen: boolean;
  onCancel: () => void;
};
export function usePlayerControls(runtime: RefObject<PlayerRuntimeV1 | null>, onMenu: () => void, onPause: () => void, options: ControlConfig) {
  const config = useRef({ onMenu, onPause, ...options });
  const lastFilter = useRef<{ instance: PlayerRuntimeV1 | null; key: string }>({ instance: null, key: "" });
  useLayoutEffect(() => { config.current = { onMenu, onPause, ...options }; }, [onMenu, onPause, options]);
  useEffect(() => {
    const instance = runtime.current;
    if (isActiveRuntime(instance)) {
      const suppressed = options.suppressInput || isDocumentSuspended();
      syncFilter(lastFilter.current, instance, getActiveImmersiveGamepadIndex(), suppressed, config.current.onFailure);
    }
  }, [runtime, options.suppressInput, options.state]);
  useEffect(() => {
    let index = getActiveImmersiveGamepadIndex();
    const claim = new GamepadClaimModel();
    const navigation = new NavigationInputModel();
    const chord = new ImmersiveChordDetector();
    function keyboard(event: KeyboardEvent) {
      if (!keyboardOwnedByOverlay(event, config.current)) { handleKeyboard(event, runtime.current, config.current); }
    }
    const unsubscribe = browserGamepadSource.subscribe((frame) => {
      const instance = runtime.current;
      const current = config.current;
      const active = isActiveRuntime(instance);
      if (!active && !current.dialogOpen) { return; }
      if (frame.suspended) {
        navigation.reset();
        if (active) { syncFilter(lastFilter.current, instance, index, true, current.onFailure); }
        return;
      }
      index = resolveGamepadIndex(index, frame.gamepads, claim);
      if (active) {
        syncFilter(lastFilter.current, instance, index, current.suppressInput, current.onFailure);
      }
      const gamepad = frame.gamepads.find((item) => item.index === index) ?? null;
      dispatchGamepadFrame({ active, gamepad, nowMs: frame.nowMs, navigation, chord, config: current });
    });
    window.addEventListener("keydown", keyboard, true);
    return () => {
      unsubscribe();
      window.removeEventListener("keydown", keyboard, true);
    };
  }, [runtime]);
}

function isDocumentSuspended() {
  if (typeof document === "undefined") { return false; }
  if (document.visibilityState !== "visible") { return true; }
  return typeof document.hasFocus === "function" && !document.hasFocus();
}

function syncFilter(
  state: { instance: PlayerRuntimeV1 | null; key: string },
  runtime: PlayerRuntimeV1,
  index: number | null,
  suppressInput: boolean,
  onFailure: (message: string) => void,
) {
  const key = `${index}:${suppressInput}`;
  if (state.instance === runtime && state.key === key) {
    return;
  }
  state.instance = runtime;
  state.key = key;
  applyFilter(runtime, index, suppressInput, onFailure);
}

function isActiveRuntime(instance: PlayerRuntimeV1 | null): instance is PlayerRuntimeV1 {
  return Boolean(instance && ["RUNNING", "PAUSED"].includes(instance.getState()));
}

function resolveGamepadIndex(
  current: number | null,
  gamepads: readonly GamepadSnapshot[],
  claim: GamepadClaimModel,
) {
  const claimed = claim.update(gamepads);
  let next = gamepads.some((gamepad) => gamepad.index === current) ? current : null;
  if (next === null && claimed.claimedIndex !== null) {
    next = claimed.claimedIndex;
    setActiveImmersiveGamepadIndex(next);
  }
  return next;
}

function dispatchGamepadFrame({
  active,
  gamepad,
  nowMs,
  navigation,
  chord,
  config,
}: {
  active: boolean;
  gamepad: GamepadSnapshot | null;
  nowMs: number;
  navigation: NavigationInputModel;
  chord: ImmersiveChordDetector;
  config: ControlConfig & { onMenu: () => void };
}) {
  if (!active) {
    dispatchDialog(navigation.update(gamepad, nowMs).actions, config.onCancel);
  } else if (config.immersive) {
    dispatchImmersiveGamepad(gamepad, nowMs, navigation, chord, config);
  } else {
    dispatchGamepadMenu(gamepad, nowMs, navigation, config);
  }
}

function dispatchGamepadMenu(
  gamepad: GamepadSnapshot | null,
  nowMs: number,
  navigation: NavigationInputModel,
  config: ControlConfig & { onMenu: () => void },
) {
  if (config.dialogOpen) {
    dispatchDialog(navigation.update(gamepad, nowMs).actions, config.onCancel);
  } else if (config.menuOpen) {
    for (const action of navigation.update(gamepad, nowMs).actions) {
      if (action === "cancel" || action === "menu") {
        config.onMenu();
      } else {
        navigatePlayerMenu(action);
      }
    }
  } else {
    navigation.reset();
  }
}

function applyFilter(
  runtime: PlayerRuntimeV1,
  index: number | null,
  suppressInput: boolean,
  onFailure: (message: string) => void,
) {
  if (!runtime.getCapabilities().inputFilter) {
    return;
  }
  void runtime
    .setInputFilter({ activeGamepadIndex: index, suppressInput })
    .catch((failure: unknown) =>
      onFailure(
        failure instanceof Error ? failure.message : "无法应用输入设置。",
      ),
    );
}

function handleKeyboard(
  event: KeyboardEvent,
  instance: PlayerRuntimeV1 | null,
  config: ControlConfig & { onMenu: () => void; onPause: () => void },
) {
  if (!instance || !["RUNNING", "PAUSED"].includes(instance.getState())) {
    return;
  }
  const shortcuts = instance.getInputCapabilities().hostShortcuts;
  if (config.immersive) {
    if (event.key.toLowerCase() === "m" && shortcuts.includes("MENU")) { event.preventDefault(); config.onMenu(); }
    return;
  }
  if (event.key === "Escape" && shortcuts.includes("MENU")) {
    event.preventDefault();
    config.onMenu();
  } else if (config.menuOpen) {
    const action = menuKeys[event.key];
    if (action) {
      event.preventDefault();
      navigatePlayerMenu(action);
    }
  }
}
const menuKeys: Record<string, "up" | "down" | "left" | "right" | "confirm"> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Enter: "confirm",
};

function dispatchImmersiveGamepad(gamepad: GamepadSnapshot | null, nowMs: number, navigation: NavigationInputModel, chord: ImmersiveChordDetector, config: ControlConfig & { onMenu: () => void }) {
  if (config.dialogOpen) {
    chord.reset();
    dispatchDialog(navigation.update(gamepad, nowMs).actions, config.onCancel);
    return;
  }
  navigation.reset();
  if (!config.suppressInput && chord.update(buttonPressed(gamepad?.buttons[8]), buttonPressed(gamepad?.buttons[9]), nowMs).openMenu) { config.onMenu(); }
}
const dialogArrowKeys: Record<string, string> = { left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown" };
function dispatchDialogArrow(panel: HTMLElement, buttons: readonly HTMLElement[], action: string) {
  const arrow = new KeyboardEvent("keydown", { key: dialogArrowKeys[action], bubbles: true, cancelable: true });
  panel.dispatchEvent(arrow);
  if (arrow.defaultPrevented || !buttons.length) { return; }
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const direction = action === "left" || action === "up" ? -1 : 1;
  buttons[(index + direction + buttons.length) % buttons.length]?.focus();
}
function dispatchDialog(actions: readonly string[], onCancel: () => void) {
  const panel = document.activeElement?.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]') ?? document.querySelector<HTMLElement>('.player-shell [role="dialog"], .player-shell [role="alertdialog"]') ?? document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
  if (!panel) { return; }
  const buttons = [...panel.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)')];
  for (const action of actions) {
    if (action === "cancel") {
      const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      panel.dispatchEvent(escape);
      if (!escape.defaultPrevented) { onCancel(); }
      continue;
    }
    const active = document.activeElement;
    if (action === "confirm" && active instanceof HTMLButtonElement && buttons.includes(active)) { active.click(); }
    if (action in dialogArrowKeys) { dispatchDialogArrow(panel, buttons, action); }
  }
}

function keyboardOwnedByOverlay(event: KeyboardEvent, config: ControlConfig) {
  if (event.defaultPrevented || config.dialogOpen || (config.suppressInput && !config.menuOpen)) { return true; }
  if (event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) { return true; }
  const target = event.target as { closest?: (selector: string) => Element | null } | null;
  return typeof target?.closest === "function" && !!target.closest("input, select, textarea, [contenteditable=true]");
}
