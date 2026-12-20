import { useRef } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useActiveLetter } from "./use-active-letter";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Probe({ anchors }: { anchors: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const active = useActiveLetter(true, anchors[0] ?? "", ref, anchors.join(","));
  return (
    <div>
      <output data-testid="active-letter">{active}</output>
      <div ref={ref}>
        {anchors.map((letter) => (
          <div key={letter} data-letter-heading={letter} data-testid={`anchor-${letter}`}>
            {letter}
          </div>
        ))}
      </div>
    </div>
  );
}

function mockRect(element: HTMLElement, top: number, bottom: number) {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    top,
    bottom,
    left: 0,
    right: 200,
    width: 200,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  });
}

it("keeps the leftmost letter active on a visible multi-letter grid row and carries over the rightmost when scrolled past", () => {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const flushFrames = () => {
    while (frames.length > 0) {
      const next = frames.shift();
      next?.(0);
    }
  };

  render(<Probe anchors={["A", "B", "C", "F"]} />);
  const a = screen.getByTestId("anchor-A");
  const b = screen.getByTestId("anchor-B");
  const c = screen.getByTestId("anchor-C");
  const f = screen.getByTestId("anchor-F");

  // Row 1 (A, B, C) straddles the top viewport anchor (160px); Row 2 (F) is below.
  mockRect(a, 120, 460);
  mockRect(b, 120, 460);
  mockRect(c, 120, 460);
  mockRect(f, 480, 820);
  act(() => {
    window.dispatchEvent(new Event("scroll"));
    flushFrames();
  });
  expect(screen.getByTestId("active-letter")).toHaveTextContent("A");

  // Row 1 has scrolled completely above the anchor while C continues into the next row before F.
  mockRect(a, -220, 120);
  mockRect(b, -220, 120);
  mockRect(c, -220, 120);
  mockRect(f, 500, 840);
  act(() => {
    window.dispatchEvent(new Event("scroll"));
    flushFrames();
  });
  expect(screen.getByTestId("active-letter")).toHaveTextContent("C");

  // Row 2 (F) reaches the anchor.
  mockRect(f, 130, 470);
  act(() => {
    window.dispatchEvent(new Event("scroll"));
    flushFrames();
  });
  expect(screen.getByTestId("active-letter")).toHaveTextContent("F");
});
