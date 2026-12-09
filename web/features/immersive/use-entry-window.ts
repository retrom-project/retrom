"use client";
import type { PageRequest } from "@/lib/use-infinite-resource";
import { useWindowedResource, type WindowedResource } from "@/lib/use-windowed-resource";
import { entryId, type ImmersivePage } from "./immersive-data";

export type EntryWindow = WindowedResource<ImmersivePage>;

export function useEntryWindow(
  loader: (request: PageRequest) => Promise<ImmersivePage>,
  startOffset: number,
): EntryWindow {
  return useWindowedResource(loader, entryId, startOffset);
}
