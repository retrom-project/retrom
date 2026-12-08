"use client";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { formatBytes } from "@/lib/format-bytes";
import { useBrowserStorage } from "./use-browser-storage";

type StorageController = ReturnType<typeof useBrowserStorage>;

export function BrowserStorageSettings() {
  const storage = useBrowserStorage();
  const [confirm, setConfirm] = useState(false);
  const unavailable = storage.busy === "refresh" ? "正在读取…" : "暂不可用";
  return <section className="panel browser-storage-settings" aria-labelledby="browser-storage-heading">
    <div className="panel-head account-panel-head">
      <div><h2 id="browser-storage-heading">本浏览器存储</h2><p>查看当前站点在此浏览器中的占用，清理可重新下载的游戏资源。</p></div>
      <StorageActions storage={storage} onRequestClear={() => setConfirm(true)} />
    </div>
    <div className="panel-body browser-storage-body">
      <dl className="browser-storage-metrics">
        <div>
          <dt>站点本地占用（估算）</dt>
          <dd data-unavailable={storage.usage === null ? "true" : undefined}>
            {storage.usage === null ? unavailable : `约 ${formatBytes(storage.usage)}`}
          </dd>
        </div>
        <div>
          <dt>资源缓存有效数据</dt>
          <dd data-unavailable={storage.cache === null ? "true" : undefined}>
            {storage.cache === null ? unavailable : `${formatBytes(storage.cache.cachedBytes)} · ${storage.cache.objectCount} 项`}
          </dd>
        </div>
      </dl>
      <StorageStatuses storage={storage} />
      <div className="browser-storage-notes">
        <p>浏览器占用估算与缓存有效数据的统计口径不同。仅统计当前站点，不包含游戏子域自行保存的数据。</p>
        <p>保留存档、未同步进度和登录状态；正在使用的资源会跳过。清理后再次游玩可能需要重新下载。</p>
      </div>
    </div>
    <ConfirmDialog open={confirm} title="清理资源缓存？" confirmLabel="清理缓存" portalToBody
      description="将清理此浏览器中闲置的游戏内容和运行资源缓存。存档与未同步进度会保留，再次游玩可能需要重新下载。"
      onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); void storage.clear(); }} />
  </section>;
}

function StorageActions({ storage, onRequestClear }: { storage: StorageController; onRequestClear: () => void }) {
  const clearDisabled = storage.busy !== null || !storage.cache?.canClear || storage.cache.objectCount === 0;
  return <div className="account-panel-actions">
    <button className="button secondary" type="button" disabled={storage.busy !== null} onClick={() => void storage.refresh()}>
      {storage.busy === "refresh" ? "正在刷新…" : "刷新"}
    </button>
    {storage.busy === "clear" ? (
      <button className="button secondary" type="button" onClick={storage.stop}>停止清理</button>
    ) : (
      <button className="button secondary" type="button" disabled={clearDisabled} onClick={onRequestClear}>清理资源缓存</button>
    )}
  </div>;
}

function StorageStatuses({ storage }: { storage: StorageController }) {
  const unsupportedClear = Boolean(storage.cache && !storage.cache.canClear);
  if (!storage.usageError && !storage.cacheError && !unsupportedClear && !storage.message) { return null; }
  return <div className="browser-storage-statuses">
    {storage.usageError ? <p className="account-status-note" role="status">{storage.usageError}</p> : null}
    {storage.cacheError ? <p className="account-status-note" role="status">{storage.cacheError}</p> : null}
    {unsupportedClear ? <p className="account-status-note">当前浏览器不支持安全清理资源缓存。</p> : null}
    {storage.message ? <p className="account-status-note" role="status" aria-live="polite">{storage.message}</p> : null}
  </div>;
}
