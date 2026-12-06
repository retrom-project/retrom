import type { RuntimeRenderResolutionV1 } from "./runtime/contract";

export type RenderResolutionMode = RuntimeRenderResolutionV1;

export const renderResolutionOptions = [
  { value: "auto", label: "自动（默认）" },
  { value: "720p", label: "节能（≤720p）" },
  { value: "1080p", label: "高清（≤1080p）" },
  { value: "1440p", label: "超清（≤1440p）" },
  { value: "native", label: "极清（最高 4K）" },
] as const;

const prefix = "retrom:render-resolution:";

export function isRenderResolutionMode(value: unknown): value is RenderResolutionMode {
  return value === "auto" || value === "720p" || value === "1080p" || value === "1440p" || value === "native";
}

export function resolveRenderResolution(
  supported: readonly RenderResolutionMode[] | undefined,
  preferred?: RenderResolutionMode | null,
): RenderResolutionMode | null {
  if (!supported?.length) {
    return null;
  }
  if (preferred && supported.includes(preferred)) {
    return preferred;
  }
  if (supported.includes("auto")) {
    return "auto";
  }
  return supported[0];
}

export function readRenderResolutionPreference(coreId: string): RenderResolutionMode | null {
  try {
    const value = window.localStorage.getItem(`${prefix}${coreId}`);
    return isRenderResolutionMode(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeRenderResolutionPreference(coreId: string, mode: RenderResolutionMode): void {
  try {
    window.localStorage.setItem(`${prefix}${coreId}`, mode);
  } catch {
    /* Without browser storage the choice still applies to the active session. */
  }
}
