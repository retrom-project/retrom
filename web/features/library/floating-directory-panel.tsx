"use client";
import type { ReactNode } from "react";
import { FloatingPanel } from "@/components/floating-panel";

/** Draggable desktop directory panel docked over the left sidebar by default. */
export function FloatingDirectoryPanel({
  onCollapse,
  children,
}: {
  onCollapse: () => void;
  children: ReactNode;
}) {
  return (
    <FloatingPanel
      title="游戏目录"
      dragLabel="移动游戏目录（方向键或拖动）"
      panelClassName="library-floating-directory"
      headerClassName="library-floating-directory-head"
      dragClassName="library-floating-directory-drag"
      collapseClassName="library-tree-collapse"
      contentClassName="library-floating-directory-content"
      collapseLabel="收起目录树"
      expandLabel="展开目录树"
      collapseIcon="x"
      onToggleCollapse={onCollapse}
    >
      {children}
    </FloatingPanel>
  );
}
