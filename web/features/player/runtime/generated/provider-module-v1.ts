export type ProviderApiVersionV1 = 1;

export type RuntimePurposeV1 = "PRODUCT" | "REVIEW_PREVIEW";
export type RuntimeModeV1 = "SINGLE" | "MULTIPLAYER_HOST";
export type RuntimeStateV1 = "CREATED" | "MOUNTING" | "RUNNING" | "PAUSED" |
  "CHECKPOINTING" | "EXITING" | "EXITED" | "FAILED";
export type RuntimeFrameModeV1 = "NONE" | "SAME_ORIGIN_BLANK" | "SAME_ORIGIN_RESOURCE" | "ISOLATED_ORIGIN_RESOURCE";
export type RuntimeVideoModeV1 = "original" | "pixel" | "smooth" | "sharp-bilinear" | "adaptive-sharpen";

export type RuntimeContentLoadingV1 = "ON_DEMAND_AND_PRELOAD" | "PRELOAD_ONLY";
export type RuntimeRenderResolutionV1 = "auto" | "720p" | "1080p" | "1440p" | "native";
export type RuntimeMultiplayerCapabilitiesV1 = {
  maxPorts: 1 | 2 | 3 | 4;
  mediaStream: boolean;
  remoteInput: boolean;
  rollback: boolean;
};

export type RuntimeCapabilitiesV1 = {
  /** Omitted when game content is not managed by the persistent cache. */
  contentLoading?: RuntimeContentLoadingV1;
  /** Omitted when remote multiplayer is unavailable for this Target. */
  multiplayer?: RuntimeMultiplayerCapabilitiesV1;
  /** Omitted when the core does not expose selectable render resolution limits. */
  renderResolutions?: RuntimeRenderResolutionV1[];
  pause: boolean;
  screenshot: boolean;
  checkpoint: boolean;
  standardGamepad: boolean;
  frameCounter: boolean;
  volume: boolean;
  nativeSettings: boolean;
  inputFilter: boolean;
  videoModes: RuntimeVideoModeV1[];
  requiresThreads: boolean;
  frameMode: RuntimeFrameModeV1;
};

export type RuntimeCheckpointV1 = {
  format: string;
  bytes: Uint8Array;
  metadata: Record<string, unknown> | null;
  /**
   * Blob: the PNG image of this export's save point, used instead of the current frame.
   * UNCHANGED: the export adds no player save point; keep the save's existing screenshot.
   */
  screenshot?: Blob | "UNCHANGED";
};
export type RuntimeCheckpointRequestV1 = {
  /** GAME_SAVE defaults to EXPORT. CAPTURE explicitly requests a new native save. */
  intent: "CAPTURE" | "EXPORT";
};
export type RuntimeNativeSaveCapabilitiesV1 = {
  dataKind?: "PROGRESS" | "STORAGE";
  capture: "RUNTIME" | "IN_GAME";
  restore: "AUTOMATIC" | "IN_GAME";
  captureAvailable: boolean;
};
export type RuntimeFinalSnapshotV1 = {checkpoint: RuntimeCheckpointV1; screenshot: Blob | null};
export type RuntimeCheckpointAvailabilityV1 = {
  available: boolean;
  reason: string | null;
  /** Public user action needed before a recoverable checkpoint can be created. */
  requiredAction?: "SELECT_PROGRAM";
  /** Stable identity of unsynchronized native save content; never changes for identical writes. */
  revision?: string;
  /** GAME_SAVE only; independent from whether unsynchronized files are available to export. */
  save?: RuntimeNativeSaveCapabilitiesV1;
};
export type RuntimeInputCapabilitiesV1 = {
  /** Host may intercept only these declared shortcuts while the game owns focus. */
  hostShortcuts: ("PAUSE" | "MENU")[];
};
/** Null disables interception. The Host explicitly selects bindings for its current UI. */
export type RuntimeHostShortcutPolicyV1 = {
  menu: "Escape" | "KeyM" | null;
  pause: boolean;
};
export type RuntimeHostShortcutV1 = "MENU" | "PAUSE";
export type RuntimeInputFilterPolicyV1 = { activeGamepadIndex: number | null; suppressInput: boolean };

export type RuntimeCanonicalActionV1 =
  | "dpad_up"
  | "dpad_down"
  | "dpad_left"
  | "dpad_right"
  | "south"
  | "east"
  | "west"
  | "north"
  | "l1"
  | "r1"
  | "l2"
  | "r2"
  | "l3"
  | "r3"
  | "select"
  | "start"
  | "lstick_up"
  | "lstick_down"
  | "lstick_left"
  | "lstick_right"
  | "rstick_up"
  | "rstick_down"
  | "rstick_left"
  | "rstick_right";

export type RuntimeGamepadSourceV1 =
  | { kind: "button"; index: number }
  | { kind: "axis"; index: 0 | 1 | 2 | 3; dir: -1 | 1 };

export type RuntimePortInputMappingV1 = {
  /** KeyboardEvent.code bindings per canonical action (0..4 codes per action). */
  keyboard?: Partial<Record<RuntimeCanonicalActionV1, readonly string[]>>;
  /** Physical W3C standard gamepad bindings per canonical action (0..2 sources per action). */
  gamepad?: Partial<Record<RuntimeCanonicalActionV1, readonly RuntimeGamepadSourceV1[]>>;
};

export type RuntimeInputMappingV1 = {
  /** Resolved per-port (0..3) input bindings for P1..P4. */
  ports: Partial<Record<0 | 1 | 2 | 3, RuntimePortInputMappingV1>>;
};

export type RuntimePortRoutingV1 = {
  /**
   * Per-port (0..3) physical browser gamepad assignment:
   * - "auto" (or omitted): automatically assign an unclaimed local physical pad
   * - number (0..255): bind specific browser Gamepad.index to this logical port
   * - null: disable local physical gamepad input on this port (keyboard-only)
   */
  gamepadAssignments?: Partial<Record<0 | 1 | 2 | 3, number | "auto" | null>>;
  /** Logical ports (0..3) currently controlled by remote multiplayer guests; local input is muted for these ports. */
  remoteOwnedPorts?: readonly number[];
};

export type RuntimeConnectedGamepadV1 = {
  index: number;
  id: string;
  mapping: string;
  assignedPort: number | null;
};

export type RuntimePortRoutingSnapshotV1 = {
  gamepads: readonly RuntimeConnectedGamepadV1[];
  /** Effective physical Gamepad.index assigned to each logical port (0..3), or null. */
  portGamepads: readonly (number | null)[];
  remoteOwnedPorts: readonly number[];
};

/** Available after mount only on adapters that support absolute mouse input. */
export interface RuntimeGamepadCursorV1 {
  getState(): {enabled: boolean; defaultEnabled: boolean};
  setEnabled(enabled: boolean): void;
}

/** Optional on-screen controls. The Host owns per-core preference persistence. */
export interface RuntimeTouchGamepadV1 {
  getState(): {enabled: boolean};
  /** Hiding releases all virtual input and does not change physical controllers. */
  setEnabled(enabled: boolean): Promise<void>;
}

/**
 * On-screen directional stick behaviour. FIXED reads directions from the stick's resting centre;
 * FLOATING makes the touch-down point the centre, so a re-press never starts with a direction.
 */
export type RuntimeTouchStickModeV1 = "FIXED" | "FLOATING";

/** Present while the runtime renders an on-screen directional stick. */
export interface RuntimeTouchStickV1 {
  getState(): {mode: RuntimeTouchStickModeV1};
  /** Switches between floating and fixed stick behaviour without restarting the game. */
  setMode(mode: RuntimeTouchStickModeV1): Promise<void>;
}

/** Optional, local-only input observation. No game input is generated by this API. */
export type RuntimeInputObservationV1 = {
  sequence: number;
  atMs: number;
  device: string;
  control: string;
  value: number;
  stage: "BROWSER" | "RUNTIME" | "DELIVERED";
  target: string | null;
  reason: string | null;
  heldMs: number | null;
};
export type RuntimeInputDiagnosticsSnapshotV1 = {
  events: RuntimeInputObservationV1[];
  held: RuntimeInputObservationV1[];
  dropped: number;
  focus: "GAME" | "OTHER" | "UNFOCUSED";
  keyboard: boolean;
  gamepad: boolean;
  delivery: boolean;
  coreRead: false;
};
export interface RuntimeInputDiagnosticsV1 {
  /** Bounded snapshot; must not poll/advance game input or run the core. */
  read(): RuntimeInputDiagnosticsSnapshotV1;
  clear(): void;
  /** Idempotent; removes all observers. Does not release or synthesize game keys. */
  stop(): void;
}

/** Optional, local-only audio observation. Never unlocks, resumes, mutes, or alters audio playback. */
export type RuntimeAudioContextStateV1 = "running" | "suspended" | "closed" | "interrupted";
export type RuntimeAudioDiagnosticsSnapshotV1 = {
  observable: boolean;
  state: RuntimeAudioContextStateV1 | "UNINITIALIZED";
  sampleRate: number | null;
  channelCount: number | null;
  activeContexts: number;
  rms: number | null;
  peak: number | null;
  db: number | null;
  clipping: boolean;
  latencyMs: number | null;
};
export interface RuntimeAudioDiagnosticsV1 {
  /** Bounded snapshot; never alters playback or creates/resumes an AudioContext. */
  read(): RuntimeAudioDiagnosticsSnapshotV1;
  /** Idempotent; ends observation without interrupting game audio. */
  stop(): void;
}

/** Optional, local-only network observation across the full play session. Never alters requests or caching. */
export type RuntimeCacheBackendV1 = "OPFS" | "CACHE_BLOCKS" | "MEMORY";
export type RuntimeNetworkDiagnosticsSnapshotV1 = {
  observable: boolean;
  networkBytes: number;
  cacheHitBytes: number;
  requests: number;
  inflight: number;
  retries: number;
  waiting: boolean;
  cacheBackend: RuntimeCacheBackendV1 | null;
  memoryCacheBytes: number | null;
  cacheDegrades: number;
};
export interface RuntimeNetworkDiagnosticsV1 {
  /** Bounded snapshot; never alters network behavior or triggers fetches. */
  read(): RuntimeNetworkDiagnosticsSnapshotV1;
  /** Idempotent; ends the caller's handle without resetting session totals. */
  stop(): void;
}

/** Optional, session-local editor for values exposed by a running game. */
export type RuntimeGameEditValueV1 = number | string | boolean | null;
export type RuntimeGameEditEntryV1 = {
  id: string;
  label: string;
  value: RuntimeGameEditValueV1;
  valueType: "number" | "text" | "boolean" | "collection" | "null" | "unsupported";
  min?: number;
  max?: number;
  /** Absent means integers; "any" permits finite numbers within min/max. */
  step?: 1 | "any";
  /** Opaque category for paged array/object children; present only for collections. */
  children?: string;
};
export type RuntimeGameEditPageV1 = {entries: RuntimeGameEditEntryV1[]; nextOffset: number | null};
export type RuntimeGameEditCategoryV1 = {
  id: string;
  label: string;
  /** Optional named scopes; pass a scope ID to entries/set. */
  groups?: Array<{id: string; label: string}>;
};
export type RuntimeGameEditMapV1 = {id: number; label: string};
export type RuntimeGameEditMapPageV1 = {
  currentMapId: number;
  currentMapName: string;
  maps: RuntimeGameEditMapV1[];
  nextOffset: number | null;
};
export type RuntimeGameEditSelfSwitchKeyV1 = "A" | "B" | "C" | "D";
export type RuntimeGameEditSelfSwitchPageUseV1 = {
  key: RuntimeGameEditSelfSwitchKeyV1;
  page: number;
  summary: string;
};
export type RuntimeGameEditEventV1 = {
  id: number;
  label: string;
  x: number;
  y: number;
  switches: Record<RuntimeGameEditSelfSwitchKeyV1, boolean>;
  /** Only switches used as event-page appearance conditions are listed. */
  pageUses: RuntimeGameEditSelfSwitchPageUseV1[];
};
export type RuntimeGameEditEventPageV1 = {events: RuntimeGameEditEventV1[]; nextOffset: number | null};
export interface RuntimeGameEditorV1 {
  categories(): Promise<RuntimeGameEditCategoryV1[]>;
  entries(category: string, query: string, offset: number, limit: number): Promise<RuntimeGameEditPageV1>;
  set(category: string, id: string, value: Exclude<RuntimeGameEditValueV1, null>): Promise<RuntimeGameEditEntryV1>;
  /** Present for RPG Maker map events; map and event lists are paged independently. */
  selfSwitches?: {
    maps(query: string, offset: number, limit: number): Promise<RuntimeGameEditMapPageV1>;
    events(mapId: number, query: string, offset: number, limit: number): Promise<RuntimeGameEditEventPageV1>;
    set(mapId: number, eventId: number, key: RuntimeGameEditSelfSwitchKeyV1,
      value: boolean): Promise<RuntimeGameEditEventV1>;
  };
}

/** Startup tasks are session-local operations, independent of Provider and Target. */
export type RuntimeStartupKindV1 = "LAUNCH_CONFIG" | "PROVIDER_MODULE" | "ENVIRONMENT" |
  "BIOS" | "GAME_CONTENT" | "DEPENDENCIES" | "CORE_ASSETS" | "CORE_INITIALIZATION" |
  "CONTENT_MOUNT" | "RESTORE_LOAD" | "RESTORE_APPLY" | "GAME_START" | "PLAYER_SETUP";
export type RuntimeStartupTaskV1 = {
  id: string;
  kind: RuntimeStartupKindV1;
  state: "RUNNING" | "COMPLETED" | "FAILED";
  /** Bytes describe this operation only. 100% does not imply operation completion; totalBytes: null reports indeterminate downloaded bytes. */
  progress: {loadedBytes: number; totalBytes: number | null} | null;
  /** Overall spans are fallback hints when no specific running step is visible. */
  summary?: boolean;
};

/** Failure survives core teardown. Diagnostics are bounded, plain text and sanitized by the Provider. */
export type RuntimeFailureV1 = {
  code: string;
  phase: "STARTUP" | "PLAYING";
  category: "CONTENT" | "NETWORK" | "STORAGE" | "SECURITY" | "CORE" | "CONFIGURATION";
  retryable: boolean;
  /** At most 8 entries, each at most 500 characters; no credentials, URLs or host paths. */
  diagnostics: readonly {source: "CORE" | "RUNTIME"; message: string}[];
};

/** Actionable startup choices. The runtime remains MOUNTING until selected content is ready. */
export type RuntimeStartupInteractionV1 = {
  id: string;
  title: string;
  choices: readonly {id: string; label: string}[];
};

export type RuntimeEventV1 =
  | { type: "HOST_SHORTCUT"; shortcut: RuntimeHostShortcutV1 }
  | { type: "STATE_CHANGED"; previous: RuntimeStateV1; state: RuntimeStateV1 }
  | { type: "LOAD_TASK"; task: RuntimeStartupTaskV1 }
  | { type: "STARTUP_INTERACTION"; interaction: RuntimeStartupInteractionV1 | null }
  | { type: "LOAD_PROGRESS"; loadedBytes: number; totalBytes: number | null }
  | { type: "CHECKPOINT_AVAILABILITY_CHANGED"; availability: RuntimeCheckpointAvailabilityV1 }
  /** Live runtime is closing; final files remain usable after exit without another checkpoint call. */
  | { type: "EXIT_REQUESTED"; finalSnapshot?: RuntimeFinalSnapshotV1 }
  | { type: "FATAL_ERROR"; failure: RuntimeFailureV1 }
  /** On-demand read waiting for network reconnect (WAITING) or recovered (RESTORED); non-fatal. */
  | { type: "CONTENT_NETWORK"; state: "WAITING" | "RESTORED" }
  /** Foreground on-demand read exceeded slow-load threshold (LOADING) or finished (IDLE); excludes prefetch. */
  | { type: "CONTENT_LOADING"; state: "LOADING" | "IDLE" }
  | { type: "DIAGNOSTIC"; code: string; message: string };

export type RuntimeEventListenerV1 = (event: RuntimeEventV1) => void;

export interface PlayerRuntimeV1 {
  mount(target: HTMLElement): Promise<void>;
  /** Replies only to the currently published startup choice. Cancel using exit(). */
  respondToStartupInteraction?(id: string, choiceId: string): Promise<void>;
  /** Ask the native window to close, resuming input for its confirmation UI.
   * Resolves after dispatch; refusal/cancellation keeps the session live.
   * Accepted close reports EXIT_REQUESTED with final writes. exit() still forces cleanup. */
  requestClose?(): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  checkpoint(request?: RuntimeCheckpointRequestV1): Promise<RuntimeCheckpointV1>;
  /** GAME_SAVE: acknowledge this exact payload only after durable Host persistence succeeds. */
  acknowledgeCheckpoint?(checkpoint: RuntimeCheckpointV1): Promise<void>;
  screenshot(): Promise<Blob>;
  setVolume(value: number): Promise<void>;
  setVideoMode(mode: RuntimeVideoModeV1): Promise<void>;
  /** Supported when capabilities.renderResolutions is declared. */
  setRenderResolution?(mode: RuntimeRenderResolutionV1): Promise<void>;
  openNativeSettings(panel: "controls" | "display" | "core"): Promise<void>;
  closeNativeSettings(): Promise<void>;
  setInputFilter(policy: RuntimeInputFilterPolicyV1 | null): Promise<void>;
  /** Live-updates per-port keyboard and gamepad bindings after releasing held inputs. */
  setInputMapping?(mapping: RuntimeInputMappingV1 | null): Promise<void>;
  /** Live-updates physical gamepad port assignments and remote-owned port muting. */
  setPortRouting?(routing: RuntimePortRoutingV1 | null): Promise<void>;
  /** Returns current physical gamepad discovery and effective P1..P4 port routing. */
  getPortRoutingState?(): RuntimePortRoutingSnapshotV1;
  /** May be configured before mount. Captures only declared shortcuts while RUNNING/PAUSED.
   * Input filtering suppression, editable fields, modifiers and composition disable capture.
   * Reserved key repeats are consumed without emitting another action. */
  setHostShortcutPolicy(policy: RuntimeHostShortcutPolicyV1 | null): Promise<void>;
  getState(): RuntimeStateV1;
  /** Session capabilities match the selected Target declaration. */
  getCapabilities(): RuntimeCapabilitiesV1;
  /** Declares which Host shortcuts may intercept the focused game's keyboard input. */
  getInputCapabilities(): RuntimeInputCapabilitiesV1;
  getCheckpointAvailability(): RuntimeCheckpointAvailabilityV1;
  getCanvas(): HTMLCanvasElement | null;
  getGamepadCursor?(): RuntimeGamepadCursorV1 | null;
  getTouchGamepad?(): RuntimeTouchGamepadV1 | null;
  getTouchStick?(): RuntimeTouchStickV1 | null;
  getFrameCount(): number | null;
  /** Optional adapter observation capability; never pauses or resumes the game. */
  startInputDiagnostics?(): RuntimeInputDiagnosticsV1;
  /** Optional adapter audio observation capability; never alters audio playback. */
  startAudioDiagnostics?(): RuntimeAudioDiagnosticsV1;
  /** Optional adapter network observation capability; never alters network behavior. */
  startNetworkDiagnostics?(): RuntimeNetworkDiagnosticsV1;
  /** Optional core-specific sanitized diagnostic snapshot attached to exported debug reports. */
  getDiagnosticSnapshot?(): Promise<Record<string, unknown> | null> | Record<string, unknown> | null;
  /** Absent when the current runtime does not expose editable game values. */
  getGameEditor?(): RuntimeGameEditorV1 | null;
  /** Captures a live MediaStream (canvas video + passively tapped Web Audio) for remote play/spectating. */
  captureMediaStream?(options?: { fps?: number }): Promise<RuntimeMediaStreamHandleV1 | null>;
  /** Returns the multi-port remote gamepad injector when capabilities.multiplayer?.remoteInput is true. */
  getMultiplayerInput?(): RuntimeMultiplayerInputV1 | null;
  subscribe(listener: RuntimeEventListenerV1): () => void;
  exit(): Promise<void>;
}

/** Normalized W3C standard gamepad snapshot for remote port injection. */
export type RuntimeStandardGamepadStateV1 = {
  /** 17-bit W3C standard gamepad button bitmask (buttons[0..16]). */
  buttonsMask: number;
  /** 4 normalized axes in [-1, 1]: [leftX, leftY, rightX, rightY]. */
  axes: readonly [number, number, number, number];
};

export interface RuntimeMultiplayerInputV1 {
  /** Applies a full standard gamepad snapshot to 0-based port (0..maxPorts-1). */
  setPortGamepadState(port: number, state: RuntimeStandardGamepadStateV1): void;
  /** Releases all held buttons and axes for the given port immediately. */
  releasePort(port: number): void;
  /** Releases all remote ports immediately. */
  releaseAll(): void;
}

export type RuntimeMediaVideoMetadataV1 = {
  /** Target display aspect ratio (width / height) when encoded pixels are non-square (e.g. NES 512x448 -> 4/3). */
  displayAspect?: number | null;
  /** True when every native pixel is aligned to exact 2x2 YUV 4:2:0 chroma blocks (e.g. even-integer 2x pre-upscale). */
  chromaAligned2x?: boolean;
};

export interface RuntimeMediaStreamHandleV1 {
  stream: MediaStream;
  /** Optional dynamic video metadata describing display aspect ratio and 2x2 chroma alignment of the captured track. */
  getVideoMetadata?(): RuntimeMediaVideoMetadataV1;
  /** Stops capture and detaches any audio tap without interrupting local gameplay. */
  stop(): void;
}

export interface RuntimeFrameV1 {
  element: HTMLIFrameElement;
  contentWindow: WindowProxy;
  origin: string;
}

export interface RuntimeHostV1 {
  signal: AbortSignal;
  /** Device preference for managed content; omitted means ON_DEMAND. */
  contentLoading?: "ON_DEMAND" | "PRELOAD";
  /** Initial on-screen control preference, applied before the game appears. Defaults to true. */
  touchGamepadEnabled?: boolean;
  /** On-screen stick behaviour for this launch. Defaults to FLOATING. */
  touchStickMode?: RuntimeTouchStickModeV1;
  /** Initial render resolution limit preference, applied before mount when supported. */
  renderResolution?: RuntimeRenderResolutionV1;
  /** Initial resolved P1..P4 input mapping, applied before the game starts. */
  inputMapping?: RuntimeInputMappingV1;
  /** Initial physical gamepad port assignments / remote-owned ports. */
  portRouting?: RuntimePortRoutingV1;
  /** Stable authenticated account UUID for local persistence partitioning. */
  storageOwner?: string;
  mountFrame(target: HTMLElement, input: { resourceRole: string | null }): Promise<RuntimeFrameV1>;
  loadRestore(descriptor: RestoreDescriptorV1 | null): Promise<Uint8Array | null>;
  reportDiagnostic(input: { code: string; message: string }): void;
}

export type RestoreDescriptorV1 =
  | { kind: "HTTP"; url: string; format: string; sha256: string; sizeBytes: number }
  | { kind: "LOCAL"; format: string; sha256: string; sizeBytes: number };
export type RuntimeResourceIdentityV1 = { role: string; ordinal: number };
export type RuntimeBlobResourceV1 = RuntimeResourceIdentityV1 & {
  kind: "ROM_BLOB" | "SEEKABLE_BLOB" | "WASM4_CART";
  url: string;
  sha256: string;
  sizeBytes: number;
  rangeRequired: boolean;
};
export type RuntimeFileTreeResourceV1 = RuntimeResourceIdentityV1 & {
  kind: "FILE_TREE";
  indexUrl: string;
  contentDigest: string;
  /** Verified digest of the delivered mapped index facts, when projected independently. */
  indexDigest?: string;
};
export type RuntimeWebResourceV1 = RuntimeResourceIdentityV1 & {
  kind: "NATIVE_WEB" | "ISOLATED_WEB";
  bridgeUrl: string;
  indexUrl: string;
  origin: string;
  entryUrl: string;
  entryFile: string;
  contentDigest: string;
};
export type RuntimeFileEntryV1 = {
  logicalName: string;
  virtualPath: string;
  url: string;
  sha256: string;
  sizeBytes: number;
};
export type RuntimeFileSetResourceV1 = RuntimeResourceIdentityV1 & {
  kind: "BIOS_BUNDLE" | "EXTERNAL_FILE_SET";
  files: RuntimeFileEntryV1[];
};

export type RuntimeResourceV1 = RuntimeBlobResourceV1 | RuntimeFileTreeResourceV1 |
  RuntimeWebResourceV1 | RuntimeFileSetResourceV1;

export type RuntimeJSONValueV1 = null | boolean | string | number |
  RuntimeJSONValueV1[] | { [key: string]: RuntimeJSONValueV1 };
export type TargetOptionsV1 = { [key: string]: RuntimeJSONValueV1 };

export type LaunchEnvelopeV1 = {
  schemaVersion: 1;
  session: {
    id: string;
    purpose: RuntimePurposeV1;
    mode: RuntimeModeV1;
    title: string;
    platformName: string;
    coreName: string;
    returnTo: string;
    warnings: string[];
  };
  runtime: {
    coreId: string;
    coreFingerprint: string;
    romHash: string;
    providerId: string;
    providerVersion: string;
    providerApiVersion: 1;
    bundleSha256: string;
    targetId: string;
    capabilities: RuntimeCapabilitiesV1;
    // GAME_SAVE may require the game's save/load menu.
    checkpoint: { writeFormat: string; readFormats: string[]; maxBytes: number; semantics: "INSTANT" | "GAME_SAVE" } | null;
    moduleUrl: string;
    moduleSha256: string;
    runtimeBaseUrl: string;
  };
  resources: RuntimeResourceV1[];
  targetOptions: TargetOptionsV1;
  restore: RestoreDescriptorV1 | null;
};

export type ProviderLaunchRequestV1 = LaunchEnvelopeV1;

export type ContentCacheReclaimRequestV1 = {
  // Reclamation target, not a hard ceiling: cache objects are removed whole.
  targetBytes: number;
  signal?: AbortSignal;
};
export type ContentCacheReclaimResultV1 = {
  reclaimedBytes: number;
  removedObjects: number;
};

export type ContentCacheInspectRequestV1 = { signal?: AbortSignal };
export type ContentCacheSummaryV1 = {
  // Receipted content bytes, including retained generations; not physical disk usage.
  cachedBytes: number;
  objectCount: number;
  canClear: boolean;
};
export type ContentCacheClearRequestV1 = {
  // Exclusive object-key cursor returned by the previous bounded batch.
  afterKey?: string;
  signal?: AbortSignal;
};
export type ContentCacheClearResultV1 = ContentCacheReclaimResultV1 & {
  skippedObjects: number;
  nextKey: string | null;
};

export interface ProviderModuleV1 {
  providerId: string;
  providerVersion: string;
  providerApiVersion: 1;
  createRuntime(request: unknown, host: RuntimeHostV1): Promise<PlayerRuntimeV1>;
  // Only idle, reconstructible Content I/O cache; never native saves or drafts.
  // Independent of a PlayerRuntime, including after its final snapshot/exit.
  reclaimContentCache(request: ContentCacheReclaimRequestV1): Promise<ContentCacheReclaimResultV1>;
  inspectContentCache(request?: ContentCacheInspectRequestV1): Promise<ContentCacheSummaryV1>;
  clearContentCache(request: ContentCacheClearRequestV1): Promise<ContentCacheClearResultV1>;
}
