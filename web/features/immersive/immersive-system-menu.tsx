"use client";

import { AppIcon, type AppIconName } from "@/components/app-icon";
import { BrandMark } from "@/components/brand-mark";
import { useModalFocus } from "@/components/modal-focus";
import { useEffect, useRef } from "react";
import type { ImmersiveAudioPreferences } from "./immersive-audio-preferences";
import { HelpButton } from "./immersive-chrome";
import {
  immersiveSystemMenuItems,
  type ImmersiveSystemMenuItem,
  type MenuAdjustment,
} from "./system-menu-model";
import styles from "./system-menu.module.css";

const labels: Record<ImmersiveSystemMenuItem, string> = {
  "bgm-volume": "背景音乐音量",
  "bgm-muted": "背景音乐静音",
  "game-volume": "游戏音量",
  "game-muted": "游戏静音",
  fullscreen: "进入全屏",
  rooms: "联机大厅",
  exit: "退出沉浸模式",
};

const menuSections: readonly { title: string; items: readonly ImmersiveSystemMenuItem[] }[] = [
  { title: "音频", items: ["bgm-volume", "bgm-muted", "game-volume", "game-muted"] },
  { title: "显示与会话", items: ["fullscreen", "rooms", "exit"] },
];

function itemIcon(item: ImmersiveSystemMenuItem, preferences: ImmersiveAudioPreferences, fullscreenActive: boolean): AppIconName {
  if (item === "bgm-volume") { return "music"; }
  if (item === "bgm-muted") { return preferences.bgmMuted ? "volume-x" : "volume-2"; }
  if (item === "game-volume") { return "gamepad-2"; }
  if (item === "game-muted") { return preferences.gameMuted ? "volume-x" : "volume-2"; }
  if (item === "fullscreen") { return fullscreenActive ? "minimize" : "expand"; }
  if (item === "rooms") { return "gamepad-2"; }
  return "log-out";
}

function VolumeControl({ item, muted, value, onAdjust }: {
  item: Extract<ImmersiveSystemMenuItem, "bgm-volume" | "game-volume">;
  muted: boolean;
  value: number;
  onAdjust: (item: ImmersiveSystemMenuItem, adjustment: MenuAdjustment) => void;
}) {
  const percentage = Math.round(value * 100);
  return <div className={styles.volumeControl} data-muted={muted}>
    <button type="button" aria-label={`${labels[item]}降低`} onClick={() => onAdjust(item, "left")}>−</button>
    <div role="meter" aria-label={labels[item]} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage}>
      <i style={{ width: `${percentage}%` }} />
    </div>
    <strong>{percentage}%</strong>
    <button type="button" aria-label={`${labels[item]}提高`} onClick={() => onAdjust(item, "right")}>＋</button>
  </div>;
}

function MenuValue({ item, preferences, fullscreenActive, fullscreenSupported, onAdjust }: {
  item: ImmersiveSystemMenuItem;
  preferences: ImmersiveAudioPreferences;
  fullscreenActive: boolean;
  fullscreenSupported: boolean;
  onAdjust: (item: ImmersiveSystemMenuItem, adjustment: MenuAdjustment) => void;
}) {
  if (item === "bgm-volume") { return <VolumeControl item={item} muted={preferences.bgmMuted} value={preferences.bgmVolume} onAdjust={onAdjust} />; }
  if (item === "game-volume") { return <VolumeControl item={item} muted={preferences.gameMuted} value={preferences.gameVolume} onAdjust={onAdjust} />; }
  if (item === "bgm-muted" || item === "game-muted") {
    const muted = item === "bgm-muted" ? preferences.bgmMuted : preferences.gameMuted;
    return <span className={styles.toggle} data-active={muted}>{muted ? "已静音" : "有声音"}</span>;
  }
  if (item === "fullscreen") {
    const tone = fullscreenActive ? "active" : fullscreenSupported ? "idle" : "muted";
    return <span className={styles.statusChip} data-tone={tone}>{fullscreenActive ? "已全屏" : fullscreenSupported ? "未全屏" : "不支持"}</span>;
  }
  if (item === "rooms") {
    return <span className={styles.statusChip} data-tone="idle">前往多人房间</span>;
  }
  return <span className={styles.exitHint}>返回普通首页</span>;
}

export function ImmersiveSystemMenu({ announcement, fullscreenActive, fullscreenSupported, preferences, selectedIndex, onActivate, onAdjust, onClose, onSelect }: {
  announcement: string;
  fullscreenActive: boolean;
  fullscreenSupported: boolean;
  preferences: ImmersiveAudioPreferences;
  selectedIndex: number;
  onActivate: (item: ImmersiveSystemMenuItem) => void;
  onAdjust: (item: ImmersiveSystemMenuItem, adjustment: MenuAdjustment) => void;
  onClose: () => void;
  onSelect: (index: number) => void;
}) {
  const selectedRef = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  useModalFocus({ open: true, locked: false, panel, initial: selectedRef, onCancel: onClose });
  useEffect(() => selectedRef.current?.focus(), [selectedIndex]);
  return <div className={styles.backdrop}>
    <section ref={panel} tabIndex={-1} className={styles.menu} role="dialog" aria-modal="true" aria-labelledby="immersive-system-menu-title" aria-describedby="immersive-system-menu-description">
      <header className={styles.header}>
        <BrandMark className={styles.brandMark} />
        <div className={styles.headerCopy}>
          <h2 id="immersive-system-menu-title">系统菜单</h2>
          <p id="immersive-system-menu-description">调整沉浸模式的声音与显示</p>
        </div>
        <span className={styles.headerBadge} aria-hidden="true"><span>RETROM</span></span>
      </header>
      <div className={styles.sections} role="group" aria-label="系统菜单选项">
        {menuSections.map((section) => <div key={section.title} className={styles.section}>
          <p className={styles.groupLabel} aria-hidden="true">{section.title}</p>
          <div className={styles.options}>
            {section.items.map((item) => {
              const index = immersiveSystemMenuItems.indexOf(item);
              const selected = index === selectedIndex;
              return <div
                key={item}
                className={styles.option}
                data-selected={selected}
                data-tone={item === "exit" ? "danger" : undefined}
                aria-current={selected ? "true" : undefined}
              >
                <button
                  ref={selected ? selectedRef : undefined}
                  className={styles.rowLabel}
                  type="button"
                  onFocus={() => onSelect(index)}
                  onClick={() => onActivate(item)}
                >
                  <AppIcon className={styles.rowIcon} name={itemIcon(item, preferences, fullscreenActive)} />
                  <span>{labels[item]}</span>
                </button>
                <MenuValue {...{ item, preferences, fullscreenActive, fullscreenSupported, onAdjust }} />
              </div>;
            })}
          </div>
        </div>)}
      </div>
      <p className={styles.announcement} role="status" aria-live="polite">{announcement}</p>
      <footer className={styles.footer}>
        <span><HelpButton button="vertical" />选择</span>
        <span><HelpButton button="horizontal" />调整</span>
        <span><HelpButton button="A" />确认</span>
        <button type="button" className={styles.backButton} onClick={onClose}><HelpButton button="B" />返回</button>
      </footer>
    </section>
  </div>;
}
