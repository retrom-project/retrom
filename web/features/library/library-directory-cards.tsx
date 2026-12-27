"use client";
import { useRef } from "react";
import type { Directory } from "@/lib/api/types";
import { useDirectoryLandingScrollRestore } from "@/lib/use-list-scroll-restore";
import { AppIcon } from "@/components/app-icon";
import { EmptyState } from "@/components/ui";
import { HomePlatformArt } from "@/features/home/home-platform-art";
import { groupPopulatedDirectories, totalDirectoryGames } from "./directory-groups";

/** Mobile /library landing view: grouped directory cards + All Games shortcut. */
export function LibraryDirectoryCards({
  directories,
  loading,
  error,
  onSelectDirectory,
  onSelectAll,
}: {
  directories: readonly Directory[];
  loading: boolean;
  error: string;
  onSelectDirectory: (directoryId: string) => void;
  onSelectAll: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const groups = groupPopulatedDirectories(directories);
  useDirectoryLandingScrollRestore({
    ready: !loading && groups.length > 0,
    loading,
    containerRef,
  });

  if (loading && !directories.length) {
    return <div className="library-loading" role="status">正在加载游戏目录…</div>;
  }
  if (error && !directories.length) {
    return <p role="alert">{error}</p>;
  }
  const totalGames = totalDirectoryGames(directories);
  if (!groups.length) {
    return (
      <EmptyState
        title="游戏库还没有游戏"
        description="导入并发布游戏后，这里会按游戏目录展示。"
      />
    );
  }
  return (
    <div className="library-directory-landing" aria-label="按游戏目录浏览" ref={containerRef}>
      <button
        type="button"
        className="library-all-games-card"
        onClick={onSelectAll}
      >
        <span className="library-all-games-icon">
          <AppIcon name="library" />
        </span>
        <span className="library-all-games-copy">
          <strong>全部游戏</strong>
          <small>共 {totalGames} 款已发布游戏 · 浏览全库</small>
        </span>
        <AppIcon className="library-all-games-arrow" name="arrow-right" />
      </button>
      {groups.map((group) => (
        <section className="library-directory-group" key={group.id} aria-label={group.label}>
          <header className="library-directory-group-head">
            <h2>{group.label}</h2>
            <span>{group.items.length} 个目录 · {group.totalGames} 款</span>
          </header>
          <div className="library-directory-card-grid">
            {group.items.map((directory) => (
              <button
                key={directory.id}
                type="button"
                className="library-directory-card"
                data-directory-id={directory.id}
                onClick={() => onSelectDirectory(directory.id)}
              >
                <span className="library-directory-card-art">
                  <HomePlatformArt platformId={directory.platformId} />
                </span>
                <span className="library-directory-card-copy">
                  <strong title={directory.name}>{directory.name}</strong>
                  <small>{directory.gameCount} 款游戏</small>
                </span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
