// Test models built in code, so every size the tests check is known exactly. Served to the page
// by serveFixtures() in helpers.ts.
import { crc32, deflateSync } from 'node:zlib';

type RGBA = [number, number, number, number];

/** The parts of a glTF file's JSON that the tests change. */
interface Gltf {
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  scene?: number;
  scenes?: { nodes: number[] }[];
  nodes: { mesh?: number; skin?: number; scale?: number[]; rotation?: number[]; translation?: number[] }[];
  skins?: { joints: number[] }[];
  meshes: {
    primitives: { attributes: Record<string, number>; indices?: number; material?: number; mode?: number; targets?: Record<string, number>[] }[];
    weights?: number[];
  }[];
  materials: { pbrMetallicRoughness: Record<string, unknown> }[];
  accessors: Record<string, unknown>[];
  images?: { uri: string }[];
  textures?: { source: number }[];
}

/** A glTF binary file with one mesh and one material. `edit` makes it unusual but still allowed. */
function meshGlb(positions: number[], normals: number[], indices: number[], color: RGBA, edit: (gltf: Gltf) => void = () => {}): Buffer {
  const pos = Buffer.from(new Float32Array(positions).buffer);
  const nor = Buffer.from(new Float32Array(normals).buffer);
  const idx = Buffer.from(new Uint32Array(indices).buffer);
  const axis = (a: number) => positions.filter((_, i) => i % 3 === a);
  const min = [0, 1, 2].map((a) => Math.min(...axis(a)));
  const max = [0, 1, 2].map((a) => Math.max(...axis(a)));
  const bin = Buffer.concat([pos, nor, idx]); // Each part is a multiple of 4 bytes long.
  const json: Gltf & Record<string, unknown> = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: color, metallicFactor: 0, roughnessFactor: 0.8 } }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.length, target: 34962 },
      { buffer: 0, byteOffset: pos.length, byteLength: nor.length, target: 34962 },
      { buffer: 0, byteOffset: pos.length + nor.length, byteLength: idx.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: normals.length / 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5125, count: indices.length, type: 'SCALAR' },
    ],
  };
  edit(json);
  const text = Buffer.from(JSON.stringify(json));
  const paddedText = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const chunk = (type: number, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(data.length, 0);
    head.writeUInt32LE(type, 4);
    return Buffer.concat([head, data]);
  };
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // "glTF"
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + paddedText.length + 8 + bin.length, 8);
  return Buffer.concat([header, chunk(0x4e4f534a, paddedText), chunk(0x004e4942, bin)]);
}

/** Adds a w × h × d box standing on y = 0, centred on `x` and on z = 0, to the three lists. */
function addBox(positions: number[], normals: number[], indices: number[], w: number, h: number, d: number, x = 0): void {
  const half = [w / 2, h / 2, d / 2];
  const center = [x, h / 2, 0];
  // Per face: the axis its normal follows, the normal's sign, and two axes u, v with u × v = normal,
  // so the corners below run counter-clockwise seen from outside.
  const faces = [[0, 1, 1, 2], [0, -1, 2, 1], [1, 1, 2, 0], [1, -1, 0, 2], [2, 1, 0, 1], [2, -1, 1, 0]];
  for (const [axis, sign, u, v] of faces) {
    const first = positions.length / 3;
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = [...center];
      p[axis] += sign * half[axis];
      p[u] += su * half[u];
      p[v] += sv * half[v];
      const n = [0, 0, 0];
      n[axis] = sign;
      positions.push(...p);
      normals.push(...n);
    }
    indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }
}

/** A w × h × d box standing on y = 0, centred in x and z: 12 triangles. */
export function boxGlb(w = 1, h = 0.5, d = 0.25, color: RGBA = [0.7, 0.7, 0.7, 1], edit?: (gltf: Gltf) => void): Buffer {
  const [positions, normals, indices]: number[][] = [[], [], []];
  addBox(positions, normals, indices, w, h, d);
  return meshGlb(positions, normals, indices, color, edit);
}

/** The standard box in an unusual file. */
const oddBox = (edit: (gltf: Gltf) => void) => boxGlb(1, 0.5, 0.25, [0.7, 0.7, 0.7, 1], edit);

/** A box in a file without a scene: a library of parts, which shows nothing by itself. */
export const noSceneGlb = () => oddBox((gltf) => {
  delete gltf.scene;
  delete gltf.scenes;
});

/** A box with a second part that has normals but no positions. */
export const noPositionsGlb = () => oddBox((gltf) => gltf.meshes[0].primitives.push({ attributes: { NORMAL: 1 }, material: 0 }));

/** A box with lines along its edges, as CAD programs write them. */
export const linesGlb = () => oddBox((gltf) => gltf.meshes[0].primitives.push({ attributes: { POSITION: 0 }, mode: 1 }));

/** A box that says it is compressed with Draco, as many optimisers write it. */
export const dracoGlb = () => oddBox((gltf) => {
  gltf.extensionsUsed = gltf.extensionsRequired = ['KHR_draco_mesh_compression'];
  Object.assign(gltf.meshes[0].primitives[0], {
    extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0 } } },
  });
});

/** The same box twice, side by side: two objects that share one mesh. */
export const twinsGlb = () => oddBox((gltf) => {
  gltf.nodes = [{ mesh: 0, translation: [-0.6, 0, 0] }, { mesh: 0, translation: [0.6, 0, 0] }];
  gltf.scenes = [{ nodes: [0, 1] }];
});

/** Two walls 0.5 high and 1 deep, facing each other over a gap from x = -0.1 to x = 0.1. */
export function slotGlb(): Buffer {
  const [positions, normals, indices]: number[][] = [[], [], []];
  for (const x of [-0.3, 0.3]) addBox(positions, normals, indices, 0.4, 0.5, 1, x);
  return meshGlb(positions, normals, indices, [0.7, 0.7, 0.7, 1]);
}

/** A box 0.4 wide, 0.4 high and 0.2 deep, with a one-sided panel of that size 0.1 in front of it. */
export function panelGlb(): Buffer {
  const [positions, normals, indices]: number[][] = [[], [], []];
  addBox(positions, normals, indices, 0.4, 0.4, 0.2);
  const first = positions.length / 3;
  positions.push(-0.2, 0, 0.2, 0.2, 0, 0.2, 0.2, 0.4, 0.2, -0.2, 0.4, 0.2);
  normals.push(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1);
  indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  return meshGlb(positions, normals, indices, [0.7, 0.7, 0.7, 1]);
}

/**
 * Half a cylinder of radius r lying along z, curved side up, flat side on y = 0. `stretch` makes it
 * that much higher.
 */
export function halfCylinderGlb(r = 0.5, length = 1, segments = 128, stretch = 1): Buffer {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const z = length / 2;
  const arc = (i: number) => (Math.PI * i) / segments;

  // Curved side: a strip of quads from the back (z = -z) to the front (z = +z).
  for (let i = 0; i <= segments; i++) {
    const [c, s] = [Math.cos(arc(i)), Math.sin(arc(i))];
    positions.push(r * c, r * s, -z, r * c, r * s, z);
    normals.push(c, s, 0, c, s, 0);
  }
  for (let i = 0; i < segments; i++) {
    const [back, front, nextBack, nextFront] = [2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 3];
    indices.push(back, nextBack, nextFront, back, nextFront, front);
  }

  // Flat bottom, facing down.
  let first = positions.length / 3;
  positions.push(-r, 0, -z, r, 0, -z, r, 0, z, -r, 0, z);
  normals.push(0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0);
  indices.push(first, first + 1, first + 2, first, first + 2, first + 3);

  // End caps: a fan from the middle of the flat edge, front facing +z and back facing -z.
  for (const side of [1, -1]) {
    first = positions.length / 3;
    positions.push(0, 0, side * z);
    normals.push(0, 0, side);
    for (let i = 0; i <= segments; i++) {
      positions.push(r * Math.cos(arc(i)), r * Math.sin(arc(i)), side * z);
      normals.push(0, 0, side);
    }
    for (let i = 1; i <= segments; i++) {
      if (side === 1) indices.push(first, first + i, first + i + 1);
      else indices.push(first, first + i + 1, first + i);
    }
  }
  return meshGlb(positions, normals, indices, [0.7, 0.7, 0.7, 1], (gltf) => {
    gltf.nodes[0].scale = [1, stretch, 1];
  });
}

/** A pyramid with its tip at y = -1, as COLMAP writes scans: their up is -y, and faces look outwards. */
export function pyramidPly(): string {
  return [
    'ply', 'format ascii 1.0',
    'element vertex 5', 'property float x', 'property float y', 'property float z',
    'element face 6', 'property list uchar int vertex_indices', 'end_header',
    '0 -1 0', '-0.5 0 -0.5', '0.5 0 -0.5', '0.5 0 0.5', '-0.5 0 0.5',
    '3 0 1 2', '3 0 2 3', '3 0 3 4', '3 0 4 1', '3 1 3 2', '3 1 4 3',
  ].join('\n') + '\n';
}

/** The box with every side moved 1 m outwards by a morph target: drawn elsewhere than its vertices lie. */
export const morphGlb = () => oddBox((gltf) => {
  gltf.meshes[0].primitives[0].targets = [{ POSITION: 1 }]; // The normals, used as the way to go.
  gltf.meshes[0].weights = [1];
  Object.assign(gltf.accessors[1], { min: [-1, -1, -1], max: [1, 1, 1] });
});

/** The box as a character of one joint, which turns its front to +x. */
export const characterGlb = () => oddBox((gltf) => {
  // An accessor without data is all 0: every corner hangs on the first joint.
  const zeros = (componentType: number) => gltf.accessors.push({ ...gltf.accessors[0], bufferView: undefined, componentType, type: 'VEC4', min: undefined, max: undefined }) - 1;
  Object.assign(gltf.meshes[0].primitives[0].attributes, { JOINTS_0: zeros(5121), WEIGHTS_0: zeros(5126) });
  gltf.nodes = [{ mesh: 0, skin: 0 }, { rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] }];
  gltf.skins = [{ joints: [1] }];
  gltf.scenes = [{ nodes: [0, 1] }];
});

/** The box in one colour from a picture of `width` × 1 pixels. */
export const texturedGlb = (width: number, [r, g, b]: [number, number, number]) => boxGlb(1, 0.5, 0.25, [1, 1, 1, 1], (gltf) => {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 1, 8, 2, 0, 0, 0]); // Height 1, 8 bits, RGB.
  header.writeUInt32BE(width);
  const row = Buffer.concat([Buffer.alloc(1), Buffer.alloc(width * 3, Buffer.from([r, g, b]))]);
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(row)), chunk('IEND', Buffer.alloc(0)),
  ]);
  gltf.images = [{ uri: `data:image/png;base64,${png.toString('base64')}` }];
  gltf.textures = [{ source: 0 }];
  gltf.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };
  // Any place on the picture will do, so the first numbers of the corners serve as such.
  gltf.meshes[0].primitives[0].attributes.TEXCOORD_0 = gltf.accessors.push({ ...gltf.accessors[0], type: 'VEC2', min: undefined, max: undefined }) - 1;
});

/** n × n × n points filling the cube from -0.5 to 0.5, no faces: a point cloud. */
export function pointsPly(n = 10): string {
  const lines = ['ply', 'format ascii 1.0', `element vertex ${n ** 3}`, 'property float x', 'property float y', 'property float z', 'end_header'];
  const at = (i: number) => -0.5 + i / (n - 1);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) lines.push(`${at(i)} ${at(j)} ${at(k)}`);
  return lines.join('\n') + '\n';
}
