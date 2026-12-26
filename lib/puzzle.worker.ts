// Cuts one share of the puzzle off the page's own thread. See puzzleJobs.ts.

import * as THREE from "three";
import { cutPuzzle, type PuzzleOptions, type Share } from "./puzzle";

/** A solid as plain arrays, to send between threads. */
export type FlatMesh = { name: string; color: string; position: Float32Array; normal?: Float32Array; index?: Uint16Array | Uint32Array };
export type FlatPiece = { id: string; row: number; col: number; box: { x0: number; y0: number; x1: number; y1: number }; parts: FlatMesh[] };
export type CutJob = { entries: FlatMesh[]; opts: PuzzleOptions; share: Share };
export type CutReply = { progress: number } | { pieces: FlatPiece[] } | { error: string };

const scope = self as unknown as { onmessage: ((e: MessageEvent<CutJob>) => void) | null; postMessage: (m: CutReply, move?: Transferable[]) => void };

scope.onmessage = async ({ data }) => {
  try {
    const entries = data.entries.map((e) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(e.position, 3));
      if (e.index) geometry.setIndex(new THREE.BufferAttribute(e.index, 1));
      return { name: e.name, color: e.color, geometry };
    });
    const cut = await cutPuzzle(entries, data.opts, undefined, (progress) => scope.postMessage({ progress }), data.share);
    const move: Transferable[] = [];
    const pieces = cut.map((p): FlatPiece => ({
      ...p,
      parts: p.parts.map(({ name, color, geometry: g }) => {
        const flat = {
          name,
          color,
          position: g.attributes.position.array as Float32Array,
          normal: g.attributes.normal.array as Float32Array,
          index: g.index!.array as Uint32Array,
        };
        move.push(flat.position.buffer, flat.normal.buffer, flat.index.buffer);
        return flat;
      }),
    }));
    scope.postMessage({ pieces }, move);
  } catch (err) {
    scope.postMessage({ error: String(err) });
  }
};
