"use client";
import { Fragment, type ReactNode, type RefObject } from "react";
import { InfiniteScrollFooter } from "@/components/infinite-scroll-footer";
import { groupByLetter, type TitleLetter } from "@/lib/letter-sections";
import type { LibraryViewMode } from "@/lib/use-view-mode";

type CollectionItem = { id: string; titleLetter: string };

export type GameCollectionItemMeta = {
  anchorLetter?: string;
  isJumpTarget?: boolean;
  highlightPhase?: 0 | 1;
};

/** Renders a windowed game collection in continuous grid or grouped compact list mode. */
export function WindowedGameCollection<T extends CollectionItem>({
  items,
  total,
  base,
  hasMore,
  loadingMore,
  moreError,
  loadMore,
  viewMode,
  gridClassName,
  listClassName,
  showLetterHeadings,
  letters,
  highlightedLetter,
  highlightPhase,
  containerRef,
  renderItem,
}: {
  items: readonly T[];
  total: number;
  base: number;
  hasMore: boolean;
  loadingMore: boolean;
  moreError: string;
  loadMore: () => void;
  viewMode: LibraryViewMode;
  gridClassName: string;
  listClassName: string;
  showLetterHeadings: boolean;
  letters: readonly TitleLetter[];
  highlightedLetter?: string;
  highlightPhase?: 0 | 1;
  containerRef: RefObject<HTMLDivElement | null>;
  renderItem: (item: T, meta?: GameCollectionItemMeta) => ReactNode;
}) {
  const sections = showLetterHeadings ? groupByLetter(items, letters) : null;
  const isList = viewMode === "list";
  const containerClass = isList ? listClassName : gridClassName;

  return (
    <div ref={containerRef} className="windowed-collection-root">
      <div className={containerClass}>
        {sections
          ? isList
            ? sections.map((section) => (
                <Fragment key={`${section.letter}-${section.items[0]?.id ?? ""}`}>
                  <div
                    className={`letter-section-heading${highlightedLetter === section.letter ? " is-letter-jump-target" : ""}`}
                    data-letter-heading={section.letter}
                    data-letter-highlight-phase={
                      highlightedLetter === section.letter ? String(highlightPhase ?? 0) : undefined
                    }
                  >
                    <strong>{section.letter}</strong>
                    {section.count > 0 ? <span>{section.count} 款</span> : null}
                  </div>
                  {section.items.map((item) => renderItem(item))}
                </Fragment>
              ))
            : sections.flatMap((section) =>
                section.items.map((item, index) =>
                  renderItem(
                    item,
                    index === 0
                      ? {
                          anchorLetter: section.letter,
                          isJumpTarget: Boolean(highlightedLetter && highlightedLetter === section.letter),
                          highlightPhase,
                        }
                      : undefined,
                  ),
                ),
              )
          : items.map((item) => renderItem(item))}
      </div>
      <InfiniteScrollFooter
        count={base + items.length}
        total={total}
        hasMore={hasMore}
        loadingMore={loadingMore}
        moreError={moreError}
        loadMore={loadMore}
      />
    </div>
  );
}
