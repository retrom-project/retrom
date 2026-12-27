"use client";
import { useEffect } from "react";

type WakeLockSentinelLike = {
  readonly released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: "release", listener: () => void) => void;
  removeEventListener?: (type: "release", listener: () => void) => void;
};

type WakeLockApi = {
  request: (type: "screen") => Promise<WakeLockSentinelLike>;
};

function getWakeLockApi(): WakeLockApi | undefined {
  if (typeof navigator === "undefined" || !("wakeLock" in navigator)) {
    return undefined;
  }
  return navigator.wakeLock as WakeLockApi | undefined;
}

/**
 * Holds a Screen Wake Lock while `active` is true and the page is visible.
 * Automatically re-acquires after returning from background and fails silently
 * on unsupported browsers or restricted contexts.
 */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof document === "undefined") {
      return;
    }
    const wakeLock = getWakeLockApi();
    if (!wakeLock || typeof wakeLock.request !== "function") {
      return;
    }

    let disposed = false;
    let sentinel: WakeLockSentinelLike | null = null;
    let pending = false;

    const handleReleased = () => {
      sentinel = null;
    };

    const releaseCurrent = () => {
      const current = sentinel;
      sentinel = null;
      if (!current) {
        return;
      }
      current.removeEventListener?.("release", handleReleased);
      if (!current.released) {
        void current.release().catch(() => undefined);
      }
    };

    const acquire = async () => {
      if (disposed || pending || sentinel || document.visibilityState !== "visible") {
        return;
      }
      pending = true;
      try {
        const next = await wakeLock.request("screen");
        if (disposed || document.visibilityState !== "visible") {
          if (!next.released) {
            void next.release().catch(() => undefined);
          }
          return;
        }
        sentinel = next;
        next.addEventListener?.("release", handleReleased);
      } catch {
        // Ignore OS/battery-saver/permission denials without interrupting gameplay.
      } finally {
        pending = false;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void acquire();
      } else {
        releaseCurrent();
      }
    };

    void acquire();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      releaseCurrent();
    };
  }, [active]);
}
