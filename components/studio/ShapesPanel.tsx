import { useRef, useState } from "react";
import { Copy, ImagePlus, MousePointerClick, Plus, Trash2 } from "lucide-react";
import Scrubber from "../ui/Scrubber";
import SegmentedToggle from "../ui/Switch";
import { FILAMENT_LINES } from "@/lib/studio";
import { MARKER_SHAPES, checkSvg, markerShape, newMarker, type Marker } from "@/lib/markers";

/** PLA Basic, the line most people own. */
const SWATCHES = Object.entries(FILAMENT_LINES[0].colors).slice(0, 18);
const MAX_SVG_BYTES = 300 * 1024;

function ShapeIcon({ kind, svg, className = "" }: { kind: string; svg?: string; className?: string }) {
  if (kind === "svg") {
    return svg ? (
      <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt="" className={`object-contain ${className}`} />
    ) : (
      <ImagePlus className={className} />
    );
  }
  const s = markerShape(kind);
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden>
      <path d={s?.d} fill="currentColor" fillRule={s?.evenOdd ? "evenodd" : "nonzero"} />
    </svg>
  );
}

/**
 * Shapes on the model — a heart, a star, a pin, or the user's own SVG — each
 * placed by dragging it on the model in the 3D view, sized in mm, turned and
 * coloured. They stand on the model's surface and print as their own part.
 */
export function ShapesPanel({
  markers,
  selected,
  onSelect,
  onChange,
  onAdd,
  modelSize,
}: {
  markers: Marker[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  onChange: (markers: Marker[]) => void;
  /** Puts a new shape on the model (a Pro use) and selects it. */
  onAdd: (marker: Marker) => void;
  /** The model's printed footprint, mm (for sensible sizes). */
  modelSize: { w: number; d: number } | null;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const sel = markers.find((m) => m.id === selected) ?? null;
  const span = modelSize ? Math.min(modelSize.w, modelSize.d) : 150;
  const maxSize = Math.max(10, Math.round(span * 0.6));

  const patch = (id: string, p: Partial<Marker>) => onChange(markers.map((m) => (m.id === id ? { ...m, ...p } : m)));

  const add = (kind: string, svg?: string, name?: string) => {
    setError(null);
    // A little off-centre each time, so new shapes don't stack.
    const k = markers.length;
    const off = k ? 0.25 * ((k % 4) - 1.5) : 0;
    const m = newMarker({
      kind,
      svg,
      name,
      size: Math.round(Math.min(25, Math.max(6, span * 0.12))),
      x: off,
      z: k ? 0.25 * (Math.floor(k / 4) % 3 - 1) : 0,
    });
    onAdd(m);
  };

  /** Picking a shape changes the selected one; with nothing selected, adds it. */
  const pickShape = (kind: string) => {
    if (sel) patch(sel.id, { kind, svg: undefined, name: markerShape(kind)?.label ?? sel.name });
    else add(kind);
  };

  const onFile = async (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    setError(null);
    if (file.size > MAX_SVG_BYTES) return setError("That SVG is over 300 KB — try a simpler one.");
    const text = await file.text();
    try {
      checkSvg(text);
    } catch (e) {
      return setError(e instanceof Error ? e.message : "Couldn't read that SVG.");
    }
    const name = file.name.replace(/\.svg$/i, "").slice(0, 24) || "My shape";
    if (sel) patch(sel.id, { kind: "svg", svg: text, name });
    else add("svg", text, name);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-cream/45">
            {sel ? "Change shape" : "Add a shape"}
          </span>
          {sel && (
            <button type="button" onClick={() => onSelect(null)} className="text-[11px] text-cream/50 hover:text-cream">
              + New instead
            </button>
          )}
        </div>
        <div className="grid grid-cols-5 gap-1.5">
          {MARKER_SHAPES.map((s) => {
            const on = sel?.kind === s.kind;
            return (
              <button
                key={s.kind}
                type="button"
                title={s.label}
                aria-pressed={on}
                onClick={() => pickShape(s.kind)}
                className={`flex aspect-square items-center justify-center rounded-lg border p-2 transition-colors ${
                  on ? "seg-on border-transparent" : "border-cream/[0.12] text-cream/70 hover:border-cream/35 hover:text-cream"
                }`}
              >
                <ShapeIcon kind={s.kind} className="h-full w-full" />
              </button>
            );
          })}
          <button
            type="button"
            title="Upload your own SVG"
            onClick={() => fileRef.current?.click()}
            className={`flex aspect-square flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed p-1 text-[9.5px] transition-colors ${
              sel?.kind === "svg" ? "seg-on border-transparent" : "border-cream/30 text-cream/70 hover:border-cream/50 hover:text-cream"
            }`}
          >
            <ImagePlus size={16} />
            SVG
          </button>
        </div>
        <input ref={fileRef} type="file" accept=".svg,image/svg+xml" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
        {error && <p className="m-0 rounded-lg bg-[#e07a5f]/[0.1] px-3 py-2 text-[11.5px] leading-snug text-cream/80">{error}</p>}
      </div>

      {markers.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-cream/45">
            On the model · {markers.length}
          </span>
          {markers.map((m) => {
            const on = m.id === selected;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onSelect(on ? null : m.id)}
                className={`flex items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                  on ? "border-[var(--accent)]/60 bg-[var(--accent)]/[0.06]" : "border-cream/[0.1] hover:border-cream/30"
                }`}
              >
                <span style={{ color: m.color }} className="flex h-5 w-5 shrink-0 items-center justify-center">
                  <ShapeIcon kind={m.kind} svg={m.svg} className="h-5 w-5" />
                </span>
                <span className="min-w-0 flex-1 truncate">{m.name}</span>
                <span className="font-mono text-[10px] text-cream/40">{Math.round(m.size)} mm</span>
              </button>
            );
          })}
        </div>
      )}

      {sel ? (
        <div className="flex flex-col gap-3 rounded-xl border border-cream/[0.12] bg-cream/[0.02] p-3">
          <p className="m-0 flex items-start gap-1.5 text-[11.5px] leading-snug text-cream/55">
            <MousePointerClick size={13} className="mt-px shrink-0" />
            Drag it to move it — it stays attached to the land. Or click a spot to send it there.
          </p>
          <Scrubber
            label="Size (mm)"
            value={Math.round(sel.size)}
            min={3}
            max={maxSize}
            step={1}
            onValueChange={(v) => patch(sel.id, { size: v })}
          />
          <Scrubber
            label="Stands above (mm)"
            value={sel.height}
            min={0.4}
            max={20}
            step={0.2}
            decimals={1}
            onValueChange={(v) => patch(sel.id, { height: v })}
          />
          <Scrubber
            label="Turn (°)"
            value={sel.rotation}
            min={0}
            max={359}
            step={1}
            onValueChange={(v) => patch(sel.id, { rotation: v })}
          />
          <SegmentedToggle label="Cut buildings under it" checked={sel.clear} onCheckedChange={(on) => patch(sel.id, { clear: on })} />
          <div className="flex flex-col gap-1.5">
            <span className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-cream/45">Colour</span>
            <div className="grid grid-cols-9 gap-1.5">
              {SWATCHES.map(([name, hex]) => {
                const on = hex.toLowerCase() === sel.color.toLowerCase();
                return (
                  <button
                    key={hex}
                    type="button"
                    title={name}
                    aria-pressed={on}
                    onClick={() => patch(sel.id, { color: hex })}
                    className={`aspect-square rounded-md border border-black/25 transition-transform hover:scale-110 ${
                      on ? "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--color-panel)]" : ""
                    }`}
                    style={{ background: hex }}
                  />
                );
              })}
            </div>
            <label className="flex items-center gap-2 text-[11.5px] text-cream/55">
              Custom
              <input
                type="color"
                value={sel.color}
                onChange={(e) => patch(sel.id, { color: e.target.value })}
                className="h-6 w-10 cursor-pointer rounded border border-cream/20 bg-transparent"
              />
            </label>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                const copy = newMarker({ ...sel, id: undefined, x: sel.x + 0.2, z: sel.z + 0.2 });
                onAdd(copy);
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-full border border-cream/20 py-2 text-[12px] text-cream/75 hover:border-cream/45 hover:text-cream"
            >
              <Copy size={13} />
              Duplicate
            </button>
            <button
              type="button"
              onClick={() => {
                onChange(markers.filter((m) => m.id !== sel.id));
                onSelect(null);
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-full border border-[#e07a5f]/40 py-2 text-[12px] text-[#e07a5f] hover:bg-[#e07a5f]/[0.08]"
            >
              <Trash2 size={13} />
              Remove
            </button>
          </div>
        </div>
      ) : markers.length === 0 ? (
        <button
          type="button"
          onClick={() => add("heart")}
          className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-cream/25 py-3 text-[12.5px] text-cream/75 hover:border-cream/50 hover:text-cream"
        >
          <Plus size={14} />
          Put a heart on the map
        </button>
      ) : null}

      <p className="m-0 text-[11px] leading-snug text-cream/45">
        Shapes stand on the land and print as their own colour in the 3MF.
      </p>
    </div>
  );
}
