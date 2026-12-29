"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast-provider";
import { hapticTick } from "@/lib/haptics";
import { buildGameShareUrl, copyTextToClipboard } from "@/lib/share-game-link";

const COPIED_RESET_MS = 1800;

export function useGameLinkShare() {
  const { notify } = useToast();
  const [copied, setCopied] = useState(false);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const copyGameLink = useCallback(
    async (gameId: string): Promise<boolean> => {
      const url = buildGameShareUrl(gameId);
      hapticTick(10);
      const ok = await copyTextToClipboard(url);
      if (ok) {
        setCopied(true);
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setCopied(false);
        }, COPIED_RESET_MS);
        notify({ tone: "good", message: "已复制游戏链接" });
        return true;
      }
      setFallbackUrl(url);
      return false;
    },
    [notify],
  );

  const closeFallback = useCallback(() => {
    setFallbackUrl(null);
  }, []);

  return { copied, fallbackUrl, copyGameLink, closeFallback };
}

export function ManualCopyLinkDialog({
  url,
  onClose,
  portalToBody = false,
}: {
  url: string | null;
  onClose: () => void;
  portalToBody?: boolean;
}) {
  return (
    <ConfirmDialog
      open={Boolean(url)}
      title="复制游戏链接"
      description="当前浏览器无法自动复制，请选择下方链接手动复制。"
      hideCancel
      confirmLabel="关闭"
      role="dialog"
      portalToBody={portalToBody}
      onCancel={onClose}
      onConfirm={onClose}
    >
      {url ? (
        <label className="manual-copy-field">
          <span>游戏链接</span>
          <input
            type="text"
            readOnly
            value={url}
            aria-label="游戏分享链接"
            onFocus={(event) => event.currentTarget.select()}
            onClick={(event) => event.currentTarget.select()}
          />
        </label>
      ) : null}
    </ConfirmDialog>
  );
}
