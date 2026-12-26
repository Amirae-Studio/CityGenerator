import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Edges } from "@react-three/drei";
import * as THREE from "three";
import { MM } from "@/lib/studio";
import { markerFootprint, markerGeometry, type Marker } from "@/lib/markers";

export type MarkerEditor = {
  items: Marker[];
  selected: string | null;
  /** Shapes can be picked and dragged (the Shapes panel is open). */
  interactive: boolean;
  onSelect: (id: string | null) => void;
  onMove: (id: string, x: number, z: number) => void;
};

/** Sunk this far into the land, mm, so slicers fuse it with the model. */
const EMBED = 0.4;

const isShown = (o: THREE.Object3D, root: THREE.Object3D) => {
  for (let n: THREE.Object3D | null = o; n; n = n.parent) {
    if (!n.visible) return false;
    if (n === root) return true;
  }
  return true;
};

/**
 * The user's shapes, standing on the model. Rendered inside the model's
 * transform group, beside the model itself, so they move, turn and scale with
 * it and export with it. Sizes stay in millimetres whatever the model's scale.
 *
 * A shape always reaches down into the land, below the lowest ground under it,
 * so it can't float; its top is flat, `height` above the highest thing under
 * it, so nothing pokes through. It can't be dragged off the land.
 */
export function MarkerLayer({
  editor,
  surface,
  surfaceKey,
  land,
  onScale,
}: {
  editor: MarkerEditor;
  /** The model the shapes stand on. */
  surface: THREE.Object3D;
  /** Changes whenever that model does, to seat the shapes again. */
  surfaceKey: unknown;
  /** Ground height at x, z — all in the transform group's space. Null off the land. */
  land: (x: number, z: number) => number | null;
  /** The model was resized: the shapes now cover a different part of it. */
  onScale: () => void;
}) {
  const group = useRef<THREE.Group>(null);
  const meshes = useRef(new Map<string, THREE.Mesh>());
  /** Positions while dragging (React state is written once, on release). */
  const dragPos = useRef(new Map<string, { x: number; z: number }>());
  const dirty = useRef(true);
  const lastScale = useRef(new THREE.Vector3());

  const live = useRef({ editor, land, onScale });
  useEffect(() => {
    live.current = { editor, land, onScale };
  });
  useEffect(() => {
    dirty.current = true;
  }, [editor.items, surfaceKey, land]);

  const ray = useMemo(() => new THREE.Raycaster(), []);

  /** The shape's outline plus its middle, as spots on the ground. */
  const spots = (m: Marker, target: THREE.Object3D) => {
    const rings = markerFootprint(m, target.scale.x, target.scale.z, MM);
    const pts: [number, number][] = [[m.x, m.z]];
    for (const r of rings) {
      const step = Math.max(1, Math.floor(r.length / 24));
      for (let k = 0; k < r.length; k += step) {
        pts.push(r[k], [(r[k][0] + m.x) / 2, (r[k][1] + m.z) / 2]);
      }
    }
    return pts;
  };

  /** Highest visible point of the model under a spot (buildings included). */
  const roofAt = (target: THREE.Object3D, x: number, z: number, top: number) => {
    const o = target.localToWorld(new THREE.Vector3(x, top, z));
    const down = target.localToWorld(new THREE.Vector3(x, top - 1, z)).sub(o).normalize();
    ray.set(o, down);
    const hit = ray.intersectObject(surface, true).find((h) => (h.object as THREE.Mesh).isMesh && isShown(h.object, surface));
    return hit ? target.worldToLocal(hit.point.clone()).y : null;
  };

  /** Seats every shape on the land and sizes it in mm. */
  const place = (only?: string) => {
    const target = group.current?.parent;
    if (!target) return;
    const { editor, land } = live.current;
    const sc = target.scale;
    const mmY = MM / (sc.y || 1);
    for (const item of editor.items) {
      if (only && item.id !== only) continue;
      const mesh = meshes.current.get(item.id);
      if (!mesh) continue;
      const m = { ...item, ...dragPos.current.get(item.id) };
      const pts = spots(m, target);
      let lo = Infinity, hi = -Infinity;
      for (const [x, z] of pts) {
        const y = land(x, z);
        if (y === null) continue;
        lo = Math.min(lo, y);
        hi = Math.max(hi, y);
      }
      if (!Number.isFinite(lo)) continue;
      // On top of the buildings: only measured once it's put down, not while dragging.
      if (!m.clear && !only) {
        target.updateWorldMatrix(true, true);
        for (let k = 0; k < pts.length; k += 3) hi = Math.max(hi, roofAt(target, pts[k][0], pts[k][1], 1000) ?? hi);
      }
      const base = lo - EMBED * mmY;
      const head = hi + Math.max(0.2, m.height) * mmY;
      mesh.position.set(m.x, base, m.z);
      mesh.rotation.set(0, (-m.rotation * Math.PI) / 180, 0);
      mesh.scale.set((m.size * MM) / (sc.x || 1), Math.max(1e-4, head - base), (m.size * MM) / (sc.z || 1));
    }
  };

  useFrame(() => {
    const target = group.current?.parent;
    if (!target) return;
    if (!lastScale.current.equals(target.scale)) {
      lastScale.current.copy(target.scale);
      dirty.current = true;
      live.current.onScale();
    }
    if (dirty.current) {
      dirty.current = false;
      place();
    }
  });

  // Pick a shape and drag it across the land. Listens on the window in the
  // capture phase, so a press on a shape never starts an orbit.
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  const orbit = useThree((s) => s.controls) as unknown as { enabled: boolean } | null;
  useEffect(() => {
    if (!editor.interactive) return;
    const el = gl.domElement;
    const r = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const ground = surface.getObjectByName("terrain") ?? surface;
    const aim = (e: PointerEvent) => {
      const b = el.getBoundingClientRect();
      ndc.set(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1);
      r.setFromCamera(ndc, camera);
    };
    /** The land under the pointer, or the level it was grabbed at when pointing past the edge. */
    const aimed = (target: THREE.Object3D, plane: THREE.Plane | null) => {
      const hit = r.intersectObject(ground, true)[0]?.point ?? (plane && r.ray.intersectPlane(plane, new THREE.Vector3()));
      return hit ? target.worldToLocal(hit.clone()) : null;
    };
    const fits = (m: Marker, target: THREE.Object3D) => spots(m, target).every(([x, z]) => live.current.land(x, z) !== null);

    type Drag = { m: Marker | null; x: number; y: number; moved: boolean; plane: THREE.Plane | null; dx: number; dz: number; loose: boolean };
    let drag: Drag | null = null;
    let raf = 0;

    const onDown = (e: PointerEvent) => {
      const target = group.current?.parent;
      if (e.target !== el || e.button !== 0 || !target) return;
      aim(e);
      const hit = r.intersectObjects([...meshes.current.values()], false)[0];
      const m = hit && live.current.editor.items.find((it) => it.id === hit.object.userData.markerId);
      if (!m) {
        drag = { m: null, x: e.clientX, y: e.clientY, moved: false, plane: null, dx: 0, dz: 0, loose: false };
        return;
      }
      live.current.editor.onSelect(m.id);
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), hit.point);
      const at = aimed(target, plane);
      drag = {
        m,
        x: e.clientX,
        y: e.clientY,
        moved: false,
        plane,
        dx: at ? m.x - at.x : 0,
        dz: at ? m.z - at.z : 0,
        // Already hanging over the edge (made bigger there): only its middle has to stay on.
        loose: !fits(m, target),
      };
      if (orbit) orbit.enabled = false;
      e.stopImmediatePropagation();
    };

    const onMove = (e: PointerEvent) => {
      const target = group.current?.parent;
      if (!drag || !target) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
      drag.moved = true;
      const m = drag.m;
      if (!m) return;
      aim(e);
      const at = aimed(target, drag.plane);
      if (!at) return;
      const x = at.x + drag.dx, z = at.z + drag.dz;
      const was = dragPos.current.get(m.id) ?? { x: m.x, z: m.z };
      const ok = (p: { x: number; z: number }) => (drag!.loose ? live.current.land(p.x, p.z) !== null : fits({ ...m, ...p }, target));
      // At the edge of the land it slides along instead of stopping dead.
      const next = [{ x, z }, { x, z: was.z }, { x: was.x, z }].find(ok);
      if (!next) return;
      dragPos.current.set(m.id, next);
      el.style.cursor = "grabbing";
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          place(m.id);
        });
    };

    const onUp = (e: PointerEvent) => {
      const target = group.current?.parent;
      if (!drag) return;
      const d = drag;
      drag = null;
      el.style.cursor = "";
      const { editor } = live.current;
      if (d.m) {
        if (orbit) orbit.enabled = true;
        const p = dragPos.current.get(d.m.id);
        if (d.moved && p) editor.onMove(d.m.id, p.x, p.z);
        return; // the dragged spot stays until the new position comes back in props
      }
      if (d.moved || !target || e.target !== el) return;
      // A click (not an orbit) on the land sends the selected shape there; elsewhere lets go of it.
      const sel = editor.items.find((m) => m.id === editor.selected);
      if (!sel) return;
      aim(e);
      const at = aimed(target, null);
      if (at && fits({ ...sel, x: at.x, z: at.z }, target)) editor.onMove(sel.id, at.x, at.z);
      else if (!at) editor.onSelect(null);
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
      cancelAnimationFrame(raf);
      if (orbit) orbit.enabled = true;
      el.style.cursor = "";
    };
    // `place` and `spots` only read refs; the listeners need re-binding when editing toggles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor.interactive, gl, camera, orbit, surface]);

  // A committed move replaces the drag preview.
  useEffect(() => {
    for (const m of editor.items) {
      const p = dragPos.current.get(m.id);
      if (p && Math.abs(p.x - m.x) < 1e-9 && Math.abs(p.z - m.z) < 1e-9) dragPos.current.delete(m.id);
    }
    for (const id of [...dragPos.current.keys()]) if (!editor.items.some((m) => m.id === id)) dragPos.current.delete(id);
  }, [editor.items]);

  return (
    <group ref={group}>
      {editor.items.map((m) => (
        <mesh
          key={m.id}
          name={m.name || "Shape"}
          ref={(o) => {
            if (o) meshes.current.set(m.id, o);
            else meshes.current.delete(m.id);
          }}
          geometry={markerGeometry(m.kind, m.svg)}
          userData={{ markerId: m.id }}
          castShadow
          receiveShadow
        >
          <meshStandardMaterial color={m.color} roughness={0.5} metalness={0.05} />
          {editor.interactive && editor.selected === m.id && <Edges color="#ffffff" threshold={25} />}
        </mesh>
      ))}
    </group>
  );
}
