import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MobileBackToTop } from "./mobile-back-to-top";

const scrollToMock = vi.fn();

beforeEach(() => {
  scrollToMock.mockReset();
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
  Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: 0 });
  Object.defineProperty(window, "scrollTo", { configurable: true, value: scrollToMock });
});

afterEach(cleanup);

it("stays hidden near the top and appears after scrolling past one viewport on mobile", () => {
  render(<MobileBackToTop enabled />);
  expect(screen.queryByRole("button", { name: "返回顶部" })).toBeNull();

  Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: 920 });
  fireEvent.scroll(window);

  const button = screen.getByRole("button", { name: "返回顶部" });
  expect(button).toBeVisible();
  fireEvent.click(button);
  expect(scrollToMock).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
});

it("does not render when disabled on desktop", () => {
  Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: 1200 });
  render(<MobileBackToTop enabled={false} />);
  expect(screen.queryByRole("button", { name: "返回顶部" })).toBeNull();
});
