"use client";
import { useRef, useState } from "react";
import { AppIcon, type AppIconName } from "@/components/app-icon";
import { BrandMark } from "@/components/brand-mark";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useModalFocus } from "@/components/modal-focus";
import { HelpButton } from "@/features/immersive/immersive-chrome";
import { ImmersivePlayerSettings, type ImmersiveEmulatorSettingsProps } from "./immersive-player-settings";
import { hasImmersiveEmulatorSettings } from "./player-settings";
import type { usePlayerExit } from "./use-player-exit";

type Props = {
  immersive: boolean;
  native: boolean;
  available: boolean;
  draft: boolean;
  ended?: boolean;
  endedMessage?: string;
  controller: ReturnType<typeof usePlayerExit>;
  onGameEditor?: () => void;
  emulatorSettings?: ImmersiveEmulatorSettingsProps;
  // Present when the game ended itself cleanly and can restart in place.
  onRestart?: () => void;
};
const endedDescription = "游戏已自行结束，结束时写入的数据已同步到存档。可以从这份存档重新启动游戏，或退出游戏返回。";
const noop = () => {};
export function PlayerExitDialog(props: Props) {
  const { immersive, native, available, draft, controller, onRestart } = props;
  if (props.ended || onRestart) {
    return renderEndedDialog(props);
  }
  const description = exitDescription(props);
  const saveLabel = draft ? "重试同步存档" : saveActionLabel(native, controller.saveState);
  const disabled = !draft && (!available || (!native && controller.saveState === "saved"));
  return immersive ? <ImmersivePlayerMenu onGameEditor={props.onGameEditor} emulatorSettings={props.emulatorSettings} open={controller.open} busy={controller.busy} description={immersiveDescription(props)} saveLabel={saveLabel} saveDisabled={disabled} onCancel={() => void controller.cancel()} onSave={() => void controller.save()} onExit={() => void controller.confirm()} /> : <ConfirmDialog open={controller.open} title="退出游戏？" description={draft ? "当前仍有未同步的存档草稿。" : native ? "退出前将检查游戏内存档的同步状态。" : "直接退出不会创建存档；如需保留当前位置，请先创建存档。"} confirmLabel="退出游戏" tone="danger" leadingLabel={saveLabel} leadingDisabled={disabled} leadingBusy={controller.busy} leadingBusyLabel={native ? "正在同步…" : "正在保存…"} onLeading={() => void controller.save()} onCancel={() => void controller.cancel()} onConfirm={() => void controller.confirm()} interactionDisabled={controller.busy}><span>{description}</span></ConfirmDialog>;
}
function renderEndedDialog(props: Props) {
  const { immersive, draft, controller, onRestart, endedMessage } = props;
  if (onRestart) {
    const message = endedMessage ?? endedDescription;
    return immersive
      ? <ImmersivePlayerMenu ended hideCancel onGameEditor={undefined} open={controller.open} busy={controller.busy} description={message} saveLabel="重新启动游戏" saveDisabled={false} onCancel={noop} onSave={onRestart} onExit={() => void controller.confirm()} />
      : <ConfirmDialog open={controller.open} title="游戏已结束" description="可以重新启动游戏继续游玩。" confirmLabel="退出游戏" tone="danger" leadingLabel="重新启动游戏" leadingBusy={controller.busy} hideCancel onLeading={onRestart} onCancel={noop} onConfirm={() => void controller.confirm()} interactionDisabled={controller.busy}><span>{message}</span></ConfirmDialog>;
  }
  if (draft) {
    const description = exitDescription(props);
    return immersive
      ? <ImmersivePlayerMenu ended hideCancel onGameEditor={undefined} open={controller.open} busy={controller.busy} description={description} saveLabel="重试同步存档" saveDisabled={false} onCancel={noop} onSave={() => void controller.save()} onExit={() => void controller.confirm()} />
      : <ConfirmDialog open={controller.open} title="游戏已结束" description="当前仍有未同步的存档草稿。" confirmLabel="退出游戏" tone="danger" leadingLabel="重试同步存档" leadingBusy={controller.busy} leadingBusyLabel="正在同步…" onLeading={() => void controller.save()} onCancel={() => void controller.cancel()} onConfirm={() => void controller.confirm()} interactionDisabled={controller.busy}><span>{description}</span></ConfirmDialog>;
  }
  const message = endedMessage ?? "游戏已自行结束，请退出返回。";
  return immersive
    ? <ImmersivePlayerMenu ended hideCancel hideSave onGameEditor={undefined} open={controller.open} busy={controller.busy} description={message} saveLabel="" saveDisabled onCancel={noop} onSave={noop} onExit={() => void controller.confirm()} />
    : <ConfirmDialog open={controller.open} title="游戏已结束" description="当前游戏运行已结束。" confirmLabel="退出游戏" tone="danger" hideCancel onCancel={noop} onConfirm={() => void controller.confirm()} interactionDisabled={controller.busy}><span>{message}</span></ConfirmDialog>;
}
function exitDescription({ draft, native, available, controller }: Props) {
  if (draft) { return "存档尚未同步。退出后草稿会保留在这个浏览器，可在我的存档中重新同步或导出。"; }
  if (native && controller.saveState === "error") { return "游戏已写入的数据未能同步。可重试同步；再次选择退出游戏将结束本次游戏，未导出的数据可能丢失。"; }
  if (native) { return "请先在游戏中执行保存。平台仅同步游戏已写入的数据，不保存当前画面的即时进度；退出前会检查同步状态。"; }
  if (!available && controller.saveState !== "saved") { return "当前无法创建存档，退出将结束本次游玩。"; }
  return "只有点击“创建存档”才会保存当前位置；直接退出只结束本次游戏，未保存的进度不会保留。";
}

type MenuAction = { id: string; label: string; icon: AppIconName; disabled: boolean; tone?: "danger"; onClick: () => void };

function ImmersivePlayerMenu({
  open, busy, description, saveLabel, saveDisabled, ended = false, hideCancel = false, hideSave = false, onCancel, onSave, onExit, onGameEditor, emulatorSettings,
}: {
  onGameEditor?: () => void;
  emulatorSettings?: ImmersiveEmulatorSettingsProps;
  open: boolean;
  busy: boolean;
  description: string;
  saveLabel: string;
  saveDisabled: boolean;
  ended?: boolean;
  hideCancel?: boolean;
  hideSave?: boolean;
  onCancel: () => void;
  onSave: () => void;
  onExit: () => void;
}) {
  const [subview, setSubview] = useState<"menu" | "settings">("menu");
  const canOpenSettings = Boolean(emulatorSettings && hasImmersiveEmulatorSettings(emulatorSettings.capabilities));
  const showSettings = open && canOpenSettings && subview === "settings";

  if (!open) { return null; }
  return (
    <div className="immersive-player-overlay">
      {showSettings && emulatorSettings ? (
        <ImmersivePlayerSettings settings={emulatorSettings} onBack={() => setSubview("menu")} />
      ) : (
        <ImmersiveMainMenu
          busy={busy}
          description={description}
          saveLabel={saveLabel}
          saveDisabled={saveDisabled}
          ended={ended}
          hideCancel={hideCancel}
          hideSave={hideSave}
          onCancel={() => { setSubview("menu"); onCancel(); }}
          onSave={onSave}
          onExit={() => { setSubview("menu"); onExit(); }}
          onSettings={canOpenSettings ? () => setSubview("settings") : undefined}
          onGameEditor={onGameEditor}
        />
      )}
    </div>
  );
}

function buildImmersiveActions({
  ended, hideCancel, hideSave, saveLabel, saveDisabled, onCancel, onSave, onExit, onSettings, onGameEditor,
}: {
  ended: boolean;
  hideCancel: boolean;
  hideSave: boolean;
  saveLabel: string;
  saveDisabled: boolean;
  onCancel: () => void;
  onSave: () => void;
  onExit: () => void;
  onSettings?: () => void;
  onGameEditor?: () => void;
}): MenuAction[] {
  // Keep 取消 (0) -> 存档 (1) -> 退出游戏 (2) order stable for controller muscle memory & E2E.
  const actions: MenuAction[] = [];
  if (!hideCancel) { actions.push({ id: "cancel", label: "取消", icon: "play", disabled: false, onClick: onCancel }); }
  if (!hideSave) { actions.push({ id: "save", label: saveLabel, icon: ended && saveLabel === "重新启动游戏" ? "play" : "save", disabled: saveDisabled, onClick: onSave }); }
  actions.push({ id: "exit", label: "退出游戏", icon: "log-out", disabled: false, tone: "danger", onClick: onExit });
  if (onSettings) { actions.push({ id: "settings", label: "模拟器设置", icon: "settings", disabled: false, onClick: onSettings }); }
  if (onGameEditor) { actions.push({ id: "editor", label: "游戏修改", icon: "chip", disabled: false, onClick: onGameEditor }); }
  return actions;
}

function ImmersiveMainMenu({
  busy, description, saveLabel, saveDisabled, ended, hideCancel, hideSave, onCancel, onSave, onExit, onSettings, onGameEditor,
}: {
  busy: boolean;
  description: string;
  saveLabel: string;
  saveDisabled: boolean;
  ended: boolean;
  hideCancel: boolean;
  hideSave: boolean;
  onCancel: () => void;
  onSave: () => void;
  onExit: () => void;
  onSettings?: () => void;
  onGameEditor?: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const initial = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState(0);
  useModalFocus({ open: true, locked: busy, panel, initial, onCancel: hideCancel ? noop : onCancel });
  const actions = buildImmersiveActions({ ended, hideCancel, hideSave, saveLabel, saveDisabled, onCancel, onSave, onExit, onSettings, onGameEditor });

  return (
    <section
      ref={panel}
      className={`immersive-player-panel${actions.length >= 4 ? " has-extra-actions" : ""}${actions.length >= 5 ? " has-five-actions" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="immersive-player-title"
      aria-describedby="immersive-player-description"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) { return; }
        event.preventDefault();
        const choices = [...(panel.current?.querySelectorAll<HTMLButtonElement>(".immersive-player-actions button:not(:disabled)") ?? [])];
        if (!choices.length) { return; }
        const index = choices.indexOf(document.activeElement as HTMLButtonElement);
        const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
        choices[(index + step + choices.length) % choices.length]?.focus();
      }}
    >
      <header className="immersive-overlay-header">
        <BrandMark className="immersive-overlay-brand" />
        <div className="immersive-overlay-copy">
          <p className="immersive-player-eyebrow">{ended ? "游戏已结束" : "游戏已暂停"}</p>
          <h1 id="immersive-player-title">{ended ? "游戏已结束" : "游戏菜单"}</h1>
        </div>
        <span className="immersive-overlay-badge" aria-hidden="true">RETROM</span>
      </header>
      <p id="immersive-player-description" className="immersive-player-desc">{description}</p>
      <div className="immersive-player-actions">
        {actions.map((action, index) => (
          <button
            key={action.id}
            ref={index === 0 ? initial : undefined}
            type="button"
            className={selected === index ? "is-selected" : ""}
            data-tone={action.tone}
            disabled={busy || action.disabled}
            onFocus={() => setSelected(index)}
            onClick={action.onClick}
          >
            <AppIcon className="immersive-action-icon" name={action.icon} />
            <span>{action.label}</span>
          </button>
        ))}
      </div>
      <footer className="immersive-overlay-footer">
        <span><HelpButton button="horizontal" />选择</span>
        <span><HelpButton button="A" />确认</span>
        {hideCancel ? null : <span><HelpButton button="B" />返回游戏</span>}
      </footer>
    </section>
  );
}

function saveActionLabel(native: boolean, state: "idle" | "saved" | "error") {
  if (native) { return state === "saved" ? "已同步存档" : state === "error" ? "重试同步存档" : "同步存档"; }
  return state === "saved" ? "已创建存档" : state === "error" ? "重试创建存档" : "创建存档";
}

function immersiveDescription(props: Props) {
  return !props.native && !props.draft && props.available ? "可以在这里创建存档；退出游戏不会自动保存当前进度。" : exitDescription(props);
}
