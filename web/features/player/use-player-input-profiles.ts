"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { loadRuntimeCatalog, resolveCoreDisplayName } from "@/lib/runtime-catalog";
import { useResource } from "@/lib/use-resource";
import { fetchEffectiveInputProfiles, patchInputProfileExtInfo } from "@/features/input-profiles/api";
import {
  resolveEffectiveBindings,
  resolveInputSchema,
  toRuntimeInputMapping,
} from "@/features/input-profiles/merge";
import {
  resolveEffectiveTouchControls,
  resolveTouchWriteTarget,
} from "@/features/input-profiles/touch-controls";
import type {
  EffectiveInputProfiles,
  RuntimeInputMappingV1,
  RuntimePortRoutingSnapshotV1,
  RuntimePortRoutingV1,
  TouchStickMode,
} from "@/features/input-profiles/types";
import type { Schema } from "@/lib/api/types";
import type { LaunchEnvelopeV1, PlayerRuntimeV1, RuntimeStateV1 } from "./runtime/contract";

const noopCatalog = async () => null;

export function usePlayerInputProfiles(
  envelope: LaunchEnvelopeV1,
  gameId: string,
  run?: Pick<Schema<"Run">, "coreName" | "controlGuide" | "inputSchema">,
) {
  const hasInlinedMetadata = Boolean(
    run && (run.coreName !== undefined || run.controlGuide !== undefined || run.inputSchema !== undefined),
  );
  const catalog = useResource(hasInlinedMetadata ? noopCatalog : loadRuntimeCatalog);
  const coreId = envelope.runtime.coreId;
  const targetId = envelope.runtime.targetId;
  const platformName = envelope.session.platformName;
  const requestKey = `${coreId}:${gameId}`;
  const [loaded, setLoaded] = useState<{ key: string; data: EffectiveInputProfiles | null }>({
    key: "",
    data: null,
  });
  const [open, setOpen] = useState(false);
  const [gamepadAssignments, setGamepadAssignments] = useState<
    NonNullable<RuntimePortRoutingV1["gamepadAssignments"]>
  >({});
  const [remoteOwnedPorts, setRemoteOwnedPorts] = useState<number[]>([]);

  useEffect(() => {
    let cancelled = false;
    void fetchEffectiveInputProfiles(coreId, gameId)
      .then((data) => {
        if (!cancelled) { setLoaded({ key: requestKey, data }); }
      })
      .catch(() => {
        if (!cancelled) { setLoaded({ key: requestKey, data: null }); }
      });
    return () => {
      cancelled = true;
    };
  }, [coreId, gameId, requestKey]);

  const effective = loaded.key === requestKey ? loaded.data : null;
  const profilesLoaded = loaded.key === requestKey;
  const setEffective = useCallback(
    (data: EffectiveInputProfiles | null) => {
      setLoaded({ key: requestKey, data });
    },
    [requestKey],
  );

  const schema = useMemo(
    () =>
      hasInlinedMetadata
        ? (run?.inputSchema ?? null)
        : resolveInputSchema(catalog.data, { coreId, targetId, platformName }),
    [hasInlinedMetadata, run?.inputSchema, catalog.data, coreId, targetId, platformName],
  );
  const coreName =
    run?.coreName || resolveCoreDisplayName(catalog.data, coreId) || envelope.session.coreName;

  const resolved = useMemo(() => {
    if (!schema) { return null; }
    return resolveEffectiveBindings(schema, effective, "game");
  }, [schema, effective]);

  const runtimeMapping: RuntimeInputMappingV1 | null = useMemo(() => {
    if (!schema || !resolved) { return null; }
    return toRuntimeInputMapping(resolved, schema);
  }, [schema, resolved]);

  const touchControls = useMemo(
    () => resolveEffectiveTouchControls(effective),
    [effective],
  );

  const saveTouchGamepad = useCallback(async (enabled: boolean) => {
    const target = resolveTouchWriteTarget(effective, coreId, gameId, "gamepadEnabled");
    const saved = await patchInputProfileExtInfo(target.scope, target.scopeKey, {
      touch: { gamepadEnabled: enabled },
    });
    setLoaded((prev) => ({
      key: requestKey,
      data: { ...(prev.key === requestKey ? (prev.data ?? {}) : {}), [saved.scope]: saved },
    }));
  }, [effective, coreId, gameId, requestKey]);

  const saveTouchStickMode = useCallback(async (mode: TouchStickMode) => {
    const target = resolveTouchWriteTarget(effective, coreId, gameId, "stickMode");
    const saved = await patchInputProfileExtInfo(target.scope, target.scopeKey, {
      touch: { stickMode: mode },
    });
    setLoaded((prev) => ({
      key: requestKey,
      data: { ...(prev.key === requestKey ? (prev.data ?? {}) : {}), [saved.scope]: saved },
    }));
  }, [effective, coreId, gameId, requestKey]);

  const portRouting: RuntimePortRoutingV1 = useMemo(
    () => ({
      gamepadAssignments,
      remoteOwnedPorts,
    }),
    [gamepadAssignments, remoteOwnedPorts],
  );

  const hasCustomRouting =
    Object.keys(gamepadAssignments).length > 0 || remoteOwnedPorts.length > 0;

  const handlePortRoutingChange = useCallback((next: RuntimePortRoutingV1) => {
    setGamepadAssignments(next.gamepadAssignments ?? {});
  }, []);

  const handleRemotePortsChange = useCallback((ports: number[]) => {
    setRemoteOwnedPorts((prev) =>
      prev.length === ports.length && prev.every((v, i) => v === ports[i]) ? prev : ports,
    );
  }, []);

  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);

  return {
    open,
    show,
    close,
    ready: profilesLoaded && (hasInlinedMetadata || !catalog.loading),
    coreName,
    schema,
    effective,
    resolved,
    runtimeMapping,
    touchControls,
    saveTouchGamepad,
    saveTouchStickMode,
    portRouting,
    hasCustomRouting,
    remoteOwnedPorts,
    setEffective,
    handlePortRoutingChange,
    handleRemotePortsChange,
  };
}

export function useSyncPlayerInputRuntime(
  runtime: RefObject<PlayerRuntimeV1 | null>,
  state: RuntimeStateV1,
  profiles: ReturnType<typeof usePlayerInputProfiles>,
): RuntimePortRoutingSnapshotV1 | null {
  const [routingSnapshot, setRoutingSnapshot] = useState<RuntimePortRoutingSnapshotV1 | null>(null);
  const appliedMappingRef = useRef<string>("");
  const appliedRoutingRef = useRef<string>("");
  const lastInstanceRef = useRef<PlayerRuntimeV1 | null>(null);

  useEffect(() => {
    const instance = runtime.current;
    if (instance !== lastInstanceRef.current) {
      lastInstanceRef.current = instance;
      appliedMappingRef.current = "";
      appliedRoutingRef.current = "";
    }
    if (!instance || !["RUNNING", "PAUSED"].includes(state) || !profiles.runtimeMapping) {
      return;
    }
    const serialized = JSON.stringify(profiles.runtimeMapping);
    if (appliedMappingRef.current === serialized) { return; }
    appliedMappingRef.current = serialized;
    void instance.setInputMapping?.(profiles.runtimeMapping).catch(() => undefined);
  }, [runtime, state, profiles.runtimeMapping]);

  useEffect(() => {
    const instance = runtime.current;
    if (!instance || !["RUNNING", "PAUSED"].includes(state)) { return; }
    const payload = profiles.hasCustomRouting ? profiles.portRouting : null;
    const serialized = JSON.stringify(payload);
    if (appliedRoutingRef.current === serialized) { return; }
    appliedRoutingRef.current = serialized;
    void instance.setPortRouting?.(payload)
      .then(() => {
        setRoutingSnapshot(instance.getPortRoutingState?.() ?? null);
      })
      .catch(() => undefined);
  }, [runtime, state, profiles.hasCustomRouting, profiles.portRouting]);

  useEffect(() => {
    if (!profiles.open) { return; }
    const refresh = () => {
      setRoutingSnapshot(runtime.current?.getPortRoutingState?.() ?? null);
    };
    refresh();
    window.addEventListener("gamepadconnected", refresh);
    window.addEventListener("gamepaddisconnected", refresh);
    const timer = window.setInterval(refresh, 1000);
    return () => {
      window.removeEventListener("gamepadconnected", refresh);
      window.removeEventListener("gamepaddisconnected", refresh);
      window.clearInterval(timer);
    };
  }, [profiles.open, runtime]);

  return routingSnapshot;
}
