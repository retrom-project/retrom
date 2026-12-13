import { useMemo } from "react";
import { SyncedSelect } from "@/components/synced-select";
import type { Schema } from "@/lib/api/types";
import { sortByName } from "@/lib/sort-by-name";

export function LibraryFilterFields({
  directory,
  tag,
  sort,
  directories,
  directoriesLoaded = false,
  tags,
  tagsLoaded = false,
  showDirectory = true,
  onDirectory,
  onTag,
  onSort,
}: {
  directory: string;
  tag: string;
  sort: "title" | "recent";
  directories: Schema<"Directory">[];
  directoriesLoaded?: boolean;
  tags: Schema<"Tag">[];
  tagsLoaded?: boolean;
  showDirectory?: boolean;
  onDirectory: (value: string) => void;
  onTag: (value: string) => void;
  onSort: (value: "title" | "recent") => void;
}) {
  const directoryOptions = useMemo(
    () => sortByName(directories.filter((item) => item.enabled)),
    [directories],
  );
  const tagOptions = useMemo(() => sortByName(tags), [tags]);

  return (
    <>
      {showDirectory ? (
        <label className="library-filter-field">
          <span>游戏目录</span>
          <SyncedSelect
            ariaLabel="游戏目录"
            value={directory}
            options={directoryOptions}
            loaded={directoriesLoaded}
            emptyLabel="全部目录"
            unavailableLabel="当前目录不可用"
            onChange={onDirectory}
          />
        </label>
      ) : null}
      <label className="library-filter-field">
        <span>标签</span>
        <SyncedSelect
          ariaLabel="标签"
          value={tag}
          options={tagOptions}
          loaded={tagsLoaded}
          emptyLabel="全部标签"
          unavailableLabel="已失效标签"
          onChange={onTag}
        />
      </label>
      <label className="library-filter-field">
        <span>排序</span>
        <select
          aria-label="排序"
          value={sort}
          onChange={(event) => {
            if (event.target.value === "title" || event.target.value === "recent") {
              onSort(event.target.value);
            }
          }}
        >
          <option value="title">游戏标题</option>
          <option value="recent">最近游玩</option>
        </select>
      </label>
    </>
  );
}
