import { Loader2, Move, Shuffle, TriangleAlert } from "lucide-react";
import type { Pro } from "@/lib/makerlab/usePro";
import { PUZZLE_DEFAULTS, PUZZLE_MAX, type PuzzleOptions } from "@/lib/puzzle";
import Scrubber from "../ui/Scrubber";
import SegmentedToggle from "../ui/Switch";
import { Step } from "../ui/Step";
import { ProPitch } from "./BuildingsPanel";

const GRIDS: [number, number][] = [[2, 2], [3, 3], [4, 4], [5, 5], [6, 6]];
/** Smaller pieces than this break or won't hold together, mm. */
const SMALL = 18;

/** Pro "Puzzle": cut the model into jigsaw pieces and arrange them. */
export function PuzzlePanel({
  pro,
  note,
  enabled,
  onEnabled,
  opts,
  onOpts,
  busy,
  pct,
  count,
  size,
  arranged,
  onArrange,
}: {
  pro: Pro;
  note: string | null;
  enabled: boolean;
  /** Turning it on goes through requestAccess (Pro). */
  onEnabled: (on: boolean) => void;
  opts: PuzzleOptions;
  onOpts: (patch: Partial<PuzzleOptions>) => void;
  /** Cutting right now. */
  busy: boolean;
  /** How far the cut is, %. */
  pct: number;
  /** Pieces in the current cut. */
  count: number;
  /** The model's printed footprint, mm. */
  size: { w: number; d: number } | null;
  /** Some piece is away from its place. */
  arranged: boolean;
  onArrange: (how: "together" | "apart" | "plate") => void;
}) {
  if (!pro.owned)
    return (
      <ProPitch
        pro={pro}
        note={note}
        onTry={() => onEnabled(true)}
        art={<PuzzleArt />}
        title="Turn it into a puzzle"
        points={["Real jigsaw tabs that lock together", "Choose the rows and columns", "Move the pieces around on screen", "Every piece downloads ready to print"]}
      />
    );

  const pw = size ? size.w / opts.cols : 0;
  const pd = size ? size.d / opts.rows : 0;
  const button =
    "rounded-full border border-cream/20 px-3 py-1.5 text-[11.5px] text-cream/75 transition-colors hover:border-cream/45 hover:text-cream disabled:opacity-40";

  return (
    <div className="flex flex-col gap-5">
      <SegmentedToggle label="Cut into puzzle pieces" checked={enabled} onCheckedChange={onEnabled} />

      <div className={`flex flex-col gap-5 transition-opacity ${enabled ? "" : "pointer-events-none opacity-40"}`} aria-disabled={!enabled}>
        <Step
          n={1}
          title="Pieces"
          hint={
            busy ? (
              <span className="flex items-center gap-1.5 text-[var(--accent-text)]">
                <Loader2 size={11} className="animate-spin" />
                Cutting {pct}%
              </span>
            ) : count ? (
              `${count} pieces`
            ) : undefined
          }
        >
          <div className="grid grid-cols-5 gap-1.5">
            {GRIDS.map(([r, c]) => {
              const on = opts.rows === r && opts.cols === c;
              return (
                <button
                  key={r}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onOpts({ rows: r, cols: c })}
                  className={`rounded-lg border py-1.5 font-mono text-[11px] transition-colors ${
                    on ? "seg-on border-transparent" : "border-cream/[0.14] text-cream/70 hover:border-cream/35 hover:text-cream"
                  }`}
                >
                  {r}×{c}
                </button>
              );
            })}
          </div>
          <Scrubber label="Rows" value={opts.rows} min={1} max={PUZZLE_MAX} step={1} onValueChange={(v) => onOpts({ rows: v })} />
          <Scrubber label="Columns" value={opts.cols} min={1} max={PUZZLE_MAX} step={1} onValueChange={(v) => onOpts({ cols: v })} />
          {size && (
            <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 rounded-lg border border-cream/[0.12] bg-cream/[0.03] px-3 py-2 text-[11.5px] text-cream/60">
              <dt>Whole puzzle</dt>
              <dd className="m-0 font-mono text-cream/85">
                {Math.round(size.w)} × {Math.round(size.d)} mm
              </dd>
              <dt>Each piece</dt>
              <dd className="m-0 font-mono text-cream/85">
                {Math.round(pw)} × {Math.round(pd)} mm
              </dd>
              <dt>Tabs stick out</dt>
              <dd className="m-0 font-mono text-cream/85">{Math.round(Math.min(pw, pd) * 0.231 * (opts.tab / 100))} mm</dd>
            </dl>
          )}
          {size && Math.min(pw, pd) < SMALL && (
            <p className="m-0 flex items-start gap-1.5 text-[11.5px] leading-snug text-[#c8871a]">
              <TriangleAlert size={13} className="mt-px shrink-0" />
              Pieces this small are fragile. Use fewer rows and columns, or a bigger print.
            </p>
          )}
        </Step>

        <Step n={2} title="Fit">
          <Scrubber label="Gap (mm)" value={opts.gap} min={0.1} max={0.6} step={0.05} decimals={2} onValueChange={(v) => onOpts({ gap: v })} />
          <Scrubber label="Tab size (%)" value={opts.tab} min={70} max={130} step={5} onValueChange={(v) => onOpts({ tab: v })} />
          <p className="m-0 text-[11px] leading-snug text-cream/45">
            {PUZZLE_DEFAULTS.gap} mm suits most printers. Make it bigger if the pieces are too tight.
          </p>
          <button type="button" onClick={() => onOpts({ seed: opts.seed + 1 })} className={`flex items-center gap-1.5 self-start ${button}`}>
            <Shuffle size={12} />
            Shuffle tabs
          </button>
        </Step>

        <Step n={3} title="Arrange">
          <p className="m-0 flex items-start gap-2 text-[11.5px] leading-snug text-cream/60">
            <Move size={13} className="mt-px shrink-0 text-[var(--accent)]" />
            Drag any piece in the view. It clicks into place when it's close to where it fits.
          </p>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" disabled={!count || !arranged} onClick={() => onArrange("together")} className={button}>
              Put together
            </button>
            <button type="button" disabled={!count} onClick={() => onArrange("apart")} className={button}>
              Pull apart
            </button>
            <button type="button" disabled={!count} onClick={() => onArrange("plate")} className={button}>
              Print layout
            </button>
          </div>
        </Step>
      </div>

      <p className="m-0 border-t border-cream/[0.09] pt-3.5 text-[11px] leading-snug text-cream/45">
        The download lays the pieces side by side on as many plates as they need, however you arranged them here.
      </p>
    </div>
  );
}

/** Two interlocking pieces, one lifted away. */
function PuzzleArt() {
  return (
    <svg viewBox="0 0 280 96" className="block h-24 w-full" aria-hidden>
      <rect width="280" height="96" fill="rgba(var(--accent-rgb),0.07)" />
      <path d="M78 20h52v20c-3-2-5-3-8-3a11 11 0 0 0 0 22c3 0 5-1 8-3v20H78z" fill="rgba(var(--ink-rgb),0.18)" />
      <path d="M150 20h52v56h-52V56c-3 2-5 3-8 3a11 11 0 0 1 0-22c3 0 5 1 8 3z" fill="var(--accent)" />
    </svg>
  );
}
