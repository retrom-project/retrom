"use client";
import { useEffect, useState } from "react";
import { AppIcon } from "@/components/app-icon";
import { startGamepadClaimCapture } from "./input-mapping-capture";
import type { PortIndex, RuntimePortRoutingSnapshotV1, RuntimePortRoutingV1 } from "./types";
import styles from "./input-mapping-sheet.module.css";

export function InputMappingPortRoutingBar({
  activePort,
  routing,
  snapshot,
  remoteOwned,
  onRoutingChange,
  onCopyP1Gamepad,
  onNotify,
}: {
  activePort: PortIndex;
  routing: RuntimePortRoutingV1;
  snapshot: RuntimePortRoutingSnapshotV1 | null;
  remoteOwned: boolean;
  onRoutingChange: (next: RuntimePortRoutingV1) => void;
  onCopyP1Gamepad?: () => void;
  onNotify: (message: string) => void;
}) {
  const [claiming, setClaiming] = useState(false);

  useEffect(() => {
    if (!claiming) { return; }
    return startGamepadClaimCapture(
      (physicalIndex) => {
        setClaiming(false);
        const nextAssignments = { ...(routing.gamepadAssignments ?? {}) };
        for (const p of [0, 1, 2, 3] as const) {
          if (p !== activePort && nextAssignments[p] === physicalIndex) {
            nextAssignments[p] = "auto";
          }
        }
        nextAssignments[activePort] = physicalIndex;
        onRoutingChange({ ...routing, gamepadAssignments: nextAssignments });
        onNotify(`已将手柄 #${physicalIndex + 1} 分配给 ${activePort + 1}P（本局即时生效）`);
      },
      () => {
        setClaiming(false);
        onNotify("未检测到手柄按键，请重试。");
      },
    );
  }, [claiming, activePort, routing, onRoutingChange, onNotify]);

  const currentAssignment = routing.gamepadAssignments?.[activePort] ?? "auto";
  const selectValue = currentAssignment === null
    ? "none"
    : currentAssignment === "auto"
      ? "auto"
      : String(currentAssignment);

  const connectedPads = snapshot?.gamepads ?? [];
  const effectiveIndex = snapshot?.portGamepads[activePort] ?? null;

  function handleSelectChange(raw: string) {
    const nextAssignments = { ...(routing.gamepadAssignments ?? {}) };
    if (raw === "auto") {
      nextAssignments[activePort] = "auto";
    } else if (raw === "none") {
      nextAssignments[activePort] = null;
    } else {
      const idx = Number(raw);
      if (Number.isInteger(idx) && idx >= 0) {
        for (const p of [0, 1, 2, 3] as const) {
          if (p !== activePort && nextAssignments[p] === idx) {
            nextAssignments[p] = "auto";
          }
        }
        nextAssignments[activePort] = idx;
      }
    }
    onRoutingChange({ ...routing, gamepadAssignments: nextAssignments });
  }

  return (
    <section className={styles.routingCard} aria-label="物理手柄端口分配">
      <div className={styles.routingHead}>
        <div className={styles.routingTitle}>
          <AppIcon name="gamepad-2" />
          <strong>{`${activePort + 1}P 物理手柄分配`}</strong>
          <small>
            {remoteOwned
              ? "当前端口由联机好友操控"
              : effectiveIndex !== null
                ? `当前使用：手柄 #${effectiveIndex + 1}`
                : "当前未分配物理手柄"}
          </small>
        </div>
        <span className={styles.sessionTag}>本局即时生效</span>
      </div>
      <div className={styles.routingControls}>
        <select
          aria-label={`${activePort + 1}P 物理手柄`}
          value={selectValue}
          disabled={remoteOwned}
          onChange={(event) => handleSelectChange(event.currentTarget.value)}
        >
          <option value="auto">自动分配</option>
          {connectedPads.map((pad) => (
            <option key={pad.index} value={String(pad.index)}>
              {`手柄 #${pad.index + 1} · ${pad.id.slice(0, 32)}`}
            </option>
          ))}
          <option value="none">不使用手柄（仅键盘）</option>
        </select>
        <button
          type="button"
          className="button secondary"
          disabled={remoteOwned || connectedPads.length === 0}
          onClick={() => setClaiming((prev) => !prev)}
        >
          {claiming ? "请按目标手柄任意键…" : "按手柄任意键认领"}
        </button>
        {activePort > 0 && onCopyP1Gamepad ? (
          <button type="button" className="button secondary" onClick={onCopyP1Gamepad}>
            复制 1P 手柄布局
          </button>
        ) : null}
      </div>
    </section>
  );
}
