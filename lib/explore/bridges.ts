// Bridge decks.
//
// Roads normally lie on the ground. A bridge must not: draped, it would dive
// into the river or valley it crosses. Here every bridge gets its own deck
// height instead — a straight run between the two banks it stands on, lifted
// clear of whatever passes underneath.
//
// Map data cuts a bridge into many short pieces (tile edges, lane changes,
// junctions on the bridge), so pieces are first joined into a network. Where
// the network meets a normal road it is tied to the ground; everything in
// between is interpolated along the bridge.

import type { OsmRoad } from "./osm";
import type { RoadKind } from "./roads";
import type { Vec2 } from "./geo";

/** A stretch of deck centre line with its height (metres, like the terrain) at both ends. */
export type DeckSegment = { a: Vec2; b: Vec2; ha: number; hb: number };

export type Deck = {
  kind: RoadKind;
  /** OSM layer: 1 for a plain bridge, more for one that crosses another bridge. */
  layer: number;
  line: Vec2[];
  width: number;
  segments: DeckSegment[];
};

type Node = { p: Vec2; ground: boolean; edge: boolean; h: number; dist: number; links: { to: number; len: number }[] };

/** Ends this close are the same point (vector tiles are rounded to ~0.6 m). */
const SNAP = 2;

const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lengthOf = (l: Vec2[]) => l.reduce((s, p, i) => (i ? s + dist(l[i - 1], p) : 0), 0);

/** Closest point of a segment: distance and position 0…1 along it. */
export function toSegment(p: Vec2, a: Vec2, b: Vec2): { d: number; t: number } {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return { d: Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t), t };
}

const smooth = (t: number) => {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
};

/** Splits a line wherever another bridge ends on it, so the two share a node there. */
function splitAt(line: Vec2[], ends: Vec2[]): Vec2[][] {
  const out: Vec2[][] = [];
  let cur: Vec2[] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const len = dist(a, b);
    const cuts = ends
      .map((p) => ({ p, ...toSegment(p, a, b) }))
      .filter((c) => c.d < SNAP && c.t * len > SNAP && (1 - c.t) * len > SNAP)
      .sort((x, y) => x.t - y.t);
    for (const c of cuts) {
      if (dist(cur[cur.length - 1], c.p) <= SNAP) continue;
      cur.push(c.p);
      out.push(cur);
      cur = [c.p];
    }
    cur.push(b);
    const atVertex = i < line.length - 1 && ends.some((p) => dist(p, b) < SNAP);
    if (atVertex) {
      out.push(cur);
      cur = [b];
    }
  }
  out.push(cur);
  return out.filter((l) => l.length > 1 && lengthOf(l) > 1e-6);
}

export function planDecks(roads: OsmRoad[], H: (x: number, y: number) => number, mpm: number, clip: Vec2[]): Deck[] {
  const bridges = roads.filter((r) => r.bridge && r.line.length > 1);
  if (!bridges.length) return [];

  const ends = bridges.flatMap((r) => [r.line[0], r.line[r.line.length - 1]]);
  const pieces = bridges.flatMap((r) => splitAt(r.line, ends).map((line) => ({ r, line })));

  // Network nodes: ends that meet share one.
  const nodes: Node[] = [];
  const grid = new Map<string, number[]>();
  const nodeAt = (p: Vec2) => {
    const cx = Math.floor(p[0] / SNAP), cy = Math.floor(p[1] / SNAP);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const n of grid.get(`${cx + i}:${cy + j}`) ?? []) if (dist(nodes[n].p, p) < SNAP) return n;
    const key = `${cx}:${cy}`;
    grid.set(key, [...(grid.get(key) ?? []), nodes.length]);
    return nodes.push({ p, ground: false, edge: false, h: 0, dist: Infinity, links: [] }) - 1;
  };
  const edges = pieces.map(({ r, line }) => {
    const from = nodeAt(line[0]), to = nodeAt(line[line.length - 1]);
    const len = lengthOf(line);
    if (from !== to) {
      nodes[from].links.push({ to, len });
      nodes[to].links.push({ to: from, len });
    }
    return { r, line, from, to, len };
  });

  // Tied to the ground: where a normal road joins, and at loose ends — except
  // loose ends made by the frame cutting through the bridge.
  for (const r of roads) {
    if (r.bridge || !r.line.length) continue;
    for (const p of [r.line[0], r.line[r.line.length - 1]]) {
      const cx = Math.floor(p[0] / SNAP), cy = Math.floor(p[1] / SNAP);
      for (let i = -1; i <= 1; i++)
        for (let j = -1; j <= 1; j++)
          for (const n of grid.get(`${cx + i}:${cy + j}`) ?? []) if (dist(nodes[n].p, p) < SNAP) nodes[n].ground = true;
    }
  }
  for (const n of nodes) {
    n.edge = clip.some((a, k) => toSegment(n.p, a, clip[(k + 1) % clip.length]).d < 0.5);
    if (n.links.length <= 1 && !n.edge) n.ground = true;
  }
  // A network with no tie at all (a bridge right across the frame) rests on its ends.
  const seen = new Set<number>();
  for (let i = 0; i < nodes.length; i++) {
    if (seen.has(i)) continue;
    const group = [i];
    seen.add(i);
    for (let k = 0; k < group.length; k++)
      for (const l of nodes[group[k]].links) {
        if (seen.has(l.to)) continue;
        seen.add(l.to);
        group.push(l.to);
      }
    if (group.some((n) => nodes[n].ground)) continue;
    const loose = group.filter((n) => nodes[n].edge);
    for (const n of loose.length ? loose : group) nodes[n].ground = true;
  }

  // Heights between the ties: each free node settles at the average of its
  // neighbours, nearer ones counting more — a straight run along a chain.
  for (const n of nodes) n.h = H(n.p[0], n.p[1]);
  const free = nodes.filter((n) => !n.ground && n.links.length);
  for (let it = 0; it < 400 && free.length; it++) {
    let change = 0;
    for (const n of free) {
      let s = 0, w = 0;
      for (const l of n.links) {
        const k = 1 / Math.max(l.len, 0.1);
        s += nodes[l.to].h * k;
        w += k;
      }
      const h = s / w;
      change = Math.max(change, Math.abs(h - n.h));
      n.h = h;
    }
    if (change < 1e-3) break;
  }
  // Distance along the bridge to the nearest tie, for the ramps.
  for (const n of nodes) if (n.ground) n.dist = 0;
  for (let changed = true, it = 0; changed && it < nodes.length + 1; it++) {
    changed = false;
    for (const n of nodes)
      for (const l of n.links)
        if (nodes[l.to].dist + l.len < n.dist - 1e-6) {
          n.dist = nodes[l.to].dist + l.len;
          changed = true;
        }
  }

  return edges.map(({ r, line, from, to, len }) => {
    const layer = Math.max(1, Math.min(4, r.layer ?? 1));
    // Clear of the road or water below: at least 1.2 mm in print, 4 m in life.
    const lift = Math.max(1.2 * mpm, 4) * layer;
    const ramp = lift * 5;
    const A = nodes[from], B = nodes[to];
    const heightAt = (p: Vec2, s: number) => {
      const t = len ? s / len : 0;
      const d = Math.min(A.dist + s, B.dist + len - s);
      return Math.max(A.h + (B.h - A.h) * t, H(p[0], p[1])) + lift * smooth(d / ramp);
    };
    // Short steps, so the ramps curve smoothly.
    const step = Math.max(1.5 * mpm, 1);
    const segments: DeckSegment[] = [];
    let s = 0;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      const L = dist(a, b);
      const n = Math.max(1, Math.ceil(L / step));
      for (let k = 0; k < n; k++) {
        const p: Vec2 = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
        const q: Vec2 = [a[0] + ((b[0] - a[0]) * (k + 1)) / n, a[1] + ((b[1] - a[1]) * (k + 1)) / n];
        segments.push({ a: p, b: q, ha: heightAt(p, s + (L * k) / n), hb: heightAt(q, s + (L * (k + 1)) / n) });
      }
      s += L;
    }
    return { kind: r.kind ?? "local", layer, line, width: r.width, segments };
  });
}

/** Deck height at any point on or beside the given decks: the nearby centre lines, blended. */
export function deckHeight(decks: Deck[], mpm: number): (p: Vec2) => number {
  const segs = decks.flatMap((d) => d.segments);
  const soft = (0.2 * mpm) ** 2;
  const cache = new Map<string, number>();
  return (p) => {
    const key = `${p[0].toFixed(3)}:${p[1].toFixed(3)}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let s = 0, w = 0;
    for (const g of segs) {
      const { d, t } = toSegment(p, g.a, g.b);
      const k = 1 / (d * d + soft) ** 2;
      s += (g.ha + (g.hb - g.ha) * t) * k;
      w += k;
    }
    const h = s / w;
    cache.set(key, h);
    return h;
  };
}
