"use client";

import { useState } from "react";
import type { RuntimeNetworkDiagnosticsSnapshotV1 } from "./runtime/contract";
import { formatByteSize, type RuntimeDiagnosticLogEntry } from "./player-network-debug";
import {
  describeCacheBackend,
  describeSaveDiagnostics,
  formatLogTime,
  formatStorageQuota,
  type SaveDiagnosticsInput,
  type StorageQuotaInfo,
} from "./player-env-debug";
import { describeTextDiagnostics, type TextDiagnosticsSnapshot } from "./player-text-debug";

function valueClassName(tone: string): string | undefined {
  return tone === "muted" ? undefined : `player-debug-value is-${tone}`;
}

export function PlayerStorageSaveDebug({
  network,
  quota,
  save,
  textDiagnostics = null,
  nowMs,
}: {
  network: RuntimeNetworkDiagnosticsSnapshotV1 | null;
  quota: StorageQuotaInfo | null;
  save: SaveDiagnosticsInput;
  textDiagnostics?: TextDiagnosticsSnapshot | null;
  nowMs: number;
}) {
  const cache = describeCacheBackend(network);
  const quotaSummary = formatStorageQuota(quota);
  const saveSummary = describeSaveDiagnostics({ ...save, nowMs });
  const textSummary = describeTextDiagnostics(textDiagnostics);
  const memoryBuffer =
    network?.memoryCacheBytes !== null && network?.memoryCacheBytes !== undefined
      ? formatByteSize(network.memoryCacheBytes)
      : "—";

  return (
    <section className="player-debug-storage" aria-label="缓存与存档诊断">
      <h3>缓存与存档</h3>
      <dl>
        <div>
          <dt>加载模式</dt>
          <dd>{saveSummary.loadingLabel}</dd>
        </div>
        <div>
          <dt>缓存后端</dt>
          <dd className={valueClassName(cache.tone)} title={cache.label}>
            {cache.label}
          </dd>
        </div>
        <div>
          <dt>内存缓冲</dt>
          <dd>{memoryBuffer}</dd>
        </div>
        <div>
          <dt>站点配额</dt>
          <dd className={valueClassName(quotaSummary.tone)} title={quotaSummary.label}>
            {quotaSummary.label}
          </dd>
        </div>
        <div>
          <dt>存档状态</dt>
          <dd className={valueClassName(saveSummary.statusTone)} title={saveSummary.statusLabel}>
            {saveSummary.statusLabel}
          </dd>
        </div>
        <div>
          <dt>同步次数</dt>
          <dd className={valueClassName(saveSummary.syncTone)} title={saveSummary.syncCountLabel}>
            {saveSummary.syncCountLabel}
          </dd>
        </div>
        {saveSummary.triggerLabel ? (
          <div>
            <dt>核心触发</dt>
            <dd className={valueClassName(saveSummary.triggerTone)} title={saveSummary.triggerLabel}>
              {saveSummary.triggerLabel}
            </dd>
          </div>
        ) : null}
        {textSummary ? (
          <div>
            <dt>文本与编码</dt>
            <dd className={valueClassName(textSummary.tone)} title={textSummary.detail}>
              {textSummary.label}
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

export function PlayerDiagnosticsExport({
  logs,
  buildReport,
}: {
  logs: readonly RuntimeDiagnosticLogEntry[];
  buildReport: () => Promise<Record<string, unknown>> | Record<string, unknown>;
}) {
  const [notice, setNotice] = useState("");

  const copyAll = async () => {
    try {
      const report = await buildReport();
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setNotice("已复制诊断");
    } catch {
      setNotice("复制失败，请重试");
    }
  };

  return (
    <section className="player-debug-tools" aria-label="诊断导出与运行日志">
      <div className="player-input-actions" onPointerDown={(event) => event.preventDefault()}>
        <button type="button" onClick={() => void copyAll()}>
          复制完整诊断
        </button>
        <span role="status">{notice}</span>
      </div>
      <details className="player-input-records">
        <summary onPointerDown={(event) => event.preventDefault()}>
          运行日志{logs.length > 0 ? ` (${logs.length})` : ""}
        </summary>
        {logs.length > 0 ? (
          <ol className="player-input-history" aria-label="最近运行日志">
            {logs
              .slice()
              .reverse()
              .map((entry) => (
                <li key={entry.id}>
                  {formatLogTime(entry.atMs)} · {entry.code}
                  {entry.message ? ` — ${entry.message}` : ""}
                </li>
              ))}
          </ol>
        ) : (
          <p className="player-debug-note">本次会话暂无告警或异常诊断日志。</p>
        )}
      </details>
    </section>
  );
}
