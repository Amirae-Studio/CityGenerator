import { useEffect, useMemo, useRef } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { MM } from "@/lib/studio";
import type { Offset, PuzzlePiece } from "@/lib/puzzle";

export type PuzzleView = {
  pieces: PuzzlePiece[];
  offsets: Record<string, Offset>;
  /** Where the model's middle stands in the scene. */
  position: [number, number, number];
  /** Pieces can be dragged (the Puzzle panel is open). */
  interactive: boolean;
  /** A piece was dropped, `at` mm from its place in the puzzle. */
  onMove: (id: string, at: Offset) => void;
};

/** Layers that read as smooth ground; everything else keeps hard edges. */
const SMOOTH = /^(terrain|grass|water|roads)/;
/** Held this high while it's dragged, mm. */
const LIFT = 4;

/** The model cut into puzzle pieces, each one free to be dragged around the bed. */
export function PuzzleLayer({ view }: { view: PuzzleView }) {
  const root = useRef<THREE.Group>(null);
  const groups = useRef(new Map<string, THREE.Group>());
  const live = useRef(view);
  useEffect(() => {
    live.current = view;
  });

  const { pieces } = view;
  const shown = useMemo(
    () =>
      pieces.map((p) => ({
        id: p.id,
        parts: p.parts.map((e) => ({
          name: e.name,
          color: e.color,
          geometry: SMOOTH.test(e.name) ? toCreasedNormals(e.geometry, Math.PI / 6) : flat(e.geometry),
        })),
      })),
    [pieces]
  );
  useEffect(() => () => shown.forEach((p) => p.parts.forEach((e) => e.geometry.dispose())), [shown]);

  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  const orbit = useThree((s) => s.controls) as unknown as { enabled: boolean } | null;
  useEffect(() => {
    if (!view.interactive) return;
    const el = gl.domElement;
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const aim = (e: PointerEvent) => {
      const b = el.getBoundingClientRect();
      ndc.set(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
    };
    let drag: { id: string; plane: THREE.Plane; from: THREE.Vector3; start: Offset; at: Offset } | null = null;

    const onDown = (e: PointerEvent) => {
      if (e.target !== el || e.button !== 0) return;
      aim(e);
      const hit = ray.intersectObjects([...groups.current.values()], true)[0];
      if (!hit) return;
      const id = hit.object.userData.pieceId as string;
      const start = live.current.offsets[id] ?? { x: 0, y: 0 };
      drag = {
        id,
        plane: new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), hit.point),
        from: hit.point.clone(),
        start,
        at: start,
      };
      if (orbit) orbit.enabled = false;
      e.stopImmediatePropagation();
    };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      aim(e);
      const p = ray.ray.intersectPlane(drag.plane, new THREE.Vector3());
      if (!p) return;
      const far = 400; // mm; keeps a piece from flying off towards the horizon
      const clamp = (v: number) => Math.max(-far, Math.min(far, v));
      drag.at = { x: clamp(drag.start.x + (p.x - drag.from.x) / MM), y: clamp(drag.start.y - (p.z - drag.from.z) / MM) };
      groups.current.get(drag.id)?.position.set(drag.at.x, drag.at.y, LIFT);
      el.style.cursor = "grabbing";
    };
    const onUp = () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      el.style.cursor = "";
      if (orbit) orbit.enabled = true;
      // Down where it was, in case the drop changes nothing; a new spot arrives with the next render.
      groups.current.get(d.id)?.position.set(d.start.x, d.start.y, 0);
      if (d.at !== d.start) live.current.onMove(d.id, d.at);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      if (orbit) orbit.enabled = true;
      el.style.cursor = "";
    };
  }, [view.interactive, gl, camera, orbit]);

  return (
    // Z-up millimetres → Y-up scene units, like the frame.
    <group ref={root} position={view.position} rotation={[-Math.PI / 2, 0, 0]} scale={MM}>
      {shown.map((p) => {
        const o = view.offsets[p.id];
        return (
          <group
            key={p.id}
            position={[o?.x ?? 0, o?.y ?? 0, 0]}
            ref={(g) => {
              if (g) groups.current.set(p.id, g);
              else groups.current.delete(p.id);
            }}
          >
            {p.parts.map((e, i) => (
              <mesh key={i} geometry={e.geometry} userData={{ pieceId: p.id }} castShadow receiveShadow>
                <meshStandardMaterial color={e.color} roughness={0.6} metalness={0.05} />
              </mesh>
            ))}
          </group>
        );
      })}
    </group>
  );
}

function flat(g: THREE.BufferGeometry) {
  const out = g.toNonIndexed();
  out.computeVertexNormals();
  return out;
}
