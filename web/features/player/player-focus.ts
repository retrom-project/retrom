"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { PlayerRuntimeV1, RuntimeStateV1 } from "./runtime/contract";

function safeFrameDocument(frame: HTMLIFrameElement | null): Document | null {
  if (!frame) {
    return null;
  }
  try {
    return frame.contentDocument;
  } catch {
    return null;
  }
}

function safeFrameElement(win: Window | null): HTMLIFrameElement | null {
  if (!win) {
    return null;
  }
  try {
    const element = win.frameElement;
    return element && element.tagName === "IFRAME"
      ? (element as HTMLIFrameElement)
      : null;
  } catch {
    return null;
  }
}

function safeRuntimeCanvas(
  runtime: PlayerRuntimeV1 | null | undefined,
): HTMLCanvasElement | null {
  if (!runtime?.getCanvas) {
    return null;
  }
  try {
    return runtime.getCanvas();
  } catch {
    return null;
  }
}

function isLiveTarget(
  element: HTMLElement | null | undefined,
): element is HTMLElement {
  return Boolean(
    element && element.isConnected && typeof element.focus === "function",
  );
}

function makeFocusableAndFocus(target: HTMLElement) {
  if (target.tabIndex < 0 && target.getAttribute("tabindex") !== "-1") {
    target.tabIndex = 0;
  }
  target.focus({ preventScroll: true });
}

function resolveFrameTarget(frameDoc: Document | null): HTMLElement | null {
  if (!frameDoc) {
    return null;
  }
  const canvas = frameDoc.querySelector<HTMLElement>("canvas");
  if (isLiveTarget(canvas)) {
    return canvas;
  }
  const ejsParent = frameDoc.querySelector<HTMLElement>(".ejs_parent");
  return isLiveTarget(ejsParent) ? ejsParent : null;
}

function focusResolvedTarget(
  target: HTMLElement,
  frame: HTMLIFrameElement | null,
) {
  const targetDoc = target.ownerDocument;
  const targetWindow = targetDoc?.defaultView ?? null;
  if (targetDoc && targetDoc !== document) {
    const hostingFrame =
      frame && safeFrameDocument(frame) === targetDoc
        ? frame
        : safeFrameElement(targetWindow);
    if (
      hostingFrame &&
      hostingFrame.isConnected &&
      document.activeElement !== hostingFrame
    ) {
      hostingFrame.focus({ preventScroll: true });
    }
    try {
      targetWindow?.focus();
    } catch {
      // Ignore detached or cross-origin window focus failures.
    }
  }
  makeFocusableAndFocus(target);
}

function focusFallbackFrame(frame: HTMLIFrameElement): boolean {
  frame.focus({ preventScroll: true });
  try {
    frame.contentWindow?.focus();
  } catch {
    // Isolated frames may block WindowProxy.focus().
  }
  return true;
}

/**
 * Restores keyboard focus into the active game surface.
 * For same-origin iframes, focuses both the iframe browsing context and the inner
 * runtime canvas (or EmulatorJS `.ejs_parent`), falling back to the iframe itself
 * for isolated/cross-origin runtimes.
 */
export function focusGame(
  runtime?: PlayerRuntimeV1 | null,
  container?: HTMLElement | null,
): boolean {
  const root =
    container ?? document.querySelector<HTMLElement>(".player-runtime-mount");
  const frame = root?.querySelector<HTMLIFrameElement>("iframe") ?? null;
  const runtimeCanvas = safeRuntimeCanvas(runtime);
  const target = isLiveTarget(runtimeCanvas)
    ? runtimeCanvas
    : (resolveFrameTarget(safeFrameDocument(frame)) ??
      root?.querySelector<HTMLElement>("canvas") ??
      null);
  if (isLiveTarget(target)) {
    focusResolvedTarget(target, frame);
    return true;
  }
  if (isLiveTarget(frame)) {
    return focusFallbackFrame(frame);
  }
  return false;
}

function hasActiveHostControlFocus(mount: HTMLElement | null): boolean {
  const active = document.activeElement;
  if (
    !active ||
    active === document.body ||
    active === document.documentElement
  ) {
    return false;
  }
  if (mount?.contains(active)) {
    return false;
  }
  return !active.closest("[inert]");
}

type GameFocusOptions = {
  runtime: RefObject<PlayerRuntimeV1 | null>;
  mount: RefObject<HTMLElement | null>;
  state: RuntimeStateV1;
  suppressInput: boolean;
  hudVisible: boolean;
};

export function usePlayerGameFocus({
  runtime,
  mount,
  state,
  suppressInput,
  hudVisible,
}: GameFocusOptions) {
  const latest = useRef({ state, suppressInput });
  const pending = useRef<{ id: number; preserveHostFocus: boolean } | null>(
    null,
  );
  const previous = useRef<{
    state: RuntimeStateV1;
    suppressInput: boolean;
    hudVisible: boolean;
  }>({
    state: "CREATED",
    suppressInput: false,
    hudVisible: false,
  });

  useLayoutEffect(() => {
    latest.current = { state, suppressInput };
    if ((state !== "RUNNING" || suppressInput) && pending.current !== null) {
      cancelAnimationFrame(pending.current.id);
      pending.current = null;
    }
  }, [state, suppressInput]);

  const scheduleFocus = useCallback(
    (preserveHostFocus = false) => {
      if (pending.current) {
        pending.current.preserveHostFocus =
          pending.current.preserveHostFocus && preserveHostFocus;
        return;
      }
      const id = requestAnimationFrame(() => {
        const request = pending.current;
        pending.current = null;
        if (!request) {
          return;
        }
        const current = latest.current;
        const instance = runtime.current;
        if (current.state !== "RUNNING" || current.suppressInput) {
          return;
        }
        if (instance && instance.getState() !== "RUNNING") {
          return;
        }
        if (
          request.preserveHostFocus &&
          hasActiveHostControlFocus(mount.current)
        ) {
          return;
        }
        focusGame(instance, mount.current);
      });
      pending.current = { id, preserveHostFocus };
    },
    [mount, runtime],
  );

  useEffect(() => {
    const prev = previous.current;
    previous.current = { state, suppressInput, hudVisible };
    if (state !== "RUNNING" || suppressInput) {
      return;
    }
    if (prev.suppressInput) {
      scheduleFocus(false);
    } else if (prev.state !== "RUNNING" || (prev.hudVisible && !hudVisible)) {
      scheduleFocus(true);
    }
  }, [state, suppressInput, hudVisible, scheduleFocus]);

  useEffect(
    () => () => {
      if (pending.current !== null) {
        cancelAnimationFrame(pending.current.id);
        pending.current = null;
      }
    },
    [],
  );

  return scheduleFocus;
}
