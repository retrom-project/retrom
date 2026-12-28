"use client";
import { PageHeader } from "@/components/ui";
import { BackupSyncTab } from "./backup-sync-tab";
import { BackupSnapshotsTab } from "./backup-snapshots-tab";
import { BackupRepairTab } from "./backup-repair-tab";
import { BACKUP_PAGE_LIMIT, useBackupManager } from "./use-backup-manager";
import type { BackupTabKey } from "./backup-types";

const TABS: Array<[BackupTabKey, string]> = [
  ["sync", "同步状态"],
  ["snapshots", "快照与重建"],
  ["repair", "本地校验与修复"],
];

export function BackupManager() {
  const vm = useBackupManager();

  return (
    <div className="page-layout">
      <PageHeader
        title="数据备份"
        description="旁路加密分块同步公共游戏库资产至 S3，按周期生成全量独立快照，并支持空库一键重建与本地缺损补齐。"
      />

      {vm.statusError ? (
        <section className="panel">
          <div className="panel-body">
            <p className="backup-error-text">{vm.statusError}</p>
            <button className="button secondary" type="button" onClick={vm.triggerReload}>
              重试加载
            </button>
          </div>
        </section>
      ) : !vm.status ? (
        <section className="panel">
          <div className="panel-body">正在读取备份状态…</div>
        </section>
      ) : (
        <>
          <div className="backup-tabs" role="tablist" aria-label="数据备份视图">
            {TABS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={vm.activeTab === key}
                className="button secondary option-tab"
                onClick={() => vm.setActiveTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {vm.activeTab === "sync" ? (
            <BackupSyncTab
              status={vm.status}
              objects={vm.objects}
              objectsLoading={vm.objectsLoading}
              statusFilter={vm.statusFilter}
              tableFilter={vm.tableFilter}
              searchQuery={vm.searchQuery}
              offset={vm.offset}
              limit={BACKUP_PAGE_LIMIT}
              busyAction={vm.busyAction}
              onStatusFilterChange={vm.setStatusFilter}
              onTableFilterChange={vm.setTableFilter}
              onSearchChange={vm.setSearchQuery}
              onPageChange={vm.setOffset}
              onSyncNow={() => vm.runSync(false)}
              onRetryFailed={() => vm.runSync(true)}
              onCreateSnapshot={vm.createSnapshot}
            />
          ) : vm.activeTab === "snapshots" ? (
            <BackupSnapshotsTab
              status={vm.status}
              snapshots={vm.snapshots}
              snapshotsLoading={vm.snapshotsLoading}
              preview={vm.preview}
              skipMissingAttachments={vm.skipMissingAttachments}
              busyAction={vm.busyAction}
              onRefreshSnapshots={vm.triggerReload}
              onCreateSnapshot={vm.createSnapshot}
              onPreviewS3={vm.previewS3}
              onPreviewUpload={vm.previewUpload}
              onSkipMissingChange={vm.setSkipMissingAttachments}
              onStartRestore={vm.startRestore}
              onCancelTask={vm.cancelTask}
              onDismissTask={vm.dismissTask}
            />
          ) : (
            <BackupRepairTab
              status={vm.status}
              verifySha256={vm.verifySha256}
              verifyResult={vm.verifyResult}
              gcResult={vm.gcResult}
              busyAction={vm.busyAction}
              onVerifySha256Change={vm.setVerifySha256}
              onVerifyLocal={vm.verifyLocal}
              onStartRepair={vm.startRepair}
              onResolveIssue={vm.resolveIssue}
              onRunGC={vm.runGC}
              onCancelTask={vm.cancelTask}
              onDismissTask={vm.dismissTask}
            />
          )}
        </>
      )}
    </div>
  );
}
