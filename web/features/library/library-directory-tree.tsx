"use client";
import { useRef, useState } from "react";
import type { Directory } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { HomePlatformArt } from "@/features/home/home-platform-art";
import { groupPopulatedDirectories, totalDirectoryGames } from "./directory-groups";
import {
  ALL_DIRECTORIES_TREE_ID,
  useDirectoryTreeScrollBinding,
  type DirectoryTreeScrollController,
} from "./use-directory-tree-scroll";

const QUICK_FILTER_THRESHOLD = 10;

/** Grouped directory tree for desktop sidebar and tablet drawer. */
export function LibraryDirectoryTree({
  directories,
  directoriesLoaded,
  selected,
  onSelect,
  onCollapse,
  showHeader = true,
  scrollController,
}: {
  directories: readonly Directory[];
  directoriesLoaded?: boolean;
  selected: string;
  onSelect: (directoryId: string) => void;
  onCollapse?: () => void;
  showHeader?: boolean;
  scrollController?: DirectoryTreeScrollController;
}) {
  const [localFilterText, setLocalFilterText] = useState("");
  const [localCollapsedGroups, setLocalCollapsedGroups] = useState<string[]>([]);
  const navRef = useRef<HTMLElement>(null);

  const filterText = scrollController ? scrollController.filterText : localFilterText;
  const setFilterText = scrollController ? scrollController.setFilterText : setLocalFilterText;
  const collapsedGroups = scrollController ? scrollController.collapsedGroups : localCollapsedGroups;

  const populatedCount = directories.filter((item) => item.enabled && item.gameCount > 0).length;
  const groups = groupPopulatedDirectories(directories, filterText);
  const totalGames = totalDirectoryGames(directories);

  useDirectoryTreeScrollBinding({
    navRef,
    controller: scrollController,
    selected,
    collapsedGroups,
    filterText,
    populatedCount,
    directoriesLoaded: directoriesLoaded ?? directories.length > 0,
  });

  function toggleGroup(id: string) {
    if (scrollController) {
      scrollController.toggleGroup(id);
      return;
    }
    setLocalCollapsedGroups((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }

  return (
    <div className="library-tree">
      {showHeader ? (
        <header className="library-tree-head">
          <h2>游戏目录</h2>
          {onCollapse ? (
            <button
              type="button"
              className="library-tree-collapse"
              aria-label="收起目录树"
              title="收起目录树"
              onClick={onCollapse}
            >
              <AppIcon name="arrow-left" />
            </button>
          ) : null}
        </header>
      ) : null}
      {populatedCount > QUICK_FILTER_THRESHOLD ? (
        <label className="library-tree-filter">
          <AppIcon name="search" />
          <input
            value={filterText}
            aria-label="过滤游戏目录"
            placeholder="过滤目录…"
            onChange={(event) => setFilterText(event.target.value)}
          />
          {filterText ? (
            <button
              type="button"
              className="library-tree-filter-clear"
              aria-label="清空目录过滤"
              onClick={() => setFilterText("")}
            >
              <AppIcon name="x" />
            </button>
          ) : null}
        </label>
      ) : null}
      <nav ref={navRef} className="library-tree-nav" aria-label="游戏目录分类">
        <button
          type="button"
          className={`library-tree-item library-tree-all${!selected ? " is-active" : ""}`}
          data-tree-directory-id={ALL_DIRECTORIES_TREE_ID}
          aria-current={!selected ? "true" : undefined}
          onClick={() => onSelect("")}
        >
          <span className="library-tree-icon">
            <AppIcon name="library" />
          </span>
          <span className="library-tree-name">全部游戏</span>
          <strong className="library-tree-count">{totalGames}</strong>
        </button>
        {groups.length ? (
          groups.map((group) => {
            const expanded = Boolean(filterText.trim()) || !collapsedGroups.includes(group.id);
            return (
              <section className="library-tree-group" key={group.id}>
                <button
                  type="button"
                  className="library-tree-group-toggle"
                  aria-expanded={expanded}
                  onClick={() => toggleGroup(group.id)}
                >
                  <AppIcon className={`library-tree-chevron${expanded ? " is-open" : ""}`} name="chevron-down" />
                  <span>{group.label}</span>
                  <small>{group.totalGames}</small>
                </button>
                {expanded ? (
                  <div className="library-tree-group-items">
                    {group.items.map((directory) => (
                      <button
                        key={directory.id}
                        type="button"
                        className={`library-tree-item${selected === directory.id ? " is-active" : ""}`}
                        data-tree-directory-id={directory.id}
                        aria-current={selected === directory.id ? "true" : undefined}
                        title={`${directory.name} · ${directory.gameCount} 款游戏`}
                        onClick={() => onSelect(directory.id)}
                      >
                        <span className="library-tree-art">
                          <HomePlatformArt platformId={directory.platformId} />
                        </span>
                        <span className="library-tree-name">{directory.name}</span>
                        <strong className="library-tree-count">{directory.gameCount}</strong>
                      </button>
                    ))}
                  </div>
                ) : null}
              </section>
            );
          })
        ) : (
          <p className="library-tree-empty">{filterText ? "没有匹配的目录" : "暂无可用目录"}</p>
        )}
      </nav>
    </div>
  );
}
