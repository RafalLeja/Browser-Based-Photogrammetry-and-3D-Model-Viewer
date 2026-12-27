// Keeps the camera outside solid models.
import * as THREE from 'three/webgpu';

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
