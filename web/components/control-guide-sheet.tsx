"use client";

import { useId, useState, type KeyboardEvent, type RefObject } from "react";
import type { Schema } from "@/lib/api/types";
import { AppIcon, type AppIconName } from "@/components/app-icon";
import { ResponsiveSheet, type ResponsiveSheetPlacement } from "@/components/responsive-sheet";
import { ControlKeycapContent, ControlRichText } from "./control-guide-glyphs";
import styles from "./control-guide.module.css";

type Device = Schema<"ControlScheme">["device"];

function deviceIcon(device: Device): AppIconName {
  if (device === "keyboard") {
    return "keyboard";
  }
  if (device === "gamepad") {
    return "gamepad-2";
  }
  return "gamepad-retro";
}

function BindingGroupCard({
  title,
  bindings,
}: {
  title: string;
  bindings: readonly Schema<"ControlBindingEntry">[];
}) {
  return (
    <section className={styles.groupCard}>
      <h3 className={styles.groupTitle}>{title}</h3>
      <ul className={styles.bindingList}>
        {bindings.map((entry, index) => (
          <li className={styles.bindingRow} key={`${entry.action}-${index}`}>
            <div className={styles.actionMeta}>
              <span className={styles.actionName}>
                <ControlRichText text={entry.action} />
              </span>
              {entry.note ? <small className={styles.actionNote}>{entry.note}</small> : null}
            </div>
            <div className={styles.keys}>
              {entry.keys.map((key, keyIndex) => (
                <kbd className={styles.keycap} key={`${key}-${keyIndex}`}>
                  <ControlKeycapContent label={key} />
                </kbd>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ControlGuideSummaryHeader({
  summary,
  onCustomize,
}: {
  summary: string;
  onCustomize?: () => void;
}) {
  return (
    <div className={styles.summaryRow}>
      <p className={styles.summary}>
        <ControlRichText text={summary} compact />
      </p>
      {onCustomize ? (
        <button type="button" className="button secondary" onClick={onCustomize}>
          <AppIcon name="settings" />
          自定义按键
        </button>
      ) : null}
    </div>
  );
}

export function ControlGuideSheet({
  open,
  onClose,
  guide,
  coreName,
  platformName,
  placement = "right",
  defaultDevice = "keyboard",
  returnFocusRef,
  onCustomize,
}: {
  open: boolean;
  onClose: () => void;
  guide: Schema<"ControlGuideVariant"> | null;
  coreName: string;
  platformName?: string;
  placement?: ResponsiveSheetPlacement;
  defaultDevice?: Device;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onCustomize?: () => void;
}) {
  const baseId = useId();
  const [selectedDevice, setSelectedDevice] = useState<Device | null>(null);

  if (!guide) {
    return null;
  }

  const desiredDevice = selectedDevice ?? defaultDevice;
  const activeScheme =
    guide.schemes.find((item) => item.device === desiredDevice) ??
    guide.schemes[0];

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") {
      return;
    }
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextIndex = (index + delta + guide.schemes.length) % guide.schemes.length;
    const next = guide.schemes[nextIndex];
    if (next) {
      setSelectedDevice(next.device);
      const target = document.getElementById(`${baseId}-tab-${next.device}`);
      target?.focus();
    }
  };

  const description = platformName ? `${coreName} · ${platformName}` : coreName;

  return (
    <ResponsiveSheet
      open={open}
      title="按键说明"
      description={description}
      placement={placement}
      onClose={onClose}
      returnFocusRef={returnFocusRef}
    >
      <div className={styles.body}>
        <ControlGuideSummaryHeader summary={guide.summary} onCustomize={onCustomize} />
        {guide.schemes.length > 1 ? (
          <div className={styles.tabs} role="tablist" aria-label="操作方式">
            {guide.schemes.map((scheme, index) => {
              const selected = scheme.device === activeScheme?.device;
              return (
                <button
                  key={scheme.device}
                  id={`${baseId}-tab-${scheme.device}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`${baseId}-panel-${scheme.device}`}
                  tabIndex={selected ? 0 : -1}
                  className={styles.tab}
                  onClick={() => setSelectedDevice(scheme.device)}
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
                >
                  <AppIcon name={deviceIcon(scheme.device)} />
                  <span>{scheme.label}</span>
                </button>
              );
            })}
          </div>
        ) : null}
        {activeScheme ? (
          <div
            id={`${baseId}-panel-${activeScheme.device}`}
            role="tabpanel"
            aria-labelledby={
              guide.schemes.length > 1 ? `${baseId}-tab-${activeScheme.device}` : undefined
            }
            className={styles.panel}
          >
            {activeScheme.summary ? (
              <p className={styles.schemeSummary}>
                <ControlRichText text={activeScheme.summary} compact />
              </p>
            ) : null}
            {activeScheme.groups.map((group) => (
              <BindingGroupCard key={group.title} title={group.title} bindings={group.bindings} />
            ))}
          </div>
        ) : null}
        {guide.hostShortcuts?.length ? (
          <BindingGroupCard title="播放器快捷键" bindings={guide.hostShortcuts} />
        ) : null}
        {guide.notes?.length ? (
          <ul className={styles.notes}>
            {guide.notes.map((note) => (
              <li key={note}>
                <ControlRichText text={note} compact />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </ResponsiveSheet>
  );
}
