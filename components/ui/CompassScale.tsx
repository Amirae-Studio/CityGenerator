import { useId } from "react";

const ACCENT = "#1fa463";

/** Longest "round" value (1, 2 or 5 × 10ⁿ) whose bar fits in `maxPx`, given units per pixel. */
export function niceScale(unitsPerPx: number, maxPx = 110) {
  const max = unitsPerPx * maxPx;
  const pow = 10 ** Math.floor(Math.log10(max));
  const value = [5, 2, 1].map((k) => k * pow).find((v) => v <= max) ?? pow;
  return { value, px: value / unitsPerPx };
}

export const formatDistance = (m: number) => (m >= 1000 ? `${+(m / 1000).toFixed(2)} km` : `${+m.toFixed(m < 10 ? 1 : 0)} m`);
export const formatPrint = (mm: number) => (mm >= 10 ? `${+(mm / 10).toFixed(1)} cm` : `${+mm.toFixed(1)} mm`);

/**
 * A compass whose needle points at real north, and a scale bar. Used on the
 * map and over the 3D model; both feed it live values as the view turns and
 * zooms. Clicking the compass turns the view back to north-up.
 */
export function CompassScale({
  heading,
  label,
  px,
  sub,
  onReset,
  className = "",
}: {
  /** Where north points on screen, degrees clockwise from straight up. */
  heading: number;
  /** Length the bar stands for, e.g. "500 m". */
  label: string;
  /** Bar length in pixels. */
  px: number;
  /** Small line under the bar (print size, or the heading). */
  sub?: string;
  onReset?: () => void;
  className?: string;
}) {
  const id = useId();
  const turned = Math.abs((((heading % 360) + 540) % 360) - 180) > 0.5; // not north-up
  const deg = Math.round(((-heading % 360) + 360) % 360);
  const half = px / 2;
  return (
    <div
      className={`float-panel flex select-none items-center gap-3 rounded-2xl py-2 pl-2 pr-3.5 ${className}`}
      role="group"
      aria-label={`Compass: north ${turned ? `turned ${deg}°` : "up"}. Scale bar: ${label}`}
    >
      <button
        type="button"
        onClick={onReset}
        disabled={!onReset || !turned}
        title={turned ? "Turn back to north-up" : "North is up"}
        aria-label="Turn the view back to north-up"
        className="relative h-[40px] w-[40px] shrink-0 rounded-full transition-transform enabled:hover:scale-105 disabled:cursor-default"
      >
        <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden className="text-cream">
          <defs>
            <radialGradient id={`${id}-g`} cx="50%" cy="40%" r="60%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.07" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="20" cy="20" r="18.5" fill={`url(#${id}-g)`} stroke="currentColor" strokeOpacity="0.2" />
          <g style={{ transform: `rotate(${heading}deg)`, transformOrigin: "20px 20px", transition: "transform 80ms linear" }}>
            {Array.from({ length: 24 }, (_, i) => {
              const a = (i * Math.PI) / 12;
              const major = i % 6 === 0;
              const r0 = major ? 14.6 : 16.2;
              return (
                <line
                  key={i}
                  x1={20 + Math.sin(a) * r0}
                  y1={20 - Math.cos(a) * r0}
                  x2={20 + Math.sin(a) * 17.6}
                  y2={20 - Math.cos(a) * 17.6}
                  stroke="currentColor"
                  strokeOpacity={major ? 0.5 : 0.2}
                  strokeWidth={major ? 1.3 : 0.9}
                />
              );
            })}
            <path d="M20 7.5 L23.4 20 L16.6 20 Z" fill={ACCENT} />
            <path d="M20 32.5 L23.4 20 L16.6 20 Z" fill="currentColor" fillOpacity="0.32" />
            <text x="20" y="5.6" textAnchor="middle" fontSize="5.4" fontWeight="700" fill={ACCENT} fontFamily="ui-monospace, monospace">
              N
            </text>
          </g>
          <circle cx="20" cy="20" r="1.9" fill="var(--color-panel, #fff)" stroke="currentColor" strokeOpacity="0.45" />
        </svg>
      </button>
      <div className="flex flex-col gap-1">
        <div
          className="flex items-baseline justify-between gap-3 font-mono text-[10px] leading-none text-cream/55"
          style={{ width: Math.max(px, 52) }}
        >
          <span>0</span>
          <span className="font-semibold text-cream/85">{label}</span>
        </div>
        <div className="flex h-[6px] overflow-hidden rounded-[2px] border border-cream/50" style={{ width: px }}>
          <span className="h-full bg-cream/80" style={{ width: half / 2 }} />
          <span className="h-full" style={{ width: half / 2 }} />
          <span className="h-full bg-cream/80" style={{ width: half }} />
        </div>
        <span className="whitespace-nowrap font-mono text-[9px] uppercase leading-none tracking-[0.12em] text-cream/40">
          {sub ?? (turned ? `${deg}° · click N to reset` : "North up")}
        </span>
      </div>
    </div>
  );
}
