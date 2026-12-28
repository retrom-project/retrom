"use client";
import type { RefObject } from "react";
import { ControlGuideSheet } from "@/components/control-guide-sheet";
import { useEffectiveInputProfile } from "@/features/input-profiles/api";
import { InputMappingSheet } from "@/features/input-profiles/input-mapping-sheet";
import { applyResolvedBindingsToGuide, resolveInputSchema } from "@/features/input-profiles/merge";
import type { Schema } from "@/lib/api/types";

export function useGuestInputConfig(
  catalogData: Schema<"RuntimeCatalog"> | null,
  room: Schema<"Room"> | null,
  isHost: boolean,
  inputEditable: boolean,
) {
  const schema = resolveInputSchema(catalogData, {
    coreId: room?.coreId ?? "",
    targetId: room?.frozenContext.targetId,
  });
  const profiles = useEffectiveInputProfile({
    coreId: room?.coreId ?? "",
    gameId: room?.gameId,
    schema,
    enabled: Boolean(room && !isHost),
  });
  return {
    schema,
    profiles,
    canEdit: inputEditable && !isHost && Boolean(schema),
    portMapping: profiles.runtimeMapping?.ports[0] ?? null,
  };
}

export function RemoteControlSheets({
  controlsOpen,
  mappingOpen,
  coarsePointer,
  controlsButtonRef,
  guide,
  coreName,
  room,
  guestInput,
  onCloseControls,
  onOpenMapping,
  onCloseMapping,
}: {
  controlsOpen: boolean;
  mappingOpen: boolean;
  coarsePointer: boolean;
  controlsButtonRef: RefObject<HTMLButtonElement | null>;
  guide: Schema<"ControlGuideVariant"> | null;
  coreName: string;
  room: Schema<"Room"> | null;
  guestInput: ReturnType<typeof useGuestInputConfig>;
  onCloseControls: () => void;
  onOpenMapping: () => void;
  onCloseMapping: () => void;
}) {
  return (
    <>
      <ControlGuideSheet
        open={controlsOpen}
        onClose={onCloseControls}
        guide={applyResolvedBindingsToGuide(guide, guestInput.schema, guestInput.profiles.resolved)}
        coreName={coreName}
        defaultDevice={coarsePointer ? "touch" : "keyboard"}
        returnFocusRef={controlsButtonRef}
        onCustomize={guestInput.canEdit ? onOpenMapping : undefined}
      />
      {guestInput.schema && room ? (
        <InputMappingSheet
          open={mappingOpen}
          onClose={onCloseMapping}
          title="远程操控按键设置"
          subtitle={`${coreName} · ${room.gameTitle}`}
          schema={guestInput.schema}
          effective={guestInput.profiles.effective}
          availableScopes={["game", "core", "global"]}
          defaultScope="game"
          coreId={room.coreId}
          gameId={room.gameId}
          guestMode
          onProfilesChanged={guestInput.profiles.setEffective}
          returnFocusRef={controlsButtonRef}
        />
      ) : null}
    </>
  );
}
