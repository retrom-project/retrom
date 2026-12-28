"use client";
import { useEffect } from "react";
import { AppIcon } from "@/components/app-icon";
import type { BindingConflict, BindingSource } from "./types";
import styles from "./input-mapping-sheet.module.css";

const SOURCE_LABELS: Readonly<Record<BindingSource, string>> = {
  default: "核心默认",
  global: "全局默认",
  core: "核心方案",
  game: "本游戏方案",
};

export function InputMappingConflictDialog({
  open,
  inputLabel,
  targetPortLabel,
  targetActionLabel,
  conflicts,
  onClearAndBind,
  onKeepBoth,
  onCancel,
}: {
  open: boolean;
  inputLabel: string;
  targetPortLabel: string;
  targetActionLabel: string;
  conflicts: readonly BindingConflict[];
  onClearAndBind: () => void;
  onKeepBoth: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!open) { return; }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onCancel]);

  if (!open) {
    return null;
  }

  return (
    <div className={styles.conflictBackdrop} role="presentation">
      <div
        className={styles.conflictDialog}
        role="alertdialog"
        aria-modal="true"
        aria-label="按键冲突确认"
      >
        <div className={styles.conflictHeader}>
          <AppIcon name="warning" />
          <h3>检测到按键冲突</h3>
        </div>
        <p className={styles.conflictLead}>
          按键 <kbd className={styles.keycap}>{inputLabel}</kbd> 将绑定到{" "}
          <strong>{targetPortLabel} · {targetActionLabel}</strong>，但当前已在以下位置使用：
        </p>
        <ul className={styles.conflictList}>
          {conflicts.map((item) => (
            <li key={`${item.device}-${item.port}-${item.actionId}`}>
              <span>{`${item.port + 1}P · ${item.actionLabel}`}</span>
              <small>{`来源：${SOURCE_LABELS[item.source]}`}</small>
            </li>
          ))}
        </ul>
        <p className={styles.conflictHint}>
          确认「清空冲突键并绑定」后，系统会同时清除上述冲突位置对该按键的绑定；若该项源自上级继承，将在当前方案中显式留空。
        </p>
        <div className={styles.conflictActions}>
          <button type="button" className="button" onClick={onClearAndBind}>
            清空冲突键并绑定
          </button>
          <button type="button" className="button secondary" onClick={onKeepBoth}>
            保留两处（共同触发）
          </button>
          <button type="button" className="button ghost" onClick={onCancel}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
