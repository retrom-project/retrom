import {AppIcon} from "@/components/app-icon";
import {PlayerStartupChoice} from "./player-startup-choice";
import type {RuntimeStartupInteractionV1} from "./runtime/contract";
import type {
  RuntimeFinalSnapshotV1,
  RuntimeStateV1,
  RuntimeStartupTaskV1,
} from "./runtime/contract";
import type { SaveDraft } from "./save-drafts";
import { exportDraft } from "./save-drafts";
import { formatSaveUploadProgress, type SaveUploadProgress } from "./draft-upload";
import { PlayerStartupTasks } from "./player-startup-tasks";
import {
  formatStartupTransfer,
  resolveStartupTransfer,
  startupLabels,
  type StartupTransferSnapshot,
} from "./startup-task-model";

export function PlayerFeedback({
  error,
  startupInteraction,
  onStartupChoice,
  onCancelStartup,
  state,
  step,
  tasks,
  startupTransfer,
  networkWaiting = false,
  draft,
  status,
  busy,
  background = false,
  uploadProgress = null,
  preview,
  review,
  onRetry,
  onRetryStartup,
  onSwitchToOnDemand,
  onRestore,
  onReturn,
}: {
  error: string;
  startupInteraction?: RuntimeStartupInteractionV1 | null;
  onStartupChoice?: (id: string) => void;
  onCancelStartup?: () => void;
  state: RuntimeStateV1;
  step: string;
  tasks: RuntimeStartupTaskV1[];
  startupTransfer?: StartupTransferSnapshot | null;
  networkWaiting?: boolean;
  draft: SaveDraft | null;
  status: string;
  busy: boolean;
  background?: boolean;
  uploadProgress?: SaveUploadProgress | null;
  preview: RuntimeFinalSnapshotV1 | null;
  review: boolean;
  onRetry: () => void;
  onRetryStartup?: () => void;
  onSwitchToOnDemand?: () => void;
  onRestore: () => void;
  onReturn: () => void;
}) {
  return (
    <>
      {error ? (
        <PlayerFailureAlert
          error={error}
          onRetryStartup={onRetryStartup}
          onSwitchToOnDemand={onSwitchToOnDemand}
          onReturn={onReturn}
        />
      ) : null}
      {!error ? <PlayerStartupFeedback state={state} step={step} tasks={tasks} startupTransfer={startupTransfer}
        networkWaiting={networkWaiting} interaction={startupInteraction}
        onChoose={onStartupChoice} onCancel={onCancelStartup} onReturn={onReturn} /> : null}
      <PlayerDraftFeedback
        draft={draft}
        status={status}
        busy={busy}
        background={background}
        uploadProgress={uploadProgress}
        onRetry={onRetry}
      />
      {review && preview ? (
        <div className="player-save-upload-progress">
          <button
            className="player-control"
            disabled={busy || !["RUNNING", "PAUSED"].includes(state)}
            onClick={onRestore}
          >
            恢复预览存档
          </button>
          <span>预览存档仅在本次审核中保留。</span>
        </div>
      ) : null}
    </>
  );
}

function PlayerDraftFeedback({
  draft,
  status,
  busy,
  background,
  uploadProgress,
  onRetry,
}: {
  draft: SaveDraft | null;
  status: string;
  busy: boolean;
  background: boolean;
  uploadProgress: SaveUploadProgress | null;
  onRetry: () => void;
}) {
  if (!draft || (background && busy && uploadProgress === null)) {
    return null;
  }
  const message = busy
    ? formatSaveUploadProgress(uploadProgress)
    : draft.recoveryError || status || "同步失败，存档已保留在浏览器。";
  return (
    <div className="player-save-upload-progress">
      <p>{message}</p>
      <button
        className="player-control"
        disabled={busy || !!draft.recoveryError}
        onClick={onRetry}
      >
        重新同步
      </button>
      <button className="player-control" onClick={() => exportDraft(draft)}>
        导出备份
      </button>
    </div>
  );
}

function PlayerFailureAlert({
  error,
  onRetryStartup,
  onSwitchToOnDemand,
  onReturn,
}: {
  error: string;
  onRetryStartup?: () => void;
  onSwitchToOnDemand?: () => void;
  onReturn: () => void;
}) {
  return (
    <div className="player-loading-layer">
      <section className="player-loading player-failure" role="alert">
        <strong>游戏无法运行</strong>
        <p className="player-loading-error">{error}</p>
        <div className="player-failure-actions">
          {onRetryStartup ? (
            <button className="button" onClick={onRetryStartup}>
              重试
            </button>
          ) : null}
          {onSwitchToOnDemand ? (
            <button className="button secondary" onClick={onSwitchToOnDemand}>
              切回按需加载
            </button>
          ) : null}
          <button className={onRetryStartup ? "button secondary" : "button"} onClick={onReturn}>
            返回
          </button>
        </div>
      </section>
    </div>
  );
}

function PlayerStartupFeedback({
  state,
  step,
  tasks,
  startupTransfer,
  networkWaiting = false,
  interaction,
  onChoose = () => {},
  onCancel,
  onReturn,
}: {
  state: RuntimeStateV1;
  step: string;
  tasks: RuntimeStartupTaskV1[];
  startupTransfer?: StartupTransferSnapshot | null;
  networkWaiting?: boolean;
  interaction?: RuntimeStartupInteractionV1 | null;
  onChoose?: (id: string) => void;
  onCancel?: () => void;
  onReturn: () => void;
}) {
  if (!["CREATED", "MOUNTING"].includes(state)) {return null;}
  if (interaction) {return <PlayerStartupChoice interaction={interaction} onChoose={onChoose} onCancel={onCancel ?? onReturn} />;}
  const resolved = startupTransfer === undefined ? resolveStartupTransfer(tasks) : startupTransfer;
  const transfer = resolved && networkWaiting ? {...resolved, rateBps: null} : resolved;
  return <div className="player-loading-layer"><section className="player-loading" role="status" aria-live="polite">
    <strong>游戏启动中</strong>
    {tasks.length ? <PlayerStartupTasks tasks={tasks} transfer={transfer} /> : <i aria-hidden="true" />}
    {transfer ? (
      <p className="player-loading-status" data-startup-transfer="active">
        <span>{startupLabels[transfer.kind][0]}</span>
        <span aria-hidden="true">·</span>
        <span className="player-startup-transfer">{formatStartupTransfer(transfer.loadedBytes, transfer.rateBps)}</span>
      </p>
    ) : <p className="player-loading-status">{step}</p>}
    {networkWaiting ? (
      <p className="player-startup-network-waiting">
        <AppIcon name="warning" />
        <span>网络连接中断，正在重新连接…</span>
      </p>
    ) : null}
  </section></div>;
}
