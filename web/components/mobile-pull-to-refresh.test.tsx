import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobilePullToRefresh } from "./mobile-pull-to-refresh";

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    writable: true,
    value: 0,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("MobilePullToRefresh", () => {
  it("triggers onRefresh when pulled past the threshold from the top of the page", () => {
    const onRefresh = vi.fn();
    render(<MobilePullToRefresh enabled onRefresh={onRefresh} />);

    fireEvent.touchStart(window, { touches: [{ clientX: 120, clientY: 60 }] });
    fireEvent.touchMove(window, { touches: [{ clientX: 122, clientY: 120 }] });
    expect(screen.getByRole("status")).toHaveTextContent("下拉刷新");

    fireEvent.touchMove(window, { touches: [{ clientX: 122, clientY: 220 }] });
    expect(screen.getByRole("status")).toHaveTextContent("松开立即刷新");

    fireEvent.touchEnd(window);
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent("正在刷新…");

    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("ignores pulls when the page is already scrolled or a modal dialog is open", () => {
    const onRefresh = vi.fn();
    Object.defineProperty(window, "scrollY", {
      configurable: true,
      writable: true,
      value: 120,
    });
    const view = render(
      <>
        <MobilePullToRefresh enabled onRefresh={onRefresh} />
        <div role="dialog" aria-modal="true" />
      </>,
    );

    fireEvent.touchStart(window, { touches: [{ clientX: 120, clientY: 60 }] });
    fireEvent.touchMove(window, { touches: [{ clientX: 120, clientY: 240 }] });
    fireEvent.touchEnd(window);
    expect(onRefresh).not.toHaveBeenCalled();

    Object.defineProperty(window, "scrollY", {
      configurable: true,
      writable: true,
      value: 0,
    });
    fireEvent.touchStart(window, { touches: [{ clientX: 120, clientY: 60 }] });
    fireEvent.touchMove(window, { touches: [{ clientX: 120, clientY: 240 }] });
    fireEvent.touchEnd(window);
    expect(onRefresh).not.toHaveBeenCalled();

    view.rerender(<MobilePullToRefresh enabled={false} onRefresh={onRefresh} />);
    fireEvent.touchStart(window, { touches: [{ clientX: 120, clientY: 60 }] });
    fireEvent.touchMove(window, { touches: [{ clientX: 120, clientY: 240 }] });
    fireEvent.touchEnd(window);
    expect(onRefresh).not.toHaveBeenCalled();
  });
});
