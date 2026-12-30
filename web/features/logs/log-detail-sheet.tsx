"use client";
import { useState } from "react";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { StatusBadge } from "@/components/ui";
import { useToast } from "@/components/toast-provider";
import { formatTime } from "@/lib/format-time";
import {
  type AppLogEntry,
  catalogLabel,
  levelBadge,
} from "./log-types";

function buildClipboardPayload(entry: AppLogEntry, timeZone: string): string {
  const lines = [
    `[${entry.level.toUpperCase()}] [${entry.catalog}] ${entry.summary}`,
    `ID: #${entry.id} | Event: ${entry.eventCode || "-"} | Count: ${entry.repeatCount}`,
    `Last Seen: ${formatTime(entry.lastSeenAtMs, timeZone, "compact")} | First Seen: ${formatTime(entry.firstSeenAtMs, timeZone, "compact")}`,
  ];
  if (entry.targetKey) {
    lines.push(`Target: ${entry.targetKey}`);
  }
  if (entry.detail) {
    lines.push("", entry.detail);
  }
  return lines.join("\n");
}

function LogSheetFooter({
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onClose,
}: {
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  return (
    <div className="logs-sheet-footer-row">
      <div className="logs-sheet-footer-nav">
        <button
          type="button"
          className="button secondary"
          disabled={!hasPrev}
          onClick={onPrev}
        >
          上一条
        </button>
        <button
          type="button"
          className="button secondary"
          disabled={!hasNext}
          onClick={onNext}
        >
          下一条
        </button>
      </div>
      <button type="button" className="button" onClick={onClose}>
        关闭
      </button>
    </div>
  );
}

export function LogDetailSheet({
  entry,
  timeZone,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onClose,
}: {
  entry: AppLogEntry | null;
  timeZone: string;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const copied = entry !== null && copiedId === entry.id;

  async function handleCopy() {
    if (!entry) {
      return;
    }
    const payload = buildClipboardPayload(entry, timeZone);
    try {
      await navigator.clipboard.writeText(payload);
      setCopiedId(entry.id);
      notify({ tone: "good", message: "日志详情已复制到剪贴板。" });
    } catch {
      notify({ tone: "bad", message: "浏览器未允许访问剪贴板，请手动选中文本复制。" });
    }
  }

  const badge = entry ? levelBadge(entry.level) : null;

  return (
    <ResponsiveSheet
      open={entry !== null}
      title="日志详情"
      description={entry ? `#${entry.id} · ${catalogLabel(entry.catalog)}` : undefined}
      placement="right"
      className="logs-detail-sheet"
      onClose={onClose}
      footer={
        <LogSheetFooter
          hasPrev={hasPrev}
          hasNext={hasNext}
          onPrev={onPrev}
          onNext={onNext}
          onClose={onClose}
        />
      }
    >
      {entry && badge ? (
        <div className="logs-sheet-stack">
          <div className="logs-sheet-badges">
            <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
            {entry.repeatCount > 1 ? (
              <span className="logs-repeat-pill">重复 ×{entry.repeatCount}</span>
            ) : null}
          </div>

          <p className="logs-sheet-summary">{entry.summary}</p>

          <dl className="logs-sheet-meta">
            <div>
              <dt>模块分类</dt>
              <dd>{catalogLabel(entry.catalog)}</dd>
            </div>
            <div>
              <dt>事件码</dt>
              <dd className="logs-mono-inline">{entry.eventCode || "—"}</dd>
            </div>
            <div>
              <dt>最近发生</dt>
              <dd>{formatTime(entry.lastSeenAtMs, timeZone, "compact")}</dd>
            </div>
            <div>
              <dt>首次发生</dt>
              <dd>{formatTime(entry.firstSeenAtMs, timeZone, "compact")}</dd>
            </div>
            <div>
              <dt>出现次数</dt>
              <dd>{entry.repeatCount} 次</dd>
            </div>
            <div>
              <dt>日志 ID</dt>
              <dd className="logs-mono-inline">#{entry.id}</dd>
            </div>
            {entry.targetKey ? (
              <div className="logs-sheet-meta-wide">
                <dt>关联对象</dt>
                <dd className="logs-mono-inline">{entry.targetKey}</dd>
              </div>
            ) : null}
          </dl>

          <div className="logs-sheet-detail-section">
            <div className="logs-sheet-detail-head">
              <h3>原始详情</h3>
              <button
                type="button"
                className="button secondary"
                onClick={() => void handleCopy()}
              >
                {copied ? "已复制" : "复制详情"}
              </button>
            </div>
            <pre className="logs-sheet-detail-pre">
              {entry.detail || "该条日志无额外原始错误详情。"}
            </pre>
          </div>
        </div>
      ) : null}
    </ResponsiveSheet>
  );
}
