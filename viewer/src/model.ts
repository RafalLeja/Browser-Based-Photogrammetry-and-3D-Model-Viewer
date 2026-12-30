// Helpers for the objects inside a loaded model: free their memory, count their triangles,
// and prepare them before the first render. Kept apart from viewer.ts so Node can test them.
import * as THREE from 'three/webgpu';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';

import type { Vec3 } from './types';

/** Anything three draws from a geometry and a material: meshes, points and lines. */
type Drawable = THREE.Object3D & {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
};

function isDrawable(object: THREE.Object3D): object is Drawable {
  return 'geometry' in object && 'material' in object;
}

export function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return (object as THREE.Mesh).isMesh === true;
}

export function materialsOf(object: Drawable): THREE.Material[] {
  return Array.isArray(object.material) ? object.material : [object.material];
}

/** Textures sit on many properties (map, normalMap, roughnessMap, ...), so check them all. */
function texturesOf(material: THREE.Material): THREE.Texture[] {
  return (Object.values(material) as unknown[]).filter(
    (value): value is THREE.Texture => value instanceof THREE.Texture,
  );
}

/** Frees GPU memory. JavaScript's garbage collector cannot release buffers and textures. */
export function disposeModel(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (!isDrawable(object)) return;
    object.geometry.dispose();

    for (const material of materialsOf(object)) {
      for (const texture of texturesOf(material)) {
        texture.dispose();
        // GLTFLoader decodes images into ImageBitmaps, which keep their memory until closed.
        // Node has no ImageBitmap, hence the typeof check.
        if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) {
          texture.image.close();
        }
      }
      material.dispose();
    }
  });
}

/**
 * The surface of the mesh where it is drawn. In the file, the vertices of a character or a morph lie
 * elsewhere. Nothing here plays an animation, so the pose never changes.
 */
export function posed(mesh: THREE.Mesh): THREE.BufferGeometry {
  const { geometry } = mesh;
  const { index, attributes } = geometry;
  if (!attributes.position || !(mesh instanceof THREE.SkinnedMesh || mesh.morphTargetInfluences)) return geometry;
  const points = Array.from({ length: attributes.position.count }, (_, i) => mesh.getVertexPosition(i, new THREE.Vector3()));
  return new THREE.BufferGeometry().setFromPoints(points).setIndex(index && index.clone());
}

/** Triangles of all meshes. Points and lines have none. */
export function countTriangles(root: THREE.Object3D): number {
  let triangles = 0;
  root.traverse((object) => {
    if (!isMesh(object)) return;
    const { index, attributes } = object.geometry;
    // A broken file can have a mesh without positions. three draws nothing for it, so it counts 0.
    const position = attributes.position as THREE.BufferAttribute | undefined;
    const copies = object instanceof THREE.InstancedMesh ? object.count : 1;
    triangles += (copies * (index?.count ?? position?.count ?? 0)) / 3;
  });
  return triangles;
}

/** Points of all point clouds. A mesh is not made of points, so it counts 0. */
function countPoints(root: THREE.Object3D): number {
  let points = 0;
  root.traverse((object) => {
    if (object instanceof THREE.Points) points += object.geometry.attributes.position?.count ?? 0;
  });
  return points;
}

/** Every WebGPU device takes textures up to this size. A larger one costs the page its graphics card. */
const MAX_TEXTURE_SIZE = 8192;

/** Scales an image down that is larger than that: scans with 16k textures exist. */
function fitTexture(texture: THREE.Texture): void {
  const image = texture.image as ImageBitmap | null;
  const scale = image && MAX_TEXTURE_SIZE / Math.max(image.width, image.height);
  if (!scale || scale >= 1) return;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(image.width * scale);
  canvas.height = Math.ceil(image.height * scale);
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  texture.image = canvas;
  if ('close' in image) image.close(); // disposeModel() finds only the canvas.
}

/**
 * Runs once on a new model, before its first render.
 * - Anisotropy keeps textures sharp on surfaces seen at a flat angle, such as a floor or the
 *   side of a scan. Setting it before the first render means the texture is uploaded once.
 * - A texture that is too large for the graphics card is scaled down.
 * - Unlit materials (glTF KHR_materials_unlit) ignore lights and the environment, so a scan
 *   exported that way looks flat. One warning tells whoever exported it.
 */
export function prepareModel(root: THREE.Object3D, anisotropy: number): void {
  let hasUnlit = false;
  root.traverse((object) => {
    if (!isDrawable(object)) return;
    for (const material of materialsOf(object)) {
      if ('isMeshBasicMaterial' in material && material.isMeshBasicMaterial === true) {
        hasUnlit = true;
      }
      for (const texture of texturesOf(material)) {
        texture.anisotropy = anisotropy;
        fitTexture(texture);
      }
    }
  });

  if (hasUnlit) {
    console.warn(
      '[viewer] The model has unlit materials (KHR_materials_unlit): lights and the environment do not affect them.',
    );
  }
}

/**
 * Reads a PLY from our pipeline: a mesh (the Poisson surface) or, without faces, a point cloud
 * (the sparse export). COLMAP writes vertex colours but no normals, and a mesh without normals
 * looks black under every light, so they are computed when missing.
 */
export function plyObject(data: ArrayBuffer): THREE.Mesh | THREE.Points {
  const geometry = new PLYLoader().parse(data);
  const position = geometry.attributes.position as THREE.BufferAttribute | undefined;
  // PLYLoader reads anything that is not a PLY, such as a web page, as one without points.
  if (!position?.count) throw new Error('it is not a PLY file, or it has no points');
  // Only the header tells how many points and faces there are. Faces with colours or a texture of
  // their own come back without an index, like a cloud, and those that PLYLoader cannot read are left out.
  const [header] = new TextDecoder().decode(data.slice(0, 65536)).split('end_header');
  const announced = (element: string) => Number(new RegExp(`^\\s*element\\s+${element}\\s+(\\d+)`, 'm').exec(header)?.[1] ?? 0);
  const faces = announced('face');
  if ((geometry.index ?? position).count < 3 * faces) {
    throw new Error('some of its faces are missing: the file is not complete, or it has faces with more than four corners');
  }
  if (!faces && position.count < announced('vertex')) throw new Error('some of its points are missing: the file is not complete');
  // Coordinates on a map are millions of metres from the origin, where 32 bits keep them only to
  // half a metre. Such a model is moved to the origin.
  const box = new THREE.Box3().setFromBufferAttribute(position);
  const center = box.getCenter(new THREE.Vector3());
  if (center.length() > 1000 * box.getSize(new THREE.Vector3()).length()) {
    // In 64 bits: a file can have whole numbers, and the centre lies between two of them.
    geometry.setAttribute('position', new THREE.BufferAttribute(Float64Array.from(position.array), 3));
    geometry.translate(-center.x, -center.y, -center.z);
  }
  // Graphics cards take 32-bit numbers, and colours in 8 or 16 bits. Open3D writes 64-bit numbers, and
  // some programs write colours from 0 to 255 as `int`.
  for (const [name, { array, itemSize, normalized }] of Object.entries(geometry.attributes)) {
    if (normalized && array.BYTES_PER_ELEMENT > 2) geometry.setAttribute(name, new THREE.Uint8BufferAttribute(array, itemSize, true));
    if (!normalized && !(array instanceof Float32Array)) geometry.setAttribute(name, new THREE.Float32BufferAttribute(array, itemSize));
  }
  const vertexColors = geometry.hasAttribute('color');
  if (!geometry.index && !faces) {
    // 1 px points: WebGPU cannot draw bigger point primitives.
    return new THREE.Points(geometry, new THREE.PointsMaterial({ vertexColors, sizeAttenuation: false }));
  }
  if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals();
  // The colours are the photographed surface, so the material adds no shine (metalness 0,
  // roughness 1). DoubleSide: Poisson trimming leaves holes, and inner faces must not vanish.
  const material = new THREE.MeshStandardMaterial({ vertexColors, metalness: 0, roughness: 1, side: THREE.DoubleSide });
  return new THREE.Mesh(geometry, material);
}

/**
 * Turns a model whose own up direction is `up` so that it stands +Y up, as the camera and the
 * ground shadow expect. COLMAP keeps the first photo's camera frame, where +Y points down.
 * Turning the object, not its vertices, keeps the file's coordinates for pins and the ruler.
 */
export function orientUp(root: THREE.Object3D, up: Vec3): void {
  root.quaternion.setFromUnitVectors(new THREE.Vector3(...up).normalize(), new THREE.Vector3(0, 1, 0));
}

/**
 * Bounding box, triangle and point count, measured before the model replaces the current one.
 * Throws when a vertex position is NaN or infinite: such a model cannot be framed, and the
 * camera maths would turn every camera value into NaN.
 */
export function measureModel(root: THREE.Object3D): { box: THREE.Box3; triangles: number; points: number } {
  // precise: from the vertices. A turned bounding box is looser, so the shadow would float.
  const box = new THREE.Box3().setFromObject(root, true);
  // An empty box reports size and centre 0, so an empty model passes and shows nothing.
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const finite = [...size.toArray(), ...center.toArray()].every(Number.isFinite);
  if (!finite) throw new Error('its vertex positions are not finite numbers (NaN or Infinity)');
  return { box, triangles: countTriangles(root), points: countPoints(root) };
}
