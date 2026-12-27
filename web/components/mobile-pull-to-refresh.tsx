"use client";
import { useEffect, useRef, useState } from "react";
import { AppIcon } from "@/components/app-icon";
import { hapticTick } from "@/lib/haptics";

const PULL_THRESHOLD = 56;
const MAX_PULL = 84;
const SHOW_MIN = 12;
const DAMPING = 0.45;
const REFRESH_HOLD_MS = 380;

type GestureState = {
  active: boolean;
  startX: number;
  startY: number;
  distance: number;
  armedHaptic: boolean;
};

function shouldIgnorePullTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return Boolean(
    target.closest(
      '.letter-index-rail, .edge-fade-rail, .home-horizontal-rail, input, textarea, select, [contenteditable="true"]',
    ),
  );
}

function canStartPull(event: TouchEvent, refreshing: boolean): boolean {
  if (refreshing || event.touches.length !== 1 || window.scrollY > 0) {
    return false;
  }
  if (document.querySelector('[aria-modal="true"]')) {
    return false;
  }
  return !shouldIgnorePullTarget(event.target);
}

export function MobilePullToRefresh({
  enabled,
  onRefresh,
}: {
  enabled: boolean;
  onRefresh: () => void | Promise<unknown>;
}) {
  const [pullDistance, setPullDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const onRefreshRef = useRef(onRefresh);
  const refreshingRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const gesture: GestureState = {
      active: false,
      startX: 0,
      startY: 0,
      distance: 0,
      armedHaptic: false,
    };

    const resetGesture = () => {
      gesture.active = false;
      gesture.distance = 0;
      gesture.armedHaptic = false;
      setPullDistance(0);
    };

    const handleTouchStart = (event: TouchEvent) => {
      if (!canStartPull(event, refreshingRef.current)) {
        return;
      }
      const touch = event.touches[0];
      gesture.active = true;
      gesture.startX = touch.clientX;
      gesture.startY = touch.clientY;
      gesture.distance = 0;
      gesture.armedHaptic = false;
    };

    const handleTouchMove = (event: TouchEvent) => {
      if (!gesture.active || event.touches.length !== 1) {
        return;
      }
      const touch = event.touches[0];
      const dx = touch.clientX - gesture.startX;
      const dy = touch.clientY - gesture.startY;
      if (window.scrollY > 0 || dy <= 0 || (gesture.distance === 0 && Math.abs(dx) > Math.abs(dy))) {
        resetGesture();
        return;
      }
      const next = Math.min(MAX_PULL, Math.round(dy * DAMPING));
      if (next >= PULL_THRESHOLD && !gesture.armedHaptic) {
        gesture.armedHaptic = true;
        hapticTick(10);
      } else if (next < PULL_THRESHOLD) {
        gesture.armedHaptic = false;
      }
      if (next !== gesture.distance) {
        gesture.distance = next;
        setPullDistance(next);
      }
    };

    const handleTouchEnd = (event: TouchEvent) => {
      if (!gesture.active) {
        return;
      }
      const triggered =
        event.type === "touchend" &&
        gesture.distance >= PULL_THRESHOLD &&
        !refreshingRef.current;
      gesture.active = false;
      gesture.distance = 0;
      gesture.armedHaptic = false;
      if (!triggered) {
        setPullDistance(0);
        return;
      }
      refreshingRef.current = true;
      setRefreshing(true);
      setPullDistance(PULL_THRESHOLD);
      void Promise.resolve(onRefreshRef.current()).catch(() => undefined);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        refreshingRef.current = false;
        setRefreshing(false);
        setPullDistance(0);
      }, REFRESH_HOLD_MS);
    };

    window.addEventListener("touchstart", handleTouchStart, { passive: true });
    window.addEventListener("touchmove", handleTouchMove, { passive: true });
    window.addEventListener("touchend", handleTouchEnd, { passive: true });
    window.addEventListener("touchcancel", handleTouchEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", handleTouchStart);
      window.removeEventListener("touchmove", handleTouchMove);
      window.removeEventListener("touchend", handleTouchEnd);
      window.removeEventListener("touchcancel", handleTouchEnd);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      refreshingRef.current = false;
    };
  }, [enabled]);

  if (!enabled || (!refreshing && pullDistance < SHOW_MIN)) {
    return null;
  }
  const ready = refreshing || pullDistance >= PULL_THRESHOLD;
  const translateY = Math.max(0, pullDistance - 24);
  const opacity = refreshing ? 1 : Math.min(1, pullDistance / 36);
  return (
    <div
      className={`mobile-pull-refresh${ready ? " is-ready" : ""}`}
      role="status"
      aria-live="polite"
      style={{ opacity, transform: `translate(-50%, ${translateY}px)` }}
    >
      <AppIcon name="chevron-down" />
      <span>{refreshing ? "正在刷新…" : ready ? "松开立即刷新" : "下拉刷新"}</span>
    </div>
  );
}
