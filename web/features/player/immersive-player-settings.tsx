"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AppIcon, type AppIconName } from "@/components/app-icon";
import { BrandMark } from "@/components/brand-mark";
import { useModalFocus } from "@/components/modal-focus";
import { HelpButton } from "@/features/immersive/immersive-chrome";
import type { EmulatorSettingsCapabilities } from "./player-settings";
import { renderResolutionOptions, resolveRenderResolution, type RenderResolutionMode } from "./render-resolution";
import { videoRenderingModeOptions, type VideoRenderingMode } from "./video-rendering";

export type ImmersiveEmulatorSettingsProps = {
  capabilities: EmulatorSettingsCapabilities;
  volume: number;
  muted: boolean;
  renderingMode: VideoRenderingMode;
  renderResolution?: RenderResolutionMode;
  onVolume: (volume: number) => void;
  onMute: () => void;
  onRenderingMode: (mode: VideoRenderingMode) => void;
  onRenderResolution?: (mode: RenderResolutionMode) => void;
};

type SettingKind = "video" | "resolution" | "volume" | "mute";

function cycleOption<T extends string>(options: readonly { value: T }[], current: T, delta: -1 | 1): T {
  const index = options.findIndex((item) => item.value === current);
  const start = index >= 0 ? index : 0;
  return options[(start + delta + options.length) % options.length].value;
}

function stepVolume(current: number, delta: -1 | 1) {
  return Math.round(Math.min(1, Math.max(0, current + delta * 0.1)) * 10) / 10;
}

function settingIcon(kind: SettingKind, muted: boolean): AppIconName {
  if (kind === "video") { return "maximize"; }
  if (kind === "resolution") { return "chip"; }
  if (kind === "volume") { return "gamepad-2"; }
  return muted ? "volume-x" : "volume-2";
}

function settingLabel(kind: SettingKind) {
  if (kind === "video") { return "画面模式"; }
  if (kind === "resolution") { return "渲染清晰度"; }
  if (kind === "volume") { return "游戏音量"; }
  return "游戏静音";
}

export function ImmersivePlayerSettings({
  settings,
  onBack,
}: {
  settings: ImmersiveEmulatorSettingsProps;
  onBack: () => void;
}) {
  const { capabilities, volume, muted, renderingMode, renderResolution, onVolume, onMute, onRenderingMode, onRenderResolution } = settings;
  const videoOptions = useMemo(
    () => videoRenderingModeOptions.filter((option) => capabilities.videoModes.includes(option.value)),
    [capabilities.videoModes],
  );
  const resolutionOptions = useMemo(
    () => renderResolutionOptions.filter((option) => (capabilities.renderResolutions ?? []).includes(option.value)),
    [capabilities.renderResolutions],
  );
  const items = useMemo<SettingKind[]>(() => {
    const list: SettingKind[] = [];
    if (videoOptions.length) { list.push("video"); }
    if (resolutionOptions.length) { list.push("resolution"); }
    if (capabilities.volume) { list.push("volume", "mute"); }
    return list;
  }, [capabilities.volume, resolutionOptions.length, videoOptions.length]);

  const [selectedIndex, setSelectedIndex] = useState(0);
  const activeIndex = Math.min(selectedIndex, Math.max(0, items.length - 1));
  const panel = useRef<HTMLElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  useModalFocus({ open: true, locked: false, panel, initial: activeRef, onCancel: onBack });
  useEffect(() => activeRef.current?.focus(), [activeIndex]);

  const selectedVideo = videoOptions.some((o) => o.value === renderingMode) ? renderingMode : videoOptions[0]?.value;
  const selectedResolution = resolveRenderResolution(capabilities.renderResolutions, renderResolution);
  const volumePercent = Math.round(volume * 100);

  function adjust(kind: SettingKind, direction: -1 | 1 | "confirm") {
    if (kind === "video" && selectedVideo && videoOptions.length > 1) {
      onRenderingMode(cycleOption(videoOptions, selectedVideo, direction === -1 ? -1 : 1));
      return;
    }
    if (kind === "resolution" && selectedResolution && resolutionOptions.length > 1) {
      onRenderResolution?.(cycleOption(resolutionOptions, selectedResolution, direction === -1 ? -1 : 1));
      return;
    }
    if (kind === "volume" && direction !== "confirm") {
      onVolume(stepVolume(volume, direction));
      return;
    }
    if (kind === "mute") {
      const wantMuted = direction === "confirm" ? !muted : direction === -1;
      if (wantMuted !== muted) { onMute(); }
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onBack();
      return;
    }
    if (!items.length) { return; }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const offset = event.key === "ArrowUp" ? -1 : 1;
      setSelectedIndex((activeIndex + offset + items.length) % items.length);
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      adjust(items[activeIndex], event.key === "ArrowLeft" ? -1 : 1);
    }
  }

  return (
    <section
      ref={panel}
      tabIndex={-1}
      className="immersive-player-panel immersive-player-settings"
      role="dialog"
      aria-modal="true"
      aria-labelledby="immersive-emu-settings-title"
      aria-describedby="immersive-emu-settings-desc"
      onKeyDown={handleKeyDown}
    >
      <header className="immersive-overlay-header">
        <BrandMark className="immersive-overlay-brand" />
        <div className="immersive-overlay-copy">
          <h1 id="immersive-emu-settings-title">模拟器设置</h1>
          <p id="immersive-emu-settings-desc">使用手柄方向键调整当前游戏的画面与声音</p>
        </div>
        <span className="immersive-overlay-badge" aria-hidden="true">RETROM</span>
      </header>
      <div className="immersive-settings-list" role="group" aria-label="模拟器设置选项">
        {items.map((kind, index) => {
          const selected = index === activeIndex;
          return (
            <div key={kind} className="immersive-settings-row" data-selected={selected} aria-current={selected ? "true" : undefined}>
              <button
                ref={selected ? activeRef : undefined}
                type="button"
                className="immersive-settings-trigger"
                onFocus={() => setSelectedIndex(index)}
                onClick={() => adjust(kind, "confirm")}
              >
                <AppIcon className="immersive-settings-icon" name={settingIcon(kind, muted)} />
                <span>{settingLabel(kind)}</span>
              </button>
              {kind === "video" ? (
                <span className="immersive-settings-cycle">
                  <i aria-hidden="true">‹</i>
                  <strong>{videoOptions.find((o) => o.value === selectedVideo)?.label ?? ""}</strong>
                  <i aria-hidden="true">›</i>
                </span>
              ) : null}
              {kind === "resolution" ? (
                <span className="immersive-settings-cycle">
                  <i aria-hidden="true">‹</i>
                  <strong>{resolutionOptions.find((o) => o.value === selectedResolution)?.label ?? ""}</strong>
                  <i aria-hidden="true">›</i>
                </span>
              ) : null}
              {kind === "volume" ? (
                <div className="immersive-settings-meter" data-muted={muted}>
                  <span aria-hidden="true">−</span>
                  <div role="meter" aria-label="游戏音量" aria-valuemin={0} aria-valuemax={100} aria-valuenow={volumePercent}>
                    <i style={{ width: `${volumePercent}%` }} />
                  </div>
                  <strong>{volumePercent}%</strong>
                  <span aria-hidden="true">＋</span>
                </div>
              ) : null}
              {kind === "mute" ? (
                <span className="immersive-settings-toggle" data-active={muted}>{muted ? "已静音" : "有声音"}</span>
              ) : null}
            </div>
          );
        })}
      </div>
      <footer className="immersive-overlay-footer">
        <span><HelpButton button="vertical" />选择</span>
        <span><HelpButton button="horizontal" />调整</span>
        <span><HelpButton button="A" />切换</span>
        <button type="button" className="immersive-overlay-back" onClick={onBack}><HelpButton button="B" />返回菜单</button>
      </footer>
    </section>
  );
}
