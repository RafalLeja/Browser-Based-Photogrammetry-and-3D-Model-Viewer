// Keeps the camera outside solid models.
import * as THREE from 'three/webgpu';

/**
 * True when a mesh surface under `root` lies on the camera's move from `from` to `to`, or less
 * than `margin` past `to`. Only meshes are solid: a point cloud has gaps the camera may pass.
 * Restores the raycaster's range afterwards.
 */
export function crossesSurface(
  root: THREE.Object3D,
  from: THREE.Vector3,
  to: THREE.Vector3,
  margin: number,
  raycaster: THREE.Raycaster,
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
  const hit = raycaster.intersectObjects(meshes, false).length > 0;
  raycaster.far = far;
  return hit;
}
