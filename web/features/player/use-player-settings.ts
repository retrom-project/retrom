"use client";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import type {
  PlayerRuntimeV1,
  RuntimeCapabilitiesV1,
  RuntimeRenderResolutionV1,
  RuntimeStateV1,
  RuntimeVideoModeV1,
} from "./runtime/contract";
import type { EmulatorSettingsPanel } from "./player-settings";
import {
  readRenderResolutionPreference,
  resolveRenderResolution,
  writeRenderResolutionPreference,
} from "./render-resolution";

export function usePlayerSettings(
  runtime: RefObject<PlayerRuntimeV1 | null>,
  state: RuntimeStateV1,
  coreId: string,
  capabilities: RuntimeCapabilitiesV1,
  onError: (message: string) => void,
) {
  const defaultMode: RuntimeVideoModeV1 = capabilities.videoModes.includes("pixel")
    ? "pixel"
    : (capabilities.videoModes[0] ?? "pixel");
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<RuntimeVideoModeV1>(defaultMode);
  const effectiveMode = capabilities.videoModes.includes(mode) ? mode : defaultMode;
  const [resolutionPreference, setResolutionPreference] = useState<{
    coreId: string;
    mode: RuntimeRenderResolutionV1;
  } | null>(null);
  const renderResolution =
    resolveRenderResolution(
      capabilities.renderResolutions,
      resolutionPreference?.coreId === coreId
        ? resolutionPreference.mode
        : readRenderResolutionPreference(coreId),
    ) ?? "auto";
  const applied = useRef<PlayerRuntimeV1 | null>(null);
  const report = useEffectEvent(onError);
  useEffect(() => {
    const instance = runtime.current;
    if (!instance || !["RUNNING", "PAUSED"].includes(state) || applied.current === instance) { return; }
    const modes = instance.getCapabilities().videoModes;
    if (!modes.length) { return; }
    applied.current = instance;
    const selected = modes.includes("pixel") ? "pixel" : modes[0];
    void instance.setVideoMode(selected).then(() => setMode(selected), () => report("无法设置画面模式。"));
  }, [runtime, state]);
  async function show() {
    const instance = runtime.current;
    if (!instance || !["RUNNING", "PAUSED"].includes(instance.getState())) { return; }
    try {
      if (instance.getState() === "RUNNING" && instance.getCapabilities().pause) { await instance.pause(); }
      setOpen(true);
    } catch (failure) { onError(failure instanceof Error ? failure.message : "无法打开模拟器设置。"); }
  }
  async function navigate(panel: EmulatorSettingsPanel | null | "close") {
    try {
      const instance = runtime.current;
      if (!instance) { return false; }
      if (panel && panel !== "close") { await instance.openNativeSettings(panel); }
      else if (instance.getCapabilities().nativeSettings) { await instance.closeNativeSettings(); }
      if (panel === "close") { setOpen(false); }
      return true;
    } catch (failure) { onError(failure instanceof Error ? failure.message : "无法切换模拟器设置。"); return false; }
  }
  async function changeVideo(value: RuntimeVideoModeV1) {
    try { await runtime.current?.setVideoMode(value); setMode(value); }
    catch (failure) { onError(failure instanceof Error ? failure.message : "无法调整画面。"); }
  }
  async function changeRenderResolution(value: RuntimeRenderResolutionV1) {
    const instance = runtime.current;
    if (!instance?.setRenderResolution) { return; }
    try {
      await instance.setRenderResolution(value);
      writeRenderResolutionPreference(coreId, value);
      setResolutionPreference({ coreId, mode: value });
    } catch (failure) {
      onError(failure instanceof Error ? failure.message : "无法调整清晰度。");
    }
  }
  return { open, mode: effectiveMode, renderResolution, show, navigate, changeVideo, changeRenderResolution };
}
