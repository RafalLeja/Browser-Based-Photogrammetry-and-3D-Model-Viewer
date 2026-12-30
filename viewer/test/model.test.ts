import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as THREE from 'three/webgpu';

import { countTriangles, disposeModel, measureModel, orientUp, plyObject, posed, prepareModel } from '../src/model.ts';

/** A 2-unit pole of points from the origin along `direction`, like a scan's vertical axis. */
function pole(direction: [number, number, number]) {
  const d = new THREE.Vector3(...direction).normalize();
  const positions = [0, 0.5, 1, 1.5, 2].flatMap((t) => [d.x * t, d.y * t, d.z * t]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.Points(geometry);
}

function rounded(vector: THREE.Vector3): number[] {
  return vector.toArray().map((value) => Math.round(value * 1000) / 1000 + 0); // + 0 turns -0 into 0.
}

test('orientUp turns an upside-down scan (COLMAP: +Y points down) the right way up', () => {
  const scan = pole([0, -1, 0]);
  orientUp(scan, [0, -1, 0]);
  const { box } = measureModel(scan);
  assert.deepEqual(rounded(box.min), [0, 0, 0]);
  assert.deepEqual(rounded(box.max), [0, 2, 0]);
});

test('orientUp levels a tilted scan, and does not need a unit vector', () => {
  const scan = pole([0.2014, -0.6971, -0.6881]); // The eagle scan's measured up direction.
  orientUp(scan, [2.014, -6.971, -6.881]);
  const { box } = measureModel(scan);
  assert.deepEqual(rounded(box.min), [0, 0, 0]);
  assert.deepEqual(rounded(box.max), [0, 2, 0]);
});

test('measureModel measures the turned vertices, not a turned bounding box', () => {
  // A loose box would put the ground shadow below the model and frame it too far away.
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32));
  sphere.rotation.z = Math.PI / 4;
  const { box } = measureModel(sphere);
  assert.ok(box.max.x < 1.01, `box.max.x is ${box.max.x}, expected about 1`);
  assert.ok(box.max.y < 1.01, `box.max.y is ${box.max.y}, expected about 1`);
});

/** Two triangles sharing an edge, as COLMAP writes its Poisson mesh: colours but no normals. */
function ply({
  faces = ['3 0 1 2', '3 0 2 3'], announced = faces.length, ofFace = [], colors = true, normal = '', number = 'float',
}: { faces?: string[]; announced?: number; ofFace?: string[]; colors?: boolean; normal?: string; number?: string } = {}) {
  const lines = [
    'ply', 'format ascii 1.0', 'element vertex 4', ...['x', 'y', 'z'].map((axis) => `property ${number} ${axis}`),
    ...(normal ? ['property float nx', 'property float ny', 'property float nz'] : []),
    ...(colors ? ['property uchar red', 'property uchar green', 'property uchar blue'] : []),
    ...(announced ? [`element face ${announced}`, 'property list uchar int vertex_indices', ...ofFace] : []),
    'end_header',
    ...['0 0 0', '1 0 0', '1 1 0', '0 1 0'].map((corner) => `${corner} ${normal} ${colors ? '128 128 128' : ''}`),
    ...faces,
  ];
  return new TextEncoder().encode(lines.join('\n') + '\n').buffer;
}

test('plyObject turns a PLY with faces into a lit mesh with smooth normals and its vertex colours', () => {
  const object = plyObject(ply());
  assert.ok(object instanceof THREE.Mesh);
  assert.equal(countTriangles(object), 2);
  // Without normals the mesh would look black under every light.
  const normal = object.geometry.getAttribute('normal');
  assert.ok(normal);
  assert.deepEqual([normal.getX(0), normal.getY(0), normal.getZ(0)], [0, 0, 1]);
  assert.equal((object.material as THREE.MeshStandardMaterial).vertexColors, true);
});

test('plyObject keeps the normals a PLY file already has', () => {
  const normal = plyObject(ply({ normal: '0 1 0' })).geometry.getAttribute('normal');
  assert.deepEqual([normal.getX(0), normal.getY(0), normal.getZ(0)], [0, 1, 0]);
});

test('plyObject keeps the surface when the faces have a texture or colours of their own', () => {
  // The first is the mesh.ply that `colmap mesh_texturer` writes.
  const files = [
    ply({ colors: false, ofFace: ['property list uchar float texcoord'], faces: ['3 0 1 2 6 0 0 1 0 1 1', '3 0 2 3 6 0 0 1 1 0 1'] }),
    ply({ colors: false, ofFace: ['property uchar red', 'property uchar green', 'property uchar blue'], faces: ['3 0 1 2 255 0 0', '3 0 2 3 0 255 0'] }),
  ];
  for (const file of files) {
    const object = plyObject(file);
    assert.ok(object instanceof THREE.Mesh);
    assert.equal(countTriangles(object), 2);
    assert.ok(object.geometry.getAttribute('normal'));
  }
});

test('plyObject gives the graphics card the numbers it can take', () => {
  // Open3D writes 64-bit coordinates. They stopped the drawing for good.
  for (const number of ['double', 'int']) {
    const { position, color } = plyObject(ply({ number })).geometry.attributes;
    assert.ok(position.array instanceof Float32Array);
    assert.deepEqual([position.getX(2), position.getY(2), position.getZ(2)], [1, 1, 0]);
    assert.ok(color.normalized); // Colours in bytes stay as they are.
  }
});

test('plyObject refuses a file with missing faces instead of showing a part of it', () => {
  // PLYLoader stops without a word at the end of a text file, and leaves out faces with five corners.
  assert.throws(() => plyObject(ply({ faces: [], announced: 2 })), /some of its faces/);
  assert.throws(() => plyObject(ply({ faces: ['3 0 1 2'], announced: 2 })), /some of its faces/);
  assert.throws(() => plyObject(ply({ faces: ['3 0 1 2', '5 0 1 2 3 0'] })), /some of its faces/);
  assert.equal(countTriangles(plyObject(ply({ faces: ['4 0 1 2 3'] }))), 2);
});

/** A text file of points, one line for each, with `header` before their coordinates. */
const cloud = (points: string[], header: string[]) =>
  new TextEncoder().encode(['ply', 'format ascii 1.0', ...header, 'end_header', ...points, ''].join('\n')).buffer;
const xyz = (number: string) => ['x', 'y', 'z'].map((axis) => `property ${number} ${axis}`);

test('plyObject gives the graphics card colours it can take', () => {
  const colors = ['red', 'green', 'blue'].map((name) => `property int ${name}`);
  const { color } = plyObject(cloud(['0 0 0 255 0 255'], ['element vertex 1', ...xyz('float'), ...colors])).geometry.attributes;
  assert.ok(color.array instanceof Uint8Array);
  assert.deepEqual([color.getX(0), color.getY(0), color.getZ(0)], [1, 0, 1]);
});

test('plyObject refuses a cloud with missing points', () => {
  assert.throws(() => plyObject(cloud(['0 0 0', '1 0 0'], ['element vertex 3', ...xyz('float')])), /some of its points/);
});

test('plyObject finds the number of faces behind long comments and wide spaces', () => {
  const comments = Array.from({ length: 200 }, () => `comment ${'a long story '.repeat(3)}`);
  const header = [...comments, 'element vertex 3', ...xyz('float'), 'element  face\t2', 'property list uchar int vertex_indices'];
  assert.throws(() => plyObject(cloud(['0 0 0', '1 0 0', '0 1 0', '3 0 1 2'], header)), /some of its faces/);
});

test('plyObject keeps the shape of a model in map coordinates', () => {
  // 5 664 321.81 m would become 5 664 322 m in 32 bits.
  const at = ([x, y, z]: number[]) => `${365123.37 + x} ${5664321.81 + y} ${118.4 + z}`;
  const corners = [[0, 0, 0], [0.1, 0, 0], [0, 0.1, 0.1]];
  const far = plyObject(cloud(corners.map(at), ['element vertex 3', ...xyz('double')])).geometry.attributes.position;
  const [a, b, c] = corners.map((_, i) => new THREE.Vector3().fromBufferAttribute(far, i));
  assert.ok(Math.abs(a.distanceTo(b) - 0.1) < 1e-6, `${a.distanceTo(b)}`);
  assert.ok(Math.abs(a.distanceTo(c) - 0.1 * Math.SQRT2) < 1e-6, `${a.distanceTo(c)}`);
  // Whole numbers too: moved in their own type, -0.5 and 0.5 would fall together.
  for (const type of ['int', 'uint']) {
    const whole = plyObject(cloud(['100000 0 0', '100001 0 0'], ['element vertex 2', ...xyz(type)])).geometry.attributes.position;
    assert.equal(whole.getX(1) - whole.getX(0), 1, type);
  }
  // Any other model keeps the coordinates of its file.
  const near = plyObject(cloud(['100 0 0', '101 0 0'], ['element vertex 2', ...xyz('double')])).geometry.attributes.position;
  assert.equal(near.getX(0), 100);
});

test('plyObject turns a PLY without faces into a point cloud', () => {
  const object = plyObject(ply({ faces: [] }));
  assert.ok(object instanceof THREE.Points);
  assert.equal((object.material as THREE.PointsMaterial).vertexColors, true);
});

test('plyObject refuses a file without points: PLYLoader reads a web page as an empty PLY', () => {
  const page = new TextEncoder().encode('<!doctype html>\n<html></html>\n');
  assert.throws(() => plyObject(page.buffer), /no points/);
});

test('posed gives a character and a morph with their vertices where they are drawn', () => {
  const at = (mesh: THREE.Mesh) => rounded(new THREE.Vector3().fromBufferAttribute(posed(mesh).attributes.position, 0));
  const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(1, 0, 0)]);
  assert.equal(posed(new THREE.Mesh(geometry)), geometry); // Any other mesh is drawn as in its file.

  const morph = new THREE.Mesh(geometry.clone());
  morph.geometry.morphAttributes.position = [new THREE.Float32BufferAttribute([0, 4, 0], 3)];
  morph.geometry.morphTargetsRelative = true;
  morph.updateMorphTargets();
  morph.morphTargetInfluences![0] = 0.5;
  assert.deepEqual(at(morph), [1, 2, 0]);

  const character = new THREE.SkinnedMesh(geometry.clone());
  character.geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0], 4));
  character.geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0], 4));
  const joint = new THREE.Bone();
  character.bind(new THREE.Skeleton([joint]));
  joint.rotation.z = Math.PI / 2;
  joint.updateMatrixWorld();
  assert.deepEqual(at(character), [0, 1, 0]);
});

test('plyObject uses vertex colours only when the file has them', () => {
  const mesh = plyObject(ply({ colors: false }));
  const points = plyObject(ply({ faces: [], colors: false }));
  assert.equal((mesh.material as THREE.Material).vertexColors, false);
  assert.equal((points.material as THREE.Material).vertexColors, false);
});

test('every copy of an instanced mesh counts', () => {
  assert.equal(countTriangles(new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 3)), 36);
});

/** A textured mesh plus a point cloud nested one level down, like a small glTF scene. */
function sampleModel() {
  const texture = new THREE.Texture();
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ map: texture }),
  );
  const points = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial());
  const root = new THREE.Group();
  root.add(mesh, new THREE.Group().add(points));
  return { root, mesh, points, texture };
}

test('countTriangles counts mesh triangles, indexed or not', () => {
  const { root, mesh } = sampleModel();
  assert.equal(countTriangles(root), 12); // A box has 6 faces of 2 triangles each.

  root.add(new THREE.Mesh(mesh.geometry.toNonIndexed(), mesh.material));
  assert.equal(countTriangles(root), 24);
});

test('disposeModel frees geometries, materials and textures of meshes and points', () => {
  const { root, mesh, points, texture } = sampleModel();
  const freed: string[] = [];
  mesh.geometry.addEventListener('dispose', () => freed.push('mesh geometry'));
  mesh.material.addEventListener('dispose', () => freed.push('mesh material'));
  texture.addEventListener('dispose', () => freed.push('texture'));
  points.geometry.addEventListener('dispose', () => freed.push('points geometry'));
  points.material.addEventListener('dispose', () => freed.push('points material'));

  disposeModel(root);

  assert.deepEqual(freed.sort(), [
    'mesh geometry',
    'mesh material',
    'points geometry',
    'points material',
    'texture',
  ]);
});

test('prepareModel sets texture anisotropy and warns once about unlit materials', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { root, texture } = sampleModel();

  prepareModel(root, 8);
  assert.equal(texture.anisotropy, 8);
  assert.equal(warn.mock.callCount(), 0);

  root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
  prepareModel(root, 8);
  assert.equal(warn.mock.callCount(), 1);
});

test('countTriangles skips a mesh without vertex positions', () => {
  const root = new THREE.Group().add(new THREE.Mesh(new THREE.BufferGeometry()));
  assert.equal(countTriangles(root), 0);
});

test('measureModel returns the bounding box and the triangle count', () => {
  const { root } = sampleModel();
  const { box, triangles } = measureModel(root);
  assert.deepEqual(box.min.toArray(), [-0.5, -0.5, -0.5]);
  assert.deepEqual(box.max.toArray(), [0.5, 0.5, 0.5]);
  assert.equal(triangles, 12);
});

test('measureModel counts the points of a point cloud, which has no triangles', () => {
  const { triangles, points } = measureModel(new THREE.Group().add(pole([0, 1, 0])));
  assert.equal(points, 5);
  assert.equal(triangles, 0);
});

test('measureModel accepts an empty model', () => {
  const { box, triangles } = measureModel(new THREE.Group());
  assert.ok(box.isEmpty());
  assert.equal(triangles, 0);
});

test('measureModel rejects vertex positions that are not finite', (t) => {
  t.mock.method(console, 'error', () => {}); // three also logs the NaN bounding box.
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, NaN, 0, 0, 0, 0, 1], 3));
  const root = new THREE.Group().add(new THREE.Mesh(geometry));
  assert.throws(() => measureModel(root), /not finite/);
});
