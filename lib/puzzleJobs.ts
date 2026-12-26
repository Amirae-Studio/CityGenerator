// Runs the puzzle cut on several background workers, so it finishes sooner and
// the page keeps moving meanwhile. Falls back to the page's own thread where
// workers can't start.

import * as THREE from "three";
import { cutPuzzle, type PuzzleOptions, type PuzzlePiece } from "./puzzle";
import type { CutJob, CutReply, FlatMesh, FlatPiece } from "./puzzle.worker";
import type { MeshEntry } from "./weld";

const flatten = ({ name, color, geometry: g }: MeshEntry): FlatMesh => ({
  name,
  color,
  position: g.attributes.position.array as Float32Array,
  index: g.index ? (g.index.array as Uint32Array) : undefined,
});

const unflatten = (p: FlatPiece): PuzzlePiece => ({
  ...p,
  parts: p.parts.map(({ name, color, position, normal, index }) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
    if (normal) geometry.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
    if (index) geometry.setIndex(new THREE.BufferAttribute(index, 1));
    return { name, color, geometry };
  }),
});

/** Cuts the model into pieces. `onProgress` gets 0–1. Resolves to [] when aborted. */
export async function cutInBackground(
  entries: MeshEntry[],
  opts: PuzzleOptions,
  { signal, onProgress = () => {} }: { signal?: AbortSignal; onProgress?: (done: number) => void } = {}
): Promise<PuzzlePiece[]> {
  // Not more than four: each holds its own copy of the model, and running out of memory is slower than waiting.
  const of = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1, opts.rows * opts.cols));
  const workers: Worker[] = [];
  const stop = () => workers.forEach((w) => w.terminate());
  try {
    const flat = entries.map(flatten);
    const state = new Array<number>(of).fill(0);
    const shares = await new Promise<FlatPiece[][] | null>((resolve, reject) => {
      if (signal?.aborted) return resolve(null);
      signal?.addEventListener("abort", () => resolve(null), { once: true });
      const got: FlatPiece[][] = [];
      let left = of;
      for (let index = 0; index < of; index++) {
        const w = new Worker(new URL("./puzzle.worker.ts", import.meta.url), { type: "module" });
        workers.push(w);
        w.onerror = (e) => reject(new Error(e.message || "The worker did not start."));
        w.onmessage = ({ data }: MessageEvent<CutReply>) => {
          if ("error" in data) return reject(new Error(data.error));
          if ("progress" in data) state[index] = data.progress;
          else {
            state[index] = 1;
            got[index] = data.pieces;
            if (--left === 0) resolve(got);
          }
          onProgress(state.reduce((a, b) => a + b, 0) / of);
        };
        w.postMessage({ entries: flat, opts, share: { index, of } } satisfies CutJob);
      }
    });
    if (!shares) return [];
    return shares.flat().map(unflatten).sort((a, b) => a.row - b.row || a.col - b.col);
  } catch (err) {
    console.warn("Cutting the puzzle without workers:", err);
    return await cutPuzzle(entries, opts, () => !!signal?.aborted, onProgress);
  } finally {
    stop();
  }
}
