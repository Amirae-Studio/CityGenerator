import { Puzzle } from "lucide-react";

/** Over the model while the puzzle is being cut: what is happening and how far it is. */
export function CuttingNotice({ pct, pieces }: { pct: number; pieces: number }) {
  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-[rgba(var(--ink-rgb),0.12)] backdrop-blur-[1.5px] [padding-left:inherit]"
    >
      <div role="status" aria-live="polite" className="float-panel flex w-[300px] flex-col items-center gap-4 rounded-2xl p-6 text-center">
        <div className="relative h-14 w-14">
          <div className="absolute inset-0 animate-spin rounded-full border-2 border-cream/15 border-t-[color:var(--accent)]" />
          <Puzzle className="absolute inset-0 m-auto text-[var(--accent)]" size={22} />
        </div>
        <div>
          <div className="font-display text-[17px] font-semibold">Cutting the puzzle</div>
          <div className="mt-1 text-[12.5px] text-cream/55">{pct ? `Shaping ${pieces} pieces…` : "Getting the model ready…"}</div>
        </div>
        <div className="flex w-full items-center gap-3" role="progressbar" aria-label="Cutting" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-cream/10">
            <div className="h-full rounded-full bg-[color:var(--accent)] transition-[width] duration-300" style={{ width: `${Math.max(3, pct)}%` }} />
          </div>
          <span className="w-9 text-right font-mono text-[12px] font-semibold tabular-nums text-cream/80">{pct}%</span>
        </div>
      </div>
    </div>
  );
}
