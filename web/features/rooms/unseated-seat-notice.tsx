"use client";
import { useEffect, useRef, useState } from "react";
import { AppIcon } from "@/components/app-icon";

const GAMEPLAY_KEY_CODES = new Set([
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "KeyW", "KeyA", "KeyS", "KeyD",
  "KeyJ", "KeyK", "KeyL", "KeyI",
  "KeyZ", "KeyX", "KeyU", "KeyC",
  "KeyQ", "KeyE",
  "Enter", "NumpadEnter", "Space",
  "Digit1", "Digit2", "Digit5", "Digit6",
]);

type Props = {
  panelOpen: boolean;
  maxPlayers: number;
  nextFreePort: number | null;
  joiningSeat: boolean;
  onQuickJoin: () => void;
  onOpenPanel: () => void;
};

/**
 * Non-blocking top notice shown inside the remote player stage whenever a
 * connected guest has not claimed a seat (or received 1P handoff) yet.
 * Re-surfaces and highlights if the user presses gameplay keys while unseated.
 */
export function UnseatedSeatNotice({
  panelOpen,
  maxPlayers,
  nextFreePort,
  joiningSeat,
  onQuickJoin,
  onOpenPanel,
}: Props) {
  const [dismissed, setDismissed] = useState(false);
  const [reminded, setReminded] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (panelOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (!GAMEPLAY_KEY_CODES.has(event.code) || isInteractiveTarget(event.target)) {
        return;
      }
      setDismissed(false);
      setReminded(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setReminded(false);
      }, 900);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [panelOpen]);

  if (dismissed) {
    return null;
  }

  const copy = describeUnseatedNotice(nextFreePort, maxPlayers);

  return (
    <div
      className={`remote-seat-notice${reminded ? " is-reminded" : ""}`}
      role="status"
      aria-live="polite"
    >
      <span className="remote-seat-notice-icon" aria-hidden="true">
        <AppIcon name="gamepad-2-off" />
      </span>
      <span className="remote-seat-notice-text">{copy}</span>
      <div className="remote-seat-notice-actions">
        {nextFreePort !== null ? (
          <button
            type="button"
            className="button"
            disabled={joiningSeat}
            onClick={onQuickJoin}
          >
            {joiningSeat ? "入座中…" : `加入 ${nextFreePort + 1}P`}
          </button>
        ) : (
          <button
            type="button"
            className="button secondary"
            onClick={onOpenPanel}
          >
            房间与座位
          </button>
        )}
        <button
          type="button"
          className="button ghost icon-only"
          aria-label="收起未入座提示"
          title="收起提示"
          onClick={() => setDismissed(true)}
        >
          <AppIcon name="x" />
        </button>
      </div>
    </div>
  );
}

function describeUnseatedNotice(nextFreePort: number | null, maxPlayers: number): string {
  if (nextFreePort !== null) {
    return "当前尚未选座（观战中），按键暂不生效，入座后即可操控";
  }
  if (maxPlayers <= 1) {
    return "当前处于观战模式，需由房主在「房间与座位」移交 1P 后方可操作";
  }
  return "当前处于观战模式（座位已满），按键暂不生效";
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "BUTTON" ||
    tag === "A" ||
    target.isContentEditable
  );
}
