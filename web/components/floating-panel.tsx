"use client";
import { useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { AppIcon } from "@/components/app-icon";

export function FloatingPanel({
  title,
  dragLabel,
  panelClassName,
  headerClassName,
  dragClassName,
  collapseClassName,
  contentClassName,
  collapsed = false,
  collapseLabel,
  expandLabel,
  collapseIcon = "minimize",
  expandIcon = "plus",
  onToggleCollapse,
  children,
}: {
  title: string;
  dragLabel: string;
  panelClassName: string;
  headerClassName?: string;
  dragClassName: string;
  collapseClassName: string;
  contentClassName: string;
  collapsed?: boolean;
  collapseLabel: string;
  expandLabel: string;
  collapseIcon?: "minimize" | "x" | "arrow-left";
  expandIcon?: "plus";
  onToggleCollapse: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  function move(left: number, top: number) {
    const bounds = panel.current?.getBoundingClientRect();
    if (!bounds) {
      return;
    }
    setPosition({
      left: Math.max(8, Math.min(window.innerWidth - bounds.width - 8, left)),
      top: Math.max(8, Math.min(window.innerHeight - bounds.height - 8, top)),
    });
  }

  function begin(event: PointerEvent<HTMLButtonElement>) {
    const bounds = panel.current?.getBoundingClientRect();
    if (!bounds) {
      return;
    }
    drag.current = { x: event.clientX, y: event.clientY, left: bounds.left, top: bounds.top };
    setDragging(true);
    if (typeof event.currentTarget.setPointerCapture === "function") {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore synthetic pointer events that cannot be captured.
      }
    }
  }

  function update(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current) {
      move(
        drag.current.left + event.clientX - drag.current.x,
        drag.current.top + event.clientY - drag.current.y,
      );
    }
  }

  function end() {
    drag.current = null;
    setDragging(false);
  }

  function keyboard(event: KeyboardEvent<HTMLButtonElement>) {
    const direction = {
      ArrowLeft: [-20, 0],
      ArrowRight: [20, 0],
      ArrowUp: [0, -20],
      ArrowDown: [0, 20],
    }[event.key];
    const bounds = panel.current?.getBoundingClientRect();
    if (direction && bounds) {
      event.preventDefault();
      move(bounds.left + direction[0], bounds.top + direction[1]);
    }
  }

  return (
    <aside
      ref={panel}
      className={`${panelClassName}${collapsed ? " is-collapsed" : ""}${dragging ? " is-dragging" : ""}`}
      style={position ?? undefined}
      aria-label={title}
    >
      <header className={headerClassName}>
        <button
          type="button"
          className={dragClassName}
          onPointerDown={begin}
          onPointerMove={update}
          onPointerUp={end}
          onPointerCancel={end}
          onKeyDown={keyboard}
          aria-label={dragLabel}
        >
          <AppIcon name="grip" />
          <span>{title}</span>
        </button>
        <button
          type="button"
          className={collapseClassName}
          aria-label={collapsed ? expandLabel : collapseLabel}
          aria-expanded={!collapsed}
          onClick={onToggleCollapse}
        >
          <AppIcon name={collapsed ? expandIcon : collapseIcon} />
        </button>
      </header>
      <div className={contentClassName} hidden={collapsed}>
        {children}
      </div>
    </aside>
  );
}
