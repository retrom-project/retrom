import { useId } from "react";

export function BrandMark({
  className = "brand-mark",
  variant = "tile",
}: {
  className?: string;
  variant?: "tile" | "glyph";
}) {
  const id = useId();
  if (variant === "glyph") {
    return (
      <span className={className} aria-hidden="true">
        <svg viewBox="7 13 50 38" fill="none" focusable="false">
          <rect
            x="9"
            y="15"
            width="46"
            height="34"
            rx="17"
            stroke="currentColor"
            strokeWidth="3.6"
          />
          <path
            d="M20.5 26.15C20.5 24.65 22.1 23.65 23.4 24.45L33.4 30.25C34.7 31.05 34.7 32.95 33.4 33.75L23.4 39.55C22.1 40.35 20.5 39.35 20.5 37.85V26.15Z"
            fill="currentColor"
          />
          <circle cx="44" cy="27.2" r="4.3" fill="currentColor" />
          <circle cx="39.4" cy="36.8" r="3.9" fill="currentColor" fillOpacity="0.65" />
        </svg>
      </span>
    );
  }
  const bg = `${id}-bg`;
  const glow = `${id}-glow`;
  const cyan = `${id}-cyan`;
  return (
    <span className={className} aria-hidden="true">
      <svg viewBox="0 0 64 64" fill="none" focusable="false">
        <defs>
          <linearGradient id={bg} x1="8" y1="6" x2="58" y2="60" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#856FF6" />
            <stop offset="52%" stopColor="#5E46D2" />
            <stop offset="100%" stopColor="#35248E" />
          </linearGradient>
          <radialGradient id={glow} cx="0.25" cy="0.2" r="0.7">
            <stop offset="0%" stopColor="#A898FF" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#35248E" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={cyan} x1="37" y1="21" x2="50" y2="42" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#96FBF0" />
            <stop offset="100%" stopColor="#3DC8C6" />
          </linearGradient>
        </defs>
        <rect width="64" height="64" rx="14" fill={`url(#${bg})`} />
        <rect width="64" height="64" rx="14" fill={`url(#${glow})`} />
        <rect
          x="0.75"
          y="0.75"
          width="62.5"
          height="62.5"
          rx="13.25"
          stroke="#FFFFFF"
          strokeOpacity="0.18"
          strokeWidth="1.5"
        />
        <rect
          x="9"
          y="15"
          width="46"
          height="34"
          rx="17"
          fill="#14192E"
          fillOpacity="0.36"
          stroke="#FFFFFF"
          strokeWidth="3.6"
        />
        <path
          d="M20.5 26.15C20.5 24.65 22.1 23.65 23.4 24.45L33.4 30.25C34.7 31.05 34.7 32.95 33.4 33.75L23.4 39.55C22.1 40.35 20.5 39.35 20.5 37.85V26.15Z"
          fill="#FFFFFF"
        />
        <circle cx="44" cy="27.2" r="4.3" fill={`url(#${cyan})`} />
        <circle cx="39.4" cy="36.8" r="3.9" fill="#FFFFFF" fillOpacity="0.94" />
      </svg>
    </span>
  );
}
