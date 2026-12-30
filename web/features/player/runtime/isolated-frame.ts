import type { LaunchEnvelopeV1, RuntimeWebResourceV1 } from "./contract";
import { isRetryableHttpStatus, retryTransient } from "./retry";

const ISOLATION_HANDSHAKE_TIMEOUT_MS = 30_000;
const ISOLATION_HANDSHAKE_RETRY_DELAYS_MS = [1_000, 2_000] as const;

export type IsolatedFrameOptions = {
  handshakeTimeoutMs?: number;
  handshakeRetryDelaysMs?: readonly number[];
};

export async function prepareIsolatedFrame(
  frame: HTMLIFrameElement,
  envelope: LaunchEnvelopeV1,
  resource: RuntimeWebResourceV1,
  signal: AbortSignal,
  options: IsolatedFrameOptions = {},
) {
  const runId = envelope.session.id;
  const url = new URL(
    `/__retrom/runtime-isolation/${runId}/shell.html`,
    resource.origin,
  );
  const bridge = await fetchIsolationBridge(resource.bridgeUrl, signal);
  if (bridge.length > 2 * 1024 * 1024) {
    throw new Error("PLAYER_RUNTIME_BRIDGE_INVALID");
  }
  const configuration = {
    parentOrigin: location.origin,
    runId,
    entryFile: resource.entryFile,
    bridge,
  };
  const timeoutMs = options.handshakeTimeoutMs ?? ISOLATION_HANDSHAKE_TIMEOUT_MS;
  const retryDelays = options.handshakeRetryDelaysMs ?? ISOLATION_HANDSHAKE_RETRY_DELAYS_MS;
  await retryTransient(
    (attempt) => {
      if (attempt > 0) {
        frame.src = "about:blank";
      }
      return waitForIsolationHandshake(frame, url.href, resource.origin, configuration, signal, timeoutMs);
    },
    (error) => error instanceof Error && error.message === "PLAYER_RUNTIME_FRAME_TIMEOUT",
    signal,
    retryDelays,
  );
}

function fetchIsolationBridge(bridgeUrl: string, signal: AbortSignal): Promise<string> {
  return retryTransient(
    async () => {
      const bridgeResponse = await fetch(bridgeUrl, {
        credentials: "same-origin",
        signal,
        redirect: "error",
      });
      if (!bridgeResponse.ok) {
        const err = new Error("PLAYER_RUNTIME_BRIDGE_UNAVAILABLE") as Error & { retryable?: boolean };
        err.retryable = isRetryableHttpStatus(bridgeResponse.status);
        throw err;
      }
      return bridgeResponse.text();
    },
    (error) => !(error instanceof Error && "retryable" in error) || (error as Error & { retryable?: boolean }).retryable === true,
    signal,
  );
}

function waitForIsolationHandshake(
  frame: HTMLIFrameElement,
  shellHref: string,
  targetOrigin: string,
  configuration: { parentOrigin: string; runId: string; entryFile: string; bridge: string },
  signal: AbortSignal,
  timeoutMs: number,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () => finish(new Error("PLAYER_RUNTIME_FRAME_TIMEOUT")),
      timeoutMs,
    );
    function finish(error?: Error) {
      clearTimeout(timeout);
      window.removeEventListener("message", receive);
      signal.removeEventListener("abort", aborted);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    }
    function aborted() {
      finish(new DOMException("Aborted", "AbortError"));
    }
    function receive(event: MessageEvent<unknown>) {
      if (
        event.source !== frame.contentWindow ||
        event.origin !== targetOrigin ||
        !event.data ||
        typeof event.data !== "object" ||
        !("type" in event.data) ||
        event.data.type !== "RETROM_ISOLATION_READY"
      ) {
        return;
      }
      frame.contentWindow?.postMessage(
        { type: "RETROM_ISOLATION_CONFIGURE", configuration },
        targetOrigin,
      );
      finish();
    }
    window.addEventListener("message", receive);
    signal.addEventListener("abort", aborted, { once: true });
    frame.src = shellHref;
  });
}
