import { useMemo } from "react";
import { AppIcon } from "@/components/app-icon";
import { SyncedSelect } from "@/components/synced-select";
import type { Schema } from "@/lib/api/types";
import { sortByName } from "@/lib/sort-by-name";
import type { LibrarySort } from "./api";
import { MAX_TAG_FILTERS } from "./use-library-query";

export function findHackTag(tags: Schema<"Tag">[]): Schema<"Tag"> | undefined {
  return tags.find((item) => item.name.trim().toLowerCase() === "hack");
}

export function resolveTagLabel(
  id: string,
  tags: Schema<"Tag">[],
  tagsLoaded: boolean,
): string {
  const found = tags.find((item) => item.id === id);
  if (found) {
    return found.name;
  }
  return tagsLoaded ? "已失效标签" : "加载中…";
}

function isLibrarySort(value: string): value is LibrarySort {
  return value === "title" || value === "recent" || value === "relevance";
}

function TagPickerSelect({
  label,
  selectedCount,
  options,
  tagsLoaded,
  onPick,
}: {
  label: string;
  selectedCount: number;
  options: Schema<"Tag">[];
  tagsLoaded: boolean;
  onPick: (id: string) => void;
}) {
  const full = selectedCount >= MAX_TAG_FILTERS;
  const placeholder =
    selectedCount > 0 ? `${label} ${selectedCount}/${MAX_TAG_FILTERS}` : label;
  return (
    <label className="library-filter-field">
      <span>
        {label}（最多 {MAX_TAG_FILTERS} 个）
      </span>
      <select
        aria-label={label}
        value=""
        disabled={!tagsLoaded || full}
        onChange={(event) => {
          if (event.target.value) {
            onPick(event.target.value);
          }
        }}
      >
        <option value="">{placeholder}</option>
        {options.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function TagFilterChipItems({
  tagIds,
  excludeTagIds,
  tags,
  tagsLoaded,
  includePrefix = "标签",
  onRemoveTag,
  onRemoveExcludeTag,
}: {
  tagIds: string[];
  excludeTagIds: string[];
  tags: Schema<"Tag">[];
  tagsLoaded: boolean;
  includePrefix?: string;
  onRemoveTag: (id: string) => void;
  onRemoveExcludeTag: (id: string) => void;
}) {
  return (
    <>
      {tagIds.map((id) => {
        const label = resolveTagLabel(id, tags, tagsLoaded);
        return (
          <span className="library-active-chip" key={`inc-${id}`}>
            {includePrefix}：{label}
            <button
              type="button"
              aria-label={`移除包含标签 ${label}`}
              onClick={() => onRemoveTag(id)}
            >
              <AppIcon name="x" />
            </button>
          </span>
        );
      })}
      {excludeTagIds.map((id) => {
        const label = resolveTagLabel(id, tags, tagsLoaded);
        return (
          <span className="library-active-chip is-exclude" key={`exc-${id}`}>
            排除：{label}
            <button
              type="button"
              aria-label={`移除排除标签 ${label}`}
              onClick={() => onRemoveExcludeTag(id)}
            >
              <AppIcon name="x" />
            </button>
          </span>
        );
      })}
    </>
  );
}

function SelectedTagChips({
  tagIds,
  excludeTagIds,
  tags,
  tagsLoaded,
  onRemoveTag,
  onRemoveExcludeTag,
}: {
  tagIds: string[];
  excludeTagIds: string[];
  tags: Schema<"Tag">[];
  tagsLoaded: boolean;
  onRemoveTag: (id: string) => void;
  onRemoveExcludeTag: (id: string) => void;
}) {
  if (tagIds.length === 0 && excludeTagIds.length === 0) {
    return null;
  }
  return (
    <div className="library-sheet-chips" aria-label="已选标签筛选">
      <TagFilterChipItems
        tagIds={tagIds}
        excludeTagIds={excludeTagIds}
        tags={tags}
        tagsLoaded={tagsLoaded}
        includePrefix="包含"
        onRemoveTag={onRemoveTag}
        onRemoveExcludeTag={onRemoveExcludeTag}
      />
    </div>
  );
}

export function LibraryFilterFields({
  directory,
  tagIds,
  excludeTagIds,
  sort,
  hasQuery,
  directories,
  directoriesLoaded = false,
  tags,
  tagsLoaded = false,
  showDirectory = true,
  showSelectedChips = false,
  onDirectory,
  onAddTag,
  onRemoveTag,
  onAddExcludeTag,
  onRemoveExcludeTag,
  onToggleHideHack,
  onSort,
}: {
  directory: string;
  tagIds: string[];
  excludeTagIds: string[];
  sort: LibrarySort;
  hasQuery: boolean;
  directories: Schema<"Directory">[];
  directoriesLoaded?: boolean;
  tags: Schema<"Tag">[];
  tagsLoaded?: boolean;
  showDirectory?: boolean;
  showSelectedChips?: boolean;
  onDirectory: (value: string) => void;
  onAddTag: (id: string) => void;
  onRemoveTag: (id: string) => void;
  onAddExcludeTag: (id: string) => void;
  onRemoveExcludeTag: (id: string) => void;
  onToggleHideHack?: () => void;
  onSort: (value: LibrarySort) => void;
}) {
  const directoryOptions = useMemo(
    () => sortByName(directories.filter((item) => item.enabled)),
    [directories],
  );
  const tagOptions = useMemo(() => sortByName(tags), [tags]);
  const includeOptions = useMemo(
    () => tagOptions.filter((item) => !tagIds.includes(item.id)),
    [tagOptions, tagIds],
  );
  const excludeOptions = useMemo(
    () => tagOptions.filter((item) => !excludeTagIds.includes(item.id)),
    [tagOptions, excludeTagIds],
  );
  const hackTag = useMemo(() => findHackTag(tags), [tags]);
  const hideHackActive = Boolean(hackTag && excludeTagIds.includes(hackTag.id));
  const excludeFull = excludeTagIds.length >= MAX_TAG_FILTERS;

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
      <TagPickerSelect
        label="包含标签"
        selectedCount={tagIds.length}
        options={includeOptions}
        tagsLoaded={tagsLoaded}
        onPick={onAddTag}
      />
      <TagPickerSelect
        label="排除标签"
        selectedCount={excludeTagIds.length}
        options={excludeOptions}
        tagsLoaded={tagsLoaded}
        onPick={onAddExcludeTag}
      />
      {hackTag && onToggleHideHack ? (
        <button
          type="button"
          className={`library-hack-toggle${hideHackActive ? " is-active" : ""}`}
          aria-pressed={hideHackActive}
          disabled={!hideHackActive && excludeFull}
          onClick={onToggleHideHack}
        >
          隐藏 Hack
        </button>
      ) : null}
      <label className="library-filter-field">
        <span>排序</span>
        <select
          aria-label="排序"
          value={sort}
          onChange={(event) => {
            if (isLibrarySort(event.target.value)) {
              onSort(event.target.value);
            }
          }}
        >
          {hasQuery ? <option value="relevance">相关度</option> : null}
          <option value="title">游戏标题</option>
          <option value="recent">最近游玩</option>
        </select>
      </label>
      {showSelectedChips ? (
        <SelectedTagChips
          tagIds={tagIds}
          excludeTagIds={excludeTagIds}
          tags={tags}
          tagsLoaded={tagsLoaded}
          onRemoveTag={onRemoveTag}
          onRemoveExcludeTag={onRemoveExcludeTag}
        />
      ) : null}
    </>
  );
}
