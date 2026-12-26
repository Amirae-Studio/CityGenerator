// Shapes on the model: a heart on "our" street, a star on the hotel, the
// user's own logo as an SVG… Each is a flat outline extruded upward, placed on
// the model's surface wherever the user drags it, sized in millimetres and
// printed in its own colour.
//
// Every shape — built-in or uploaded — goes through the same SVG pipeline:
// parse → filled outlines → centred and fitted to a 1 × 1 square → extruded
// 1 unit up. The scene then scales it to the size the user picked and stretches
// it from just under the surface to the height above it (components/studio/MarkerLayer.tsx).

import * as THREE from "three";
import { SVGLoader } from "three/examples/jsm/loaders/SVGLoader.js";

export type Marker = {
  id: string;
  /** A built-in shape key, or "svg" for the user's own. */
  kind: string;
  /** "svg" only: the file's text. */
  svg?: string;
  /** Shown in the list and as the part name in the 3MF. */
  name: string;
  /** Centre, in the model's own space (scene units, y up): moves with the model. */
  x: number;
  z: number;
  /** Widest side, mm at print size. */
  size: number;
  /** How far it stands above the highest point under it, mm. */
  height: number;
  /** Turn about the vertical, degrees. */
  rotation: number;
  color: string;
  /** Buildings are cut away under it (and trees go), so it stands on the land in full. Off: it sits on top of them. */
  clear: boolean;
};

const star = (n: number, R: number, r: number) => {
  const pts: string[] = [];
  for (let k = 0; k < n * 2; k++) {
    const a = -Math.PI / 2 + (k * Math.PI) / n;
    const rr = k % 2 ? r : R;
    pts.push(`${(50 + rr * Math.cos(a)).toFixed(2)} ${(50 + rr * Math.sin(a)).toFixed(2)}`);
  }
  return `M${pts.join(" L")} Z`;
};

const polygon = (n: number, R: number) => {
  const pts: string[] = [];
  for (let k = 0; k < n; k++) {
    const a = -Math.PI / 2 + (k * 2 * Math.PI) / n;
    pts.push(`${(50 + R * Math.cos(a)).toFixed(2)} ${(50 + R * Math.sin(a)).toFixed(2)}`);
  }
  return `M${pts.join(" L")} Z`;
};

/** Built-in shapes as SVG path data in a 100 × 100 box (also drawn as the panel's icons). */
export const MARKER_SHAPES: { kind: string; label: string; d: string; evenOdd?: boolean }[] = [
  {
    kind: "heart",
    label: "Heart",
    d: "M50 90 C22 70 4 54 4 32 C4 16 16 6 30 6 C39 6 46 11 50 19 C54 11 61 6 70 6 C84 6 96 16 96 32 C96 54 78 70 50 90 Z",
  },
  { kind: "star", label: "Star", d: star(5, 48, 20) },
  { kind: "circle", label: "Circle", d: "M4 50 A46 46 0 1 0 96 50 A46 46 0 1 0 4 50 Z" },
  { kind: "square", label: "Square", d: "M8 8 H92 V92 H8 Z" },
  { kind: "triangle", label: "Triangle", d: "M50 6 L95 88 H5 Z" },
  { kind: "hexagon", label: "Hexagon", d: polygon(6, 47) },
  { kind: "diamond", label: "Diamond", d: "M50 3 L88 50 L50 97 L12 50 Z" },
  {
    kind: "pin",
    label: "Map pin",
    d: "M50 97 C40 84 16 60 16 37 A34 34 0 0 1 84 37 C84 60 60 84 50 97 Z M36 37 A14 14 0 1 0 64 37 A14 14 0 1 0 36 37 Z",
    evenOdd: true,
  },
  { kind: "plus", label: "Cross", d: "M37 5 H63 V37 H95 V63 H63 V95 H37 V63 H5 V37 H37 Z" },
  { kind: "moon", label: "Moon", d: "M60 4 A46 46 0 1 0 96 60 A36 36 0 1 1 60 4 Z" },
  { kind: "house", label: "Home", d: "M50 6 L95 46 H82 V94 H60 V66 H40 V94 H18 V46 H5 Z" },
  { kind: "flag", label: "Flag", d: "M14 4 H24 V96 H14 Z M24 8 H88 L74 30 L88 52 H24 Z" },
];

export const markerShape = (kind: string) => MARKER_SHAPES.find((s) => s.kind === kind);

const svgFor = (kind: string, svg?: string) => {
  if (kind === "svg") return svg ?? "";
  const s = markerShape(kind) ?? MARKER_SHAPES[0];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="${s.d}"${
    s.evenOdd ? ' fill-rule="evenodd"' : ""
  }/></svg>`;
};

/**
 * The filled outlines of an SVG, centred and fitted to a 1 × 1 square, y up.
 * Throws when there's nothing filled to print.
 */
export function svgOutlines(text: string): THREE.Shape[] {
  const data = new SVGLoader().parse(text);
  const raw: { outer: THREE.Vector2[]; holes: THREE.Vector2[][] }[] = [];
  for (const path of data.paths) {
    const style = (path.userData?.style ?? {}) as { fill?: string; fillOpacity?: number };
    if (style.fill === "none" || style.fill === "transparent" || style.fillOpacity === 0) continue;
    for (const sh of SVGLoader.createShapes(path)) {
      const { shape, holes } = sh.extractPoints(16);
      if (shape.length >= 3) raw.push({ outer: shape, holes: holes.filter((h) => h.length >= 3) });
    }
  }
  if (!raw.length) throw new Error("That SVG has no filled shapes to print. Use an icon or logo with solid fills.");
  const box = new THREE.Box2();
  for (const r of raw) for (const p of r.outer) box.expandByPoint(p);
  const c = box.getCenter(new THREE.Vector2());
  const span = Math.max(box.max.x - box.min.x, box.max.y - box.min.y) || 1;
  // SVG y runs down; ours runs up (the top of the drawing faces the back of the bed).
  const fit = (pts: THREE.Vector2[]) => pts.map((p) => new THREE.Vector2((p.x - c.x) / span, -(p.y - c.y) / span));
  return raw.map((r) => {
    const s = new THREE.Shape(fit(r.outer));
    s.holes = r.holes.map((h) => new THREE.Path(fit(h)));
    return s;
  });
}

/** Throws with a readable message when the file can't be used. */
export function checkSvg(text: string) {
  if (!/<svg[\s>]/i.test(text)) throw new Error("That file isn't an SVG.");
  svgOutlines(text);
}

const cache = new Map<string, THREE.BufferGeometry>();

/**
 * The shape as a solid: 1 × 1 across (x, z), 0 → 1 up (y). The top of the
 * drawing points to −z, the back of the bed, so it reads upright from the front.
 */
export function markerGeometry(kind: string, svg?: string): THREE.BufferGeometry {
  const text = svgFor(kind, svg);
  const key = kind === "svg" ? `svg:${text.length}:${hash(text)}` : kind;
  let g = cache.get(key);
  if (g) return g;
  let shapes: THREE.Shape[];
  try {
    shapes = svgOutlines(text);
  } catch {
    shapes = svgOutlines(svgFor("circle"));
  }
  const ext = new THREE.ExtrudeGeometry(shapes, { depth: 1, bevelEnabled: false, curveSegments: 12 });
  ext.rotateX(-Math.PI / 2); // extrusion → up; drawing y → −z
  ext.deleteAttribute("uv");
  ext.computeVertexNormals();
  ext.computeBoundingBox();
  g = ext;
  if (cache.size > 40) cache.clear();
  cache.set(key, g);
  return g;
}

/**
 * The shape's outlines on the ground: x, z in the model's space, where the
 * model is scaled by `sx`, `sz` (sizes are in millimetres whatever that is).
 */
export function markerFootprint(m: Marker, sx: number, sz: number, mm: number): [number, number][][] {
  const text = svgFor(m.kind, m.svg);
  const key = m.kind === "svg" ? `svg:${text.length}:${hash(text)}` : m.kind;
  let rings = outlineCache.get(key);
  if (!rings) {
    try {
      rings = svgOutlines(text).map((s) => s.extractPoints(6).shape.map((p): [number, number] => [p.x, -p.y]));
    } catch {
      rings = [];
    }
    if (outlineCache.size > 40) outlineCache.clear();
    outlineCache.set(key, rings);
  }
  // Scale first, then turn — the order the mesh uses.
  const a = (-m.rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const w = (m.size * mm) / (sx || 1), d = (m.size * mm) / (sz || 1);
  return rings.map((r) => r.map(([x, z]) => [m.x + x * w * c + z * d * s, m.z - x * w * s + z * d * c]));
}

const outlineCache = new Map<string, [number, number][][]>();

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

let seq = 0;
export function newMarker(init: Partial<Marker> = {}): Marker {
  const kind = init.kind ?? "heart";
  return {
    x: 0,
    z: 0,
    size: 20,
    height: 3,
    rotation: 0,
    color: "#C12E1F",
    clear: true,
    ...init,
    kind,
    name: init.name ?? markerShape(kind)?.label ?? "Shape",
    id: init.id ?? `m${Date.now().toString(36)}${(seq++).toString(36)}`,
  };
}
