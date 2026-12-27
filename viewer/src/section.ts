// Cuts the model open with a plane: where the plane lies, how the cut looks, and what a ray meets
// on the part that is left.
import * as THREE from 'three/webgpu';
import { color, frontFacing, output, vec4 } from 'three/tsl';

import { isMesh, materialsOf } from './model.ts';
import type { Section } from './types';

/** Room past the ends of the model, as a share of its size: a face exactly in the plane flickers. */
const ROOM = 0.001;

/** Front faces as they are, back faces in one flat colour. */
const FILLED = frontFacing.select(output, vec4(color('#d96b43'), 1));

/** What each filled material showed before: its front, or both sides. */
const sides = new WeakMap<THREE.Material, THREE.Side>();

/** The plane of `section` through a model with this bounding box. Its normal points to the part that stays. */
export function sectionPlane(box: THREE.Box3, { axis, position, flip }: Section): THREE.Plane {
  const room = box.getSize(new THREE.Vector3()).length() * ROOM;
  const at = THREE.MathUtils.lerp(box.min[axis] - room, box.max[axis] + room, position);
  const normal = new THREE.Vector3();
  normal[axis] = flip ? 1 : -1;
  return new THREE.Plane(normal, -normal[axis] * at);
}

/**
 * Makes a cut model look solid, or undoes that. Through the cut, one sees the back of the surfaces
 * behind it. With every back in the same flat colour they look like one face in the plane, and,
 * unlike a face that is built to fill the outline, this also works on a scan with holes.
 */
export function fillCut(root: THREE.Object3D, on: boolean): void {
  root.traverse((object) => {
    if (!isMesh(object)) return;
    for (const material of materialsOf(object) as THREE.NodeMaterial[]) {
      if (sides.has(material) === on) continue;
      if (on) sides.set(material, material.side);
      material.side = on ? THREE.DoubleSide : sides.get(material)!;
      if (!on) sides.delete(material);
      // three hands this on when it builds the shader, also from a material that is not a node material.
      // It builds one because the cut itself comes or goes. `needsUpdate` would hide that change from
      // the pass that draws the shadow with a material of its own (three r187).
      material.outputNode = on ? FILLED : null;
    }
  });
}

/**
 * The first thing the ray meets on what `cut` has left of the objects: a surface, or the cut face,
 * which has no `hit`. A ray through the cut-away part starts to count at the plane. If it then
 * meets the back of a surface, it was inside the model at the plane, so it ends on the cut face.
 * The materials must show both sides, as fillCut() makes them. Restores the raycaster's range.
 */
export function firstVisible(
  raycaster: THREE.Raycaster,
  objects: THREE.Object3D[],
  cut: THREE.Plane | null,
  recursive = true,
): { point: THREE.Vector3; hit: THREE.Intersection | null } | null {
  const { ray, near, far } = raycaster;
  let enters = near;
  let leaves = far;
  if (cut) {
    const height = cut.distanceToPoint(ray.origin);
    const climb = cut.normal.dot(ray.direction); // Above 0 the ray runs towards the part that stays.
    if (climb > 0) enters = Math.max(near, -height / climb);
    else if (climb < 0) leaves = Math.min(far, -height / climb);
    else if (height < 0) return null;
  }
  const throughCut = enters > near;
  raycaster.near = enters;
  // The surface that tells whether the ray ends on the cut face can lie past the range.
  raycaster.far = throughCut ? Infinity : leaves;
  const hit = raycaster.intersectObjects(objects, recursive)[0];
  raycaster.near = near;
  raycaster.far = far;
  if (!hit) return null;
  if (throughCut && fromBehind(hit, ray.direction)) {
    return enters <= far ? { point: ray.at(enters, new THREE.Vector3()), hit: null } : null;
  }
  return hit.distance <= far ? { point: hit.point, hit } : null;
}

/** True when a ray in this direction met the back of a surface. Points and lines have none. */
function fromBehind({ object, face }: THREE.Intersection, direction: THREE.Vector3): boolean {
  if (!face) return false;
  // Compared in the object's own space: a mirrored object keeps its sides there.
  return direction.clone().transformDirection(object.matrixWorld.clone().invert()).dot(face.normal) > 0;
}
