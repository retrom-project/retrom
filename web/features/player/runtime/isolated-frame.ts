import type { LaunchEnvelopeV1, RuntimeWebResourceV1 } from "./contract";
import { isRetryableHttpStatus, retryTransient } from "./retry";

const ISOLATION_HANDSHAKE_TIMEOUT_MS = 30_000;

export async function prepareIsolatedFrame(
  frame: HTMLIFrameElement,
  envelope: LaunchEnvelopeV1,
  resource: RuntimeWebResourceV1,
  signal: AbortSignal,
) {
  const runId = envelope.session.id;
  const url = new URL(
    `/__retrom/runtime-isolation/${runId}/shell.html`,
    resource.origin,
  );
  const bridge = await retryTransient(
    async () => {
      const bridgeResponse = await fetch(resource.bridgeUrl, {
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
    (error) => {
      if (error instanceof Error && "retryable" in error) {
        return (error as Error & { retryable?: boolean }).retryable === true;
      }
      return true;
    },
    signal,
  );
  if (bridge.length > 2 * 1024 * 1024) {
    throw new Error("PLAYER_RUNTIME_BRIDGE_INVALID");
  }
  const configuration = {
    parentOrigin: location.origin,
    runId,
    entryFile: resource.entryFile,
    bridge,
  };
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () => finish(new Error("PLAYER_RUNTIME_FRAME_TIMEOUT")),
      ISOLATION_HANDSHAKE_TIMEOUT_MS,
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
        event.origin !== resource.origin ||
        !event.data ||
        typeof event.data !== "object" ||
        !("type" in event.data) ||
        event.data.type !== "RETROM_ISOLATION_READY"
      ) {
        return;
      }
      frame.contentWindow?.postMessage(
        { type: "RETROM_ISOLATION_CONFIGURE", configuration },
        resource.origin,
      );
      finish();
    }
    window.addEventListener("message", receive);
    signal.addEventListener("abort", aborted, { once: true });
    frame.src = url.href;
  });
}
