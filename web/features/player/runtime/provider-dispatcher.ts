import type {
  ContentCacheReclaimRequestV1,
  ContentCacheReclaimResultV1,
  LaunchEnvelopeV1,
  PlayerRuntimeV1,
  ProviderModuleV1,
  RuntimeCapabilitiesV1,
  RuntimeHostV1,
} from "./contract";
import { validateLaunchEnvelopeBoundary, validateProviderModuleReference, type ProviderModuleReference } from "./envelope";
import { PlayerRuntimeError, playerRuntimeError } from "./errors";
import { isAbortError, isRetryableHttpStatus, retryTransient } from "./retry";

export type ProviderImporter = (url: string) => Promise<unknown>;
export type DispatcherEnvironment = {
  createModuleUrl(blob: Blob): string;
  crossOriginIsolated: boolean;
  fetcher: typeof fetch;
  revokeModuleUrl(url: string): void;
  sha256(bytes: Uint8Array): Promise<string>;
};

const maximumModuleBytes = 8 * 1024 * 1024;
const chunkSpecifierPattern =
  /(\b(?:from|import|export)\s*(?:\(\s*)?)(["'])(\.\/chunks\/[A-Za-z0-9._-]+\.mjs)\2/g;

export async function loadProviderRuntime(
  envelopeValue: unknown,
  host: RuntimeHostV1,
  importer: ProviderImporter = importProviderModule,
  environment: Partial<DispatcherEnvironment> = {},
): Promise<PlayerRuntimeV1> {
  const envelope = validateLaunchEnvelopeBoundary(envelopeValue);
  const dispatcher = dispatcherEnvironment(environment);
  if (
    envelope.runtime.capabilities.requiresThreads &&
    !dispatcher.crossOriginIsolated
  ) {
    throw playerRuntimeError("PLAYER_RUNTIME_THREADS_UNAVAILABLE");
  }
  const provider = await loadProviderModule(envelope.runtime, host.signal, importer, dispatcher);
  const runtime = await provider.createRuntime(envelope, host);
  validatePlayerRuntime(runtime, envelope);
  return runtime;
}

export async function reclaimProviderContentCache(
  envelopeValue: unknown,
  request: ContentCacheReclaimRequestV1,
  importer: ProviderImporter = importProviderModule,
  environment: Partial<DispatcherEnvironment> = {},
): Promise<ContentCacheReclaimResultV1> {
  const envelope = validateLaunchEnvelopeBoundary(envelopeValue);
  const signal = AbortSignal.any([
    AbortSignal.timeout(15000),
    ...(request.signal ? [request.signal] : []),
  ]);
  signal.throwIfAborted();
  const provider = await loadProviderModule(envelope.runtime, signal, importer, dispatcherEnvironment(environment));
  signal.throwIfAborted();
  // Await the Provider's safe cancellation boundary; never release its locks
  // through a race while storage deletion is still in progress.
  return provider.reclaimContentCache({ ...request, signal });
}

export async function loadInstalledProviderModule(
  reference: unknown,
  signal: AbortSignal,
  importer: ProviderImporter = importProviderModule,
  environment: Partial<DispatcherEnvironment> = {},
): Promise<ProviderModuleV1> {
  signal.throwIfAborted();
  const runtime = validateProviderModuleReference(reference);
  const provider = await loadProviderModule(runtime, signal, importer, dispatcherEnvironment(environment));
  signal.throwIfAborted();
  return provider;
}

async function loadProviderModule(
  runtime: ProviderModuleReference,
  signal: AbortSignal | undefined,
  importer: ProviderImporter,
  dispatcher: DispatcherEnvironment,
) {
  const moduleBytes = await fetchProviderModule(runtime, signal, dispatcher);
  const blobPayload = resolveChunkModuleSpecifiers(moduleBytes, runtime.moduleUrl);
  const moduleUrl = dispatcher.createModuleUrl(
    new Blob([blobPayload], {
      type: "text/javascript; charset=utf-8",
    }),
  );
  let imported: unknown;
  try {
    imported = await retryTransient(
      () => importer(moduleUrl),
      (error) => error instanceof TypeError,
      signal,
    );
  } catch (error) {
    if (isAbortError(error, signal)) {
      throw error;
    }
    if (error instanceof TypeError) {
      throw unavailableModule();
    }
    throw invalidModule();
  } finally {
    dispatcher.revokeModuleUrl(moduleUrl);
  }
  return validateProviderModule(imported, runtime);
}

function resolveChunkModuleSpecifiers(
  moduleBytes: Uint8Array<ArrayBuffer>,
  moduleUrl: string,
): BlobPart {
  // Verified client.mjs runs from an opaque blob: URL, where relative ./chunks/*.mjs
  // specifiers cannot resolve natively. Rewrite verified chunk specifiers to absolute
  // same-origin URLs anchored at runtime.moduleUrl so both static and lazy chunks load.
  const source = new TextDecoder().decode(moduleBytes);
  if (!source.includes("./chunks/")) {
    return moduleBytes;
  }
  const baseOrigin =
    typeof globalThis.location?.href === "string" &&
    /^https?:\/\//iu.test(globalThis.location.href)
      ? globalThis.location.href
      : "http://localhost/";
  const moduleBase = new URL(moduleUrl, baseOrigin);
  return source.replace(
    chunkSpecifierPattern,
    (full, prefix: string, quote: string, specifier: string) => {
      if (specifier.includes("..")) {
        return full;
      }
      const resolved = new URL(specifier, moduleBase);
      if (resolved.origin !== moduleBase.origin || /["'\\]/u.test(resolved.href)) {
        return full;
      }
      return `${prefix}${quote}${resolved.href}${quote}`;
    },
  );
}

function dispatcherEnvironment(
  overrides: Partial<DispatcherEnvironment>,
): DispatcherEnvironment {
  return {
    createModuleUrl:
      overrides.createModuleUrl ?? ((blob) => URL.createObjectURL(blob)),
    crossOriginIsolated:
      overrides.crossOriginIsolated ?? globalThis.crossOriginIsolated === true,
    fetcher:
      overrides.fetcher ?? ((input, init) => globalThis.fetch(input, init)),
    revokeModuleUrl:
      overrides.revokeModuleUrl ?? ((url) => URL.revokeObjectURL(url)),
    sha256: overrides.sha256 ?? digestSha256,
  };
}

async function fetchProviderModule(
  runtime: ProviderModuleReference,
  signal: AbortSignal | undefined,
  environment: DispatcherEnvironment,
) {
  return retryTransient(
    () => fetchProviderModuleOnce(runtime, signal, environment),
    (error) =>
      error instanceof PlayerRuntimeError &&
      error.code === "PLAYER_PROVIDER_MODULE_UNAVAILABLE",
    signal,
  );
}

async function fetchProviderModuleOnce(
  runtime: ProviderModuleReference,
  signal: AbortSignal | undefined,
  environment: DispatcherEnvironment,
) {
  const response = await requestModuleResponse(runtime.moduleUrl, signal, environment);
  const compressed = parseModuleEncoding(response);
  const declaredLength = parseDeclaredModuleLength(response);
  const bytes = await readModuleBytes(response, signal);
  if (bytes.byteLength < 1 || (!compressed && declaredLength !== null && bytes.byteLength !== declaredLength)) {
    throw invalidModule();
  }
  if ((await environment.sha256(bytes)) !== runtime.moduleSha256) {
    throw playerRuntimeError("PLAYER_PROVIDER_MODULE_DIGEST_INVALID");
  }
  return bytes;
}

async function requestModuleResponse(
  moduleUrl: string,
  signal: AbortSignal | undefined,
  environment: DispatcherEnvironment,
) {
  let response: Response;
  try {
    response = await environment.fetcher(moduleUrl, {
      cache: "default",
      credentials: "same-origin",
      redirect: "error",
      signal,
    });
  } catch (error) {
    if (isAbortError(error, signal)) {
      throw error;
    }
    throw unavailableModule();
  }
  if (!response.ok) {
    throw isRetryableHttpStatus(response.status) ? unavailableModule() : invalidModule();
  }
  if (response.headers.get("content-type") !== "text/javascript; charset=utf-8") {
    throw invalidModule();
  }
  return response;
}

function parseDeclaredModuleLength(response: Response): number | null {
  const raw = response.headers.get("content-length");
  if (raw === null) {
    return null;
  }
  if (!/^(0|[1-9][0-9]*)$/u.test(raw)) {
    throw invalidModule();
  }
  const value = Number(raw);
  if (value < 1 || value > maximumModuleBytes) {
    throw invalidModule();
  }
  return value;
}

async function readModuleBytes(response: Response, signal: AbortSignal | undefined) {
  try {
    return await readBoundedBody(response, maximumModuleBytes);
  } catch (error) {
    if (error instanceof PlayerRuntimeError || isAbortError(error, signal)) {
      throw error;
    }
    throw unavailableModule();
  }
}

function parseModuleEncoding(response: Response): boolean {
  const encoding = response.headers.get("content-encoding")?.trim().toLowerCase() ?? "";
  if (encoding === "br" || encoding === "gzip") {
    return true;
  }
  if (encoding === "" || encoding === "identity") {
    return false;
  }
  throw invalidModule();
}

async function readBoundedBody(response: Response, maximumBytes: number) {
  if (!response.body) {
    throw invalidModule();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > maximumBytes) {
        throw invalidModule();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function digestSha256(bytes: Uint8Array) {
  const copy = Uint8Array.from(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

function validateProviderModule(
  value: unknown,
  runtime: ProviderModuleReference,
): ProviderModuleV1 {
  if (
    !record(value) ||
    !exactKeys(value, [
      "clearContentCache",
      "createRuntime",
      "inspectContentCache",
      "providerApiVersion",
      "providerId",
      "providerVersion",
      "reclaimContentCache",
    ]) ||
    value.providerId !== runtime.providerId ||
    value.providerVersion !== runtime.providerVersion ||
    value.providerApiVersion !== runtime.providerApiVersion ||
    typeof value.createRuntime !== "function" ||
    typeof value.inspectContentCache !== "function" ||
    typeof value.clearContentCache !== "function" ||
    typeof value.reclaimContentCache !== "function"
  ) {
    throw invalidModule();
  }
  return value as unknown as ProviderModuleV1;
}

function validatePlayerRuntime(
  value: unknown,
  envelope: LaunchEnvelopeV1,
): asserts value is PlayerRuntimeV1 {
  if (!record(value)) {
    throw invalidModule();
  }
  for (const method of [
    "mount",
    "pause",
    "resume",
    "checkpoint",
    "screenshot",
    "exit",
    "getState",
    "getCapabilities",
    "getCheckpointAvailability",
    "getInputCapabilities",
    "getCanvas",
    "getFrameCount",
    "setVolume",
    "setVideoMode",
    "openNativeSettings",
    "closeNativeSettings",
    "setInputFilter",
    "setHostShortcutPolicy",
    "subscribe",
  ]) {
    if (typeof value[method] !== "function") {
      throw invalidModule();
    }
  }
  const runtime = value as unknown as PlayerRuntimeV1;
  if (
    envelope.runtime.checkpoint?.semantics === "GAME_SAVE" &&
    typeof runtime.acknowledgeCheckpoint !== "function"
  ) {
    throw invalidModule();
  }
  if (
    envelope.runtime.capabilities.renderResolutions?.length &&
    typeof runtime.setRenderResolution !== "function"
  ) {
    throw invalidModule();
  }
  if (
    runtime.getState() !== "CREATED" ||
    !validSessionCapabilities(
      runtime.getCapabilities(),
      envelope.runtime.capabilities,
    )
  ) {
    throw invalidModule();
  }
}

function validSessionCapabilities(
  actual: ReturnType<PlayerRuntimeV1["getCapabilities"]>,
  expected: LaunchEnvelopeV1["runtime"]["capabilities"],
) {
  if (
    !record(actual) ||
    !exactKeys(actual, [
      "checkpoint",
      ...(Object.hasOwn(actual, "contentLoading") ? ["contentLoading"] : []),
      "frameCounter",
      "frameMode",
      "inputFilter",
      ...(Object.hasOwn(actual, "multiplayer") ? ["multiplayer"] : []),
      "nativeSettings",
      "pause",
      ...(Object.hasOwn(actual, "renderResolutions") ? ["renderResolutions"] : []),
      "requiresThreads",
      "screenshot",
      "standardGamepad",
      "videoModes",
      "volume",
    ])
  ) {
    return false;
  }
  const scalarKeys = [
    "checkpoint",
    "frameCounter",
    "frameMode",
    "inputFilter",
    "nativeSettings",
    "pause",
    "requiresThreads",
    "screenshot",
    "standardGamepad",
    "volume",
  ] as const;
  return (
    actual.contentLoading === expected.contentLoading &&
    scalarKeys.every((key) => actual[key] === expected[key]) &&
    optionalMultiplayerEqual(actual.multiplayer, expected.multiplayer) &&
    optionalStringArraysEqual(actual.renderResolutions, expected.renderResolutions) &&
    stringArraysEqual(actual.videoModes, expected.videoModes)
  );
}

function optionalMultiplayerEqual(
  actual: RuntimeCapabilitiesV1["multiplayer"],
  expected: RuntimeCapabilitiesV1["multiplayer"],
) {
  if (actual === undefined || expected === undefined) {
    return actual === expected;
  }
  return (
    actual.maxPorts === expected.maxPorts &&
    actual.mediaStream === expected.mediaStream &&
    actual.remoteInput === expected.remoteInput &&
    actual.rollback === expected.rollback
  );
}

function optionalStringArraysEqual(
  actual: unknown,
  expected: readonly string[] | undefined,
) {
  if (actual === undefined || expected === undefined) {
    return actual === expected;
  }
  return stringArraysEqual(actual, expected);
}

function stringArraysEqual(actual: unknown, expected: readonly string[]) {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  );
}

async function importProviderModule(url: string): Promise<unknown> {
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: string[]) {
  const keys = Object.keys(value).sort();
  return (
    keys.length === expected.length &&
    keys.every((key, index) => key === expected[index])
  );
}

function invalidModule() {
  return playerRuntimeError("PLAYER_PROVIDER_MODULE_INVALID");
}

function unavailableModule() {
  return playerRuntimeError("PLAYER_PROVIDER_MODULE_UNAVAILABLE");
}
