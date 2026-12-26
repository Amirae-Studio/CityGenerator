/** Longest "round" value (1, 2 or 5 × 10ⁿ) whose bar fits in `maxPx`, given units per pixel. */
export function niceScale(unitsPerPx: number, maxPx = 110) {
  const max = unitsPerPx * maxPx;
  const pow = 10 ** Math.floor(Math.log10(max));
  const value = [5, 2, 1].map((k) => k * pow).find((v) => v <= max) ?? pow;
  return { value, px: value / unitsPerPx };
}

export const formatDistance = (m: number) => (m >= 1000 ? `${+(m / 1000).toFixed(2)} km` : `${+m.toFixed(m < 10 ? 1 : 0)} m`);
export const formatPrint = (mm: number) => (mm >= 10 ? `${+(mm / 10).toFixed(1)} cm` : `${+mm.toFixed(1)} mm`);

/** A scale bar, on the map and over the 3D model; both feed it live values as the view zooms. */
export function ScaleBar({
  label,
  px,
  sub,
  className = "",
}: {
  /** Length the bar stands for, e.g. "500 m". */
  label: string;
  /** Bar length in pixels. */
  px: number;
  /** Small line under the bar (print size). */
  sub?: string;
  className?: string;
}) {
  const half = px / 2;
  return (
    <div
      className={`float-panel flex select-none flex-col gap-1 rounded-xl px-3 py-2 ${className}`}
      role="img"
      aria-label={`Scale bar: ${label}`}
    >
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
      {sub && <span className="whitespace-nowrap font-mono text-[9px] uppercase leading-none tracking-[0.12em] text-cream/40">{sub}</span>}
    </div>
  );
}
