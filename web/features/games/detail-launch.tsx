"use client";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import type { Schema } from "@/lib/api/types";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { LaunchButton } from "@/features/player/launch-button";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { ControlGuideSheet } from "@/components/control-guide-sheet";
import { AppIcon } from "@/components/app-icon";
import { useResource } from "@/lib/use-resource";
import { loadRuntimeCatalog, resolvePlatformDisplayName } from "@/lib/runtime-catalog";
import { controlGuideDeviceLabels, resolveControlGuide } from "@/lib/control-guide";
import { useEffectiveInputProfile } from "@/features/input-profiles/api";
import { applyResolvedBindingsToGuide, resolveInputSchema } from "@/features/input-profiles/merge";
import { InputMappingSheet } from "@/features/input-profiles/input-mapping-sheet";
import { useInputProfileEditable } from "@/features/input-profiles/use-input-editable";
import { targetContentLoading } from "@/features/player/content-loading";
import type { ContentLoading } from "@/features/player/content-loading";
import { CoreSelector, directoryCoreSelection } from "./core-selection";
type DetailLaunchProps = {
  detail: Schema<"GameDetail">;
  review: boolean;
  catalog?: { data: Schema<"RuntimeCatalog"> | null; loading: boolean };
  contentLoading: ContentLoading;
  onContentLoadingChange: (value: ContentLoading) => void;
};
export function DetailLaunch(props: DetailLaunchProps) {
  return props.catalog ? (
    <DetailLaunchContent {...props} catalog={props.catalog} />
  ) : (
    <DetailLaunchWithCatalog {...props} />
  );
}
function DetailLaunchWithCatalog(props: DetailLaunchProps) {
  const catalog = useResource(loadRuntimeCatalog);
  return <DetailLaunchContent {...props} catalog={catalog} />;
}
function formatCoreLabel(
  catalog: { data: Schema<"RuntimeCatalog"> | null; loading: boolean },
  selectedCore: string,
) {
  const name = catalog.data?.cores.find((item) => item.id === selectedCore)?.name;
  if (name) { return name; }
  return catalog.loading ? "正在读取…" : "暂无可用运行核心";
}

function formatLoadingLabel(
  capability: ReturnType<typeof targetContentLoading>,
  value: ContentLoading,
) {
  if (!capability) { return ""; }
  if (capability === "PRELOAD_ONLY" || value === "PRELOAD") { return "下载完成后开始"; }
  return "按需加载";
}

function useDetailInputControls(
  catalogData: Schema<"RuntimeCatalog"> | null,
  detail: Schema<"GameDetail">,
  selectedCore: string,
  phone: boolean,
) {
  const inputEditable = useInputProfileEditable();
  const lookup = {
    coreId: selectedCore,
    platformId: detail.game.platformId,
    runtimeConfig: detail.runtimeConfig,
  };
  const controlGuide = resolveControlGuide(catalogData, lookup);
  const inputSchema = resolveInputSchema(catalogData, lookup);
  const effectiveInput = useEffectiveInputProfile({
    coreId: selectedCore,
    gameId: detail.game.id,
    schema: inputSchema,
    enabled: Boolean(selectedCore && inputSchema),
  });
  return {
    controlGuide,
    inputSchema,
    effectiveInput,
    canEditInput: inputEditable && !phone && Boolean(inputSchema),
    effectiveGuide: applyResolvedBindingsToGuide(controlGuide, inputSchema, effectiveInput.resolved),
    deviceSummary: controlGuideDeviceLabels(controlGuide).join(" · "),
  };
}

function DetailControlSheets({
  controlsOpen,
  mappingOpen,
  onCloseControls,
  onOpenMapping,
  onCloseMapping,
  effectiveGuide,
  coreLabel,
  platformName,
  phone,
  controlsTriggerRef,
  canEditInput,
  inputSchema,
  effectiveInput,
  selectedCore,
  detail,
}: {
  controlsOpen: boolean;
  mappingOpen: boolean;
  onCloseControls: () => void;
  onOpenMapping: () => void;
  onCloseMapping: () => void;
  effectiveGuide: Schema<"ControlGuideVariant"> | null;
  coreLabel: string;
  platformName?: string;
  phone: boolean;
  controlsTriggerRef: RefObject<HTMLButtonElement | null>;
  canEditInput: boolean;
  inputSchema: ReturnType<typeof resolveInputSchema>;
  effectiveInput: ReturnType<typeof useEffectiveInputProfile>;
  selectedCore: string;
  detail: Schema<"GameDetail">;
}) {
  return (
    <>
      <ControlGuideSheet
        open={controlsOpen}
        onClose={onCloseControls}
        guide={effectiveGuide}
        coreName={coreLabel}
        platformName={platformName}
        placement={phone ? "bottom" : "right"}
        defaultDevice={phone ? "touch" : "keyboard"}
        returnFocusRef={controlsTriggerRef}
        onCustomize={canEditInput ? onOpenMapping : undefined}
      />
      {inputSchema ? (
        <InputMappingSheet
          open={mappingOpen}
          onClose={onCloseMapping}
          title="自定义按键"
          subtitle={`${coreLabel} · ${detail.game.title}`}
          schema={inputSchema}
          effective={effectiveInput.effective}
          availableScopes={["game", "core", "global"]}
          defaultScope="game"
          coreId={selectedCore}
          gameId={detail.game.id}
          onProfilesChanged={effectiveInput.setEffective}
          returnFocusRef={controlsTriggerRef}
        />
      ) : null}
    </>
  );
}

function DetailLaunchContent({
  detail,
  review,
  catalog,
  contentLoading,
  onContentLoadingChange,
}: Omit<DetailLaunchProps, "catalog"> & {
  catalog: { data: Schema<"RuntimeCatalog"> | null; loading: boolean };
}) {
  const [core, setCore] = useState(detail.defaultCoreId);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [mappingOpen, setMappingOpen] = useState(false);
  const controlsTriggerRef = useRef<HTMLButtonElement>(null);
  const phone = usePhoneLayout();
  const available = directoryCoreSelection(detail.coreIds, core, detail.defaultCoreId, catalog.data);
  const selectedCore = available.coreId;
  const loadingCapability = targetContentLoading(catalog.data, selectedCore, detail.runtimeConfig);
  const {
    controlGuide,
    inputSchema,
    effectiveInput,
    canEditInput,
    effectiveGuide,
    deviceSummary,
  } = useDetailInputControls(catalog.data, detail, selectedCore, phone);
  const coreLabel = formatCoreLabel(catalog, selectedCore);
  const platformName = resolvePlatformDisplayName(catalog.data, detail.game.platformId);
  const latest = review ? undefined : detail.saves.find((save) => save.restorable);
  const coreField = (
    <CoreSelector selection={available} catalog={catalog.data} loading={catalog.loading}
      defaultId={detail.defaultCoreId} onChange={setCore} />
  );
  const loadingField = (
    <ContentLoadingField capability={loadingCapability} value={contentLoading} onChange={onContentLoadingChange} />
  );
  const startLabel = review ? "试玩" : latest ? "重新开始游戏" : "开始游戏";
  const startVariant = latest ? "secondary" : "primary";
  const start = (
    <LaunchButton
      gameId={detail.game.id}
      coreId={selectedCore}
      disabled={!selectedCore}
      purpose={review ? "review" : "play"}
      variant={startVariant}
      contentLoading={contentLoading}
    >
      {startVariant === "primary" ? <AppIcon name="play" /> : null}
      {startLabel}
    </LaunchButton>
  );
  const resume = latest ? (
    <LaunchButton
      gameId={detail.game.id}
      saveId={latest.id} restoreWarning={latest.restoreWarning}
      coreId={latest.extinfo.coreId}
      contentLoading={contentLoading}
    >
      {latest.restoreWarning === "core_changed" ? null : <AppIcon name="play" />}
      从存档继续
    </LaunchButton>
  ) : null;
  const hostMultiplayer = !review ? (
    <LaunchButton
      gameId={detail.game.id}
      coreId={selectedCore}
      disabled={!selectedCore}
      purpose="play"
      hostRoom
      variant="secondary"
      contentLoading={contentLoading}
    >
      <AppIcon name="gamepad-2" />
      创建联机房间
    </LaunchButton>
  ) : null;
  const controlSheet = (
    <DetailControlSheets
      controlsOpen={controlsOpen}
      mappingOpen={mappingOpen}
      onCloseControls={() => setControlsOpen(false)}
      onOpenMapping={() => { setControlsOpen(false); setMappingOpen(true); }}
      onCloseMapping={() => setMappingOpen(false)}
      effectiveGuide={effectiveGuide}
      coreLabel={coreLabel}
      platformName={platformName}
      phone={phone}
      controlsTriggerRef={controlsTriggerRef}
      canEditInput={canEditInput}
      inputSchema={inputSchema}
      effectiveInput={effectiveInput}
      selectedCore={selectedCore}
      detail={detail}
    />
  );
  if (phone) {
    return (
      <>
        <PhoneDetailLaunch
          coreField={coreField}
          loadingField={loadingField}
          deviceSummary={deviceSummary}
          hasControls={Boolean(controlGuide)}
          onOpenControls={() => setControlsOpen(true)}
          controlsTriggerRef={controlsTriggerRef}
          primary={resume ?? start}
          secondaryStart={latest ? start : null}
          hostMultiplayer={hostMultiplayer}
        />
        {controlSheet}
      </>
    );
  }
  const hasSaves = detail.saves.length > 0;
  return (
    <>
      <DesktopDetailLaunch
        coreLabel={coreLabel}
        loadingLabel={formatLoadingLabel(loadingCapability, contentLoading)}
        deviceSummary={deviceSummary}
        hasControls={Boolean(controlGuide)}
        onOpenControls={() => setControlsOpen(true)}
        onOpenInputMapping={canEditInput ? () => setMappingOpen(true) : undefined}
        controlsTriggerRef={controlsTriggerRef}
        coreField={coreField}
        loadingField={loadingField}
        resume={resume}
        start={start}
        hostMultiplayer={hostMultiplayer}
        hint={detailLaunchHint(latest, hasSaves, review)}
        hintTone={detailLaunchTone(latest, hasSaves, review)}
      />
      {controlSheet}
    </>
  );
}

function PhoneDetailLaunch({
  coreField, loadingField, deviceSummary, hasControls, onOpenControls, controlsTriggerRef, primary, secondaryStart, hostMultiplayer,
}: {
  coreField: ReactNode;
  loadingField: ReactNode;
  deviceSummary: string;
  hasControls: boolean;
  onOpenControls: () => void;
  controlsTriggerRef: RefObject<HTMLButtonElement | null>;
  primary: ReactNode;
  secondaryStart: ReactNode;
  hostMultiplayer: ReactNode;
}) {
  const [options, setOptions] = useState(false);
  return (
    <>
      <div className="phone-detail-launch">
        <button ref={controlsTriggerRef} className="phone-launch-options" onClick={() => setOptions(true)}>
          <AppIcon name="settings" />
          <span>启动选项</span>
        </button>
        {primary}
      </div>
      <ResponsiveSheet open={options} title="启动选项" placement="bottom" onClose={() => setOptions(false)}>
        <div className="phone-launch-fields">
          {coreField}
          {loadingField}
          {hasControls ? (
            <div className="phone-launch-controls">
              {deviceSummary ? <p>支持操作：{deviceSummary}</p> : null}
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  setOptions(false);
                  onOpenControls();
                }}
              >
                <AppIcon name="keyboard" />
                按键说明
              </button>
            </div>
          ) : null}
          {secondaryStart}
          {hostMultiplayer}
        </div>
      </ResponsiveSheet>
    </>
  );
}

function detailLaunchHint(
  latest: Schema<"Save"> | undefined,
  hasSaves: boolean,
  review: boolean,
): string {
  if (review) { return "试玩不会发布游戏，可先确认画面、输入与核心表现。"; }
  if (latest?.restoreWarning === "core_changed") { return "核心版本已变化，确认后尝试恢复。"; }
  if (latest?.kind === "game_save") { return "恢复最近存档，启动后请在游戏内读取进度。"; }
  if (latest) { return "恢复最近存档，使用保存时的运行核心。"; }
  if (hasSaves) { return "现有存档暂不可恢复，可在下方查看详情。"; }
  return "尚无存档，将使用当前运行方式开始全新游戏。";
}

function detailLaunchTone(
  latest: Schema<"Save"> | undefined,
  hasSaves: boolean,
  review: boolean,
): "warn" | "bad" | undefined {
  if (review) { return undefined; }
  if (latest?.restoreWarning === "core_changed") { return "warn"; }
  if (!latest && hasSaves) { return "bad"; }
  return undefined;
}

function DesktopDetailLaunch({
  coreLabel, loadingLabel, deviceSummary, hasControls, onOpenControls, onOpenInputMapping, controlsTriggerRef, coreField, loadingField, resume, start, hostMultiplayer, hint, hintTone,
}: {
  coreLabel: string;
  loadingLabel: string;
  deviceSummary: string;
  hasControls: boolean;
  onOpenControls: () => void;
  onOpenInputMapping?: () => void;
  controlsTriggerRef: RefObject<HTMLButtonElement | null>;
  coreField: ReactNode;
  loadingField: ReactNode;
  resume: ReactNode;
  start: ReactNode;
  hostMultiplayer: ReactNode;
  hint: string;
  hintTone?: "warn" | "bad";
}) {
  const [options, setOptions] = useState(false);
  return (
    <div className="launch-panel">
      <div className="launch-actions">
        {resume}
        {start}
        {hostMultiplayer}
      </div>
      <p className="launch-hint" data-tone={hintTone}>
        {hint}
      </p>
      <div className="launch-runtime-row">
        <div className="launch-runtime-choice">
          <div className="launch-runtime-summary">
            <span className="launch-runtime-item">
              <small>运行方式</small>
              <strong title={coreLabel}>{coreLabel}</strong>
            </span>
            {loadingLabel ? (
              <span className="launch-runtime-item">
                <small>内容加载</small>
                <strong title={loadingLabel}>{loadingLabel}</strong>
              </span>
            ) : null}
            {deviceSummary ? (
              <span className="launch-runtime-item">
                <small>支持操作</small>
                <strong title={deviceSummary}>{deviceSummary}</strong>
              </span>
            ) : null}
          </div>
          <div className="launch-runtime-actions">
            {hasControls ? (
              <button
                ref={controlsTriggerRef}
                type="button"
                className="button secondary"
                onClick={onOpenControls}
              >
                <AppIcon name="keyboard" />
                按键说明
              </button>
            ) : null}
            {onOpenInputMapping ? (
              <button
                type="button"
                className="button secondary"
                onClick={onOpenInputMapping}
              >
                <AppIcon name="gamepad-2" />
                自定义按键
              </button>
            ) : null}
            <button type="button" className="button secondary" onClick={() => setOptions(true)}>
              <AppIcon name="settings" />
              启动选项
            </button>
          </div>
        </div>
      </div>
      <ResponsiveSheet open={options} title="启动选项" onClose={() => setOptions(false)}>
        <div className="stack">
          {coreField}
          {loadingField}
        </div>
      </ResponsiveSheet>
    </div>
  );
}

function ContentLoadingField({ capability, value, onChange }: {
  capability: ReturnType<typeof targetContentLoading>;
  value: ContentLoading;
  onChange: (value: ContentLoading) => void;
}) {
  return (
    <>
      <label className="field">
        内容加载
        <select
          aria-label="内容加载"
          value={capability === "PRELOAD_ONLY" ? "PRELOAD" : value}
          disabled={!capability || capability === "PRELOAD_ONLY"}
          onChange={(event) => onChange(event.target.value as ContentLoading)}
        >
          {capability ? (
            <>
              <option value="ON_DEMAND">按需加载</option>
              <option value="PRELOAD">下载完成后开始</option>
            </>
          ) : <option value="ON_DEMAND">—</option>}
        </select>
      </label>
      <p className="launch-hint">
        {capability === "PRELOAD_ONLY"
          ? "此运行方式仅支持完整下载游戏内容。"
          : capability
            ? "按需加载可边下载边开始游戏。"
            : "当前运行方式没有内容加载选项。"}
      </p>
    </>
  );
}
