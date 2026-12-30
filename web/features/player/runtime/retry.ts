export const DEFAULT_TRANSIENT_BACKOFF_MS = [400, 1_200] as const;

export function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true;
  }
  return error instanceof DOMException && error.name === "AbortError";
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Retries transient failures with bounded exponential backoff, honoring AbortSignal. */
export async function retryTransient<T>(
  operation: (attempt: number) => Promise<T>,
  shouldRetry: (error: unknown) => boolean,
  signal?: AbortSignal,
  delaysMs: readonly number[] = DEFAULT_TRANSIENT_BACKOFF_MS,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    try {
      return await operation(attempt);
    } catch (error) {
      if (isAbortError(error, signal) || attempt >= delaysMs.length || !shouldRetry(error)) {
        throw error;
      }
      await sleepWithAbort(delaysMs[attempt], signal);
    }
  }
}
