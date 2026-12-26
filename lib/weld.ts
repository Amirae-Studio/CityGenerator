// Turns loose triangles into clean solids. On its own (no exporter, no page
// code) so the puzzle's background workers stay small.

import * as THREE from "three";

export interface MeshEntry {
  geometry: THREE.BufferGeometry;
  color: string; // "#RRGGBB"
  name: string;
}

/** Numbers each distinct triple of whole numbers (32-bit) in the order they come. */
function tripleIds() {
  let size = 1 << 12;
  let keys = new Int32Array(size * 3);
  let ids = new Int32Array(size).fill(-1);
  let n = 0;
  const slot = (a: number, b: number, c: number) => {
    let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    let i = (h ^ (h >>> 13)) & (size - 1);
    while (ids[i] >= 0 && (keys[i * 3] !== a || keys[i * 3 + 1] !== b || keys[i * 3 + 2] !== c)) i = (i + 1) & (size - 1);
    return i;
  };
  const put = (i: number, a: number, b: number, c: number, id: number) => {
    keys[i * 3] = a;
    keys[i * 3 + 1] = b;
    keys[i * 3 + 2] = c;
    ids[i] = id;
  };
  const grow = () => {
    const k = keys, d = ids;
    size *= 4;
    keys = new Int32Array(size * 3);
    ids = new Int32Array(size).fill(-1);
    d.forEach((id, i) => id >= 0 && put(slot(k[i * 3], k[i * 3 + 1], k[i * 3 + 2]), k[i * 3], k[i * 3 + 1], k[i * 3 + 2], id));
  };
  /** The triple's number; it is new when that equals the count before the call. */
  return {
    get count() {
      return n;
    },
    of(a: number, b: number, c: number) {
      const i = slot(a, b, c);
      if (ids[i] >= 0) return ids[i];
      put(i, a, b, c, n);
      if (++n > size * 0.6) grow();
      return n - 1;
    },
  };
}

/**
 * Welds duplicate vertices using spatial hashing, eliminates zero-area/degenerate
 * triangles, removes duplicate faces, ensures consistent outward CCW winding order,
 * and eliminates unreferenced vertices.
 */
export function cleanAndWeldGeometry(
  geom: THREE.BufferGeometry,
  isFlippedMatrix = false,
  tolerance = 1e-4
): THREE.BufferGeometry {
  const posAttr = geom.attributes.position as THREE.BufferAttribute | undefined;
  if (!posAttr || posAttr.count === 0) return geom;

  // Plain typed arrays throughout: a city has a million triangles, and an
  // object per triangle runs a small laptop out of memory.
  const src = posAttr.array as ArrayLike<number>;
  const direct = !(posAttr as unknown as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute && !posAttr.normalized;
  const vCount = posAttr.count;

  // 1. Weld corners that share a grid cell
  const invTol = 1 / tolerance;
  const vertexId = tripleIds();
  const weldedTo = new Uint32Array(vCount);
  const unique = new Float32Array(vCount * 3);
  let nUnique = 0;
  for (let i = 0; i < vCount; i++) {
    const x = direct ? src[i * 3] : posAttr.getX(i);
    const y = direct ? src[i * 3 + 1] : posAttr.getY(i);
    const z = direct ? src[i * 3 + 2] : posAttr.getZ(i);
    const id = vertexId.of(Math.round(x * invTol), Math.round(y * invTol), Math.round(z * invTol));
    if (id === nUnique) {
      unique[id * 3] = x;
      unique[id * 3 + 1] = y;
      unique[id * 3 + 2] = z;
      nUnique++;
    }
    weldedTo[i] = id;
  }

  // 2. Keep real triangles: no zero-area ones, no duplicates
  const index = geom.index?.array;
  const corners = index ? index.length : vCount;
  const kept = new Uint32Array(corners);
  let n = 0;
  let signedVolume6 = 0;
  const faceId = tripleIds();
  for (let t = 0; t + 2 < corners; t += 3) {
    const a = weldedTo[index ? index[t] : t];
    let b = weldedTo[index ? index[t + 1] : t + 1];
    let c = weldedTo[index ? index[t + 2] : t + 2];
    if (a === b || b === c || c === a) continue;
    if (isFlippedMatrix) [b, c] = [c, b];

    const ax = unique[a * 3], ay = unique[a * 3 + 1], az = unique[a * 3 + 2];
    const bx = unique[b * 3], by = unique[b * 3 + 1], bz = unique[b * 3 + 2];
    const cx = unique[c * 3], cy = unique[c * 3 + 1], cz = unique[c * 3 + 2];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    if (nx * nx + ny * ny + nz * nz < 1e-10) continue; // < 1e-10 mm²

    const lo = Math.min(a, b, c), hi = Math.max(a, b, c);
    const faces = faceId.count;
    if (faceId.of(lo, a + b + c - lo - hi, hi) < faces) continue;

    kept[n++] = a;
    kept[n++] = b;
    kept[n++] = c;
    signedVolume6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  if (!n) return geom;

  // 3. Drop unused corners; turn everything outward if the solid is inside out
  const flipWinding = signedVolume6 < -1e-5;
  const newId = new Int32Array(nUnique).fill(-1);
  const finalPositions = new Float32Array(nUnique * 3);
  const finalIndices = new Uint32Array(n);
  let used = 0;
  for (let i = 0; i < n; i++) {
    const v = kept[i];
    if (newId[v] < 0) {
      newId[v] = used;
      finalPositions.set(unique.subarray(v * 3, v * 3 + 3), used * 3);
      used++;
    }
    const k = i % 3;
    finalIndices[flipWinding && k ? i + (k === 1 ? 1 : -1) : i] = newId[v];
  }

  const cleanGeom = new THREE.BufferGeometry();
  cleanGeom.setAttribute(
    "position",
    new THREE.BufferAttribute(finalPositions.slice(0, used * 3), 3)
  );
  cleanGeom.setIndex(new THREE.BufferAttribute(finalIndices, 1));
  cleanGeom.computeVertexNormals();
  cleanGeom.computeBoundingBox();

  return cleanGeom;
}
