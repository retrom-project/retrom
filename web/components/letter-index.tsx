"use client";
import Image from "next/image";
import { useRef, useState, type PointerEvent } from "react";
import type { TitleLetter } from "@/lib/letter-sections";

type Props = {
  letters: readonly TitleLetter[];
  current: string;
  variant: "horizontal" | "vertical";
  onPick: (offset: number, letter: string) => void;
};

type ScrubState = {
  item: TitleLetter;
  anchorY: number;
};

/**
 * Title-order letter jump index.
 * - horizontal: sticky desktop bar below the toolbar
 * - vertical: slim right-edge mobile scrub rail with scrim and left-anchored cover-preview card
 */
export function LetterIndex({ letters, current, variant, onPick }: Props) {
  if (letters.length < 2) {
    return null;
  }
  return variant === "vertical" ? (
    <VerticalLetterRail letters={letters} onPick={onPick} />
  ) : (
    <nav className="letter-index-bar" aria-label="按字母跳转">
      <span className="letter-index-label">字母</span>
      <div className="letter-index-items">
        {letters.map((item) => (
          <button
            key={item.letter}
            type="button"
            className="letter-index-button"
            aria-current={item.letter === current ? "true" : undefined}
            title={`${item.letter} · ${item.count} 款游戏`}
            onClick={() => onPick(item.offset, item.letter)}
          >
            {item.letter}
          </button>
        ))}
      </div>
    </nav>
  );
}

function VerticalLetterRail({
  letters,
  onPick,
}: Omit<Props, "variant" | "current">) {
  const railRef = useRef<HTMLElement>(null);
  const pointerIdRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const [scrub, setScrub] = useState<ScrubState | null>(null);

  function pickAt(clientY: number): ScrubState {
    const rail = railRef.current;
    if (!rail) {
      return { item: letters[0], anchorY: 240 };
    }
    const rect = rail.getBoundingClientRect();
    const ratio = rect.height > 0 ? (clientY - rect.top) / rect.height : 0;
    const index = Math.max(0, Math.min(letters.length - 1, Math.floor(ratio * letters.length)));
    const rawY = rect.top + ((index + 0.5) / letters.length) * rect.height;
    const viewportHeight = typeof window === "undefined" ? 844 : window.innerHeight;
    const anchorY = Math.max(132, Math.min(viewportHeight - 138, rawY));
    return { item: letters[index], anchorY };
  }

  function handlePointerDown(event: PointerEvent<HTMLElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    pointerIdRef.current = event.pointerId;
    suppressClickRef.current = false;
    if (typeof event.currentTarget.setPointerCapture === "function") {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore synthetic pointer events that cannot be captured.
      }
    }
    setScrub(pickAt(event.clientY));
  }

  function handlePointerMove(event: PointerEvent<HTMLElement>) {
    if (pointerIdRef.current !== event.pointerId) {
      return;
    }
    setScrub(pickAt(event.clientY));
  }

  function handlePointerUp(event: PointerEvent<HTMLElement>) {
    if (pointerIdRef.current !== event.pointerId) {
      return;
    }
    const target = pickAt(event.clientY);
    pointerIdRef.current = null;
    suppressClickRef.current = true;
    setScrub(null);
    onPick(target.item.offset, target.item.letter);
  }

  function handlePointerCancel(event: PointerEvent<HTMLElement>) {
    if (pointerIdRef.current !== event.pointerId) {
      return;
    }
    pointerIdRef.current = null;
    suppressClickRef.current = false;
    setScrub(null);
  }

  return (
    <>
      {scrub ? <div className="letter-scrub-scrim" aria-hidden="true" /> : null}
      <nav
        ref={railRef}
        className={`letter-index-rail${scrub ? " is-scrubbing" : ""}`}
        aria-label="按字母跳转"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      >
        {letters.map((item) => (
          <button
            key={item.letter}
            type="button"
            className="letter-index-rail-item"
            title={`${item.letter} · ${item.count} 款游戏`}
            onClick={() => {
              if (suppressClickRef.current) {
                suppressClickRef.current = false;
                return;
              }
              onPick(item.offset, item.letter);
            }}
          >
            {item.letter}
          </button>
        ))}
      </nav>
      {scrub ? <LetterScrubPreviewCard item={scrub.item} anchorY={scrub.anchorY} /> : null}
    </>
  );
}

function LetterScrubPreviewCard({ item, anchorY }: { item: TitleLetter; anchorY: number }) {
  const previews = (item.previews ?? []).slice(0, 8);
  return (
    <div
      className="letter-scrub-card"
      role="status"
      aria-live="polite"
      style={{ top: anchorY }}
    >
      <div className="letter-scrub-head">
        <strong>{item.letter}</strong>
        <span>({item.count})</span>
      </div>
      {previews.length > 0 ? (
        <div className="letter-scrub-grid">
          {previews.map((game) => (
            <div key={game.id} className="letter-scrub-thumb">
              {game.coverUrl ? (
                <Image src={game.coverUrl} alt="" fill sizes="56px" unoptimized />
              ) : (
                <span className="letter-scrub-thumb-fallback">{shortLabel(game.title)}</span>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function shortLabel(title: string) {
  const trimmed = title.trim();
  return Array.from(trimmed).slice(0, 2).join("") || "R";
}
