// Test models built in code, so every size the tests check is known exactly. Served to the page
// by serveFixtures() in helpers.ts.

type RGBA = [number, number, number, number];

/** A glTF binary file with one mesh and one material. */
function meshGlb(positions: number[], normals: number[], indices: number[], color: RGBA): Buffer {
  const pos = Buffer.from(new Float32Array(positions).buffer);
  const nor = Buffer.from(new Float32Array(normals).buffer);
  const idx = Buffer.from(new Uint32Array(indices).buffer);
  const axis = (a: number) => positions.filter((_, i) => i % 3 === a);
  const min = [0, 1, 2].map((a) => Math.min(...axis(a)));
  const max = [0, 1, 2].map((a) => Math.max(...axis(a)));
  const bin = Buffer.concat([pos, nor, idx]); // Each part is a multiple of 4 bytes long.
  const json = {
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
export function boxGlb(w = 1, h = 0.5, d = 0.25, color: RGBA = [0.7, 0.7, 0.7, 1]): Buffer {
  const [positions, normals, indices]: number[][] = [[], [], []];
  addBox(positions, normals, indices, w, h, d);
  return meshGlb(positions, normals, indices, color);
}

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

/** Half a cylinder of radius r lying along z, curved side up, flat side on y = 0. */
export function halfCylinderGlb(r = 0.5, length = 1, segments = 128): Buffer {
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
  return meshGlb(positions, normals, indices, [0.7, 0.7, 0.7, 1]);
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

/** n × n × n points filling the cube from -0.5 to 0.5, no faces: a point cloud. */
export function pointsPly(n = 10): string {
  const lines = ['ply', 'format ascii 1.0', `element vertex ${n ** 3}`, 'property float x', 'property float y', 'property float z', 'end_header'];
  const at = (i: number) => -0.5 + i / (n - 1);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) lines.push(`${at(i)} ${at(j)} ${at(k)}`);
  return lines.join('\n') + '\n';
}
