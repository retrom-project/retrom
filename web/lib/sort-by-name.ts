import { pinyinSortKey } from "./pinyin-collation";

const alphabetic = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** Put Chinese names in the same alphabet as Latin names, without changing labels. */
export function sortByName<T extends { id: string; name: string }>(items: readonly T[]): T[] {
  return items.map(item => ({ item, key: pinyinSortKey(item.name) }))
    .sort((a, b) => alphabetic.compare(a.key, b.key) || alphabetic.compare(a.item.name, b.item.name)
      || a.item.id.localeCompare(b.item.id, "en"))
    .map(({ item }) => item);
}
