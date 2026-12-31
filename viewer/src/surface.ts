// The ruler's path over the surface: the line a tape measure would take between two points.
import * as THREE from 'three/webgpu';

import { posed } from './model.ts';
import { firstVisible } from './section.ts';

/**
 * The surface between two surface points, like a tape laid over it: `start`, one point on each
 * of `samples` - 1 rays between them, then `end`. The rays run along `-up` (`up` is the side of
 * the surface the tape lies on, e.g. the mean surface normal of both ends) through evenly spaced
 * points of the straight line, so they meet the surface square on and the result does not
 * depend on the camera. Each ray gives the hit nearest the path so far, so a surface above the
 * line that is not part of it (a branch, an ear) is not counted. A ray that misses (a hole), or
 * whose nearest hit jumps more than a quarter of the straight length, adds no point: the path
 * then spans the gap straight, never longer. The path is then smoothed over 5 points, like a
 * stiff tape: shape larger than about 1/16 of the line is followed, finer roughness (scan
 * noise, grain) is bridged, so noise does not lengthen the result. All this is done from both ends,
 * and the shorter path counts: from a side that leans inwards, the nearest hits can lead down and
 * round the whole object. So the order of the two points does not matter either. The rim above such
 * a side stands out over the point, where no ray comes, so its corner is cut and the path too short. With
 * a `cut`, the tape lies on what is left of the model, the cut face included. Null when there is no
 * mesh (a point cloud) or `up` runs along the line.
 *
 * Only triangles cut by the plane through both ends and `up` can be hit, so the rays test that
 * strip, not the whole mesh: a scan has millions of triangles.
 */
export function surfacePath(
  root: THREE.Object3D,
  start: THREE.Vector3,
  end: THREE.Vector3,
  up: THREE.Vector3,
  samples: number,
  cut: THREE.Plane | null = null,
): THREE.Vector3[] | null {
  const length = start.distanceTo(end);
  const along = end.clone().sub(start).normalize();
  // The part of `up` square to the line, so every ray crosses it at a right angle.
  const lift = up.clone().addScaledVector(along, -up.dot(along));
  if (!(length > 0) || lift.lengthSq() < 1e-6) return null;
  lift.normalize();
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(along.clone().cross(lift).normalize(), start);
  const strips = cutStrips(root, plane, length * 1e-6); // Float error only.
  if (strips.length === 0) return null;

  const raycaster = new THREE.Raycaster();
  const down = lift.clone().negate();
  const hits: THREE.Vector3[][] = []; // Of each ray.
  for (let i = 1; i < samples; i += 1) {
    const onLine = start.clone().lerp(end, i / samples);
    // From one straight length above the line: a surface higher still needs steps longer than
    // the jump limit, so it could not join the path anyway.
    raycaster.set(onLine.addScaledVector(lift, length), down);
    let points = raycaster.intersectObjects(strips, false).map((hit) => hit.point);
    if (cut) {
      points = points.filter((point) => cut.distanceToPoint(point) >= 0);
      const seen = firstVisible(raycaster, strips, cut, false);
      if (seen && !seen.hit) points.push(seen.point); // On the cut face.
    }
    hits.push(points);
  }
  const there = smooth(nearestHits(start, hits, end), 2);
  const back = smooth(nearestHits(end, hits.reverse(), start), 2).reverse();
  return lengthOf(back) < lengthOf(there) ? back : there;
}

/** From `from` through the hit of each ray that is nearest the path so far, to `to`. */
function nearestHits(from: THREE.Vector3, hits: THREE.Vector3[][], to: THREE.Vector3): THREE.Vector3[] {
  const path = [from.clone()];
  const jump = from.distanceTo(to) / 4;
  for (const points of hits) {
    const previous = path[path.length - 1];
    let best: THREE.Vector3 | null = null;
    for (const point of points) {
      if (!best || point.distanceToSquared(previous) < best.distanceToSquared(previous)) best = point;
    }
    if (best && best.distanceTo(previous) <= jump) path.push(best);
  }
  path.push(to.clone());
  return path;
}

function lengthOf(path: THREE.Vector3[]): number {
  return path.reduce((sum, point, i) => (i === 0 ? 0 : sum + point.distanceTo(path[i - 1])), 0);
}

/** Each inner point moved to the mean of itself and up to `reach` neighbours each side. */
function smooth(path: THREE.Vector3[], reach: number): THREE.Vector3[] {
  return path.map((point, i) => {
    if (i === 0 || i === path.length - 1) return point; // The ends are where the user clicked.
    const from = Math.max(0, i - reach);
    const to = Math.min(path.length - 1, i + reach);
    const sum = new THREE.Vector3();
    for (let k = from; k <= to; k += 1) sum.add(path[k]);
    return sum.divideScalar(to - from + 1);
  });
}

/**
 * For each mesh, a mesh of only the triangles within `band` of the plane. It shares the vertex
 * buffer and is never drawn, so it holds no GPU memory and needs no dispose().
 */
function cutStrips(root: THREE.Object3D, worldPlane: THREE.Plane, band: number): THREE.Mesh[] {
  const strips: THREE.Mesh[] = [];
  root.updateWorldMatrix(true, true);
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || object instanceof THREE.InstancedMesh || !object.visible) return;
    const geometry = posed(object);
    const position = geometry.getAttribute('position');
    if (!position) return;
    // A scaled mesh scales distances too, so the band is applied in world space.
    const plane = worldPlane.clone().applyMatrix4(object.matrixWorld.clone().invert());
    const scale = object.matrixWorld.getMaxScaleOnAxis();
    const side = new Float32Array(position.count);
    const vertex = new THREE.Vector3();
    for (let i = 0; i < position.count; i += 1) {
      side[i] = plane.distanceToPoint(vertex.fromBufferAttribute(position, i)) * scale;
    }
    const index = geometry.index;
    const triangleCount = (index ? index.count : position.count) / 3;
    const kept: number[] = [];
    for (let t = 0; t < triangleCount; t += 1) {
      const i0 = index ? index.getX(3 * t) : 3 * t;
      const i1 = index ? index.getX(3 * t + 1) : 3 * t + 1;
      const i2 = index ? index.getX(3 * t + 2) : 3 * t + 2;
      const lo = Math.min(side[i0], side[i1], side[i2]);
      const hi = Math.max(side[i0], side[i1], side[i2]);
      if (lo <= band && hi >= -band) kept.push(i0, i1, i2);
    }
    if (kept.length === 0) return;
    const strip = new THREE.BufferGeometry();
    strip.setAttribute('position', position);
    strip.setIndex(kept);
    strip.boundingSphere = geometry.boundingSphere; // Saves a pass over every vertex.
    // Both sides: the rays come from above the tape, whichever way the faces were wound.
    const mesh = new THREE.Mesh(strip, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.matrixWorld.copy(object.matrixWorld);
    mesh.matrixAutoUpdate = false;
    strips.push(mesh);
  });
  return strips;
}
