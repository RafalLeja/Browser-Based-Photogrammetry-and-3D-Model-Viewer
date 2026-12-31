// Keeps the camera outside solid models.
import * as THREE from 'three/webgpu';
import type { MeshBVH } from 'three-mesh-bvh';

import { firstVisible } from './section.ts';

/**
 * True when a mesh surface under `root` lies on the camera's move from `from` to `to`, or less
 * than `margin` past `to`. Only meshes are solid: a point cloud has gaps the camera may pass.
 * With a `cut`, its face is solid too, and the part it took away is not there.
 * Restores the raycaster's range afterwards.
 */
export function crossesSurface(
  root: THREE.Object3D,
  from: THREE.Vector3,
  to: THREE.Vector3,
  margin: number,
  raycaster: THREE.Raycaster,
  cut: THREE.Plane | null = null,
): boolean {
  const move = to.clone().sub(from);
  const length = move.length();
  if (length === 0) return false;
  const meshes: THREE.Object3D[] = [];
  root.traverse((object) => {
    if ((object as THREE.Mesh).isMesh) meshes.push(object);
  });
  const far = raycaster.far;
  raycaster.set(from, move.divideScalar(length));
  raycaster.far = length + margin;
  const hit = firstVisible(raycaster, meshes, cut, false) !== null;
  raycaster.far = far;
  return hit;
}

/**
 * From `point` to the nearest surface of the meshes in `trees`, in world units, or `limit` when none
 * is nearer: a limit saves most of the work in a model of many parts. On a part that is stretched
 * more one way than another the distance comes out too small, never too large. The meshes' matrices
 * must be up to date, and the part that a cut took away counts too.
 */
export function distanceToSurface(trees: Map<THREE.Mesh, MeshBVH>, point: THREE.Vector3, limit = Infinity): number {
  let nearest = limit;
  const inverse = new THREE.Matrix4();
  const scale = new THREE.Vector3();
  for (const [{ matrixWorld }, tree] of trees) {
    inverse.copy(matrixWorld).invert();
    // How much longer a length can be inside the part. The first is right where a parent stretches a turned
    // part, the second where the part itself is both turned and stretched.
    const stretch = Math.max(inverse.getMaxScaleOnAxis(), 1 / Math.min(...scale.setFromMatrixScale(matrixWorld)));
    if (stretch === Infinity) continue; // Scaled to nothing, the usual way to hide a part.
    const found = tree.closestPointToPoint(point.clone().applyMatrix4(inverse), undefined, 0, nearest * stretch);
    if (found) nearest = Math.min(nearest, found.distance / stretch);
  }
  return nearest;
}
