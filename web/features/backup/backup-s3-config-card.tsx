"use client";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FeedbackBanner, StatusBadge } from "@/components/ui";
import { formatBytes } from "@/lib/format-bytes";
import type {
  BackupS3ConfigRequest,
  BackupS3TestResult,
  BackupStatusResponse,
} from "./backup-types";

function S3TestResultBanner({
  result,
  stale,
}: {
  result: BackupS3TestResult | null;
  stale: boolean;
}) {
  if (!result) {
    return null;
  }
  if (result.ok && stale) {
    return (
      <FeedbackBanner tone="info">
        连接参数已修改，请重新点击「测试 S3 连接」通过后再保存。
      </FeedbackBanner>
    );
  }
  return (
    <FeedbackBanner tone={result.ok ? "good" : "bad"}>
      {result.ok
        ? `${result.message}（延迟 ${result.latencyMs} ms，检测到 ${result.snapshotCount} 份远端快照）。确认无误后点击下方「保存 S3 配置」。`
        : `连接测试失败（${result.latencyMs} ms）：${result.message}`}
    </FeedbackBanner>
  );
}

function S3StorageFields({
  bucket,
  endpoint,
  region,
  prefix,
  accessKeyId,
  secretAccessKey,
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
  onBucketChange: (val: string) => void;
  onEndpointChange: (val: string) => void;
  onRegionChange: (val: string) => void;
  onPrefixChange: (val: string) => void;
  onAccessKeyChange: (val: string) => void;
  onSecretKeyChange: (val: string) => void;
}) {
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
        <span>Secret Access Key（必填）</span>
        <input
          type="password"
          autoComplete="new-password"
          required
          placeholder="请输入 Secret Access Key"
          value={secretAccessKey}
          onChange={(event) => onSecretKeyChange(event.target.value)}
        />
      </label>
    </div>
  );
}

export function S3ConfiguredReadOnlyCard({
  status,
  busyAction,
  taskRunning,
  onDeleteS3,
  onGoSync,
}: {
  status: BackupStatusResponse;
  busyAction: string;
  taskRunning: boolean;
  onDeleteS3: () => Promise<boolean>;
  onGoSync: () => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const syncActive = status.sync.enabled;
  const deleting = busyAction === "s3-delete";
  const deleteDisabled = busyAction !== "" || taskRunning;
  const syncedCount = status.summary.synced.count + status.summary.uploading.count;
  const syncedBytes = status.summary.synced.bytes + status.summary.uploading.bytes;

  async function handleConfirmDelete() {
    const ok = await onDeleteS3();
    if (ok) {
      setConfirmOpen(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <div className="backup-head-title-row">
            <h2>1. 远程存储（S3）配置</h2>
            <StatusBadge tone="good">已配置 · 只读锁定</StatusBadge>
          </div>
          <p>
            已保存的 S3 存储配置不允许直接修改，防止误改路径或桶导致大规模重传。如需更换存储，请先暂停同步后删除当前配置再重新配置。
          </p>
        </div>
        <button
          className="button danger"
          type="button"
          disabled={deleteDisabled}
          onClick={() => setConfirmOpen(true)}
        >
          {deleting ? "删除中…" : "删除 S3 配置"}
        </button>
      </div>

      <div className="panel-body backup-stack">
        <div className="backup-meta-grid">
          <div className="backup-meta-item">
            <span>Bucket 名称</span>
            <strong>{status.bucket}</strong>
          </div>
          <div className="backup-meta-item">
            <span>Endpoint 地址</span>
            <strong>{status.endpoint || "AWS S3 默认端点"}</strong>
          </div>
          <div className="backup-meta-item">
            <span>Region</span>
            <strong>{status.region || "auto"}</strong>
          </div>
          <div className="backup-meta-item">
            <span>对象根前缀（Prefix）</span>
            <strong>{status.prefix}</strong>
          </div>
          <div className="backup-meta-item">
            <span>Access Key ID</span>
            <strong>{status.accessKeyId}</strong>
          </div>
          <div className="backup-meta-item">
            <span>Secret Access Key / 路径风格</span>
            <strong>
              已安全保存 · {status.forcePathStyle ? "Path-Style" : "Virtual-Hosted"}
            </strong>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        tone="danger"
        busy={deleting}
        title="删除 S3 远程存储配置"
        description={
          syncActive
            ? "删除配置前必须先停止后台自动同步。"
            : "删除后所有本地同步记录都会失效，后续重新配置 S3 需要全量重新上传。"
        }
        confirmLabel="确认删除配置"
        confirmDisabled={syncActive}
        secondaryLabel={syncActive ? "前往同步状态" : undefined}
        onSecondary={
          syncActive
            ? () => {
                setConfirmOpen(false);
                onGoSync();
              }
            : undefined
        }
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void handleConfirmDelete()}
      >
        {syncActive ? (
          <p>
            当前后台增量同步仍在开启状态。请先前往「同步状态」点击「暂停同步」，停止后再回来删除 S3 配置。
          </p>
        ) : (
          <ul>
            <li>
              当前本地同步索引将全部清空失效（已同步 {syncedCount} 个文件，总计 {formatBytes(syncedBytes)}）。
            </li>
            <li>后续重新配置 S3 后，系统会重新上传全部游戏库文件，可能产生较大上传流量与耗时。</li>
            <li>远端 S3 存储桶中已上传的分块与快照不会被自动删除，如需释放空间请自行在对象存储控制台清理。</li>
          </ul>
        )}
      </ConfirmDialog>
    </section>
  );
}

export function S3StorageSetupCard({
  s3TestResult,
  busyAction,
  taskRunning,
  onTestS3,
  onSaveS3,
}: {
  s3TestResult: BackupS3TestResult | null;
  busyAction: string;
  taskRunning: boolean;
  onTestS3: (body: BackupS3ConfigRequest) => Promise<boolean>;
  onSaveS3: (body: BackupS3ConfigRequest) => void;
}) {
  const [endpoint, setEndpoint] = useState("");
  const [region, setRegion] = useState("auto");
  const [bucket, setBucket] = useState("");
  const [prefix, setPrefix] = useState("retrom");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [forcePathStyle, setForcePathStyle] = useState(false);
  const [testedSignature, setTestedSignature] = useState("");

  const normalizedPrefix = prefix.trim().replace(/^\/+|\/+$/g, "") || "retrom";
  const payload: BackupS3ConfigRequest = {
    endpoint: endpoint.trim(),
    region: region.trim() || "auto",
    bucket: bucket.trim(),
    prefix: normalizedPrefix,
    forcePathStyle,
    accessKeyId: accessKeyId.trim(),
    secretAccessKey: secretAccessKey.trim(),
  };
  const currentSignature = JSON.stringify(payload);
  const formValid =
    payload.bucket !== "" && payload.accessKeyId !== "" && payload.secretAccessKey !== "";
  const disabled = busyAction !== "" || taskRunning;
  const testPassedCurrent = testedSignature !== "" && testedSignature === currentSignature;
  const testResultStale = Boolean(s3TestResult?.ok && !testPassedCurrent);

  async function handleTest() {
    const ok = await onTestS3(payload);
    setTestedSignature(ok ? currentSignature : "");
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <div className="backup-head-title-row">
            <h2>1. 远程存储（S3）配置</h2>
            <StatusBadge tone="warn">待配置</StatusBadge>
          </div>
          <p>
            填写 S3 兼容对象存储（AWS S3、Cloudflare R2、MinIO、阿里云 OSS、Backblaze B2 等）并测试连通；测试通过后可保存，保存后不可直接修改。
          </p>
        </div>
      </div>

      <form
        className="panel-body backup-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (testPassedCurrent) {
            onSaveS3(payload);
          }
        }}
      >
        <S3StorageFields
          bucket={bucket}
          endpoint={endpoint}
          region={region}
          prefix={prefix}
          accessKeyId={accessKeyId}
          secretAccessKey={secretAccessKey}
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

        <S3TestResultBanner result={s3TestResult} stale={testResultStale} />

        <div className="backup-actions-row">
          <button
            className={testPassedCurrent ? "button secondary" : "button"}
            type="button"
            disabled={disabled || !formValid}
            onClick={() => void handleTest()}
          >
            {busyAction === "s3-test" ? "测试中…" : "测试 S3 连接"}
          </button>
          {testPassedCurrent ? (
            <button className="button" type="submit" disabled={disabled}>
              {busyAction === "s3-save" ? "保存中…" : "保存 S3 配置"}
            </button>
          ) : null}
        </div>
      </form>
    </section>
  );
}
