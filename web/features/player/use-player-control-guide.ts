"use client";

import { useCallback, useRef, useState } from "react";
import { useResource } from "@/lib/use-resource";
import { loadRuntimeCatalog, resolveCoreDisplayName } from "@/lib/runtime-catalog";
import { resolveControlGuide } from "@/lib/control-guide";
import type { LaunchEnvelopeV1 } from "./runtime/contract";

export function usePlayerControlGuide(envelope: LaunchEnvelopeV1) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const catalog = useResource(loadRuntimeCatalog);
  const guide = resolveControlGuide(catalog.data, {
    coreId: envelope.runtime.coreId,
    targetId: envelope.runtime.targetId,
    platformName: envelope.session.platformName,
  });
  const coreName =
    resolveCoreDisplayName(catalog.data, envelope.runtime.coreId) || envelope.session.coreName;
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  return { open, guide, coreName, show, close, triggerRef };
}
