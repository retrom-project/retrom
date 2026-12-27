"use client";
import { useCallback, useState } from "react";
import type { RuntimeFinalSnapshotV1, RuntimeStateV1 } from "./runtime/contract";

type SelfExitState =
  | { kind: "none" }
  | { kind: "committing" }
  | { kind: "synced"; snapshot: RuntimeFinalSnapshotV1 }
  | { kind: "clean" }
  | { kind: "draft-pending" }
  | { kind: "failed" };

const syncedExitMessage =
  "游戏已自行结束，结束时写入的数据已同步到存档。可以从这份存档重新启动游戏，或退出游戏返回。";
const priorSyncExitMessage =
  "游戏已自行结束，本次游玩的存档已同步。可以重新启动游戏继续游玩，或退出游戏返回。";
const cleanExitMessage =
  "游戏已自行结束。可以重新启动游戏继续游玩，或退出游戏返回。";
const reviewExitMessage =
  "游戏已自行结束，审核试玩不提供重新启动，请退出返回。";

export function usePlayerSelfExit({
  native,
  review,
  hasDraft,
  lastSyncedSnapshot,
  commit,
  settle,
  openExitMenu,
  dismissExitMenu,
  onRestartSession,
  reportError,
}: {
  native: boolean;
  review: boolean;
  hasDraft: boolean;
  lastSyncedSnapshot: RuntimeFinalSnapshotV1 | null;
  commit: (snapshot: RuntimeFinalSnapshotV1, runtime: null) => Promise<boolean>;
  settle: () => Promise<void>;
  openExitMenu: () => void;
  dismissExitMenu: () => boolean;
  onRestartSession: (snapshot: RuntimeFinalSnapshotV1 | null) => void;
  reportError: (message: string) => void;
}) {
  const [selfExit, setSelfExit] = useState<SelfExitState>({ kind: "none" });
  const requestExit = useCallback(
    (snapshot?: RuntimeFinalSnapshotV1) => {
      setSelfExit({ kind: "committing" });
      if (snapshot) {
        void commit(snapshot, null)
          .then((committed) => {
            setSelfExit(committed ? { kind: "synced", snapshot } : { kind: "draft-pending" });
          })
          .catch((failure) => {
            setSelfExit({ kind: "failed" });
            reportError(failure instanceof Error ? failure.message : "无法保留退出存档。");
          })
          .finally(() => openExitMenu());
      } else {
        void settle()
          .then(() => { setSelfExit({ kind: "clean" }); })
          .catch(() => { setSelfExit({ kind: "failed" }); })
          .finally(() => openExitMenu());
      }
    },
    [commit, settle, openExitMenu, reportError],
  );

  function resolveEnded(state: RuntimeStateV1): { onRestart?: () => void; endedMessage?: string } {
    if (state !== "EXITED") { return {}; }
    if (review) { return { endedMessage: reviewExitMessage }; }
    if (hasDraft || selfExit.kind === "none" || selfExit.kind === "committing" || selfExit.kind === "failed") {
      return {};
    }
    const target = selfExit.kind === "synced" ? selfExit.snapshot : native ? lastSyncedSnapshot : null;
    const endedMessage = selfExit.kind === "synced"
      ? syncedExitMessage
      : target
        ? priorSyncExitMessage
        : cleanExitMessage;
    return {
      endedMessage,
      onRestart: () => {
        if (dismissExitMenu()) {
          setSelfExit({ kind: "none" });
          onRestartSession(target);
        }
      },
    };
  }

  return { requestExit, resolveEnded };
}
