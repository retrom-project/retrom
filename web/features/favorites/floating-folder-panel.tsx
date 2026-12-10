"use client";
import { useState, type ReactNode } from "react";
import { FloatingPanel } from "@/components/floating-panel";

export function FloatingFolderPanel({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <FloatingPanel
      title="收藏导航"
      dragLabel="移动收藏导航（方向键或拖动）"
      panelClassName="favorite-rail favorite-floating-navigation"
      dragClassName="favorite-navigation-drag"
      collapseClassName="favorite-navigation-collapse"
      contentClassName="favorite-navigation-content"
      collapsed={collapsed}
      collapseLabel="收起收藏导航"
      expandLabel="展开收藏导航"
      onToggleCollapse={() => setCollapsed((value) => !value)}
    >
      {children}
    </FloatingPanel>
  );
}
