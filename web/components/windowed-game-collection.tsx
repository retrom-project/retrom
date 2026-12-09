"use client";
import { Fragment, type ReactNode, type RefObject } from "react";
import { InfiniteScrollFooter } from "@/components/infinite-scroll-footer";
import { groupByLetter, type TitleLetter } from "@/lib/letter-sections";
import type { LibraryViewMode } from "@/lib/use-view-mode";

type CollectionItem = { id: string; titleLetter: string };

/** Renders a windowed game collection in grid or compact list mode with optional letter headers. */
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
  containerRef: RefObject<HTMLDivElement | null>;
  renderItem: (item: T) => ReactNode;
}) {
  const sections = showLetterHeadings ? groupByLetter(items, letters) : null;
  const containerClass = viewMode === "list" ? listClassName : gridClassName;

  return (
    <div ref={containerRef} className="windowed-collection-root">
      <div className={containerClass}>
        {sections
          ? sections.map((section) => (
              <Fragment key={`${section.letter}-${section.items[0]?.id ?? ""}`}>
                <div
                  className="letter-section-heading"
                  data-letter-heading={section.letter}
                >
                  <strong>{section.letter}</strong>
                  {section.count > 0 ? <span>{section.count} 款</span> : null}
                </div>
                {section.items.map((item) => renderItem(item))}
              </Fragment>
            ))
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
