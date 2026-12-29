"use client";
import { PageHeader } from "@/components/ui";
import { CatalogLogAlert } from "@/features/logs/catalog-log-alert";
import { BackupSyncTab } from "./backup-sync-tab";
import { BackupSnapshotsTab } from "./backup-snapshots-tab";
import { BackupSettingsTab } from "./backup-settings-tab";
import { BACKUP_PAGE_LIMIT, useBackupManager } from "./use-backup-manager";
import type { BackupTabKey } from "./backup-types";

const TABS: Array<[BackupTabKey, string]> = [
  ["sync", "同步状态"],
  ["snapshots", "快照与重建"],
  ["settings", "存储与配置"],
];

export function BackupManager() {
  const vm = useBackupManager();

  return (
    <div className="page-layout">
      <PageHeader
        title="数据备份"
        description="可视化配置 S3 远程存储与加密策略，实时控制增量同步与上传速率，按周期生成独立快照并支持空库一键重建。"
        actions={<CatalogLogAlert catalog="backup" refreshKey={vm.logAlertKey} />}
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
              onToggleSync={(syncEnabled) => vm.updateControl({ syncEnabled })}
              onUpdateControl={vm.updateControl}
              onSyncNow={() => vm.runSync(false)}
              onRetryFailed={() => vm.runSync(true)}
              onCreateSnapshot={vm.createSnapshot}
              onGoSettings={() => vm.setActiveTab("settings")}
            />
          ) : vm.activeTab === "snapshots" ? (
            <BackupSnapshotsTab
              status={vm.status}
              snapshots={vm.snapshots}
              snapshotsLoading={vm.snapshotsLoading}
              preview={vm.preview}
              gcResult={vm.gcResult}
              skipMissingAttachments={vm.skipMissingAttachments}
              busyAction={vm.busyAction}
              onRefreshSnapshots={vm.triggerReload}
              onCreateSnapshot={vm.createSnapshot}
              onPreviewS3={vm.previewS3}
              onPreviewUpload={vm.previewUpload}
              onSkipMissingChange={vm.setSkipMissingAttachments}
              onStartRestore={vm.startRestore}
              onRunGC={vm.runGC}
              onCancelTask={vm.cancelTask}
              onDismissTask={vm.dismissTask}
              onGoSettings={() => vm.setActiveTab("settings")}
            />
          ) : (
            <BackupSettingsTab
              status={vm.status}
              s3TestResult={vm.s3TestResult}
              busyAction={vm.busyAction}
              onTestS3={vm.testS3}
              onSaveS3={vm.saveS3}
              onSaveConfig={vm.saveBackupConfig}
              onGoSync={() => vm.setActiveTab("sync")}
            />
          )}
        </>
      )}
    </div>
  );
}
