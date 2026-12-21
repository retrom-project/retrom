import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { TitleLetter } from "@/lib/letter-sections";
import { LetterIndex } from "./letter-index";

afterEach(cleanup);

const letters: TitleLetter[] = [
  { letter: "A", offset: 0, count: 12 },
  { letter: "M", offset: 12, count: 35 },
  { letter: "S", offset: 47, count: 128 },
  { letter: "#", offset: 175, count: 5 },
];

it("does not render when fewer than two letter groups exist", () => {
  const { container } = render(
    <LetterIndex letters={[letters[0]]} current="A" variant="horizontal" onPick={vi.fn()} />,
  );
  expect(container).toBeEmptyDOMElement();
});

it("picks offsets on click in horizontal mode and marks the current letter", () => {
  const onPick = vi.fn();
  render(<LetterIndex letters={letters} current="M" variant="horizontal" onPick={onPick} />);
  expect(screen.getByRole("button", { name: "M" })).toHaveAttribute("aria-current", "true");
  fireEvent.click(screen.getByRole("button", { name: "S" }));
  expect(onPick).toHaveBeenCalledWith(47, "S");
});

it("shows scrim and letter count badge while scrubbing and commits on release", () => {
  const onPick = vi.fn();
  const { container } = render(<LetterIndex letters={letters} current="A" variant="vertical" onPick={onPick} />);
  const rail = screen.getByRole("navigation", { name: "按字母跳转" });
  vi.spyOn(rail, "getBoundingClientRect").mockReturnValue({
    top: 160,
    left: 370,
    right: 388,
    bottom: 560,
    width: 18,
    height: 400,
    x: 370,
    y: 160,
    toJSON: () => ({}),
  });

  fireEvent.pointerDown(rail, { pointerId: 1, clientY: 170, pointerType: "touch" });
  expect(container.querySelector(".letter-scrub-scrim")).not.toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("A12 款游戏");
  expect(container.querySelectorAll(".letter-scrub-thumb")).toHaveLength(0);
  expect(screen.getByRole("button", { name: "A" })).not.toHaveAttribute("aria-current");
  expect(onPick).not.toHaveBeenCalled();

  fireEvent.pointerMove(rail, { pointerId: 1, clientY: 380, pointerType: "touch" });
  expect(screen.getByRole("status")).toHaveTextContent("S128 款游戏");
  expect(onPick).not.toHaveBeenCalled();

  fireEvent.pointerUp(rail, { pointerId: 1, clientY: 380, pointerType: "touch" });
  expect(onPick).toHaveBeenCalledTimes(1);
  expect(onPick).toHaveBeenCalledWith(47, "S");
  expect(screen.queryByRole("status")).toBeNull();
  expect(container.querySelector(".letter-scrub-scrim")).toBeNull();
});

it("cancels vertical scrubbing without triggering a jump", () => {
  const onPick = vi.fn();
  render(<LetterIndex letters={letters} current="A" variant="vertical" onPick={onPick} />);
  const rail = screen.getByRole("navigation", { name: "按字母跳转" });
  vi.spyOn(rail, "getBoundingClientRect").mockReturnValue({
    top: 0, left: 0, right: 18, bottom: 200, width: 18, height: 200, x: 0, y: 0, toJSON: () => ({}),
  });

  fireEvent.pointerDown(rail, { pointerId: 2, clientY: 160, pointerType: "touch" });
  expect(screen.getByRole("status")).toBeInTheDocument();
  fireEvent.pointerCancel(rail, { pointerId: 2, pointerType: "touch" });
  expect(screen.queryByRole("status")).toBeNull();
  expect(onPick).not.toHaveBeenCalled();
});
