"use client";
import { formatGamepadSource, formatKeyCode, gamepadSourceKey } from "./key-labels";
import { ACTION_GROUP_LABELS } from "./merge";
import type {
  BindingSource,
  GamepadSource,
  InputActionSpec,
  InputDeviceKind,
  InputProfileScope,
  PortIndex,
  ResolvedInputBindings,
} from "./types";
import styles from "./input-mapping-sheet.module.css";

const MAX_KEYS_PER_ACTION = 4;
const MAX_GAMEPAD_SOURCES = 2;

const SOURCE_LABELS: Readonly<Record<BindingSource, string>> = {
  default: "默认",
  global: "全局",
  core: "核心",
  game: "本游戏",
};

export type ActionCaptureTarget = {
  port: PortIndex;
  actionId: string;
  device: InputDeviceKind;
};

type ChipItem = { key: string; label: string };

function bindingChips(
  device: InputDeviceKind,
  keys: readonly string[],
  sources: readonly GamepadSource[],
): ChipItem[] {
  if (device === "keyboard") {
    return keys.map((code, idx) => ({ key: `${code}-${idx}`, label: formatKeyCode(code) }));
  }
  return sources.map((src, idx) => ({
    key: `${gamepadSourceKey(src)}-${idx}`,
    label: formatGamepadSource(src),
  }));
}

function readActionRowModel(
  draft: ResolvedInputBindings,
  activePort: PortIndex,
  device: InputDeviceKind,
  actionId: string,
) {
  const portData = draft.ports[activePort];
  const isKeyboard = device === "keyboard";
  const keys = isKeyboard ? (portData.keyboard[actionId] ?? []) : [];
  const sources = isKeyboard ? [] : (portData.gamepad[actionId] ?? []);
  return {
    chips: bindingChips(device, keys, sources),
    source: (isKeyboard ? portData.keyboardSource[actionId] : portData.gamepadSource[actionId]) ?? "default",
    limit: isKeyboard ? MAX_KEYS_PER_ACTION : MAX_GAMEPAD_SOURCES,
  };
}

function captureButtonLabel(isCapturing: boolean, device: InputDeviceKind, hasChips: boolean): string {
  if (isCapturing) {
    return device === "keyboard" ? "请按键（Esc 取消）" : "请按手柄键…";
  }
  return hasChips ? "+ 添加" : "绑定";
}

function ActionBindingRow({
  action,
  draft,
  activePort,
  device,
  scope,
  isCapturing,
  onToggleCapture,
  onRemoveBinding,
  onRevertAction,
}: {
  action: InputActionSpec;
  draft: ResolvedInputBindings;
  activePort: PortIndex;
  device: InputDeviceKind;
  scope: InputProfileScope;
  isCapturing: boolean;
  onToggleCapture: (target: ActionCaptureTarget | null) => void;
  onRemoveBinding: (port: PortIndex, actionId: string, kind: InputDeviceKind, index: number) => void;
  onRevertAction: (port: PortIndex, actionId: string, kind: InputDeviceKind) => void;
}) {
  const { chips, source, limit } = readActionRowModel(draft, activePort, device, action.id);
  const customized = source === scope;

  return (
    <li className={styles.actionRow} data-capturing={isCapturing}>
      <div className={styles.actionInfo}>
        <div className={styles.actionLabelRow}>
          <span className={styles.actionLabel}>{action.label}</span>
          <span className={styles.sourceBadge} data-customized={customized}>
            {SOURCE_LABELS[source]}
          </span>
        </div>
        {action.note ? <small className={styles.actionNote}>{action.note}</small> : null}
      </div>
      <div className={styles.bindingArea}>
        {chips.length > 0 ? chips.map((chip, idx) => (
          <span className={styles.keycapWrap} key={chip.key}>
            <kbd className={styles.keycap}>{chip.label}</kbd>
            <button
              type="button"
              className={styles.removeKey}
              aria-label={`清除 ${action.label} 的 ${chip.label}`}
              onClick={() => onRemoveBinding(activePort, action.id, device, idx)}
            >
              ×
            </button>
          </span>
        )) : <span className={styles.unboundText}>未绑定</span>}
        {chips.length < limit ? (
          <button
            type="button"
            className={styles.captureBtn}
            data-active={isCapturing}
            onClick={() => onToggleCapture(isCapturing ? null : { port: activePort, actionId: action.id, device })}
          >
            {captureButtonLabel(isCapturing, device, chips.length > 0)}
          </button>
        ) : null}
        {customized ? (
          <button
            type="button"
            className={styles.revertBtn}
            onClick={() => onRevertAction(activePort, action.id, device)}
          >
            恢复继承
          </button>
        ) : null}
      </div>
    </li>
  );
}

export function InputMappingActionList({
  groupedActions,
  draft,
  activePort,
  device,
  scope,
  capturing,
  onToggleCapture,
  onRemoveBinding,
  onRevertAction,
}: {
  groupedActions: readonly [InputActionSpec["group"], InputActionSpec[]][];
  draft: ResolvedInputBindings;
  activePort: PortIndex;
  device: InputDeviceKind;
  scope: InputProfileScope;
  capturing: ActionCaptureTarget | null;
  onToggleCapture: (target: ActionCaptureTarget | null) => void;
  onRemoveBinding: (port: PortIndex, actionId: string, kind: InputDeviceKind, index: number) => void;
  onRevertAction: (port: PortIndex, actionId: string, kind: InputDeviceKind) => void;
}) {
  return (
    <>
      {groupedActions.map(([groupKey, actions]) => (
        <section className={styles.groupCard} key={groupKey}>
          <h3 className={styles.groupTitle}>{ACTION_GROUP_LABELS[groupKey]}</h3>
          <ul className={styles.actionList}>
            {actions.map((action) => (
              <ActionBindingRow
                key={action.id}
                action={action}
                draft={draft}
                activePort={activePort}
                device={device}
                scope={scope}
                isCapturing={capturing?.port === activePort && capturing.actionId === action.id && capturing.device === device}
                onToggleCapture={onToggleCapture}
                onRemoveBinding={onRemoveBinding}
                onRevertAction={onRevertAction}
              />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
