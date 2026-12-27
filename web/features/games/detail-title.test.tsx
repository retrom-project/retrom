import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { DetailTitle } from "./detail-title";

const observers: Array<() => void> = [];

beforeEach(() => {
  observers.length = 0;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { observers.push(callback); }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("marks edge fade states when a long game title overflows horizontally", () => {
  render(<DetailTitle title="Akumajou Dracula" />);
  const heading = screen.getByRole("heading", { level: 1, name: "Akumajou Dracula" });
  expect(heading).toHaveClass("game-detail-title", "edge-fade-rail");
  Object.defineProperties(heading, {
    scrollWidth: { value: 320, configurable: true },
    clientWidth: { value: 200, configurable: true },
  });
  act(() => {
    for (const notify of observers) { notify(); }
  });
  expect(heading).toHaveAttribute("tabindex", "0");
  expect(heading.dataset).toMatchObject({ fadeStart: "false", fadeEnd: "true" });

  heading.scrollLeft = 60;
  fireEvent.scroll(heading);
  expect(heading.dataset).toMatchObject({ fadeStart: "true", fadeEnd: "true" });

  heading.scrollLeft = 120;
  fireEvent.scroll(heading);
  expect(heading.dataset).toMatchObject({ fadeStart: "true", fadeEnd: "false" });
});
