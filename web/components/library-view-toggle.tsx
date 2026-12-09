"use client";
import { AppIcon } from "@/components/app-icon";
import type { LibraryViewMode } from "@/lib/use-view-mode";

export function LibraryViewToggle({
  mode,
  onChange,
}: {
  mode: LibraryViewMode;
  onChange: (next: LibraryViewMode) => void;
}) {
  return (
    <div className="view-mode-toggle" role="group" aria-label="视图切换">
      <button
        type="button"
        className={`view-mode-button${mode === "grid" ? " is-active" : ""}`}
        aria-label="封面网格视图"
        aria-pressed={mode === "grid"}
        title="封面网格视图"
        onClick={() => onChange("grid")}
      >
        <AppIcon name="grid" />
      </button>
      <button
        type="button"
        className={`view-mode-button${mode === "list" ? " is-active" : ""}`}
        aria-label="紧凑列表视图"
        aria-pressed={mode === "list"}
        title="紧凑列表视图"
        onClick={() => onChange("list")}
      >
        <AppIcon name="list" />
      </button>
    </div>
  );
}
