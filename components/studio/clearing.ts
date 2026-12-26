import * as THREE from "three";
import { cutAway } from "@/lib/puzzle";
import type { BuildingLayer } from "./buildingEditor";

type Ring = [number, number][];

const inRing = (x: number, z: number, ring: Ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
};

/** Takes away the cut buildings from the last run. */
function dropCuts(object: THREE.Object3D) {
  const old: THREE.Mesh[] = [];
  object.traverse((o) => {
    if (o.userData.cutBuilding) old.push(o as THREE.Mesh);
  });
  for (const m of old) {
    m.removeFromParent();
    m.geometry.dispose();
    (m.material as THREE.Material).dispose();
  }
}

/** Adds what is left of the given triangles (x, y up, z) once the shapes are cut out, looking like `like`. */
function addCut(like: THREE.Mesh, triangles: number[], rings: Ring[]) {
  // The cutter works with z up: x, y, z → x, −z, y.
  const zUp = new Array<number>(triangles.length);
  for (let i = 0; i < triangles.length; i += 3) {
    zUp[i] = triangles[i];
    zUp[i + 1] = -triangles[i + 2];
    zUp[i + 2] = triangles[i + 1];
  }
  const left = cutAway(zUp, rings.map((r) => r.map(([x, z]): [number, number] => [x, -z])));
  if (!left.length) return;
  const pos = new Float32Array(left.length);
  for (let i = 0; i < left.length; i += 3) {
    pos[i] = left[i];
    pos[i + 1] = left[i + 2];
    pos[i + 2] = -left[i + 1];
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  // Same attributes as its layer, so the exporter can merge the two.
  g.setAttribute("_anchor", new THREE.BufferAttribute(pos.slice(), 3));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, (like.material as THREE.Material).clone());
  m.name = like.name;
  m.castShadow = true;
  m.receiveShadow = true;
  m.userData = {
    layerName: like.userData.layerName,
    partKey: like.userData.partKey,
    partName: like.userData.partName,
    isSubPart: like.userData.isSubPart,
    colorHint: like.userData.colorHint,
    clonedMat: true,
    cutBuilding: true,
  };
  like.parent?.add(m);
}

/**
 * Makes room for the shapes: buildings are cut away exactly where a shape
 * stands, trees under it go. In the merged mesh a cut building is folded onto
 * its own ground anchor (the exporter drops it as empty) and what is left of
 * it is added as a mesh of its own. The layer controls write all positions
 * anew before this runs, so moving a shape brings everything back.
 *
 * `rings` are the shapes' outlines in the model's own space (x, z).
 */
export function clearUnder(object: THREE.Object3D, layers: BuildingLayer[], rings: Ring[]) {
  dropCuts(object);
  if (!rings.length) return;
  const boxes = rings.map((r) => ({
    ring: r,
    x0: Math.min(...r.map((p) => p[0])),
    x1: Math.max(...r.map((p) => p[0])),
    z0: Math.min(...r.map((p) => p[1])),
    z1: Math.max(...r.map((p) => p[1])),
  }));
  const covers = (x: number, z: number) =>
    boxes.some((b) => x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1 && inRing(x, z, b.ring));

  /** Does the triangle starting at `i` meet a shape, seen from above? */
  const touches = (p: ArrayLike<number>, i: number) => {
    const xs = [p[i], p[i + 3], p[i + 6]], zs = [p[i + 2], p[i + 5], p[i + 8]];
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    for (const b of boxes) {
      if (b.x0 > x1 || b.x1 < x0 || b.z0 > z1 || b.z1 < z0) continue;
      for (let k = 0; k < 3; k++) if (inRing(xs[k], zs[k], b.ring)) return true;
      const side = (a: number, c: number, x: number, z: number) => (xs[c] - xs[a]) * (z - zs[a]) - (zs[c] - zs[a]) * (x - xs[a]);
      for (const [x, z] of b.ring) {
        const s = [side(0, 1, x, z), side(1, 2, x, z), side(2, 0, x, z)];
        if (s.every((v) => v > 0) || s.every((v) => v < 0)) return true;
      }
    }
    return false;
  };

  for (const L of layers) {
    const pos = L.base.geometry.attributes.position as THREE.BufferAttribute;
    const anc = L.base.geometry.attributes._anchor.array as ArrayLike<number>;
    const arr = pos.array as Float32Array;
    const hit = new Set<unknown>();
    L.faceOwner.forEach((b, f) => {
      if (!hit.has(b) && touches(arr, f * 9)) hit.add(b);
    });
    if (hit.size) {
      const taken: number[] = [];
      L.faceOwner.forEach((b, f) => {
        if (!hit.has(b)) return;
        for (let k = f * 9; k < f * 9 + 9; k++) {
          taken.push(arr[k]);
          arr[k] = anc[k];
        }
      });
      pos.needsUpdate = true;
      addCut(L.base, taken, rings);
    }
    for (const part of L.parts.values()) {
      if (!part.visible) continue; // removed by the user
      const p = part.geometry.attributes.position.array as ArrayLike<number>;
      for (let i = 0; i < p.length; i += 9)
        if (touches(p, i)) {
          part.visible = false;
          addCut(part, Array.from(p), rings);
          break;
        }
    }
  }

  object.getObjectByName("trees")?.traverse((o) => {
    const g = (o as THREE.Mesh).geometry;
    if (!g?.attributes._anchor) return;
    const pos = g.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const anc = g.attributes._anchor.array as ArrayLike<number>;
    let any = false;
    for (let i = 0; i < arr.length; i += 3) {
      if (!covers(anc[i], anc[i + 2])) continue;
      arr[i] = anc[i];
      arr[i + 1] = anc[i + 1];
      arr[i + 2] = anc[i + 2];
      any = true;
    }
    if (any) pos.needsUpdate = true;
  });
}
