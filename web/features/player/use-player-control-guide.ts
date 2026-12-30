"use client";

import { useCallback, useRef, useState } from "react";
import { useResource } from "@/lib/use-resource";
import { loadRuntimeCatalog, resolveCoreDisplayName } from "@/lib/runtime-catalog";
import { resolveControlGuide } from "@/lib/control-guide";
import type { Schema } from "@/lib/api/types";
import type { LaunchEnvelopeV1 } from "./runtime/contract";

const noopCatalog = async () => null;

export function usePlayerControlGuide(
  envelope: LaunchEnvelopeV1,
  run?: Pick<Schema<"Run">, "coreName" | "controlGuide" | "inputSchema">,
) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const hasInlinedMetadata = Boolean(
    run && (run.coreName !== undefined || run.controlGuide !== undefined || run.inputSchema !== undefined),
  );
  const catalog = useResource(hasInlinedMetadata ? noopCatalog : loadRuntimeCatalog);
  const guide = hasInlinedMetadata
    ? (run?.controlGuide ?? null)
    : resolveControlGuide(catalog.data, {
        coreId: envelope.runtime.coreId,
        targetId: envelope.runtime.targetId,
        platformName: envelope.session.platformName,
      });
  const coreName =
    (hasInlinedMetadata ? run?.coreName : resolveCoreDisplayName(catalog.data, envelope.runtime.coreId)) ||
    envelope.session.coreName;
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  return { open, guide, coreName, show, close, triggerRef };
}
