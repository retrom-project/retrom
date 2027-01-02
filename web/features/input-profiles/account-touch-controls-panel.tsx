"use client";
import { useMemo, useState } from "react";
import { useToast } from "@/components/toast-provider";
import { StatusBadge } from "@/components/ui";
import { resolveCoreDisplayName } from "@/lib/runtime-catalog";
import type { Schema } from "@/lib/api/types";
import { deleteInputProfile, patchInputProfileExtInfo } from "./api";
import {
  DEFAULT_TOUCH_GAMEPAD_ENABLED,
  DEFAULT_TOUCH_STICK_MODE,
  hasTouchControlOverrides,
} from "./touch-controls";
import type {
  InputProfileScope,
  TouchStickMode,
  UserInputProfile,
} from "./types";
import styles from "./input-mapping-sheet.module.css";

type TriGamepadValue = "inherit" | "on" | "off";
type TriStickValue = "inherit" | TouchStickMode;
type TouchPatch = { gamepadEnabled?: boolean | null; stickMode?: TouchStickMode | null };

function toTriGamepad(value: boolean | undefined): TriGamepadValue {
  if (value === undefined) { return "inherit"; }
  return value ? "on" : "off";
}

function describeTouchSummary(
  gamepad: boolean | undefined,
  stick: TouchStickMode | undefined,
  globalGamepad: boolean,
  globalStick: TouchStickMode,
): string {
  const gpText = gamepad === undefined
    ? `虚拟手柄：跟随全局（${globalGamepad ? "显示" : "隐藏"}）`
    : `虚拟手柄：${gamepad ? "显示" : "隐藏"}`;
  const stickText = stick === undefined
    ? `摇杆：跟随全局（${globalStick === "FIXED" ? "固定" : "浮动"}）`
    : `摇杆：${stick === "FIXED" ? "固定" : "浮动"}`;
  return `${gpText} · ${stickText}`;
}

function GlobalTouchDefaults({
  globalGamepad,
  globalStick,
  disabled,
  onSave,
}: {
  globalGamepad: boolean;
  globalStick: TouchStickMode;
  disabled: boolean;
  onSave: (patch: TouchPatch, message: string) => void;
}) {
  return (
    <div className={styles.touchDefaultsGrid}>
      <label className={styles.touchField}>
        <span>默认虚拟手柄</span>
        <select
          aria-label="默认虚拟手柄"
          value={globalGamepad ? "on" : "off"}
          disabled={disabled}
          onChange={(event) => {
            const enabled = event.currentTarget.value === "on";
            onSave(
              { gamepadEnabled: enabled },
              enabled ? "全局默认已设为显示虚拟手柄。" : "全局默认已设为隐藏虚拟手柄。",
            );
          }}
        >
          <option value="on">显示（系统默认）</option>
          <option value="off">隐藏</option>
        </select>
        <small>触控设备启动游戏时的默认虚拟手柄显示状态；插入物理手柄时仍会自动临时隐藏。</small>
      </label>

      <label className={styles.touchField}>
        <span>默认摇杆模式</span>
        <select
          aria-label="默认摇杆模式"
          value={globalStick}
          disabled={disabled}
          onChange={(event) => {
            const stickMode = event.currentTarget.value as TouchStickMode;
            onSave(
              { stickMode },
              stickMode === "FIXED" ? "全局默认已设为固定摇杆。" : "全局默认已设为浮动摇杆。",
            );
          }}
        >
          <option value="FLOATING">浮动摇杆（系统默认）</option>
          <option value="FIXED">固定摇杆</option>
        </select>
        <small>浮动摇杆以落指点为中心；固定摇杆以固定圆心为准。游戏中切换无需重启。</small>
      </label>
    </div>
  );
}

function AddCoreTouchOverrideBar({
  availableCores,
  disabled,
  onAdd,
}: {
  availableCores: readonly Schema<"Core">[];
  disabled: boolean;
  onAdd: (coreId: string, gamepad: TriGamepadValue, stick: TriStickValue) => Promise<void>;
}) {
  const [coreId, setCoreId] = useState("");
  const [gamepad, setGamepad] = useState<TriGamepadValue>("off");
  const [stick, setStick] = useState<TriStickValue>("inherit");
  if (availableCores.length === 0) { return null; }

  async function submit() {
    if (!coreId || (gamepad === "inherit" && stick === "inherit")) { return; }
    await onAdd(coreId, gamepad, stick);
    setCoreId("");
    setGamepad("off");
    setStick("inherit");
  }

  return (
    <div className={styles.touchAddBar}>
      <select
        aria-label="选择要添加触控覆盖的核心"
        value={coreId}
        disabled={disabled}
        onChange={(event) => setCoreId(event.currentTarget.value)}
      >
        <option value="">选择核心添加单独覆盖…</option>
        {availableCores.map((core) => (
          <option key={core.id} value={core.id}>
            {`${core.name} (${core.id})`}
          </option>
        ))}
      </select>
      <select
        aria-label="新增核心虚拟手柄设置"
        value={gamepad}
        disabled={disabled}
        onChange={(event) => setGamepad(event.currentTarget.value as TriGamepadValue)}
      >
        <option value="inherit">虚拟手柄：跟随全局</option>
        <option value="on">虚拟手柄：显示</option>
        <option value="off">虚拟手柄：隐藏</option>
      </select>
      <select
        aria-label="新增核心摇杆模式设置"
        value={stick}
        disabled={disabled}
        onChange={(event) => setStick(event.currentTarget.value as TriStickValue)}
      >
        <option value="inherit">摇杆：跟随全局</option>
        <option value="FLOATING">摇杆：浮动</option>
        <option value="FIXED">摇杆：固定</option>
      </select>
      <button
        type="button"
        className="button secondary"
        disabled={disabled || !coreId || (gamepad === "inherit" && stick === "inherit")}
        onClick={() => void submit()}
      >
        添加覆盖
      </button>
    </div>
  );
}

function TouchOverrideRow({
  profile,
  catalog,
  globalGamepad,
  globalStick,
  busy,
  onUpdate,
  onReset,
}: {
  profile: UserInputProfile;
  catalog: Schema<"RuntimeCatalog"> | null | undefined;
  globalGamepad: boolean;
  globalStick: TouchStickMode;
  busy: boolean;
  onUpdate: (nextGamepad: TriGamepadValue, nextStick: TriStickValue) => void;
  onReset: () => void;
}) {
  const label = profile.scope === "core"
    ? `核心 · ${profile.coreName || resolveCoreDisplayName(catalog, profile.scopeKey)}`
    : `游戏 · ${profile.gameTitle || profile.scopeKey}`;
  const curGamepad = toTriGamepad(profile.extInfo?.touch?.gamepadEnabled);
  const curStick: TriStickValue = profile.extInfo?.touch?.stickMode ?? "inherit";
  return (
    <div className={styles.profileItem}>
      <div className={styles.profileMeta}>
        <strong>{label}</strong>
        <small>
          {describeTouchSummary(
            profile.extInfo?.touch?.gamepadEnabled,
            profile.extInfo?.touch?.stickMode,
            globalGamepad,
            globalStick,
          )}
        </small>
      </div>
      <div className={styles.touchRowControls}>
        <select
          aria-label={`虚拟手柄：${label}`}
          value={curGamepad}
          disabled={busy}
          onChange={(event) => onUpdate(event.currentTarget.value as TriGamepadValue, curStick)}
        >
          <option value="inherit">虚拟手柄：跟随全局</option>
          <option value="on">虚拟手柄：显示</option>
          <option value="off">虚拟手柄：隐藏</option>
        </select>
        <select
          aria-label={`摇杆模式：${label}`}
          value={curStick}
          disabled={busy}
          onChange={(event) => onUpdate(curGamepad, event.currentTarget.value as TriStickValue)}
        >
          <option value="inherit">摇杆：跟随全局</option>
          <option value="FLOATING">摇杆：浮动</option>
          <option value="FIXED">摇杆：固定</option>
        </select>
        <button type="button" className="button danger" disabled={busy} onClick={onReset}>
          重置
        </button>
      </div>
    </div>
  );
}

export function AccountTouchControlsPanel({
  profiles,
  loading,
  catalog,
  onReload,
}: {
  profiles: readonly UserInputProfile[];
  loading: boolean;
  catalog: Schema<"RuntimeCatalog"> | null | undefined;
  onReload: () => Promise<void>;
}) {
  const { notify } = useToast();
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const globalProfile = profiles.find((item) => item.scope === "global");
  const globalGamepad = globalProfile?.extInfo?.touch?.gamepadEnabled ?? DEFAULT_TOUCH_GAMEPAD_ENABLED;
  const globalStick = globalProfile?.extInfo?.touch?.stickMode ?? DEFAULT_TOUCH_STICK_MODE;
  const hasGlobalTouch = hasTouchControlOverrides(globalProfile);

  const overrideProfiles = useMemo(
    () => profiles.filter((item) => item.scope !== "global" && hasTouchControlOverrides(item)),
    [profiles],
  );

  const availableCores = useMemo(() => {
    const usedCoreIds = new Set(
      overrideProfiles.filter((item) => item.scope === "core").map((item) => item.scopeKey),
    );
    return [...(catalog?.cores ?? [])]
      .filter((core) => !usedCoreIds.has(core.id))
      .sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
  }, [catalog?.cores, overrideProfiles]);

  async function savePatch(scope: InputProfileScope, scopeKey: string, patch: TouchPatch, message: string) {
    setBusyKey(`${scope}:${scopeKey}`);
    try {
      await patchInputProfileExtInfo(scope, scopeKey, { touch: patch });
      await onReload();
      notify({ tone: "good", message });
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "保存触控偏好失败。" });
    } finally {
      setBusyKey(null);
    }
  }

  async function resetTouch(scope: InputProfileScope, scopeKey: string, message: string) {
    setBusyKey(`${scope}:${scopeKey}`);
    try {
      await deleteInputProfile(scope, scopeKey, "extInfo");
      await onReload();
      notify({ tone: "good", message });
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "重置触控偏好失败。" });
    } finally {
      setBusyKey(null);
    }
  }

  function updateOverride(profile: UserInputProfile, nextGamepad: TriGamepadValue, nextStick: TriStickValue) {
    if (nextGamepad === "inherit" && nextStick === "inherit") {
      void resetTouch(profile.scope, profile.scopeKey, "已恢复跟随全局触控偏好。");
      return;
    }
    void savePatch(
      profile.scope,
      profile.scopeKey,
      {
        gamepadEnabled: nextGamepad === "inherit" ? null : nextGamepad === "on",
        stickMode: nextStick === "inherit" ? null : nextStick,
      },
      "已更新该项触控偏好。",
    );
  }

  async function addCoreOverride(coreId: string, gamepad: TriGamepadValue, stick: TriStickValue) {
    await savePatch(
      "core",
      coreId,
      {
        ...(gamepad !== "inherit" ? { gamepadEnabled: gamepad === "on" } : {}),
        ...(stick !== "inherit" ? { stickMode: stick } : {}),
      },
      "已添加核心触控偏好。",
    );
  }

  return (
    <section className="panel account-preferences-panel" aria-label="触控与虚拟手柄偏好">
      <div className="panel-head account-panel-head">
        <div>
          <h2>触控与虚拟手柄</h2>
          <p>
            控制触控设备上的虚拟手柄显示与摇杆模式，按「全局默认 &lt; 核心方案 &lt; 游戏方案」三层继承并跨设备同步。
          </p>
        </div>
        <div className="account-panel-actions">
          {hasGlobalTouch ? (
            <button
              type="button"
              className="button secondary"
              disabled={busyKey === "global:default"}
              onClick={() => void resetTouch("global", "default", "已恢复系统默认触控偏好。")}
            >
              恢复系统默认
            </button>
          ) : (
            <StatusBadge tone="neutral">系统默认</StatusBadge>
          )}
        </div>
      </div>

      <div className={`panel-body ${styles.body}`}>
        {loading ? (
          <p className={styles.notice}>正在读取触控与虚拟手柄偏好…</p>
        ) : (
          <>
            <GlobalTouchDefaults
              globalGamepad={globalGamepad}
              globalStick={globalStick}
              disabled={busyKey === "global:default"}
              onSave={(patch, message) => void savePatch("global", "default", patch, message)}
            />
            <AddCoreTouchOverrideBar
              availableCores={availableCores}
              disabled={busyKey !== null}
              onAdd={addCoreOverride}
            />
            {overrideProfiles.length > 0 ? (
              <div className={styles.profileList}>
                {overrideProfiles.map((profile) => (
                  <TouchOverrideRow
                    key={profile.id}
                    profile={profile}
                    catalog={catalog}
                    globalGamepad={globalGamepad}
                    globalStick={globalStick}
                    busy={busyKey === `${profile.scope}:${profile.scopeKey}`}
                    onUpdate={(gp, st) => updateOverride(profile, gp, st)}
                    onReset={() => void resetTouch(profile.scope, profile.scopeKey, "已重置该项触控偏好。")}
                  />
                ))}
              </div>
            ) : (
              <p className={styles.notice}>
                尚未针对单个核心或游戏覆盖触控偏好；在播放器工具栏中切换虚拟手柄或摇杆模式会自动保存到对应核心层。
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
