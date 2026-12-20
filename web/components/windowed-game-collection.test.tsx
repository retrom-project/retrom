import { createRef } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  LETTER_INDEX_MIN_TOTAL,
  shouldShowLetterIndex,
  type TitleLetter,
} from "@/lib/letter-sections";
import { WindowedGameCollection } from "./windowed-game-collection";

afterEach(cleanup);

type StubItem = { id: string; title: string; titleLetter: string };

const letters: TitleLetter[] = [
  { letter: "A", offset: 0, count: 2, previews: [] },
  { letter: "B", offset: 2, count: 1, previews: [] },
  { letter: "C", offset: 3, count: 1, previews: [] },
];

const items: StubItem[] = [
  { id: "a1", title: "Advance Wars", titleLetter: "A" },
  { id: "a2", title: "Astro Boy", titleLetter: "A" },
  { id: "b1", title: "Bomberman", titleLetter: "B" },
  { id: "c1", title: "Castlevania", titleLetter: "C" },
];

it("enables letter navigation only when sorted by title with at least two groups and 24 games", () => {
  expect(shouldShowLetterIndex(true, letters, LETTER_INDEX_MIN_TOTAL - 1)).toBe(false);
  expect(shouldShowLetterIndex(true, letters, 10)).toBe(false);
  expect(shouldShowLetterIndex(true, [letters[0]], 30)).toBe(false);
  expect(shouldShowLetterIndex(false, letters, 30)).toBe(false);
  expect(shouldShowLetterIndex(true, letters, LETTER_INDEX_MIN_TOTAL)).toBe(true);
});

it("keeps grid view continuous without full-width headings and marks only each group's first card", () => {
  const ref = createRef<HTMLDivElement>();
  const { container } = render(
    <WindowedGameCollection
      items={items}
      total={30}
      base={0}
      hasMore={false}
      loadingMore={false}
      moreError=""
      loadMore={vi.fn()}
      viewMode="grid"
      gridClassName="library-game-grid"
      listClassName="library-game-list"
      showLetterHeadings={true}
      letters={letters}
      highlightedLetter="B"
      containerRef={ref}
      renderItem={(item, meta) => (
        <article
          key={item.id}
          data-item-id={item.id}
          data-letter-heading={meta?.anchorLetter}
          data-jump-target={meta?.isJumpTarget ? "true" : undefined}
        >
          {item.title}
        </article>
      )}
    />,
  );

  expect(container.querySelectorAll(".letter-section-heading")).toHaveLength(0);
  const grid = container.querySelector(".library-game-grid")!;
  expect(grid.children).toHaveLength(4);
  expect(grid.querySelector('[data-item-id="a1"]')).toHaveAttribute("data-letter-heading", "A");
  expect(grid.querySelector('[data-item-id="a2"]')).not.toHaveAttribute("data-letter-heading");
  expect(grid.querySelector('[data-item-id="b1"]')).toHaveAttribute("data-letter-heading", "B");
  expect(grid.querySelector('[data-item-id="b1"]')).toHaveAttribute("data-jump-target", "true");
  expect(grid.querySelector('[data-item-id="c1"]')).toHaveAttribute("data-letter-heading", "C");
  expect(grid.querySelector('[data-item-id="c1"]')).not.toHaveAttribute("data-jump-target");
});

it("preserves full-width letter headings in compact list view", () => {
  const ref = createRef<HTMLDivElement>();
  const { container } = render(
    <WindowedGameCollection
      items={items}
      total={30}
      base={0}
      hasMore={false}
      loadingMore={false}
      moreError=""
      loadMore={vi.fn()}
      viewMode="list"
      gridClassName="library-game-grid"
      listClassName="library-game-list"
      showLetterHeadings={true}
      letters={letters}
      highlightedLetter="B"
      containerRef={ref}
      renderItem={(item) => (
        <div key={item.id} data-item-id={item.id}>
          {item.title}
        </div>
      )}
    />,
  );

  const headings = Array.from(container.querySelectorAll(".letter-section-heading"));
  expect(headings.map((node) => node.getAttribute("data-letter-heading"))).toEqual(["A", "B", "C"]);
  expect(headings[1]).toHaveClass("is-letter-jump-target");
  expect(headings[0]).not.toHaveClass("is-letter-jump-target");
});
