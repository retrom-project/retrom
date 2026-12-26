import type { ReactNode } from "react";
import styles from "./control-guide.module.css";

type FaceSymbol = "×" | "○" | "□" | "△";
type ArrowSymbol = "↑" | "↓" | "←" | "→";

const FACE_META: Record<FaceSymbol, { tone: string; shape: ReactNode }> = {
  "×": {
    tone: "cross",
    shape: <path d="M4.6 4.6 11.4 11.4M11.4 4.6 4.6 11.4" />,
  },
  "○": {
    tone: "circle",
    shape: <circle cx="8" cy="8" r="4.1" />,
  },
  "□": {
    tone: "square",
    shape: <rect x="4.1" y="4.1" width="7.8" height="7.8" rx="1.2" />,
  },
  "△": {
    tone: "triangle",
    shape: <path d="M8 3.6 12.3 11.3H3.7Z" />,
  },
};

const ARROW_SHAPES: Record<ArrowSymbol, ReactNode> = {
  "↑": <path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7" />,
  "↓": <path d="M8 3.5v9M4.5 9 8 12.5 11.5 9" />,
  "←": <path d="M12.5 8h-9M7 4.5 3.5 8 7 11.5" />,
  "→": <path d="M3.5 8h9M9 4.5 12.5 8 9 11.5" />,
};

function isFaceSymbol(value: string): value is FaceSymbol {
  return value in FACE_META;
}

function isArrowSymbol(value: string): value is ArrowSymbol {
  return value in ARROW_SHAPES;
}

function PlayStationFaceBadge({
  symbol,
  compact = false,
}: {
  symbol: FaceSymbol;
  compact?: boolean;
}) {
  const { tone, shape } = FACE_META[symbol];
  return (
    <span
      className={compact ? `${styles.faceBadge} ${styles.faceBadgeCompact}` : styles.faceBadge}
      data-symbol={tone}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {shape}
      </svg>
      <span className={styles.srOnly}>{symbol}</span>
    </span>
  );
}

export function ControlRichText({
  text,
  compact = false,
}: {
  text: string;
  compact?: boolean;
}) {
  const parts = text.split(/([×○□△])/u);
  if (parts.length === 1) {
    return <span className={styles.inlineText}>{text}</span>;
  }
  return (
    <>
      {parts.map((part, index) => {
        if (!part) {
          return null;
        }
        if (isFaceSymbol(part)) {
          return <PlayStationFaceBadge key={`${part}-${index}`} symbol={part} compact={compact} />;
        }
        if (/^\s*\/\s*$/u.test(part)) {
          return (
            <span key={`sep-${index}`} className={styles.symbolSlash}>
              {part}
            </span>
          );
        }
        return (
          <span key={`txt-${index}`} className={styles.inlineText}>
            {part}
          </span>
        );
      })}
    </>
  );
}

export function ControlKeycapContent({ label }: { label: string }) {
  if (isArrowSymbol(label)) {
    return (
      <span className={styles.arrowGlyph}>
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {ARROW_SHAPES[label]}
        </svg>
        <span className={styles.srOnly}>{label}</span>
      </span>
    );
  }
  return <ControlRichText text={label} compact />;
}
