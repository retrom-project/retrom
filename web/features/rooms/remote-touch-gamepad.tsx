"use client";

import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import styles from "./remote-touch-gamepad.module.css";

type PadButton = {
  bit: number;
  label: string;
  ariaLabel: string;
  className: string;
};

const SHOULDER_LEFT: readonly PadButton[] = [
  { bit: 6, label: "LT", ariaLabel: "左扳机 LT", className: styles.shoulder },
  { bit: 4, label: "LB", ariaLabel: "左肩键 LB", className: styles.shoulder },
];

const SHOULDER_RIGHT: readonly PadButton[] = [
  { bit: 5, label: "RB", ariaLabel: "右肩键 RB", className: styles.shoulder },
  { bit: 7, label: "RT", ariaLabel: "右扳机 RT", className: styles.shoulder },
];

const DPAD_BUTTONS: readonly PadButton[] = [
  { bit: 12, label: "▲", ariaLabel: "方向上", className: styles.dpadUp },
  { bit: 14, label: "◀", ariaLabel: "方向左", className: styles.dpadLeft },
  { bit: 15, label: "▶", ariaLabel: "方向右", className: styles.dpadRight },
  { bit: 13, label: "▼", ariaLabel: "方向下", className: styles.dpadDown },
];

const FACE_BUTTONS: readonly PadButton[] = [
  { bit: 3, label: "Y", ariaLabel: "按键 Y", className: styles.faceTop },
  { bit: 2, label: "X", ariaLabel: "按键 X", className: styles.faceLeft },
  { bit: 1, label: "B", ariaLabel: "按键 B", className: styles.faceRight },
  { bit: 0, label: "A", ariaLabel: "按键 A", className: styles.faceBottom },
];

const CENTER_BUTTONS: readonly PadButton[] = [
  { bit: 8, label: "SELECT", ariaLabel: "选择 / 投币", className: styles.meta },
  { bit: 9, label: "START", ariaLabel: "开始", className: styles.meta },
];

export function RemoteTouchGamepad({
  visible,
  suppressed,
  onButtonChange,
}: {
  visible: boolean;
  suppressed: boolean;
  onButtonChange: (bit: number, pressed: boolean) => void;
}) {
  const activePointers = useRef(new Map<number, number>());
  const heldCounts = useRef(new Map<number, number>());
  const onChangeRef = useRef(onButtonChange);

  useEffect(() => {
    onChangeRef.current = onButtonChange;
  }, [onButtonChange]);

  const releaseAll = () => {
    const held = [...heldCounts.current.keys()];
    activePointers.current.clear();
    heldCounts.current.clear();
    for (const bit of held) {
      onChangeRef.current(bit, false);
    }
  };

  useEffect(() => {
    if (!visible || suppressed) {
      releaseAll();
    }
  }, [visible, suppressed]);

  useEffect(() => {
    const handleBlur = () => releaseAll();
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("blur", handleBlur);
      releaseAll();
    };
  }, []);

  if (!visible || suppressed) {
    return null;
  }

  function press(bit: number, event: ReactPointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const previous = activePointers.current.get(event.pointerId);
    if (previous === bit) {
      return;
    }
    if (previous !== undefined) {
      decrementBit(previous);
    }
    activePointers.current.set(event.pointerId, bit);
    const nextCount = (heldCounts.current.get(bit) ?? 0) + 1;
    heldCounts.current.set(bit, nextCount);
    if (nextCount === 1) {
      onChangeRef.current(bit, true);
    }
    event.currentTarget.dataset.pressed = "true";
  }

  function release(event: ReactPointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    delete event.currentTarget.dataset.pressed;
    const bit = activePointers.current.get(event.pointerId);
    if (bit === undefined) {
      return;
    }
    activePointers.current.delete(event.pointerId);
    decrementBit(bit);
  }

  function decrementBit(bit: number) {
    const remaining = (heldCounts.current.get(bit) ?? 1) - 1;
    if (remaining <= 0) {
      heldCounts.current.delete(bit);
      onChangeRef.current(bit, false);
    } else {
      heldCounts.current.set(bit, remaining);
    }
  }

  function renderButton(btn: PadButton) {
    return (
      <button
        key={btn.bit}
        type="button"
        className={`${styles.btn} ${btn.className}`}
        aria-label={btn.ariaLabel}
        data-bit={btn.bit}
        onPointerDown={(e) => press(btn.bit, e)}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onContextMenu={(e) => e.preventDefault()}
      >
        {btn.label}
      </button>
    );
  }

  return (
    <div className={styles.gamepad} role="group" aria-label="联机虚拟手柄">
      <div className={styles.shoulders}>
        <div className={styles.shoulderGroup}>{SHOULDER_LEFT.map(renderButton)}</div>
        <div className={styles.shoulderGroup}>{SHOULDER_RIGHT.map(renderButton)}</div>
      </div>
      <div className={styles.main}>
        <div className={styles.dpad}>{DPAD_BUTTONS.map(renderButton)}</div>
        <div className={styles.center}>{CENTER_BUTTONS.map(renderButton)}</div>
        <div className={styles.face}>{FACE_BUTTONS.map(renderButton)}</div>
      </div>
    </div>
  );
}
