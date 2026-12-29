"use client";
import { useState } from "react";
import { FeedbackBanner, StatusBadge } from "@/components/ui";
import {
  type BackupConfigRequest,
  type BackupS3ConfigRequest,
  type BackupS3TestResult,
  type BackupStatusResponse,
  MIB,
  generateRandomMasterKeyHex,
} from "./backup-types";

function S3TargetResetNotice({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="backup-stack">
      <FeedbackBanner tone="info">
        检测到你修改了目标 Bucket / Endpoint / Prefix，且当前库中存在已同步记录。切换目标存储前必须重置本地同步索引，以便向新目标重新同步。
      </FeedbackBanner>
      <label className="backup-checkbox-row">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>确认清空旧目标的本地同步索引，并切换到新的 S3 目标</span>
      </label>
    </div>
  );
}

function S3TestResultBanner({ result }: { result: BackupS3TestResult | null }) {
  if (!result) {
    return null;
  }
  return (
    <FeedbackBanner tone={result.ok ? "good" : "bad"}>
      {result.ok
        ? `${result.message}（延迟 ${result.latencyMs} ms，检测到 ${result.snapshotCount} 份远端快照）。`
        : `连接测试失败（${result.latencyMs} ms）：${result.message}`}
    </FeedbackBanner>
  );
}

function isS3TargetChanged(
  status: BackupStatusResponse,
  endpoint: string,
  bucket: string,
  normalizedPrefix: string,
): boolean {
  if (!status.s3Configured) {
    return false;
  }
  return (
    endpoint.trim() !== status.endpoint ||
    bucket.trim() !== status.bucket ||
    normalizedPrefix !== status.prefix
  );
}

function S3StorageFields({
  bucket,
  endpoint,
  region,
  prefix,
  accessKeyId,
  secretAccessKey,
  hasSecretAccessKey,
  onBucketChange,
  onEndpointChange,
  onRegionChange,
  onPrefixChange,
  onAccessKeyChange,
  onSecretKeyChange,
}: {
  bucket: string;
  endpoint: string;
  region: string;
  prefix: string;
  accessKeyId: string;
  secretAccessKey: string;
  hasSecretAccessKey: boolean;
  onBucketChange: (val: string) => void;
  onEndpointChange: (val: string) => void;
  onRegionChange: (val: string) => void;
  onPrefixChange: (val: string) => void;
  onAccessKeyChange: (val: string) => void;
  onSecretKeyChange: (val: string) => void;
}) {
  const secretLabel = hasSecretAccessKey ? "留空保持原值" : "必填";
  const secretPlaceholder = hasSecretAccessKey ? "已保存，留空则保持不变" : "请输入 Secret Access Key";

  return (
    <div className="backup-form-grid">
      <label className="backup-field">
        <span>Bucket 名称（必填）</span>
        <input
          type="text"
          required
          placeholder="retrom-backup"
          value={bucket}
          onChange={(event) => onBucketChange(event.target.value)}
        />
      </label>
      <label className="backup-field">
        <span>Endpoint 地址（AWS 原生可留空）</span>
        <input
          type="url"
          placeholder="https://<account>.r2.cloudflarestorage.com"
          value={endpoint}
          onChange={(event) => onEndpointChange(event.target.value)}
        />
      </label>
      <label className="backup-field">
        <span>Region</span>
        <input
          type="text"
          placeholder="auto"
          value={region}
          onChange={(event) => onRegionChange(event.target.value)}
        />
      </label>
      <label className="backup-field">
        <span>对象根前缀（Prefix）</span>
        <input
          type="text"
          placeholder="retrom"
          value={prefix}
          onChange={(event) => onPrefixChange(event.target.value)}
        />
      </label>
      <label className="backup-field">
        <span>Access Key ID（必填）</span>
        <input
          type="text"
          required
          autoComplete="off"
          value={accessKeyId}
          onChange={(event) => onAccessKeyChange(event.target.value)}
        />
      </label>
      <label className="backup-field">
        <span>Secret Access Key（{secretLabel}）</span>
        <input
          type="password"
          autoComplete="new-password"
          required={!hasSecretAccessKey}
          placeholder={secretPlaceholder}
          value={secretAccessKey}
          onChange={(event) => onSecretKeyChange(event.target.value)}
        />
      </label>
    </div>
  );
}

function computeS3FormState(
  status: BackupStatusResponse,
  endpoint: string,
  bucket: string,
  prefix: string,
  accessKeyId: string,
  secretAccessKey: string,
  resetSyncIndex: boolean,
  busyAction: string,
  taskRunning: boolean,
) {
  const normalizedPrefix = prefix.trim().replace(/^\/+|\/+$/g, "") || "retrom";
  const hasExistingSynced = status.summary.synced.count + status.summary.uploading.count > 0;
  const needsResetConfirm =
    hasExistingSynced && isS3TargetChanged(status, endpoint, bucket, normalizedPrefix);
  const hasSecret = secretAccessKey.trim() !== "" || status.hasSecretAccessKey;
  const formValid = bucket.trim() !== "" && accessKeyId.trim() !== "" && hasSecret;
  const disabled = busyAction !== "" || taskRunning;
  const saveBlocked = disabled || !formValid || (needsResetConfirm && !resetSyncIndex);
  return { normalizedPrefix, needsResetConfirm, formValid, disabled, saveBlocked };
}

function S3StorageConfigCard({
  status,
  s3TestResult,
  busyAction,
  taskRunning,
  onTestS3,
  onSaveS3,
}: {
  status: BackupStatusResponse;
  s3TestResult: BackupS3TestResult | null;
  busyAction: string;
  taskRunning: boolean;
  onTestS3: (body: BackupS3ConfigRequest) => void;
  onSaveS3: (body: BackupS3ConfigRequest) => void;
}) {
  const [endpoint, setEndpoint] = useState(status.endpoint);
  const [region, setRegion] = useState(status.region || "auto");
  const [bucket, setBucket] = useState(status.bucket);
  const [prefix, setPrefix] = useState(status.prefix || "retrom");
  const [accessKeyId, setAccessKeyId] = useState(status.accessKeyId);
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [forcePathStyle, setForcePathStyle] = useState(status.forcePathStyle);
  const [resetSyncIndex, setResetSyncIndex] = useState(false);

  const form = computeS3FormState(
    status, endpoint, bucket, prefix, accessKeyId, secretAccessKey, resetSyncIndex, busyAction, taskRunning,
  );

  function buildPayload(): BackupS3ConfigRequest {
    return {
      endpoint: endpoint.trim(),
      region: region.trim() || "auto",
      bucket: bucket.trim(),
      prefix: form.normalizedPrefix,
      forcePathStyle,
      accessKeyId: accessKeyId.trim(),
      secretAccessKey: secretAccessKey.trim(),
      resetSyncIndex: form.needsResetConfirm && resetSyncIndex,
    };
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <div className="backup-head-title-row">
            <h2>1. 远程存储（S3）配置</h2>
            <StatusBadge tone={status.s3Configured ? "good" : "warn"}>
              {status.s3Configured ? "已配置" : "待配置"}
            </StatusBadge>
          </div>
          <p>
            配置 S3 兼容对象存储（AWS S3、Cloudflare R2、MinIO、阿里云 OSS、Backblaze B2 等）。保存后立即热生效，无需重启服务。
          </p>
        </div>
      </div>

      <form
        className="panel-body backup-stack"
        onSubmit={(event) => {
          event.preventDefault();
          onSaveS3(buildPayload());
        }}
      >
        <S3StorageFields
          bucket={bucket}
          endpoint={endpoint}
          region={region}
          prefix={prefix}
          accessKeyId={accessKeyId}
          secretAccessKey={secretAccessKey}
          hasSecretAccessKey={status.hasSecretAccessKey}
          onBucketChange={setBucket}
          onEndpointChange={setEndpoint}
          onRegionChange={setRegion}
          onPrefixChange={setPrefix}
          onAccessKeyChange={setAccessKeyId}
          onSecretKeyChange={setSecretAccessKey}
        />

        <label className="backup-checkbox-row">
          <input
            type="checkbox"
            checked={forcePathStyle}
            onChange={(event) => setForcePathStyle(event.target.checked)}
          />
          <span>使用 Path-Style 访问路径（MinIO 或部分自建 S3 兼容存储需要开启）</span>
        </label>

        {form.needsResetConfirm ? (
          <S3TargetResetNotice checked={resetSyncIndex} onChange={setResetSyncIndex} />
        ) : null}

        <S3TestResultBanner result={s3TestResult} />

        <div className="backup-actions-row">
          <button
            className="button secondary"
            type="button"
            disabled={form.disabled || !form.formValid}
            onClick={() => onTestS3(buildPayload())}
          >
            {busyAction === "s3-test" ? "测试中…" : "测试 S3 连接"}
          </button>
          <button className="button" type="submit" disabled={form.saveBlocked}>
            {busyAction === "s3-save" ? "保存中…" : "保存 S3 配置"}
          </button>
        </div>
      </form>
    </section>
  );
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
  const placeholder = status.hasEncryptionKey
    ? `已保存（指纹 ${status.keyId}），留空则保持不变`
    : "输入 64 位 hex / base64:... 或点击右侧随机生成";
  const canGenerate = !disabled && !(status.hasEncryptionKey && status.summary.synced.count > 0);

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
            disabled={!canGenerate}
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

function BackupPolicyConfigCard({
  status,
  busyAction,
  taskRunning,
  onSaveConfig,
  onGoSync,
}: {
  status: BackupStatusResponse;
  busyAction: string;
  taskRunning: boolean;
  onSaveConfig: (body: BackupConfigRequest) => void;
  onGoSync: () => void;
}) {
  const [encryptionKey, setEncryptionKey] = useState("");
  const [generatedKey, setGeneratedKey] = useState("");
  const [copied, setCopied] = useState(false);
  const [chunkSizeMiB, setChunkSizeMiB] = useState(Math.round(status.chunkSizeBytes / MIB) || 128);
  const [syncIntervalSeconds, setSyncIntervalSeconds] = useState(status.syncIntervalSeconds || 300);
  const [concurrency, setConcurrency] = useState(status.concurrency || 2);
  const [snapshotIntervalDays, setSnapshotIntervalDays] = useState(status.snapshotIntervalDays);
  const [snapshotKeep, setSnapshotKeep] = useState(status.snapshotKeep || 10);
  const [gcGraceDays, setGCGraceDays] = useState(status.gcGraceDays);

  const disabled = busyAction !== "" || taskRunning;
  const hasKeyInput = encryptionKey.trim() !== "" || status.hasEncryptionKey;

  function handleGenerateKey() {
    const next = generateRandomMasterKeyHex();
    setEncryptionKey(next);
    setGeneratedKey(next);
    setCopied(false);
  }

  async function handleCopyKey() {
    if (!generatedKey) {
      return;
    }
    try {
      await navigator.clipboard.writeText(generatedKey);
      setCopied(true);
    } catch {
      setCopied(false);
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
      </div>

      <form
        className="panel-body backup-stack"
        onSubmit={(event) => {
          event.preventDefault();
          onSaveConfig({
            encryptionKey: encryptionKey.trim(),
            chunkSizeMiB,
            syncIntervalSeconds,
            concurrency,
            snapshotIntervalDays,
            snapshotKeep,
            gcGraceDays,
          });
        }}
      >
        {!status.s3Configured ? (
          <FeedbackBanner tone="info">
            建议先完成上方「1. 远程存储（S3）配置」，再配置主加密密钥并开启同步或执行恢复。
          </FeedbackBanner>
        ) : null}

        <EncryptionKeyFieldRow
          status={status}
          encryptionKey={encryptionKey}
          generatedKey={generatedKey}
          copied={copied}
          disabled={disabled}
          onChangeKey={(val) => {
            setEncryptionKey(val);
            if (val !== generatedKey) {
              setGeneratedKey("");
            }
          }}
          onGenerate={handleGenerateKey}
          onCopy={() => void handleCopyKey()}
        />

        <div className="backup-form-grid">
          <label className="backup-field">
            <span>分块上限（MiB，16–512）</span>
            <input
              type="number"
              min={16}
              max={512}
              required
              value={chunkSizeMiB}
              onChange={(event) => setChunkSizeMiB(Number(event.target.value))}
            />
          </label>
          <label className="backup-field">
            <span>定时巡检周期（秒，30–86400）</span>
            <input
              type="number"
              min={30}
              max={86400}
              required
              value={syncIntervalSeconds}
              onChange={(event) => setSyncIntervalSeconds(Number(event.target.value))}
            />
          </label>
          <label className="backup-field">
            <span>并发传输数（1–8）</span>
            <input
              type="number"
              min={1}
              max={8}
              required
              value={concurrency}
              onChange={(event) => setConcurrency(Number(event.target.value))}
            />
          </label>
          <label className="backup-field">
            <span>自动全量快照周期（天，0 为仅手动）</span>
            <input
              type="number"
              min={0}
              max={365}
              required
              value={snapshotIntervalDays}
              onChange={(event) => setSnapshotIntervalDays(Number(event.target.value))}
            />
          </label>
          <label className="backup-field">
            <span>保留历史快照份数（1–100）</span>
            <input
              type="number"
              min={1}
              max={100}
              required
              value={snapshotKeep}
              onChange={(event) => setSnapshotKeep(Number(event.target.value))}
            />
          </label>
          <label className="backup-field">
            <span>远端 GC 删除宽限（天，0–365）</span>
            <input
              type="number"
              min={0}
              max={365}
              required
              value={gcGraceDays}
              onChange={(event) => setGCGraceDays(Number(event.target.value))}
            />
          </label>
        </div>

        <div className="backup-actions-row">
          <button className="button" type="submit" disabled={disabled || !hasKeyInput}>
            {busyAction === "config-save" ? "保存中…" : "保存备份配置"}
          </button>
          {status.enabled ? (
            <button className="button secondary" type="button" onClick={onGoSync}>
              前往同步状态管理
            </button>
          ) : null}
        </div>
      </form>
    </section>
  );
}

export function BackupSettingsTab({
  status,
  s3TestResult,
  busyAction,
  onTestS3,
  onSaveS3,
  onSaveConfig,
  onGoSync,
}: {
  status: BackupStatusResponse;
  s3TestResult: BackupS3TestResult | null;
  busyAction: string;
  onTestS3: (body: BackupS3ConfigRequest) => void;
  onSaveS3: (body: BackupS3ConfigRequest) => void;
  onSaveConfig: (body: BackupConfigRequest) => void;
  onGoSync: () => void;
}) {
  const taskRunning = status.task.status === "running";
  return (
    <div className="backup-stack">
      {taskRunning ? (
        <FeedbackBanner tone="info">
          当前正在执行恢复任务，任务结束前无法修改 S3 连接或主加密密钥配置。
        </FeedbackBanner>
      ) : null}

      <S3StorageConfigCard
        key={`s3-${status.endpoint}-${status.bucket}-${status.prefix}-${status.accessKeyId}-${String(status.hasSecretAccessKey)}`}
        status={status}
        s3TestResult={s3TestResult}
        busyAction={busyAction}
        taskRunning={taskRunning}
        onTestS3={onTestS3}
        onSaveS3={onSaveS3}
      />

      <BackupPolicyConfigCard
        key={`cfg-${status.keyId}-${status.chunkSizeBytes}-${status.syncIntervalSeconds}-${status.concurrency}-${status.snapshotIntervalDays}-${status.snapshotKeep}-${status.gcGraceDays}`}
        status={status}
        busyAction={busyAction}
        taskRunning={taskRunning}
        onSaveConfig={onSaveConfig}
        onGoSync={onGoSync}
      />
    </div>
  );
}
