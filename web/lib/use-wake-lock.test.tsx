import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWakeLock } from "./use-wake-lock";

type MockSentinel = {
  released: boolean;
  release: ReturnType<typeof vi.fn<() => Promise<void>>>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  emitRelease: () => void;
};

function createSentinel(): MockSentinel {
  const listeners = new Set<() => void>();
  const sentinel: MockSentinel = {
    released: false,
    release: vi.fn(async () => {
      sentinel.released = true;
      for (const listener of listeners) {
        listener();
      }
    }),
    addEventListener: vi.fn((_type: string, listener: () => void) => {
      listeners.add(listener);
    }),
    removeEventListener: vi.fn((_type: string, listener: () => void) => {
      listeners.delete(listener);
    }),
    emitRelease() {
      sentinel.released = true;
      for (const listener of listeners) {
        listener();
      }
    },
  };
  return sentinel;
}

function Harness({ active }: { active: boolean }) {
  useWakeLock(active);
  return null;
}

let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "wakeLock");
});

describe("useWakeLock", () => {
  it("acquires a screen wake lock while active, re-acquires on visibility resume, and releases on deactivation", async () => {
    const first = createSentinel();
    const second = createSentinel();
    const request = vi
      .fn<() => Promise<MockSentinel>>()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: { request },
    });

    const view = render(<Harness active />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenLastCalledWith("screen");

    // Moving to background releases the lock; returning re-acquires it.
    visibility = "hidden";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(first.release).toHaveBeenCalledOnce();

    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(request).toHaveBeenCalledTimes(2);

    // Deactivating releases the active lock.
    view.rerender(<Harness active={false} />);
    expect(second.release).toHaveBeenCalledOnce();
  });

  it("releases a lock that resolves after the hook has already been deactivated", async () => {
    const pending = Promise.withResolvers<MockSentinel>();
    const request = vi.fn(() => pending.promise);
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: { request },
    });

    const view = render(<Harness active />);
    expect(request).toHaveBeenCalledOnce();
    view.unmount();

    const lateSentinel = createSentinel();
    await act(async () => {
      pending.resolve(lateSentinel);
      await Promise.resolve();
    });
    expect(lateSentinel.release).toHaveBeenCalledOnce();
  });

  it("handles missing Wake Lock API and request rejections silently", async () => {
    const view = render(<Harness active />);
    view.unmount();

    const request = vi.fn(async () => {
      throw new Error("battery saver");
    });
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: { request },
    });
    render(<Harness active />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(request).toHaveBeenCalledOnce();
  });
});
