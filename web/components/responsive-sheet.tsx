"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useModalFocus } from "./modal-focus";
import { AppIcon } from "@/components/app-icon";
import { hapticTick } from "@/lib/haptics";

export type ResponsiveSheetPlacement =
  | "bottom"
  | "left"
  | "right"
  | "fullscreen";

const DISMISS_DISTANCE_PX = 88;
const DISMISS_FLING_PX = 32;
const DISMISS_FLING_VELOCITY = 0.55;

type DragStart = {
  pointerId: number;
  startY: number;
  startTime: number;
};

export function ResponsiveSheet({
  open,
  busy = false,
  title,
  description,
  placement = "bottom",
  onClose,
  returnFocusRef,
  initialFocusRef,
  children,
  footer,
  className = "",
  ariaLabel,
}: {
  open: boolean;
  busy?: boolean;
  title: string;
  description?: string;
  placement?: ResponsiveSheetPlacement;
  onClose: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  ariaLabel?: string;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLElement>(null);

  useModalFocus({
    open,
    locked: busy,
    panel: panelRef,
    initial: initialFocusRef,
    returnTo: returnFocusRef,
    onCancel: onClose,
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    const body = document.body;
    const previousOverflow = body.style.overflow;
    const previousPaddingRight = body.style.paddingRight;
    const previousBodyWidth = body.getBoundingClientRect().width;
    body.style.overflow = "hidden";
    const scrollbarWidth = body.getBoundingClientRect().width - previousBodyWidth;
    if (scrollbarWidth > 0) {
      body.style.paddingRight = `${scrollbarWidth}px`;
    }
    return () => {
      body.style.overflow = previousOverflow;
      body.style.paddingRight = previousPaddingRight;
    };
  }, [open]);

  if (!open) {
    return null;
  }

  return (
    <SheetPanel
      panelRef={panelRef}
      busy={busy}
      title={title}
      description={description}
      placement={placement}
      onClose={onClose}
      footer={footer}
      className={className}
      ariaLabel={ariaLabel}
      titleId={titleId}
      descriptionId={descriptionId}
    >
      {children}
    </SheetPanel>
  );
}

function SheetPanel({
  panelRef,
  busy,
  title,
  description,
  placement,
  onClose,
  children,
  footer,
  className,
  ariaLabel,
  titleId,
  descriptionId,
}: {
  panelRef: RefObject<HTMLElement | null>;
  busy: boolean;
  title: string;
  description?: string;
  placement: ResponsiveSheetPlacement;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  className: string;
  ariaLabel?: string;
  titleId: string;
  descriptionId: string;
}) {
  const [dragY, setDragY] = useState(0);
  const dragRef = useRef<DragStart | null>(null);
  const swipeable = placement === "bottom";

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!swipeable || busy || (event.pointerType === "mouse" && event.button !== 0)) {
      return;
    }
    if ((event.target as Element | null)?.closest("button, a, input, select, textarea")) {
      return;
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startTime: performance.now(),
    };
    if (typeof event.currentTarget.setPointerCapture === "function") {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore synthetic pointer events that cannot be captured.
      }
    }
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!dragRef.current || dragRef.current.pointerId !== event.pointerId || busy) {
      return;
    }
    const deltaY = Math.max(0, Math.round(event.clientY - dragRef.current.startY));
    setDragY(deltaY);
  }

  function finishDrag(event: PointerEvent<HTMLDivElement>, cancelled: boolean) {
    if (!dragRef.current || dragRef.current.pointerId !== event.pointerId) {
      return;
    }
    const deltaY = Math.max(0, event.clientY - dragRef.current.startY);
    const elapsed = Math.max(1, performance.now() - dragRef.current.startTime);
    const velocity = deltaY / elapsed;
    dragRef.current = null;
    setDragY(0);
    if (
      !cancelled &&
      !busy &&
      (deltaY > DISMISS_DISTANCE_PX ||
        (deltaY > DISMISS_FLING_PX && velocity > DISMISS_FLING_VELOCITY))
    ) {
      hapticTick(8);
      onClose();
    }
  }

  const head = (
    <header className="responsive-sheet-head">
      <div>
        <h2 id={titleId}>{title}</h2>
        {description ? <p id={descriptionId}>{description}</p> : null}
      </div>
      <button
        className="responsive-sheet-close"
        type="button"
        aria-label={`关闭${title}`}
        disabled={busy}
        onClick={onClose}
      >
        <AppIcon name="x" />
      </button>
    </header>
  );

  return (
    <div className="responsive-sheet-layer" data-placement={placement}>
      <button
        className="responsive-sheet-backdrop"
        type="button"
        tabIndex={-1}
        aria-label={`关闭${title}`}
        disabled={busy}
        onClick={onClose}
      />
      <aside
        ref={panelRef}
        className={`responsive-sheet responsive-sheet-${placement}${dragY > 0 ? " is-dragging" : ""}${className ? ` ${className}` : ""}`}
        style={dragY > 0 ? { transform: `translateY(${dragY}px)` } : undefined}
        role="dialog"
        aria-modal="true"
        aria-busy={busy}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
      >
        {swipeable ? (
          <div
            className="responsive-sheet-drag-zone"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(event) => finishDrag(event, false)}
            onPointerCancel={(event) => finishDrag(event, true)}
          >
            <div className="responsive-sheet-handle" aria-hidden="true" />
            {head}
          </div>
        ) : (
          head
        )}
        <div className="responsive-sheet-body">{children}</div>
        {footer ? (
          <footer className="responsive-sheet-footer">{footer}</footer>
        ) : null}
      </aside>
    </div>
  );
}
