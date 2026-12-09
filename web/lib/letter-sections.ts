import type { Schema } from "@/lib/api/types";

export type TitleLetter = Schema<"TitleLetter">;

export type LetterSection<T> = {
  letter: string;
  count: number;
  items: T[];
};

/** Groups contiguous title-ordered items by their titleLetter, attaching each group's full count. */
export function groupByLetter<T extends { titleLetter: string }>(
  items: readonly T[],
  letters: readonly TitleLetter[],
): LetterSection<T>[] {
  const counts = new Map<string, number>();
  for (const item of letters) {
    counts.set(item.letter, item.count);
  }
  const sections: LetterSection<T>[] = [];
  for (const item of items) {
    const letter = item.titleLetter || "#";
    const last = sections[sections.length - 1];
    if (last && last.letter === letter) {
      last.items.push(item);
    } else {
      sections.push({
        letter,
        count: counts.get(letter) ?? 0,
        items: [item],
      });
    }
  }
  return sections;
}
