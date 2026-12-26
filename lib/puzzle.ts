// Jigsaw puzzle: cuts the finished model into interlocking pieces.
//
// It works on the model exactly as it will print (every slider, edit and shape
// applied, millimetres, Z up), so nothing else has to know about puzzles. Each
// piece is a vertical prism with a jigsaw outline; every layer is cut to it and
// the cut faces are closed, so each piece is a solid of its own, in the
// model's own colours.

import * as THREE from "three";
import * as ClipperLib from "clipper-lib";
import { cleanAndWeldGeometry, type MeshEntry } from "./weld";

type P2 = [number, number];

export type PuzzleOptions = {
  rows: number;
  cols: number;
  /** Tab size, % of the usual jigsaw tab. */
  tab: number;
  /** Space between neighbouring pieces, mm, so they fit together after printing. */
  gap: number;
  /** Changes which way the tabs point. */
  seed: number;
};

export const PUZZLE_DEFAULTS: PuzzleOptions = { rows: 4, cols: 4, tab: 100, gap: 0.2, seed: 1 };
export const PUZZLE_MAX = 10;

export type PuzzlePiece = {
  id: string;
  row: number;
  col: number;
  /** One solid per colour, in place in the finished puzzle (mm, Z up, model centred on 0,0). */
  parts: MeshEntry[];
  /** Footprint in place, mm. */
  box: { x0: number; y0: number; x1: number; y1: number };
};

const yieldNow = () => new Promise((r) => setTimeout(r, 0));

function random(seed: number) {
  let a = (seed * 0x9e3779b1) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ── Outlines ────────────────────────────────────────────────────────── */

/** Jigsaw tab: x along the edge, y out of it, in units of the piece size. */
const TAB: P2[] = (() => {
  const pts: P2[] = [];
  const start: P2 = [-0.13, 0], bend: P2 = [-0.055, 0], neck: P2 = [-0.065, 0.054];
  for (let k = 0; k <= 6; k++) {
    const t = k / 6, s = 1 - t;
    pts.push([s * s * start[0] + 2 * s * t * bend[0] + t * t * neck[0], s * s * start[1] + 2 * s * t * bend[1] + t * t * neck[1]]);
  }
  const c = 0.13;
  const r = Math.hypot(neck[0], neck[1] - c);
  const from = Math.atan2(neck[1] - c, neck[0]) + Math.PI * 2; // lower left …
  const to = Math.atan2(neck[1] - c, -neck[0]); // … clockwise over the top to lower right
  for (let k = 1; k < 22; k++) {
    const a = from + ((to - from) * k) / 22;
    pts.push([r * Math.cos(a), c + r * Math.sin(a)]);
  }
  for (let k = 6; k >= 0; k--) pts.push([-pts[k][0], pts[k][1]]);
  return pts;
})();

/** Which spots of the base plate are covered by land (1 mm raster). */
class Cover {
  readonly cell = 1;
  readonly nx: number;
  readonly ny: number;
  readonly on: Uint8Array;
  constructor(entry: MeshEntry, readonly box: THREE.Box3) {
    this.nx = Math.max(1, Math.ceil(box.max.x - box.min.x));
    this.ny = Math.max(1, Math.ceil(box.max.y - box.min.y));
    this.on = new Uint8Array(this.nx * this.ny);
    forEachTriangle(entry.geometry, (p) => {
      const area = (p[3] - p[0]) * (p[7] - p[1]) - (p[6] - p[0]) * (p[4] - p[1]);
      if (area <= 1e-9) return; // walls and undersides
      const i0 = Math.max(0, Math.floor(Math.min(p[0], p[3], p[6]) - box.min.x - 0.5));
      const i1 = Math.min(this.nx - 1, Math.ceil(Math.max(p[0], p[3], p[6]) - box.min.x));
      const j0 = Math.max(0, Math.floor(Math.min(p[1], p[4], p[7]) - box.min.y - 0.5));
      const j1 = Math.min(this.ny - 1, Math.ceil(Math.max(p[1], p[4], p[7]) - box.min.y));
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const x = box.min.x + i + 0.5, y = box.min.y + j + 0.5;
          const side = (a: number, b: number) => (p[b] - p[a]) * (y - p[a + 1]) - (p[b + 1] - p[a + 1]) * (x - p[a]);
          if (side(0, 3) >= -1e-9 && side(3, 6) >= -1e-9 && side(6, 0) >= -1e-9) this.on[j * this.nx + i] = 1;
        }
    });
  }
  at(x: number, y: number) {
    const i = Math.floor(x - this.box.min.x), j = Math.floor(y - this.box.min.y);
    return i >= 0 && j >= 0 && i < this.nx && j < this.ny && this.on[j * this.nx + i] === 1;
  }
}

function inRing(x: number, y: number, ring: P2[]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

const Q = 10000; // Clipper grid: 0.0001 mm
const toPath = (r: P2[]) => r.map(([x, y]) => ({ X: Math.round(x * Q), Y: Math.round(y * Q) }));
const fromPath = (p: ClipperLib.Path): P2[] => p.map((v) => [v.X / Q, v.Y / Q]);
/** The largest outline of a result, counter-clockwise. */
function largest(paths: ClipperLib.Paths): P2[] | null {
  let best: ClipperLib.Path | null = null, area = 0;
  for (const p of paths) {
    const a = ClipperLib.Clipper.Area(p);
    if (a > area) {
      best = p;
      area = a;
    }
  }
  return best && best.length >= 3 ? fromPath(best) : null;
}

/** Piece outlines: a grid with tabs, small edge scraps joined to a neighbour, shrunk by half the gap. */
function outlines(cover: Cover, o: PuzzleOptions): { row: number; col: number; ring: P2[] }[] {
  const { min, max } = cover.box;
  const W = max.x - min.x, D = max.y - min.y;
  const cw = W / o.cols, ch = D / o.rows;
  const size = Math.min(cw, ch) * (o.tab / 100);
  const FAR = 60; // the outer pieces reach past the model; its own edge is the puzzle's edge
  const rnd = random(o.seed);

  // One shared line per pair of neighbours, so tab and hole always match.
  const line = (a: P2, b: P2, flip: boolean, shift: number): P2[] => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const u: P2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const mid = len / 2 + shift * len;
    const s = flip ? -1 : 1;
    const pts = TAB.map(([x, y]): P2 => {
      const t = mid + x * size, v = y * size * s;
      return [a[0] + u[0] * t - u[1] * v, a[1] + u[1] * t + u[0] * v];
    });
    // No tab where it would hang over the edge of a round or free-form model.
    return pts.every(([x, y]) => cover.at(x, y)) ? [a, ...pts, b] : [a, b];
  };
  const X = (c: number) => min.x + c * cw;
  const Y = (r: number) => min.y + r * ch;
  const across: P2[][][] = []; // [r][c]: bottom edge of row r, left → right (r ≥ 1)
  const up: P2[][][] = []; // [r][c]: left edge of column c, front → back (c ≥ 1)
  for (let r = 0; r <= o.rows; r++) {
    across[r] = [];
    for (let c = 0; c < o.cols; c++) {
      const flip = rnd() < 0.5, shift = (rnd() - 0.5) * 0.12;
      const inner = r > 0 && r < o.rows;
      const y = inner ? Y(r) : r ? max.y + FAR : min.y - FAR;
      const l = inner ? line([X(c), y], [X(c + 1), y], flip, shift) : ([[X(c), y], [X(c + 1), y]] as P2[]);
      if (c === 0) l.unshift([min.x - FAR, y]);
      if (c === o.cols - 1) l.push([max.x + FAR, y]);
      across[r][c] = l;
    }
  }
  for (let r = 0; r < o.rows; r++) {
    up[r] = [];
    for (let c = 0; c <= o.cols; c++) {
      const flip = rnd() < 0.5, shift = (rnd() - 0.5) * 0.12;
      const inner = c > 0 && c < o.cols;
      const x = inner ? X(c) : c ? max.x + FAR : min.x - FAR;
      const l = inner ? line([x, Y(r)], [x, Y(r + 1)], flip, shift) : ([[x, Y(r)], [x, Y(r + 1)]] as P2[]);
      if (r === 0) l.unshift([x, min.y - FAR]);
      if (r === o.rows - 1) l.push([x, max.y + FAR]);
      up[r][c] = l;
    }
  }

  type Cell = { row: number; col: number; ring: P2[]; area: number };
  const cells = new Map<string, Cell>();
  for (let r = 0; r < o.rows; r++)
    for (let c = 0; c < o.cols; c++) {
      const ring = [...across[r][c], ...up[r][c + 1], ...[...across[r + 1][c]].reverse(), ...[...up[r][c]].reverse()].filter(
        (p, i, all) => {
          const q = all[(i + all.length - 1) % all.length];
          return Math.abs(p[0] - q[0]) > 1e-9 || Math.abs(p[1] - q[1]) > 1e-9;
        }
      );
      let area = 0;
      for (let j = 0; j < cover.ny; j++)
        for (let i = 0; i < cover.nx; i++) {
          if (!cover.on[j * cover.nx + i]) continue;
          const x = min.x + i + 0.5, y = min.y + j + 0.5;
          if (x < X(c) - size || x > X(c + 1) + size || y < Y(r) - size || y > Y(r + 1) + size) continue;
          if (inRing(x, y, ring)) area++;
        }
      cells.set(`${r}-${c}`, { row: r, col: c, ring, area });
    }

  // Scraps along a round or heart-shaped edge join the neighbour they touch most.
  const small = 0.22 * cw * ch;
  const owner = new Map([...cells.keys()].map((k) => [k, k]));
  const find = (k: string): string => (owner.get(k) === k ? k : find(owner.get(k)!));
  const contact = (l: P2[]) => {
    let n = 0;
    for (let i = 1; i < l.length; i++) {
      const L = Math.hypot(l[i][0] - l[i - 1][0], l[i][1] - l[i - 1][1]);
      for (let s = 0.5; s < L; s++) {
        const t = s / L;
        if (cover.at(l[i - 1][0] + (l[i][0] - l[i - 1][0]) * t, l[i - 1][1] + (l[i][1] - l[i - 1][1]) * t)) n++;
      }
    }
    return n;
  };
  for (;;) {
    const scrap = [...cells.entries()]
      .filter(([, c]) => c.area > 0 && c.area < small)
      .sort((a, b) => a[1].area - b[1].area);
    let joined = false;
    for (const [key, cell] of scrap) {
      const touch = new Map<string, number>();
      for (let r = 0; r < o.rows; r++)
        for (let c = 0; c < o.cols; c++) {
          const pairs: [string, P2[]][] = [];
          if (r + 1 < o.rows) pairs.push([`${r + 1}-${c}`, across[r + 1][c]]);
          if (c + 1 < o.cols) pairs.push([`${r}-${c + 1}`, up[r][c + 1]]);
          for (const [other, l] of pairs) {
            const a = find(`${r}-${c}`), b = find(other);
            if (a === b || (a !== key && b !== key)) continue;
            const k = a === key ? b : a;
            touch.set(k, (touch.get(k) ?? 0) + contact(l));
          }
        }
      const best = [...touch.entries()].sort((a, b) => b[1] - a[1])[0];
      if (!best || best[1] < 1) continue;
      const into = cells.get(best[0])!;
      const c = new ClipperLib.Clipper();
      c.AddPaths([toPath(into.ring), toPath(cell.ring)], ClipperLib.PolyType.ptSubject, true);
      const out: ClipperLib.Paths = [];
      c.Execute(ClipperLib.ClipType.ctUnion, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
      const ring = largest(out);
      if (!ring) continue;
      into.ring = ring;
      into.area += cell.area;
      cells.delete(key);
      owner.set(key, best[0]);
      joined = true;
      break;
    }
    if (!joined) break;
  }

  const result: { row: number; col: number; ring: P2[] }[] = [];
  for (const { row, col, ring, area } of cells.values()) {
    if (!area) continue;
    const co = new ClipperLib.ClipperOffset(3, 0.01 * Q);
    co.AddPaths([toPath(ring)], ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
    const out: ClipperLib.Paths = [];
    // The odd fraction keeps cuts from landing exactly on the model's own grid lines.
    co.Execute(out, -(Math.max(0.02, o.gap) / 2 + 0.00037) * Q);
    const shrunk = largest(out);
    if (shrunk) result.push({ row, col, ring: shrunk });
  }
  return result;
}

/* ── Cutting ─────────────────────────────────────────────────────────── */

function forEachTriangle(g: THREE.BufferGeometry, fn: (p: Float64Array) => void) {
  const pos = g.attributes.position.array as ArrayLike<number>;
  const idx = g.index?.array;
  const n = idx ? idx.length : pos.length / 3;
  const p = new Float64Array(9);
  for (let t = 0; t < n; t += 3) {
    for (let k = 0; k < 3; k++) {
      const v = (idx ? idx[t + k] : t + k) * 3;
      p[k * 3] = pos[v];
      p[k * 3 + 1] = pos[v + 1];
      p[k * 3 + 2] = pos[v + 2];
    }
    fn(p);
  }
}

/** A convex part of a piece's outline. `wall[k]` is the outline edge that side k lies on, or −1. */
type Cell = { pts: P2[]; wall: number[]; x0: number; y0: number; x1: number; y1: number };

type Box = { x0: number; y0: number; x1: number; y1: number };
/** An area to cut to: outer edge counter-clockwise, holes clockwise. Edge k runs from pts[k] to pts[next[k]]. */
type Outline = Box & { rings: P2[][]; pts: P2[]; next: number[]; cells: Cell[]; sides: Box[] };

function boxOf(pts: P2[]) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

function prepare(...rings: P2[][]): Outline {
  const ring = rings.flat();
  const next = rings.flatMap((r, i) => {
    const from = rings.slice(0, i).reduce((n, q) => n + q.length, 0);
    return r.map((_, k) => from + ((k + 1) % r.length));
  });
  const [outer, ...holes] = rings.map((r) => r.map((p) => new THREE.Vector2(p[0], p[1])));
  const cells = THREE.ShapeUtils.triangulateShape(outer, holes).map((t): Cell => {
    const i = t[0];
    let [, j, k] = t;
    const area = (ring[j][0] - ring[i][0]) * (ring[k][1] - ring[i][1]) - (ring[k][0] - ring[i][0]) * (ring[j][1] - ring[i][1]);
    if (area < 0) [j, k] = [k, j];
    const ids = [i, j, k];
    const pts = ids.map((v) => ring[v]);
    return { pts, wall: ids.map((v, s) => (next[v] === ids[(s + 1) % 3] ? v : -1)), ...boxOf(pts) };
  });
  return { rings, pts: ring, next, cells, sides: ring.map((p, i) => boxOf([p, ring[next[i]]])), ...boxOf(rings[0]) };
}

const within = (x: number, y: number, o: Outline) => o.rings.every((r, i) => inRing(x, y, r) === (i === 0));

/** Where the outline of the solid crosses a cut wall: along the wall (u) and up (z), solid below when u grows. */
type Contour = [u1: number, z1: number, u2: number, z2: number];

/** Closes a cut wall: fills everything inside the solid, overlapping solids included. */
function fillWall(a: P2, b: P2, contours: Contour[], out: number[]) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const dx = (b[0] - a[0]) / len, dy = (b[1] - a[1]) / len;
  const EPS = 1e-4;
  type Seg = { l: number; r: number; zl: number; zr: number; up: number };
  const segs: Seg[] = [];
  for (const [u1, z1, u2, z2] of contours) {
    if (Math.abs(u1 - u2) < EPS) continue;
    // Going up, an underside enters the solid (+1) and a top leaves it (−1).
    segs.push(u1 < u2 ? { l: u1, r: u2, zl: z1, zr: z2, up: -1 } : { l: u2, r: u1, zl: z2, zr: z1, up: 1 });
  }
  if (!segs.length) return;
  segs.sort((p, q) => p.l - q.l);
  const zAt = (s: Seg, u: number) => s.zl + ((s.zr - s.zl) * Math.max(0, Math.min(1, (u - s.l) / (s.r - s.l))));

  const cuts: number[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    cuts.push(s.l, s.r);
    for (let j = i + 1; j < segs.length && segs[j].l < s.r; j++) {
      const t = segs[j];
      const l = Math.max(s.l, t.l), r = Math.min(s.r, t.r);
      if (r - l < EPS) continue;
      const dl = zAt(s, l) - zAt(t, l), dr = zAt(s, r) - zAt(t, r);
      if (dl * dr < 0) cuts.push(l + ((r - l) * dl) / (dl - dr));
    }
  }
  cuts.sort((p, q) => p - q);
  const us: number[] = [];
  for (const u of cuts) if (!us.length || u - us[us.length - 1] > EPS) us.push(u);

  type Quad = { bot: Seg; top: Seg; from: number; to: number };
  let open: Quad[] = [];
  const put = (u: number, z: number) => out.push(a[0] + dx * u, a[1] + dy * u, z);
  const emit = (q: Quad) => {
    const zb0 = zAt(q.bot, q.from), zb1 = zAt(q.bot, q.to), zt0 = zAt(q.top, q.from), zt1 = zAt(q.top, q.to);
    if (zt1 - zb1 > 1e-6) {
      put(q.from, zb0);
      put(q.to, zb1);
      put(q.to, zt1);
    }
    if (zt0 - zb0 > 1e-6) {
      put(q.from, zb0);
      put(q.to, zt1);
      put(q.from, zt0);
    }
  };
  let next = 0;
  let live: Seg[] = [];
  for (let k = 0; k < us.length - 1; k++) {
    const m = (us[k] + us[k + 1]) / 2;
    while (next < segs.length && segs[next].l < m) live.push(segs[next++]);
    live = live.filter((s) => s.r > m);
    const here = live.map((s) => ({ s, z: zAt(s, m) })).sort((p, q) => p.z - q.z || q.s.up - p.s.up);
    const now: Quad[] = [];
    let wind = 0;
    let bot: Seg | null = null;
    for (const { s } of here) {
      const was = wind;
      wind += s.up;
      if (was === 0 && wind !== 0) bot = s;
      else if (was !== 0 && wind === 0 && bot) {
        const prev = open.find((q) => q.bot === bot && q.top === s && q.to === us[k]);
        now.push({ bot, top: s, from: prev ? prev.from : us[k], to: us[k + 1] });
        if (prev) open.splice(open.indexOf(prev), 1);
        bot = null;
      }
    }
    open.forEach(emit);
    open = now;
  }
  open.forEach(emit);
}

/** Cuts one layer to every piece at once. Returns raw triangles per piece. `lookup` names the piece a box lies wholly in, −1 = has to be cut, −2 = no piece here. */
function cutLayer(g: THREE.BufferGeometry, pieces: Outline[], lookup: (x0: number, y0: number, x1: number, y1: number) => number): number[][] {
  const out: number[][] = pieces.map(() => []);
  const walls: Map<number, Contour[]>[] = pieces.map(() => new Map());

  // One reusable polygon: x, y, z per corner and the wall each side lies on.
  let pts: number[] = [], tag: number[] = [];
  let pts2: number[] = [], tag2: number[] = [];

  forEachTriangle(g, (p) => {
    const x0 = Math.min(p[0], p[3], p[6]), x1 = Math.max(p[0], p[3], p[6]);
    const y0 = Math.min(p[1], p[4], p[7]), y1 = Math.max(p[1], p[4], p[7]);
    const whole = lookup(x0, y0, x1, y1);
    if (whole === -2) return;
    if (whole >= 0) {
      const o = out[whole];
      for (let k = 0; k < 9; k++) o.push(p[k]);
      return;
    }
    pieces.forEach((piece, pi) => {
      if (piece.x0 > x1 || piece.x1 < x0 || piece.y0 > y1 || piece.y1 < y0) return;
      // Near the outline but not touching it: in or out as a whole, no need to cut.
      const touches = piece.sides.some((s) => s.x0 <= x1 && s.x1 >= x0 && s.y0 <= y1 && s.y1 >= y0);
      if (!touches) {
        if (within((x0 + x1) / 2, (y0 + y1) / 2, piece)) for (let k = 0; k < 9; k++) out[pi].push(p[k]);
        return;
      }
      for (const cell of piece.cells) {
        if (cell.x0 > x1 || cell.x1 < x0 || cell.y0 > y1 || cell.y1 < y0) continue;
        pts = [p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8]];
        tag = [-1, -1, -1];
        for (let s = 0; s < 3 && pts.length; s++) {
          const a = cell.pts[s], b = cell.pts[(s + 1) % 3];
          const ex = b[0] - a[0], ey = b[1] - a[1];
          const side = (i: number) => ex * (pts[i + 1] - a[1]) - ey * (pts[i] - a[0]);
          pts2 = [];
          tag2 = [];
          const n = pts.length / 3;
          for (let i = 0; i < n; i++) {
            const c = i * 3, d = ((i + 1) % n) * 3;
            const dc = side(c), dd = side(d);
            const cross = () => {
              // Same end first whichever triangle asks, so neighbours agree exactly.
              const swap = pts[c] > pts[d] || (pts[c] === pts[d] && (pts[c + 1] > pts[d + 1] || (pts[c + 1] === pts[d + 1] && pts[c + 2] > pts[d + 2])));
              const [f, h, df, dh] = swap ? [d, c, dd, dc] : [c, d, dc, dd];
              const t = df / (df - dh);
              pts2.push(pts[f] + (pts[h] - pts[f]) * t, pts[f + 1] + (pts[h + 1] - pts[f + 1]) * t, pts[f + 2] + (pts[h + 2] - pts[f + 2]) * t);
            };
            if (dc >= 0) {
              pts2.push(pts[c], pts[c + 1], pts[c + 2]);
              tag2.push(tag[i]);
              if (dd < 0) {
                cross();
                tag2.push(cell.wall[s]); // leaves: the next side runs along the cut
              }
            } else if (dd >= 0) {
              cross();
              tag2.push(tag[i]);
            }
          }
          [pts, pts2] = [pts2, pts];
          [tag, tag2] = [tag2, tag];
          if (pts.length < 9) pts = [];
        }
        const n = pts.length / 3;
        if (n < 3) continue;
        const o = out[pi];
        for (let i = 1; i < n - 1; i++) {
          const b = i * 3, c = b + 3;
          o.push(pts[0], pts[1], pts[2], pts[b], pts[b + 1], pts[b + 2], pts[c], pts[c + 1], pts[c + 2]);
        }
        for (let i = 0; i < n; i++) {
          const w = tag[i];
          if (w < 0) continue;
          const a = piece.pts[w], b = piece.pts[piece.next[w]];
          const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
          const c = i * 3, d = ((i + 1) % n) * 3;
          let list = walls[pi].get(w);
          if (!list) walls[pi].set(w, (list = []));
          list.push([
            (pts[c] - a[0]) * ux + (pts[c + 1] - a[1]) * uy, pts[c + 2],
            (pts[d] - a[0]) * ux + (pts[d + 1] - a[1]) * uy, pts[d + 2],
          ]);
        }
      }
    });
  });

  pieces.forEach((piece, pi) => {
    for (const [w, contours] of walls[pi]) fillWall(piece.pts[w], piece.pts[piece.next[w]], contours, out[pi]);
  });
  return out;
}

/**
 * Cuts holes straight down through solids: everything inside `holes` goes, the
 * new walls are closed. Triangles in and out as x, y, z with z up.
 */
export function cutAway(triangles: number[], holes: P2[][]): number[] {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(triangles), 3));
  const c = new ClipperLib.Clipper();
  c.AddPaths(holes.map((h) => (ClipperLib.Clipper.Orientation(toPath(h)) ? toPath(h) : toPath(h).reverse())), ClipperLib.PolyType.ptSubject, true);
  const merged: ClipperLib.Paths = [];
  c.Execute(ClipperLib.ClipType.ctUnion, merged, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  const inner = merged.filter((p) => ClipperLib.Clipper.Orientation(p)).map((p) => fromPath(p).reverse());
  g.computeBoundingBox();
  const b = g.boundingBox!.clone();
  for (const [x, y] of inner.flat()) b.expandByPoint(new THREE.Vector3(x, y, 0));
  const m = 1 + (b.max.x - b.min.x + b.max.y - b.min.y) * 0.01;
  const outer: P2[] = [
    [b.min.x - m, b.min.y - m],
    [b.max.x + m, b.min.y - m],
    [b.max.x + m, b.max.y + m],
    [b.min.x - m, b.max.y + m],
  ];
  const out = cutLayer(g, [prepare(outer, ...inner)], () => -1)[0];
  g.dispose();
  return out;
}

/** How often each directed side a→b occurs. */
class Sides {
  private size: number;
  private keys: Int32Array;
  private counts: Int32Array;
  private used = 0;
  constructor(expected: number) {
    this.size = 1024;
    while (this.size < expected * 2) this.size *= 2;
    this.keys = new Int32Array(this.size * 2).fill(-1);
    this.counts = new Int32Array(this.size);
  }
  private slot(a: number, b: number) {
    let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    let i = (h ^ (h >>> 13)) & (this.size - 1);
    while (this.keys[i * 2] >= 0 && (this.keys[i * 2] !== a || this.keys[i * 2 + 1] !== b)) i = (i + 1) & (this.size - 1);
    return i;
  }
  get(a: number, b: number) {
    return this.counts[this.slot(a, b)];
  }
  add(a: number, b: number, n: number): void {
    const i = this.slot(a, b);
    if (this.keys[i * 2] < 0) {
      this.keys[i * 2] = a;
      this.keys[i * 2 + 1] = b;
      if (++this.used > this.size * 0.7) {
        const { keys, counts, size } = this;
        this.size *= 2;
        this.keys = new Int32Array(this.size * 2).fill(-1);
        this.counts = new Int32Array(this.size);
        this.used = 0;
        for (let k = 0; k < size; k++) if (keys[k * 2] >= 0) this.add(keys[k * 2], keys[k * 2 + 1], counts[k]);
        return this.add(a, b, n);
      }
    }
    this.counts[i] += n;
  }
  addAll(tris: ArrayLike<number>, n: number) {
    for (let t = 0; t < tris.length; t += 3) {
      this.add(tris[t], tris[t + 1], n);
      this.add(tris[t + 1], tris[t + 2], n);
      this.add(tris[t + 2], tris[t], n);
    }
  }
}

/** Corners on open sides that sit on top of each other (rounding put them in different weld cells) become one. */
function joinTwins(tris: number[], pos: ArrayLike<number>, sides: Sides, tol: number): number[] {
  const loose = new Set<number>();
  for (let t = 0; t < tris.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = tris[t + k], b = tris[t + ((k + 1) % 3)];
      if (sides.get(a, b) !== sides.get(b, a)) loose.add(a).add(b);
    }
  const grid = new Map<string, number[]>();
  const to = new Map<number, number>();
  for (const v of loose) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    const cx = Math.floor(x / tol), cy = Math.floor(y / tol), cz = Math.floor(z / tol);
    let twin = -1;
    for (let i = -1; i <= 1 && twin < 0; i++)
      for (let j = -1; j <= 1 && twin < 0; j++)
        for (let k = -1; k <= 1 && twin < 0; k++)
          for (const o of grid.get(`${cx + i}:${cy + j}:${cz + k}`) ?? [])
            if (Math.hypot(pos[o * 3] - x, pos[o * 3 + 1] - y, pos[o * 3 + 2] - z) < tol) {
              twin = o;
              break;
            }
    if (twin >= 0) to.set(v, twin);
    else {
      const c = `${cx}:${cy}:${cz}`;
      const list = grid.get(c);
      if (list) list.push(v);
      else grid.set(c, [v]);
    }
  }
  if (!to.size) return tris;
  const out: number[] = [];
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => to.get(tris[t + k]) ?? tris[t + k]);
    if (a !== b && b !== c && c !== a) out.push(a, b, c);
  }
  return out;
}

/**
 * Where a corner of one triangle lies on the side of another, splits that side,
 * so the solid has no hairline cracks for a slicer to complain about.
 */
export function stitch(geom: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geom.index) return geom;
  const pos = geom.attributes.position.array as ArrayLike<number>;
  const first = Array.from(geom.index.array);
  const TOL = 2e-3;
  const CELL = 0.5;
  let sides = new Sides(first.length);
  sides.addAll(first, 1);
  const joined = joinTwins(first, pos, sides, TOL);
  if (joined !== first) {
    sides = new Sides(joined.length);
    sides.addAll(joined, 1);
  }
  const lone = (a: number, b: number) => sides.get(a, b) > sides.get(b, a);
  // Only triangles with an open side need work; the rest are done.
  let done: number[] = [];
  let work: number[] = [];
  const sort = (tris: number[]) => {
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t], b = tris[t + 1], c = tris[t + 2];
      (lone(a, b) || lone(b, c) || lone(c, a) ? work : done).push(a, b, c);
    }
  };
  sort(joined);

  const cellId = (x: number, y: number, z: number) =>
    (Math.floor(x / CELL) + 8192) * 268435456 + (Math.floor(y / CELL) + 8192) * 16384 + Math.floor(z / CELL) + 8192;
  for (let pass = 0; pass < 8 && work.length; pass++) {
    const grid = new Map<number, Set<number>>();
    for (let t = 0; t < work.length; t += 3)
      for (let k = 0; k < 3; k++) {
        const a = work[t + k], b = work[t + ((k + 1) % 3)];
        if (!lone(a, b)) continue;
        for (const v of [a, b]) {
          const c = cellId(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
          const s = grid.get(c);
          if (s) s.add(v);
          else grid.set(c, new Set([v]));
        }
      }
    const next: number[] = [], gone: number[] = [], fresh: number[] = [];
    const cut: [number, number][] = [];
    for (let t = 0; t < work.length; t += 3) {
      let split = false;
      for (let k = 0; k < 3 && !split; k++) {
        const a = work[t + k], b = work[t + ((k + 1) % 3)], c = work[t + ((k + 2) % 3)];
        if (!lone(a, b)) continue;
        const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
        const dx = pos[b * 3] - ax, dy = pos[b * 3 + 1] - ay, dz = pos[b * 3 + 2] - az;
        const L = Math.hypot(dx, dy, dz);
        const on = new Map<number, number>();
        const steps = Math.max(1, Math.ceil(L / (CELL * 0.5)));
        const visited = new Set<number>();
        for (let s = 0; s <= steps; s++) {
          const x = ax + (dx * s) / steps, y = ay + (dy * s) / steps, z = az + (dz * s) / steps;
          for (let q = 0; q < 8; q++) {
            const ck = cellId(x + (q & 1 ? TOL : -TOL), y + (q & 2 ? TOL : -TOL), z + (q & 4 ? TOL : -TOL));
            if (visited.has(ck)) continue;
            visited.add(ck);
            const near = grid.get(ck);
            if (!near) continue;
            for (const v of near) {
              if (v === a || v === b || v === c) continue;
              const px = pos[v * 3] - ax, py = pos[v * 3 + 1] - ay, pz = pos[v * 3 + 2] - az;
              const u = (px * dx + py * dy + pz * dz) / (L * L);
              if (u * L < TOL || (1 - u) * L < TOL) continue;
              if (Math.hypot(px - dx * u, py - dy * u, pz - dz * u) < TOL) on.set(v, u);
            }
          }
        }
        if (!on.size) continue;
        const chain = [a, ...[...on.entries()].sort((p, q) => p[1] - q[1]).map(([v]) => v), b];
        for (let i = 0; i < chain.length - 1; i++) fresh.push(chain[i], chain[i + 1], c);
        gone.push(a, b, c);
        cut.push([a, b]);
        split = true;
      }
      if (!split) next.push(work[t], work[t + 1], work[t + 2]);
    }
    if (!fresh.length) break;
    sides.addAll(gone, -1);
    sides.addAll(fresh, 1);
    // Rarely, taking a side away opens a triangle that was done.
    const all = cut.some(([a, b]) => lone(b, a)) ? done : [];
    if (all.length) done = [];
    work = [];
    sort(all);
    sort(next);
    sort(fresh);
  }
  geom.setIndex(done.length > work.length ? done.concat(work) : work.concat(done));
  return geom;
}

/** One share of the pieces, cut by one of several workers. */
export type Share = { index: number; of: number };
const isMine = (n: number, s: Share) => (n + Math.floor(n / s.of)) % s.of === s.index;

/**
 * Cuts the model into puzzle pieces. `entries` come from
 * collectTransformedMeshes(model, [0, 0]) and are left untouched.
 *
 * This is the work itself, on the current thread; the app calls it through
 * lib/puzzleJobs, which spreads it over background workers.
 */
export async function cutPuzzle(entries: MeshEntry[], opts: PuzzleOptions, cancelled: () => boolean = () => false, onProgress: (done: number) => void = () => {}, share: Share = { index: 0, of: 1 }): Promise<PuzzlePiece[]> {
  const land = entries.find((e) => e.name === "terrain") ?? entries[0];
  if (!land) return [];
  land.geometry.computeBoundingBox();
  const cover = new Cover(land, land.geometry.boundingBox!.clone());
  let cut = outlines(cover, opts);
  const every = cut.map((c) => prepare(c.ring));
  cut = cut.filter((_, n) => isMine(n, share));
  const pieces = every.filter((_, n) => isMine(n, share));
  if (!pieces.length) return [];

  // 1 mm raster of "wholly inside piece n" (−1 near a cut), so most triangles skip the cutting.
  const all = new THREE.Box3();
  for (const e of entries) {
    e.geometry.computeBoundingBox();
    all.union(e.geometry.boundingBox!);
  }
  const nx = Math.ceil(all.max.x - all.min.x) + 1, ny = Math.ceil(all.max.y - all.min.y) + 1;
  // Spots inside a piece of another worker's share read −2.
  const raster = new Int16Array(nx * ny).fill(-1);
  let own = 0;
  every.forEach((piece, k) => {
    const n = isMine(k, share) ? own++ : -2;
    for (let j = Math.max(0, Math.floor(piece.y0 - all.min.y)); j < Math.min(ny, piece.y1 - all.min.y + 1); j++)
      for (let i = Math.max(0, Math.floor(piece.x0 - all.min.x)); i < Math.min(nx, piece.x1 - all.min.x + 1); i++)
        if (inRing(all.min.x + i + 0.5, all.min.y + j + 0.5, piece.pts)) raster[j * nx + i] = n;
  });
  const near = new Uint8Array(nx * ny);
  for (const { pts: ring } of every)
    ring.forEach((a, k) => {
      const b = ring[(k + 1) % ring.length];
      const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5) || 1;
      for (let s = 0; s <= steps; s++) {
        const i = Math.floor(a[0] + ((b[0] - a[0]) * s) / steps - all.min.x);
        const j = Math.floor(a[1] + ((b[1] - a[1]) * s) / steps - all.min.y);
        for (let dj = -1; dj <= 1; dj++)
          for (let di = -1; di <= 1; di++)
            if (i + di >= 0 && j + dj >= 0 && i + di < nx && j + dj < ny) near[(j + dj) * nx + i + di] = 1;
      }
    });
  near.forEach((v, k) => v && (raster[k] = -1));
  const lookup = (x0: number, y0: number, x1: number, y1: number) => {
    const i0 = Math.floor(x0 - all.min.x), i1 = Math.floor(x1 - all.min.x);
    const j0 = Math.floor(y0 - all.min.y), j1 = Math.floor(y1 - all.min.y);
    const id = raster[j0 * nx + i0];
    if (id === -1) return -1;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (raster[j * nx + i] !== id) return -1;
    return id;
  };

  const parts: MeshEntry[][] = pieces.map(() => []);
  const weight = (e: MeshEntry) => (e.geometry.index?.count ?? e.geometry.attributes.position.count) + 300;
  const total = entries.reduce((n, e) => n + weight(e), 0);
  let done = 0;
  for (const e of entries) {
    await yieldNow();
    if (cancelled()) break;
    const cutUp = cutLayer(e.geometry, pieces, lookup);
    for (let n = 0; n < pieces.length; n++) {
      onProgress((done + weight(e) * (0.3 + (0.7 * n) / pieces.length)) / total);
      if (cutUp[n].length < 36) continue;
      const raw = new THREE.BufferGeometry();
      raw.setAttribute("position", new THREE.Float32BufferAttribute(cutUp[n], 3));
      const welded = cleanAndWeldGeometry(raw, false, 1e-3);
      if (welded !== raw) raw.dispose();
      if (!welded.index) continue; // nothing but slivers
      parts[n].push({ geometry: stitch(welded), color: e.color, name: e.name });
      if (n % 4 === 3) await yieldNow();
    }
    done += weight(e);
  }

  return cut
    .map((c, n): PuzzlePiece => {
      const box = new THREE.Box3();
      for (const p of parts[n]) {
        p.geometry.computeBoundingBox();
        box.union(p.geometry.boundingBox!);
      }
      return {
        id: `${c.row}-${c.col}`,
        row: c.row,
        col: c.col,
        parts: parts[n],
        box: { x0: box.min.x, y0: box.min.y, x1: box.max.x, y1: box.max.y },
      };
    })
    .filter((p) => p.parts.length);
}

export const disposePieces = (pieces: PuzzlePiece[]) => pieces.forEach((p) => p.parts.forEach((e) => e.geometry.dispose()));

/* ── Arranging ───────────────────────────────────────────────────────── */

export type Offset = { x: number; y: number };

/**
 * Lays the pieces out side by side on as few plates as needed. Offsets are from
 * each piece's place in the puzzle; the layout is centred on 0,0.
 */
export function layOut(pieces: PuzzlePiece[], area: [number, number], space = 4): { id: string; plate: number; x: number; y: number }[] {
  const size = (p: PuzzlePiece) => [p.box.x1 - p.box.x0, p.box.y1 - p.box.y0];
  type Spot = { p: PuzzlePiece; x: number; y: number };
  type Shelf = { y: number; h: number; x: number };
  const plates: { spots: Spot[]; shelf: Shelf }[] = [];
  for (const p of [...pieces].sort((a, b) => size(b)[1] - size(a)[1])) {
    const [w, h] = size(p);
    let at = plates[plates.length - 1];
    if (at && at.shelf.x + w > area[0]) {
      const y = at.shelf.y + at.shelf.h + space;
      if (y + h <= area[1]) at.shelf = { y, h, x: 0 };
      else at = undefined!;
    }
    if (!at) plates.push((at = { spots: [], shelf: { y: 0, h, x: 0 } }));
    at.spots.push({ p, x: at.shelf.x, y: at.shelf.y });
    at.shelf.x += w + space;
  }
  return plates.flatMap(({ spots }, plate) => {
    const W = Math.max(...spots.map((s) => s.x + size(s.p)[0])), H = Math.max(...spots.map((s) => s.y + size(s.p)[1]));
    return spots.map((s) => ({ id: s.p.id, plate, x: s.x - W / 2 - s.p.box.x0, y: s.y - H / 2 - s.p.box.y0 }));
  });
}

/** Pulls the pieces apart from the middle, keeping their order. */
export function spreadOut(pieces: PuzzlePiece[], by: number): Record<string, Offset> {
  const rows = Math.max(...pieces.map((p) => p.row)), cols = Math.max(...pieces.map((p) => p.col));
  return Object.fromEntries(pieces.map((p) => [p.id, { x: (p.col - cols / 2) * by, y: (p.row - rows / 2) * by }]));
}

/**
 * Where a dropped piece settles: on a neighbour it nearly fits, or on its own
 * place in the puzzle, when within `reach` mm; otherwise where it was dropped.
 */
export function snapPiece(piece: PuzzlePiece, at: Offset, pieces: PuzzlePiece[], offsets: Record<string, Offset>, reach = 5): Offset {
  const spots: Offset[] = [{ x: 0, y: 0 }];
  for (const p of pieces)
    if (p !== piece && Math.abs(p.row - piece.row) + Math.abs(p.col - piece.col) === 1) spots.push(offsets[p.id] ?? { x: 0, y: 0 });
  let best = at, d = reach;
  for (const s of spots) {
    const e = Math.hypot(s.x - at.x, s.y - at.y);
    if (e < d) {
      best = s;
      d = e;
    }
  }
  return { x: best.x, y: best.y };
}
