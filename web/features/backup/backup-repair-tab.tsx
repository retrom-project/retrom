"use client";
import { FeedbackBanner, StatusBadge } from "@/components/ui";
import { formatBytes } from "@/lib/format-bytes";
import { BackupTaskPanel } from "./backup-task-panel";
import {
  type BackupGCResult,
  type BackupRepairVerifyResult,
  type BackupResolveAction,
  type BackupStatusResponse,
  type BackupTaskIssue,
  repairReasonLabel,
  sourceTableLabel,
} from "./backup-types";

function ResolveIssueButtons({
  issue,
  disabled,
  onResolve,
}: {
  issue: BackupTaskIssue;
  disabled: boolean;
  onResolve: (action: BackupResolveAction) => void;
}) {
  if (!issue.sourceTable || !issue.rowId) {
    return null;
  }
  const table = issue.sourceTable as BackupResolveAction["sourceTable"];
  if (table === "game_file_tab") {
    return (
      <div className="backup-actions-row">
        <button
          className="button secondary"
          type="button"
          disabled={disabled}
          onClick={() => onResolve({ sourceTable: table, rowId: issue.rowId!, ownerId: issue.itemId, action: "withdraw_game" })}
        >
          退回待审核
        </button>
        <button
          className="button danger"
          type="button"
          disabled={disabled}
          onClick={() => onResolve({ sourceTable: table, rowId: issue.rowId!, ownerId: issue.itemId, action: "delete_game" })}
        >
          删除该游戏
        </button>
      </div>
    );
  }
  return (
    <button
      className="button secondary"
      type="button"
      disabled={disabled}
      onClick={() => onResolve({ sourceTable: table, rowId: issue.rowId!, ownerId: issue.itemId, action: "delete_ref" })}
    >
      清理失效记录
    </button>
  );
}

function VerifyResultSection({
  verifyResult,
  busyAction,
  onResolveIssue,
}: {
  verifyResult: BackupRepairVerifyResult;
  busyAction: string;
  onResolveIssue: (action: BackupResolveAction) => void;
}) {
  const healthy = verifyResult.missingFiles === 0 && verifyResult.corruptedFiles === 0;
  return (
    <div className="backup-stack">
      {healthy ? (
        <FeedbackBanner tone="good">
          校验通过：全部 {verifyResult.checkedFiles} 个活跃游戏库文件均完好无损。
        </FeedbackBanner>
      ) : (
        <FeedbackBanner tone="bad">
          共检查 {verifyResult.checkedFiles} 个文件：缺失 {verifyResult.missingFiles} 个、损坏{" "}
          {verifyResult.corruptedFiles} 个（涉及 {formatBytes(verifyResult.missingBytes)}），其中{" "}
          {verifyResult.restorableFiles} 个可从 S3 恢复。
        </FeedbackBanner>
      )}
      {verifyResult.items.length > 0 ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>资产名称 / 路径</th>
                <th>类型</th>
                <th>原因</th>
                <th>S3 可恢复</th>
                <th>柔性处置</th>
              </tr>
            </thead>
            <tbody>
              {verifyResult.items.map((item) => (
                <tr key={`${item.sourceTable}-${item.rowId}-${item.storageKey}`}>
                  <td>
                    <strong>{item.displayName || item.storageKey}</strong>
                    <small className="backup-mono">{item.storageKey}</small>
                  </td>
                  <td className="backup-nowrap">{sourceTableLabel(item.sourceTable)}</td>
                  <td className="backup-error-text backup-nowrap">{repairReasonLabel(item.reason)}</td>
                  <td className="backup-nowrap">
                    <StatusBadge tone={item.restorable ? "good" : "warn"}>
                      {item.restorable ? "可从 S3 补齐" : "无已同步备份"}
                    </StatusBadge>
                  </td>
                  <td>
                    <ResolveIssueButtons
                      issue={{
                        category: item.category,
                        itemId: item.ownerId,
                        displayName: item.displayName,
                        storageKey: item.storageKey,
                        sourceTable: item.sourceTable,
                        rowId: item.rowId,
                        reason: item.reason,
                        detail: "",
                      }}
                      disabled={busyAction !== ""}
                      onResolve={onResolveIssue}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

function BackupGCPanel({
  gcGraceDays,
  gcResult,
  busyAction,
  taskRunning,
  onRunGC,
}: {
  gcGraceDays: number;
  gcResult: BackupGCResult | null;
  busyAction: string;
  taskRunning: boolean;
  onRunGC: (dryRun: boolean) => void;
}) {
  const disabled = busyAction !== "" || taskRunning;
  const canExecute = !disabled && Boolean(gcResult && gcResult.candidateObjects > 0);
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>远端 S3 过期分块清理（GC）</h2>
          <p>
            仅清理已删除且超过 {gcGraceDays} 天宽限期、同时不被 S3 任何现存快照引用的旧分块。
            若任一保留快照校验异常，清理将自动中止以保护历史备份。
          </p>
        </div>
        <div className="backup-actions-row">
          <button className="button secondary" type="button" disabled={disabled} onClick={() => onRunGC(true)}>
            {busyAction === "gc-dry" ? "计算中…" : "预检可释放空间"}
          </button>
          <button className="button danger" type="button" disabled={!canExecute} onClick={() => onRunGC(false)}>
            {busyAction === "gc-exec" ? "清理中…" : "确认执行远端清理"}
          </button>
        </div>
      </div>
      {gcResult ? (
        <div className="panel-body">
          <FeedbackBanner tone={gcResult.dryRun ? "info" : "good"}>
            {gcResult.dryRun
              ? `预检完成：已校验 ${gcResult.inspectedSnapshots} 份保留快照（保护 ${gcResult.protectedObjects} 个远端对象），可安全回收 ${gcResult.candidateObjects} 个过期对象（预计释放 ${formatBytes(gcResult.reclaimedBytes)}）。`
              : `清理完成：已删除 ${gcResult.deletedObjects} 个对象（${gcResult.deletedChunks} 个分块），释放 ${formatBytes(gcResult.reclaimedBytes)}。`}
          </FeedbackBanner>
        </div>
      ) : null}
    </section>
  );
}

export function BackupRepairTab({
  status,
  verifySha256,
  verifyResult,
  gcResult,
  busyAction,
  onVerifySha256Change,
  onVerifyLocal,
  onStartRepair,
  onResolveIssue,
  onRunGC,
  onCancelTask,
  onDismissTask,
}: {
  status: BackupStatusResponse;
  verifySha256: boolean;
  verifyResult: BackupRepairVerifyResult | null;
  gcResult: BackupGCResult | null;
  busyAction: string;
  onVerifySha256Change: (value: boolean) => void;
  onVerifyLocal: () => void;
  onStartRepair: () => void;
  onResolveIssue: (action: BackupResolveAction) => void;
  onRunGC: (dryRun: boolean) => void;
  onCancelTask: () => void;
  onDismissTask: () => void;
}) {
  const taskRunning = status.task.status === "running";
  const disabled = busyAction !== "" || taskRunning;

  return (
    <div className="backup-stack">
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>本地受管文件完整性校验与 S3 补齐</h2>
            <p>依据当前数据库中的活跃游戏库记录核对 managed 目录；如遇到全新空库恢复，请前往「快照与重建」选择 S3 全量快照重建。</p>
          </div>
          <div className="backup-actions-row">
            <button className="button secondary" type="button" disabled={disabled} onClick={onVerifyLocal}>
              {busyAction === "verify" ? "扫描中…" : "扫描本地完整性"}
            </button>
            <button className="button" type="button" disabled={!status.enabled || disabled} onClick={onStartRepair}>
              {busyAction === "repair" ? "启动中…" : "从 S3 修复缺失文件"}
            </button>
          </div>
        </div>
        <div className="panel-body backup-stack">
          <label className="backup-checkbox-row">
            <input
              type="checkbox"
              checked={verifySha256}
              onChange={(event) => onVerifySha256Change(event.target.checked)}
            />
            <span>深度逐文件流式校验 SHA-256 摘要（耗时较长，可发现磁盘静默损坏）</span>
          </label>
          {verifyResult ? (
            <VerifyResultSection
              verifyResult={verifyResult}
              busyAction={busyAction}
              onResolveIssue={onResolveIssue}
            />
          ) : null}
        </div>
      </section>

      <BackupTaskPanel
        task={status.task}
        expectedKind="repair"
        onCancel={onCancelTask}
        cancelling={busyAction === "cancel"}
        onDismiss={onDismissTask}
        dismissing={busyAction === "dismiss"}
        renderFailureAction={(issue) => (
          <ResolveIssueButtons issue={issue} disabled={busyAction !== ""} onResolve={onResolveIssue} />
        )}
      />

      {status.enabled ? (
        <BackupGCPanel
          gcGraceDays={status.gcGraceDays}
          gcResult={gcResult}
          busyAction={busyAction}
          taskRunning={taskRunning}
          onRunGC={onRunGC}
        />
      ) : null}
    </div>
  );
}
