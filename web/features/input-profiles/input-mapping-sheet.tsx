"use client";
import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { useToast } from "@/components/toast-provider";
import { AppIcon } from "@/components/app-icon";
import { deleteInputProfile, upsertInputProfile } from "./api";
import { hasCustomizedBindings, hasTouchControlOverrides } from "./touch-controls";
import { formatGamepadSource, formatKeyCode } from "./key-labels";
import { startGamepadSourceCapture } from "./input-mapping-capture";
import { InputMappingActionList, type ActionCaptureTarget } from "./input-mapping-action-list";
import { InputMappingConflictDialog } from "./input-mapping-conflict-dialog";
import {
  applyBindingCommit,
  copyP1GamepadBindings,
  groupSchemaActions,
  removeActionBinding,
  resolveScopeKey,
  revertActionBinding,
} from "./input-mapping-draft";
import { InputMappingPortRoutingBar } from "./input-mapping-port-routing";
import {
  ALL_PORTS,
  buildSparseLayerBindings,
  detectBindingConflicts,
  isDraftDirty,
  isPortDirty,
  resolveBaseBindingsForScope,
  resolveEffectiveBindings,
} from "./merge";
import { useInputProfileEditable } from "./use-input-editable";
import type {
  BindingConflict,
  EffectiveInputProfiles,
  GamepadSource,
  InputDeviceKind,
  InputProfileScope,
  InputSchemaVariant,
  PortIndex,
  ResolvedInputBindings,
  RuntimePortRoutingSnapshotV1,
  RuntimePortRoutingV1,
} from "./types";
import styles from "./input-mapping-sheet.module.css";

const SCOPE_LABELS: Readonly<Record<InputProfileScope, string>> = {
  game: "本游戏",
  core: "当前核心",
  global: "全局默认",
};

type PendingConflict = {
  target: ActionCaptureTarget;
  candidate: string | GamepadSource;
  inputLabel: string;
  targetActionLabel: string;
  conflicts: BindingConflict[];
};

export type InputMappingSheetProps = {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  schema: InputSchemaVariant;
  effective: EffectiveInputProfiles | null;
  availableScopes: readonly InputProfileScope[];
  defaultScope?: InputProfileScope;
  coreId?: string;
  gameId?: string;
  guestMode?: boolean;
  remoteOwnedPorts?: readonly number[];
  portRouting?: RuntimePortRoutingV1 | null;
  portRoutingSnapshot?: RuntimePortRoutingSnapshotV1 | null;
  onPortRoutingChange?: (routing: RuntimePortRoutingV1) => void;
  onProfilesChanged: (next: EffectiveInputProfiles) => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
};

export function InputMappingSheet(props: InputMappingSheetProps) {
  const editable = useInputProfileEditable();
  if (!editable || !props.open) {
    return null;
  }
  return <InputMappingSheetBody {...props} />;
}

function useCaptureListener(
  capturing: ActionCaptureTarget | null,
  portRoutingSnapshot: RuntimePortRoutingSnapshotV1 | null | undefined,
  onCancel: () => void,
  onCapture: (target: ActionCaptureTarget, candidate: string | GamepadSource) => void,
) {
  useEffect(() => {
    if (!capturing) { return; }
    if (capturing.device === "keyboard") {
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.isComposing) { return; }
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.code === "Escape") { onCancel(); return; }
        if (event.code) { onCapture(capturing, event.code); }
      };
      window.addEventListener("keydown", onKeyDown, true);
      return () => window.removeEventListener("keydown", onKeyDown, true);
    }
    const onCancelKey = (event: KeyboardEvent) => {
      if (event.code === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onCancelKey, true);
    const stopGamepad = startGamepadSourceCapture({
      preferredIndex: portRoutingSnapshot?.portGamepads[capturing.port] ?? null,
      onCapture: (source) => onCapture(capturing, source),
    });
    return () => {
      window.removeEventListener("keydown", onCancelKey, true);
      stopGamepad();
    };
  }, [capturing, portRoutingSnapshot, onCancel, onCapture]);
}

function InputMappingHeaderBanners({
  guestMode,
  mode,
  activePort,
  activePortRemoteOwned,
}: {
  guestMode: boolean;
  mode: InputSchemaVariant["mode"];
  activePort: PortIndex;
  activePortRemoteOwned: boolean;
}) {
  return (
    <>
      {guestMode ? (
        <p className={styles.notice} data-tone="info">
          <AppIcon name="gamepad-2" />
          <span>远程操控使用你自己的 1P 按键方案；保存后仅对你本人即时生效，不会暂停房主或影响其他玩家。</span>
        </p>
      ) : null}
      {mode === "RAW_KEYBOARD_WITH_PAD" ? (
        <p className={styles.notice} data-tone="warn">
          <AppIcon name="warning" />
          <span>此核心需保留原始电脑键盘直通，当前仅支持自定义手柄按键与物理手柄端口分配。</span>
        </p>
      ) : null}
      {mode === "GAMEPAD_ONLY" ? (
        <p className={styles.notice} data-tone="info">
          <AppIcon name="gamepad-2" />
          <span>此独立 Web 核心当前仅支持自定义手柄按键，键盘沿用游戏内置键位。</span>
        </p>
      ) : null}
      {activePortRemoteOwned ? (
        <p className={styles.notice} data-tone="info">
          <AppIcon name="gamepad-2" />
          <span>{`${activePort + 1}P 当前由联机好友操控。此处保存的键位仅用于你本机游玩，不会覆盖好友的自定义键位。`}</span>
        </p>
      ) : null}
    </>
  );
}

function InputMappingTabs({
  availableScopes,
  scope,
  effective,
  pendingScope,
  effectiveMaxPorts,
  activePort,
  remoteOwnedPorts,
  schema,
  initialResolved,
  draft,
  device,
  onScopeSelect,
  onConfirmScopeSwitch,
  onCancelScopeSwitch,
  onSelectPort,
  onSelectDevice,
}: {
  availableScopes: readonly InputProfileScope[];
  scope: InputProfileScope;
  effective: EffectiveInputProfiles | null;
  pendingScope: InputProfileScope | null;
  effectiveMaxPorts: number;
  activePort: PortIndex;
  remoteOwnedPorts: readonly number[];
  schema: InputSchemaVariant;
  initialResolved: ResolvedInputBindings;
  draft: ResolvedInputBindings;
  device: InputDeviceKind;
  onScopeSelect: (next: InputProfileScope) => void;
  onConfirmScopeSwitch: () => void;
  onCancelScopeSwitch: () => void;
  onSelectPort: (port: PortIndex) => void;
  onSelectDevice: (next: InputDeviceKind) => void;
}) {
  return (
    <>
      {availableScopes.length > 1 ? (
        <div className={styles.segmented} role="tablist" aria-label="生效层级">
          {availableScopes.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={scope === item}
              className={styles.segTab}
              onClick={() => onScopeSelect(item)}
            >
              <span>{SCOPE_LABELS[item]}</span>
              {effective?.[item] ? <i className={styles.dot} aria-hidden="true" /> : null}
            </button>
          ))}
        </div>
      ) : null}

      {pendingScope ? (
        <div className={styles.switchGuard} role="alert">
          <span>{`当前「${SCOPE_LABELS[scope]}」有未保存修改，切换到「${SCOPE_LABELS[pendingScope]}」将放弃草稿？`}</span>
          <div className={styles.switchGuardActions}>
            <button type="button" className="button" onClick={onConfirmScopeSwitch}>放弃并切换</button>
            <button type="button" className="button secondary" onClick={onCancelScopeSwitch}>继续编辑</button>
          </div>
        </div>
      ) : null}

      {effectiveMaxPorts > 1 ? (
        <div className={styles.segmented} role="tablist" aria-label="玩家端口">
          {ALL_PORTS.slice(0, effectiveMaxPorts).map((port) => (
            <button
              key={port}
              type="button"
              role="tab"
              aria-selected={activePort === port}
              className={styles.segTab}
              onClick={() => onSelectPort(port)}
            >
              <span>{`${port + 1}P`}</span>
              {isPortDirty(schema, initialResolved, draft, port) ? (
                <i className={styles.dirtyDot} aria-label="有未保存修改" />
              ) : null}
              {remoteOwnedPorts.includes(port) ? <span className={styles.remoteBadge}>远端</span> : null}
            </button>
          ))}
        </div>
      ) : null}

      {schema.mode === "STANDARD_PAD" ? (
        <div className={styles.segmented} role="tablist" aria-label="输入设备">
          <button
            type="button"
            role="tab"
            aria-selected={device === "keyboard"}
            className={styles.segTab}
            onClick={() => onSelectDevice("keyboard")}
          >
            <AppIcon name="keyboard" />
            <span>键盘</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={device === "gamepad"}
            className={styles.segTab}
            onClick={() => onSelectDevice("gamepad")}
          >
            <AppIcon name="gamepad-2" />
            <span>手柄</span>
          </button>
        </div>
      ) : null}
    </>
  );
}

function InputMappingFooter({
  hasExisting,
  dirty,
  saving,
  canSave,
  onReset,
  onDiscard,
  onSave,
}: {
  hasExisting: boolean;
  dirty: boolean;
  saving: boolean;
  canSave: boolean;
  onReset: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  return (
    <div className={styles.footerRow}>
      <div className={styles.footerGroup}>
        {hasExisting ? (
          <button type="button" className="button secondary" disabled={saving} onClick={onReset}>
            重置当前层
          </button>
        ) : null}
        {dirty ? (
          <button type="button" className="button secondary" disabled={saving} onClick={onDiscard}>
            放弃修改
          </button>
        ) : null}
      </div>
      <button type="button" className="button" disabled={!canSave} onClick={onSave}>
        {saving ? "正在保存…" : "保存并生效"}
      </button>
    </div>
  );
}

function useInputMappingPersistence({
  schema,
  scope,
  scopeKey,
  effective,
  baseResolved,
  draft,
  onProfilesChanged,
  onSaved,
}: {
  schema: InputSchemaVariant;
  scope: InputProfileScope;
  scopeKey: string;
  effective: EffectiveInputProfiles | null;
  baseResolved: ResolvedInputBindings;
  draft: ResolvedInputBindings;
  onProfilesChanged: (next: EffectiveInputProfiles) => void;
  onSaved: () => void;
}) {
  const { notify } = useToast();
  const [saving, setSaving] = useState(false);
  const existingProfile = effective?.[scope];

  async function save() {
    if (!scopeKey || saving) { return; }
    setSaving(true);
    try {
      const sparse = buildSparseLayerBindings(schema, baseResolved, draft, existingProfile?.bindings);
      const saved = await upsertInputProfile(scope, scopeKey, sparse, existingProfile?.version);
      onSaved();
      onProfilesChanged({ ...(effective ?? {}), [scope]: saved });
      notify({ tone: "good", message: `已保存「${SCOPE_LABELS[scope]}」按键方案并生效。` });
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "保存按键方案失败。" });
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    if (!scopeKey || saving) { return; }
    setSaving(true);
    try {
      await deleteInputProfile(scope, scopeKey, "bindings");
      const nextEffective: EffectiveInputProfiles = { ...(effective ?? {}) };
      if (existingProfile && hasTouchControlOverrides(existingProfile)) {
        nextEffective[scope] = {
          ...existingProfile,
          bindings: { ports: {} },
          version: existingProfile.version + 1,
        };
      } else {
        delete nextEffective[scope];
      }
      onSaved();
      onProfilesChanged(nextEffective);
      notify({ tone: "good", message: `已重置「${SCOPE_LABELS[scope]}」方案，恢复继承上级配置。` });
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "重置按键方案失败。" });
    } finally {
      setSaving(false);
    }
  }

  return { saving, existingProfile, save, reset };
}

function resolveInitialScope(
  availableScopes: readonly InputProfileScope[],
  defaultScope?: InputProfileScope,
): InputProfileScope {
  if (defaultScope && availableScopes.includes(defaultScope)) { return defaultScope; }
  return availableScopes[0] ?? "global";
}

function effectiveSnapshotKey(scope: InputProfileScope, effective: EffectiveInputProfiles | null): string {
  const g = effective?.global?.version ?? 0;
  const c = effective?.core?.version ?? 0;
  const m = effective?.game?.version ?? 0;
  return `${scope}:${g}:${c}:${m}`;
}

function buildPendingConflict(
  schema: InputSchemaVariant,
  target: ActionCaptureTarget,
  candidate: string | GamepadSource,
  conflicts: BindingConflict[],
): PendingConflict {
  const actionSpec = schema.actions.find((item) => item.id === target.actionId);
  const inputLabel = target.device === "keyboard"
    ? formatKeyCode(candidate as string)
    : formatGamepadSource(candidate as GamepadSource);
  return { target, candidate, inputLabel, targetActionLabel: actionSpec?.label ?? target.actionId, conflicts };
}

function useInputMappingDraft(props: InputMappingSheetProps) {
  const { schema, effective, availableScopes, defaultScope, coreId, gameId, guestMode = false, portRoutingSnapshot, onProfilesChanged } = props;
  const { notify } = useToast();
  const [scope, setScope] = useState<InputProfileScope>(() => resolveInitialScope(availableScopes, defaultScope));
  const [pendingScope, setPendingScope] = useState<InputProfileScope | null>(null);
  const [rawPort, setRawPort] = useState<PortIndex>(0);
  const [rawDevice, setRawDevice] = useState<InputDeviceKind>(schema.mode === "STANDARD_PAD" ? "keyboard" : "gamepad");
  const [capturing, setCapturing] = useState<ActionCaptureTarget | null>(null);
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null);

  const effectiveMaxPorts = guestMode ? 1 : schema.maxLocalPorts;
  const activePort: PortIndex = rawPort >= effectiveMaxPorts ? 0 : rawPort;
  const device: InputDeviceKind = schema.mode === "STANDARD_PAD" ? rawDevice : "gamepad";
  const baseResolved = useMemo(() => resolveBaseBindingsForScope(schema, effective, scope), [schema, effective, scope]);
  const initialResolved = useMemo(() => resolveEffectiveBindings(schema, effective, scope), [schema, effective, scope]);
  const snapshotKey = effectiveSnapshotKey(scope, effective);
  const [draftState, setDraftState] = useState<{ key: string; bindings: ResolvedInputBindings } | null>(null);
  const draft = draftState?.key === snapshotKey ? draftState.bindings : initialResolved;

  const updateDraft = useCallback(
    (updater: (prev: ResolvedInputBindings) => ResolvedInputBindings) => {
      setDraftState((prev) => ({
        key: snapshotKey,
        bindings: updater(prev?.key === snapshotKey ? prev.bindings : initialResolved),
      }));
    },
    [snapshotKey, initialResolved],
  );

  const dirty = useMemo(() => isDraftDirty(schema, initialResolved, draft), [schema, initialResolved, draft]);
  const scopeKey = resolveScopeKey(scope, coreId, gameId);
  const persistence = useInputMappingPersistence({
    schema, scope, scopeKey, effective, baseResolved, draft, onProfilesChanged, onSaved: () => setDraftState(null),
  });

  const handleCapturedInput = useCallback(
    (target: ActionCaptureTarget, candidate: string | GamepadSource) => {
      setCapturing(null);
      const check = detectBindingConflicts(schema, draft, target.device, target.port, target.actionId, candidate, effectiveMaxPorts);
      if (check.kind === "reserved") { notify({ tone: "warn", message: check.reason }); return; }
      if (check.kind === "conflicts") {
        setPendingConflict(buildPendingConflict(schema, target, candidate, check.conflicts));
        return;
      }
      updateDraft((prev) => applyBindingCommit(prev, scope, target, candidate, []));
    },
    [schema, draft, effectiveMaxPorts, notify, updateDraft, scope],
  );

  const cancelCapture = useCallback(() => setCapturing(null), []);
  useCaptureListener(capturing, portRoutingSnapshot, cancelCapture, handleCapturedInput);

  return {
    scope, setScope, pendingScope, setPendingScope, activePort, setRawPort, device, setRawDevice,
    capturing, setCapturing, pendingConflict, setPendingConflict, effectiveMaxPorts, baseResolved,
    initialResolved, draft, setDraftState, updateDraft, dirty, scopeKey, persistence, notify,
  };
}

function InputMappingConflictLayer({
  pending,
  onResolve,
  onCancel,
}: {
  pending: PendingConflict | null;
  onResolve: (clear: boolean) => void;
  onCancel: () => void;
}) {
  if (!pending) { return null; }
  return (
    <InputMappingConflictDialog
      open
      inputLabel={pending.inputLabel}
      targetPortLabel={`${pending.target.port + 1}P`}
      targetActionLabel={pending.targetActionLabel}
      conflicts={pending.conflicts}
      onClearAndBind={() => onResolve(true)}
      onKeepBoth={() => onResolve(false)}
      onCancel={onCancel}
    />
  );
}

function InputMappingSheetBody(props: InputMappingSheetProps) {
  const {
    open, onClose, title = "自定义按键", subtitle, schema, effective, availableScopes,
    guestMode = false, remoteOwnedPorts = [], portRouting, portRoutingSnapshot, onPortRoutingChange, returnFocusRef,
  } = props;
  const state = useInputMappingDraft(props);
  const groupedActions = useMemo(() => groupSchemaActions(schema.actions), [schema.actions]);
  const activePortRemoteOwned = remoteOwnedPorts.includes(state.activePort);
  const showRoutingBar = state.device === "gamepad" && !guestMode && Boolean(portRouting && onPortRoutingChange);

  function selectScope(next: InputProfileScope) {
    if (next === state.scope) { return; }
    if (state.dirty) { state.setPendingScope(next); } else { state.setScope(next); state.setCapturing(null); }
  }

  function confirmScopeSwitch() {
    if (!state.pendingScope) { return; }
    state.setScope(state.pendingScope);
    state.setDraftState(null);
    state.setPendingScope(null);
    state.setCapturing(null);
  }

  function resolveConflict(clear: boolean) {
    const current = state.pendingConflict;
    if (current) {
      const toClear = clear ? current.conflicts : [];
      state.updateDraft((prev) => applyBindingCommit(prev, state.scope, current.target, current.candidate, toClear));
    }
    state.setPendingConflict(null);
  }

  const copyP1Action = state.activePort > 0
    ? () => {
        state.updateDraft((prev) => copyP1GamepadBindings(prev, schema, state.scope, state.activePort));
        state.notify({ tone: "good", message: `已复制 1P 手柄布局到 ${state.activePort + 1}P，点击「保存并生效」持久化。` });
      }
    : undefined;

  return (
    <>
      <ResponsiveSheet
        open={open}
        title={title}
        description={subtitle}
        placement="right"
        onClose={onClose}
        returnFocusRef={returnFocusRef}
        footer={
          <InputMappingFooter
            hasExisting={Boolean(state.persistence.existingProfile && (hasCustomizedBindings(state.persistence.existingProfile) || !hasTouchControlOverrides(state.persistence.existingProfile)))}
            dirty={state.dirty} saving={state.persistence.saving}
            canSave={state.dirty && !state.persistence.saving && Boolean(state.scopeKey)}
            onReset={() => void state.persistence.reset()} onDiscard={() => state.setDraftState(null)}
            onSave={() => void state.persistence.save()}
          />
        }
      >
        <div className={styles.body}>
          <InputMappingTabs
            availableScopes={availableScopes} scope={state.scope} effective={effective} pendingScope={state.pendingScope}
            effectiveMaxPorts={state.effectiveMaxPorts} activePort={state.activePort} remoteOwnedPorts={remoteOwnedPorts}
            schema={schema} initialResolved={state.initialResolved} draft={state.draft} device={state.device}
            onScopeSelect={selectScope} onConfirmScopeSwitch={confirmScopeSwitch}
            onCancelScopeSwitch={() => state.setPendingScope(null)}
            onSelectPort={(port) => { state.setRawPort(port); state.setCapturing(null); }}
            onSelectDevice={(next) => { state.setRawDevice(next); state.setCapturing(null); }}
          />
          <InputMappingHeaderBanners
            guestMode={guestMode} mode={schema.mode} activePort={state.activePort} activePortRemoteOwned={activePortRemoteOwned}
          />
          {showRoutingBar ? (
            <InputMappingPortRoutingBar
              activePort={state.activePort} routing={portRouting!} snapshot={portRoutingSnapshot ?? null}
              remoteOwned={activePortRemoteOwned} onRoutingChange={onPortRoutingChange!}
              onCopyP1Gamepad={copyP1Action}
              onNotify={(message) => state.notify({ tone: "good", message })}
            />
          ) : null}
          <InputMappingActionList
            groupedActions={groupedActions} draft={state.draft} activePort={state.activePort} device={state.device}
            scope={state.scope} capturing={state.capturing} onToggleCapture={state.setCapturing}
            onRemoveBinding={(p, a, k, idx) => state.updateDraft((prev) => removeActionBinding(prev, state.scope, p, a, k, idx))}
            onRevertAction={(p, a, k) => state.updateDraft((prev) => revertActionBinding(prev, state.baseResolved, p, a, k))}
          />
        </div>
      </ResponsiveSheet>

      <InputMappingConflictLayer
        pending={state.pendingConflict}
        onResolve={resolveConflict}
        onCancel={() => state.setPendingConflict(null)}
      />
    </>
  );
}
