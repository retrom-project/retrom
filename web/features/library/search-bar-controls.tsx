import type { RefObject } from "react";
import { AppIcon } from "@/components/app-icon";

export function ProgressiveSearchField({
  inputRef,
  value,
  ariaLabel,
  placeholder,
  showAiButton,
  aiActive,
  onChange,
  onSubmit,
  onClear,
}: {
  inputRef?: RefObject<HTMLInputElement | null>;
  value: string;
  ariaLabel: string;
  placeholder: string;
  showAiButton: boolean;
  aiActive: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onClear: () => void;
}) {
  return (
    <>
      <AppIcon name="search" />
      <input
        ref={inputRef}
        type="search"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        value={value}
        aria-label={ariaLabel}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onSubmit();
            event.currentTarget.blur();
          }
        }}
      />
      {showAiButton ? (
        <button
          type="button"
          className={`library-search-ai${aiActive ? " is-active" : ""}`}
          aria-label="AI 语义搜索"
          title="AI 语义搜索（按回车也可触发）"
          onClick={onSubmit}
        >
          <AppIcon name="sparkles" />
        </button>
      ) : null}
      {value ? (
        <button
          type="button"
          className="library-search-clear"
          aria-label="清空搜索"
          onClick={onClear}
        >
          <AppIcon name="x" />
        </button>
      ) : null}
    </>
  );
}

export function ProgressiveSearchStatusChips({
  showHybridChip,
  showDegradedNotice,
  onSwitchLexical,
}: {
  showHybridChip: boolean;
  showDegradedNotice: boolean;
  onSwitchLexical?: () => void;
}) {
  return (
    <>
      {showHybridChip ? (
        <span className="library-active-chip is-ai">
          <span>✨ 已启用 AI 语义扩展</span>
          {onSwitchLexical ? (
            <button
              type="button"
              className="library-chip-action"
              onClick={onSwitchLexical}
            >
              仅关键词
            </button>
          ) : null}
        </span>
      ) : null}
      {showDegradedNotice ? (
        <span className="library-active-chip is-warn" role="status">
          语义服务暂不可用，当前展示多字段关键词结果
        </span>
      ) : null}
    </>
  );
}
