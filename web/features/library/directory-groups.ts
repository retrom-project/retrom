import type { Directory } from "@/lib/api/types";
import { sortByName } from "@/lib/sort-by-name";
import {
  categoryForPlatform,
  directoryCategories,
  type DirectoryCategory,
} from "@/features/directories/platform-category";

export type DirectoryGroup = {
  id: DirectoryCategory;
  label: string;
  totalGames: number;
  items: Directory[];
};

/** Groups enabled, populated directories into the canonical hardware/engine categories. */
export function groupPopulatedDirectories(
  directories: readonly Directory[],
  filterText = "",
): DirectoryGroup[] {
  const needle = filterText.trim().toLocaleLowerCase();
  const visible = directories.filter((directory) => {
    if (!directory.enabled || directory.gameCount <= 0) {
      return false;
    }
    if (!needle) {
      return true;
    }
    return `${directory.name} ${directory.platformId} ${directory.slug}`
      .toLocaleLowerCase()
      .includes(needle);
  });

  const groups: DirectoryGroup[] = [];
  for (const category of directoryCategories) {
    const items = sortByName(
      visible.filter((directory) => categoryForPlatform(directory.platformId) === category.id),
    );
    if (!items.length) {
      continue;
    }
    const totalGames = items.reduce((sum, item) => sum + item.gameCount, 0);
    groups.push({ id: category.id, label: category.label, totalGames, items });
  }
  return groups;
}

export function totalDirectoryGames(directories: readonly Directory[]): number {
  let total = 0;
  for (const directory of directories) {
    if (directory.enabled && directory.gameCount > 0) {
      total += directory.gameCount;
    }
  }
  return total;
}
