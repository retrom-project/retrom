"use client";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FeedbackBanner, StatusBadge } from "@/components/ui";
import { S3ConfiguredReadOnlyCard, S3StorageSetupCard } from "./backup-s3-config-card";
import {
  type BackupConfigRequest,
  type BackupS3ConfigRequest,
  type BackupS3TestResult,
  type BackupStatusResponse,
  MIB,
  generateRandomMasterKeyHex,
} from "./backup-types";

type PolicyDraft = {
  encryptionKey: string;
  generatedKey: string;
  copied: boolean;
  chunkSizeMiB: number;
  syncIntervalSeconds: number;
  concurrency: number;
  snapshotIntervalDays: number;
  snapshotKeep: number;
  gcGraceDays: number;
};

function draftFromStatus(status: BackupStatusResponse): PolicyDraft {
  return {
    encryptionKey: "",
    generatedKey: "",
    copied: false,
    chunkSizeMiB: Math.round(status.chunkSizeBytes / MIB) || 128,
    syncIntervalSeconds: status.syncIntervalSeconds || 300,
    concurrency: status.concurrency || 2,
    snapshotIntervalDays: status.snapshotIntervalDays,
    snapshotKeep: status.snapshotKeep || 10,
    gcGraceDays: status.gcGraceDays,
  };
}

function inRange(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max;
}

function isPolicyDraftValid(draft: PolicyDraft, hasExistingKey: boolean): boolean {
  if (!hasExistingKey && draft.encryptionKey.trim() === "") {
    return false;
  }
  const checks: Array<[number, number, number]> = [
    [draft.chunkSizeMiB, 16, 512],
    [draft.syncIntervalSeconds, 30, 86400],
    [draft.concurrency, 1, 8],
    [draft.snapshotIntervalDays, 0, 365],
    [draft.snapshotKeep, 1, 100],
    [draft.gcGraceDays, 0, 365],
  ];
  return checks.every(([value, min, max]) => inRange(value, min, max));
}

function EncryptionKeyFieldRow({
  status,
  encryptionKey,
  generatedKey,
  copied,
  disabled,
  onChangeKey,
  onGenerate,
  onCopy,
}: {
  status: BackupStatusResponse;
  encryptionKey: string;
  generatedKey: string;
  copied: boolean;
  disabled: boolean;
  onChangeKey: (value: string) => void;
  onGenerate: () => void;
  onCopy: () => void;
}) {
  const keyLocked =
    status.hasEncryptionKey &&
    status.summary.synced.count + status.summary.uploading.count > 0;

  if (keyLocked) {
    return (
      <div className="backup-meta-item">
        <span>主加密密钥（已锁定）</span>
        <strong>密钥指纹 {status.keyId}</strong>
        <small className="backup-mono">
          已有已同步文件使用此密钥加密，禁止直接更换；如需更换请先删除 S3 配置清空同步索引。
        </small>
      </div>
    );
  }

  const placeholder = status.hasEncryptionKey
    ? `已保存（指纹 ${status.keyId}），留空则保持不变`
    : "输入 64 位 hex / base64:... 或点击右侧随机生成";

  return (
    <div className="backup-stack">
      <div className="backup-key-row">
        <label className="backup-field backup-key-field">
          <span>
            主加密密钥（32 字节，64 位十六进制或 base64:...；{status.hasEncryptionKey ? "留空保持原值" : "必填"}）
          </span>
          <input
            type={generatedKey ? "text" : "password"}
            autoComplete="new-password"
            required={!status.hasEncryptionKey}
            placeholder={placeholder}
            value={encryptionKey}
            onChange={(event) => onChangeKey(event.target.value)}
          />
        </label>
        <div className="backup-actions-row">
          <button
            className="button secondary"
            type="button"
            disabled={disabled}
            onClick={onGenerate}
          >
            生成随机主密钥
          </button>
          {generatedKey ? (
            <button className="button secondary" type="button" onClick={onCopy}>
              {copied ? "已复制" : "复制密钥"}
            </button>
          ) : null}
        </div>
      </div>

      {generatedKey ? (
        <FeedbackBanner tone="info">
          请立即离线保存这把主加密密钥！保存后系统不会再以明文展示；未来空库灾备重建必须输入同一把主密钥。
        </FeedbackBanner>
      ) : null}
    </div>
  );
}

function PolicyNumericFields({
  draft,
  onPatch,
}: {
  draft: PolicyDraft;
  onPatch: (patch: Partial<PolicyDraft>) => void;
}) {
  return (
    <div className="backup-form-grid">
      <label className="backup-field">
        <span>分块上限（MiB，16–512；仅对新同步文件生效）</span>
        <input
          type="number"
          min={16}
          max={512}
          required
          value={draft.chunkSizeMiB}
          onChange={(event) => onPatch({ chunkSizeMiB: Number(event.target.value) })}
        />
      </label>
      <label className="backup-field">
        <span>定时巡检周期（秒，30–86400）</span>
        <input
          type="number"
          min={30}
          max={86400}
          required
          value={draft.syncIntervalSeconds}
          onChange={(event) => onPatch({ syncIntervalSeconds: Number(event.target.value) })}
        />
      </label>
      <label className="backup-field">
        <span>并发传输数（1–8）</span>
        <input
          type="number"
          min={1}
          max={8}
          required
          value={draft.concurrency}
          onChange={(event) => onPatch({ concurrency: Number(event.target.value) })}
        />
      </label>
      <label className="backup-field">
        <span>自动全量快照周期（天，0 为仅手动）</span>
        <input
          type="number"
          min={0}
          max={365}
          required
          value={draft.snapshotIntervalDays}
          onChange={(event) => onPatch({ snapshotIntervalDays: Number(event.target.value) })}
        />
      </label>
      <label className="backup-field">
        <span>保留历史快照份数（1–100）</span>
        <input
          type="number"
          min={1}
          max={100}
          required
          value={draft.snapshotKeep}
          onChange={(event) => onPatch({ snapshotKeep: Number(event.target.value) })}
        />
      </label>
      <label className="backup-field">
        <span>远端 GC 删除宽限（天，0–365）</span>
        <input
          type="number"
          min={0}
          max={365}
          required
          value={draft.gcGraceDays}
          onChange={(event) => onPatch({ gcGraceDays: Number(event.target.value) })}
        />
      </label>
    </div>
  );
}

function BackupPolicySummaryGrid({ status }: { status: BackupStatusResponse }) {
  const keyLocked =
    status.hasEncryptionKey &&
    status.summary.synced.count + status.summary.uploading.count > 0;
  const chunkMiB = Math.round(status.chunkSizeBytes / MIB) || 128;
  const snapSummary =
    status.snapshotIntervalDays > 0
      ? `每 ${status.snapshotIntervalDays} 天 · 保留 ${status.snapshotKeep} 份`
      : `仅手动 · 保留 ${status.snapshotKeep} 份`;

  return (
    <div className="backup-meta-grid">
      <div className="backup-meta-item">
        <span>主加密密钥</span>
        <strong>
          {status.hasEncryptionKey ? `指纹 ${status.keyId}` : "尚未配置"}
        </strong>
        <small className="backup-mono">
          {keyLocked ? "已有同步数据，密钥已锁定" : "AES-256-GCM 本地流式加密"}
        </small>
      </div>
      <div className="backup-meta-item">
        <span>分块上限</span>
        <strong>{chunkMiB} MiB</strong>
        <small className="backup-mono">修改仅对新同步文件生效</small>
      </div>
      <div className="backup-meta-item">
        <span>定时巡检周期</span>
        <strong>{status.syncIntervalSeconds} 秒</strong>
        <small className="backup-mono">自动发现新增或变更资产</small>
      </div>
      <div className="backup-meta-item">
        <span>并发传输数</span>
        <strong>{status.concurrency} 并发</strong>
        <small className="backup-mono">同时上传的最大文件数</small>
      </div>
      <div className="backup-meta-item">
        <span>自动全量快照</span>
        <strong>{snapSummary}</strong>
        <small className="backup-mono">独立完整快照，不依赖旧快照</small>
      </div>
      <div className="backup-meta-item">
        <span>远端 GC 删除宽限</span>
        <strong>{status.gcGraceDays} 天</strong>
        <small className="backup-mono">过期分块宽限后可手动清理</small>
      </div>
    </div>
  );
}

function BackupPolicyConfigCard({
  status,
  busyAction,
  taskRunning,
  onSaveConfig,
}: {
  status: BackupStatusResponse;
  busyAction: string;
  taskRunning: boolean;
  onSaveConfig: (body: BackupConfigRequest) => Promise<boolean>;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [draft, setDraft] = useState<PolicyDraft>(() => draftFromStatus(status));

  const saving = busyAction === "config-save";
  const disabled = busyAction !== "" || taskRunning;
  const valid = isPolicyDraftValid(draft, status.hasEncryptionKey);

  function openEditor() {
    setDraft(draftFromStatus(status));
    setDialogOpen(true);
  }

  function patchDraft(patch: Partial<PolicyDraft>) {
    setDraft((prev) => ({ ...prev, ...patch }));
  }

  function handleGenerateKey() {
    const next = generateRandomMasterKeyHex();
    patchDraft({ encryptionKey: next, generatedKey: next, copied: false });
  }

  async function handleCopyKey() {
    if (!draft.generatedKey) {
      return;
    }
    try {
      await navigator.clipboard.writeText(draft.generatedKey);
      patchDraft({ copied: true });
    } catch {
      patchDraft({ copied: false });
    }
  }

  async function handleSave() {
    if (!valid) {
      return;
    }
    const ok = await onSaveConfig({
      encryptionKey: draft.encryptionKey.trim(),
      chunkSizeMiB: draft.chunkSizeMiB,
      syncIntervalSeconds: draft.syncIntervalSeconds,
      concurrency: draft.concurrency,
      snapshotIntervalDays: draft.snapshotIntervalDays,
      snapshotKeep: draft.snapshotKeep,
      gcGraceDays: draft.gcGraceDays,
    });
    if (ok) {
      setDialogOpen(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <div className="backup-head-title-row">
            <h2>2. 备份加密与同步策略</h2>
            <StatusBadge tone={status.hasEncryptionKey ? "good" : "warn"}>
              {status.hasEncryptionKey ? `已配置密钥 (${status.keyId})` : "待配置主密钥"}
            </StatusBadge>
          </div>
          <p>
            使用 32 字节主密钥进行本地 AES-256-GCM 流式分块加密。空库恢复时填入备份时保存的同一把主密钥即可解密重建。
          </p>
        </div>
        <button
          className={status.hasEncryptionKey ? "button secondary" : "button"}
          type="button"
          disabled={disabled}
          onClick={openEditor}
        >
          {status.hasEncryptionKey ? "修改策略" : "配置密钥与策略"}
        </button>
      </div>

      <div className="panel-body backup-stack">
        {!status.s3Configured ? (
          <FeedbackBanner tone="info">
            建议先完成上方「1. 远程存储（S3）配置」，再配置主加密密钥并开启同步或执行恢复。
          </FeedbackBanner>
        ) : null}
        <BackupPolicySummaryGrid status={status} />
      </div>

      <ConfirmDialog
        open={dialogOpen}
        role="dialog"
        busy={saving}
        dialogClassName="backup-policy-dialog"
        title={status.hasEncryptionKey ? "修改备份加密与同步策略" : "配置备份主密钥与同步策略"}
        description="分块上限修改仅对后续新同步的文件生效，不会影响已同步数据。"
        confirmLabel="保存备份配置"
        confirmDisabled={!valid}
        onCancel={() => setDialogOpen(false)}
        onConfirm={() => void handleSave()}
      >
        <div className="backup-stack">
          <EncryptionKeyFieldRow
            status={status}
            encryptionKey={draft.encryptionKey}
            generatedKey={draft.generatedKey}
            copied={draft.copied}
            disabled={saving}
            onChangeKey={(val) =>
              patchDraft({
                encryptionKey: val,
                generatedKey: val === draft.generatedKey ? draft.generatedKey : "",
              })
            }
            onGenerate={handleGenerateKey}
            onCopy={() => void handleCopyKey()}
          />
          <PolicyNumericFields draft={draft} onPatch={patchDraft} />
        </div>
      </ConfirmDialog>
    </section>
  );
}

export function BackupSettingsTab({
  status,
  s3TestResult,
  busyAction,
  onTestS3,
  onSaveS3,
  onDeleteS3,
  onSaveConfig,
  onGoSync,
}: {
  status: BackupStatusResponse;
  s3TestResult: BackupS3TestResult | null;
  busyAction: string;
  onTestS3: (body: BackupS3ConfigRequest) => Promise<boolean>;
  onSaveS3: (body: BackupS3ConfigRequest) => void;
  onDeleteS3: () => Promise<boolean>;
  onSaveConfig: (body: BackupConfigRequest) => Promise<boolean>;
  onGoSync: () => void;
}) {
  const taskRunning = status.task.status === "running";
  return (
    <div className="backup-stack">
      {taskRunning ? (
        <FeedbackBanner tone="info">
          当前正在执行恢复任务，任务结束前无法修改或删除 S3 与备份配置。
        </FeedbackBanner>
      ) : null}

      {status.s3Configured ? (
        <S3ConfiguredReadOnlyCard
          status={status}
          busyAction={busyAction}
          taskRunning={taskRunning}
          onDeleteS3={onDeleteS3}
          onGoSync={onGoSync}
        />
      ) : (
        <S3StorageSetupCard
          s3TestResult={s3TestResult}
          busyAction={busyAction}
          taskRunning={taskRunning}
          onTestS3={onTestS3}
          onSaveS3={onSaveS3}
        />
      )}

      <BackupPolicyConfigCard
        status={status}
        busyAction={busyAction}
        taskRunning={taskRunning}
        onSaveConfig={onSaveConfig}
      />
    </div>
  );
}
