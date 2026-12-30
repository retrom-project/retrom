"use client";
import type { RefObject } from "react";
import { useEffectiveInputProfile } from "@/features/input-profiles/api";
import { InputMappingSheet } from "@/features/input-profiles/input-mapping-sheet";
import { resolveInputSchema } from "@/features/input-profiles/merge";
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
  mappingOpen,
  inputMappingButtonRef,
  coreName,
  room,
  guestInput,
  onCloseMapping,
}: {
  mappingOpen: boolean;
  inputMappingButtonRef: RefObject<HTMLButtonElement | null>;
  coreName: string;
  room: Schema<"Room"> | null;
  guestInput: ReturnType<typeof useGuestInputConfig>;
  onCloseMapping: () => void;
}) {
  if (!guestInput.schema || !room) { return null; }
  return (
    <InputMappingSheet
      open={mappingOpen}
      onClose={onCloseMapping}
      title="自定义按键"
      subtitle={`${coreName} · ${room.gameTitle}`}
      schema={guestInput.schema}
      effective={guestInput.profiles.effective}
      availableScopes={["game", "core", "global"]}
      defaultScope="game"
      coreId={room.coreId}
      gameId={room.gameId}
      guestMode
      onProfilesChanged={guestInput.profiles.setEffective}
      returnFocusRef={inputMappingButtonRef}
    />
  );
}
