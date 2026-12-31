"use client";
import type { RefObject } from "react";
import type { Schema } from "@/lib/api/types";
import { ManualCopyLinkDialog } from "@/components/share-game-link";
import { InputMappingSheet } from "@/features/input-profiles/input-mapping-sheet";
import type { RuntimePortRoutingSnapshotV1 } from "@/features/input-profiles/types";
import { HostRoomBridge, type usePlayerHostRoom } from "@/features/rooms/host-room-bridge";
import type { ContentLoading } from "./content-loading";
import { GameEditorPanel } from "./game-editor-panel";
import { PlayerDebugPanel } from "./player-debug-panel";
import { PlayerExitDialog } from "./player-exit-dialog";
import type { PlayerHostNetworkTracker } from "./player-network-debug";
import { PlayerSaveChoice } from "./player-save-choice";
import { EmulatorSettingsLayer, type EmulatorSettingsCapabilities } from "./player-settings";
import { PlayerStickRestartDialog, type usePlayerStickRestart } from "./player-stick-restart";
import type { LaunchEnvelopeV1, PlayerRuntimeV1 } from "./runtime/contract";
import type { usePlayerEditor } from "./use-player-editor";
import type { usePlayerExit } from "./use-player-exit";
import type { usePlayerHud } from "./use-player-hud";
import type { usePlayerInputProfiles } from "./use-player-input-profiles";
import type { usePlayerSelfExit } from "./use-player-self-exit";
import type { usePlayerSession } from "./use-player-session";
import type { usePlayerSettings } from "./use-player-settings";
import type { usePlayerVolume } from "./use-player-volume";
import type { useSaveSession } from "./use-save-session";

export function PlayerSecondaryOverlays({
  run, ownerId, envelope, runtime, state, mobile, immersive, native, availability, saves, debugOpen,
  hostNetwork, networkWaiting, contentLoading, settings, volume, toggleMute, hud, saveChoice, setSaveChoice,
  moreButtonRef, inputProfiles, routingSnapshot, canEditInput, openInputMapping, restoreGameFocus, stick,
  editor, exit, ended, hostRoom, shareFallbackUrl, onCloseShareFallback, resumeFromSurface,
}: {
  run: Schema<"Run">;
  ownerId: string;
  envelope: LaunchEnvelopeV1;
  runtime: RefObject<PlayerRuntimeV1 | null>;
  state: ReturnType<typeof usePlayerSession>["state"];
  mobile: boolean;
  immersive: boolean;
  native: boolean;
  availability: ReturnType<typeof usePlayerSession>["availability"];
  saves: ReturnType<typeof useSaveSession>;
  debugOpen: boolean;
  hostNetwork: RefObject<PlayerHostNetworkTracker | null>;
  networkWaiting: boolean;
  contentLoading: ContentLoading;
  settings: ReturnType<typeof usePlayerSettings>;
  volume: ReturnType<typeof usePlayerVolume>;
  toggleMute: () => void;
  hud: ReturnType<typeof usePlayerHud>;
  saveChoice: boolean;
  setSaveChoice: (v: boolean) => void;
  moreButtonRef: RefObject<HTMLButtonElement | null>;
  inputProfiles: ReturnType<typeof usePlayerInputProfiles>;
  routingSnapshot: RuntimePortRoutingSnapshotV1 | null;
  canEditInput: boolean;
  openInputMapping: () => void;
  restoreGameFocus: () => void;
  stick: ReturnType<typeof usePlayerStickRestart>;
  editor: ReturnType<typeof usePlayerEditor>;
  exit: ReturnType<typeof usePlayerExit>;
  ended: ReturnType<ReturnType<typeof usePlayerSelfExit>["resolveEnded"]>;
  hostRoom: ReturnType<typeof usePlayerHostRoom>;
  shareFallbackUrl: string | null;
  onCloseShareFallback: () => void;
  resumeFromSurface: () => void;
}) {
  return (
    <>
      <PlayerDebugPanel
        open={debugOpen}
        runtime={runtime}
        envelope={envelope}
        state={state}
        volume={volume.volume}
        hostNetwork={hostNetwork}
        networkWaiting={networkWaiting}
        saveDiagnostics={{
          native,
          purpose: run.purpose === "review" ? "review" : "play",
          contentLoading,
          availability,
          busy: saves.busy,
          background: saves.background,
          scheduled: saves.scheduled,
          hasDraft: Boolean(saves.draft),
          statusText: saves.status,
          syncMetrics: saves.syncMetrics,
        }}
      />
      <EmulatorSettingsLayer
        open={settings.open}
        mobile={mobile}
        capabilities={envelope.runtime.capabilities}
        volume={volume.volume}
        muted={volume.volume === 0}
        renderingMode={settings.mode}
        renderResolution={settings.renderResolution}
        onHold={hud.show}
        onVolume={volume.change}
        onMute={toggleMute}
        onCustomControls={canEditInput ? openInputMapping : undefined}
        onRenderingMode={(value) => void settings.changeVideo(value)}
        onRenderResolution={(value) => void settings.changeRenderResolution(value)}
        onOpenPanel={settings.navigate}
        onClose={() => settings.navigate("close")}
      />
      <PlayerSaveChoice
        open={saveChoice}
        save={saves.currentSave}
        onClose={() => setSaveChoice(false)}
        onSelect={(save) => {
          setSaveChoice(false);
          const instance = runtime.current;
          if (instance && ["RUNNING", "PAUSED"].includes(instance.getState())) {
            void saves.capture(instance, "CAPTURE", save);
          }
        }}
      />
      {inputProfiles.schema ? (
        <InputMappingSheet
          open={inputProfiles.open}
          onClose={() => {
            inputProfiles.close();
            if (hostRoom.active) { restoreGameFocus(); }
            else { resumeFromSurface(); }
          }}
          title="自定义按键"
          subtitle={`${inputProfiles.coreName} · ${envelope.session.title}`}
          schema={inputProfiles.schema}
          effective={inputProfiles.effective}
          availableScopes={["game", "core", "global"]}
          defaultScope="game"
          coreId={envelope.runtime.coreId}
          gameId={run.gameId}
          remoteOwnedPorts={inputProfiles.remoteOwnedPorts}
          portRouting={inputProfiles.portRouting}
          portRoutingSnapshot={routingSnapshot}
          onPortRoutingChange={inputProfiles.handlePortRoutingChange}
          onProfilesChanged={inputProfiles.setEffective}
          returnFocusRef={moreButtonRef}
        />
      ) : null}
      <PlayerStickRestartDialog
        {...stick.dialog}
        onContinue={() => { stick.dialog.onContinue(); resumeFromSurface(); }}
      />
      <ManualCopyLinkDialog url={shareFallbackUrl} onClose={onCloseShareFallback} />
      {!editor.open ? (
        <PlayerExitDialog
          immersive={immersive}
          native={native}
          available={availability.available}
          draft={!!saves.draft}
          ended={state === "EXITED"}
          endedMessage={ended.endedMessage}
          controller={exit}
          onGameEditor={editor.editor ? () => void editor.show() : undefined}
          emulatorSettings={immersiveSettings(immersive, envelope.runtime.capabilities, volume.volume, settings, volume.change, toggleMute)}
          onRestart={ended.onRestart}
        />
      ) : null}
      {editor.open && editor.editor ? (
        <GameEditorPanel editor={editor.editor} immersive={immersive} native={native} onClose={editor.close} />
      ) : null}
      <HostRoomBridge
        roomId={hostRoom.roomId}
        currentUserId={ownerId}
        runtime={runtime.current}
        runtimeState={state}
        videoMode={settings.mode}
        open={hostRoom.open}
        onClosePanel={() => { hostRoom.closePanel(); restoreGameFocus(); }}
        onRoomClosed={hostRoom.onRoomClosed}
        onRemotePortsChange={inputProfiles.handleRemotePortsChange}
      />
    </>
  );
}

function immersiveSettings(
  immersive: boolean,
  capabilities: EmulatorSettingsCapabilities,
  volume: number,
  settings: ReturnType<typeof usePlayerSettings>,
  onVolume: (value: number) => void,
  onMute: () => void,
) {
  if (!immersive) { return undefined; }
  return {
    capabilities,
    volume,
    muted: volume === 0,
    renderingMode: settings.mode,
    renderResolution: settings.renderResolution,
    onVolume,
    onMute,
    onRenderingMode: (value: Parameters<typeof settings.changeVideo>[0]) => void settings.changeVideo(value),
    onRenderResolution: (value: Parameters<typeof settings.changeRenderResolution>[0]) => void settings.changeRenderResolution(value),
  };
}
