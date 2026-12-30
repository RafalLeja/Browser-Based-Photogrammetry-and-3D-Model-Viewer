import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FIRST_SCENE, linkParams, sceneFrom, viewFrom, type SceneSettings } from '../src/pages/viewer-link.ts';
import type { CameraView } from '../src/types.ts';

const VIEW: CameraView = { position: [1, 2, 3], target: [0, 0.5, 0], aspect: 1.78 };

/** Every setting different from the start. */
const OTHER_SCENE: SceneSettings = {
  environment: 'Outdoor',
  showBackground: true,
  environmentStrength: 2.25,
  exposure: 0,
  toneMapping: 'agx',
  keyLight: 5,
  keyLightColor: '#ff8800',
  groundShadow: 0.05,
  section: 'z',
  sectionPosition: 0.31,
  sectionFlip: true,
};

const read = (query: string) => new URLSearchParams(query);

test('a link holds the model, the view, and only the settings that were changed', () => {
  assert.equal(linkParams('DamagedHelmet', VIEW, FIRST_SCENE).toString(), 'model=DamagedHelmet&camera=1_2_3_0_0.5_0_1.78');
  assert.equal(
    linkParams('7', VIEW, { ...FIRST_SCENE, environment: 'Outdoor', exposure: 1.5 }).toString(),
    'model=7&camera=1_2_3_0_0.5_0_1.78&environment=Outdoor&exposure=1.5',
  );
});

test('a link reads back what was put in, whatever the model is called', () => {
  for (const model of ['DamagedHelmet', '12', 'a b&c=d', 'Orzeł #1', '100%']) {
    for (const scene of [FIRST_SCENE, OTHER_SCENE]) {
      // Through text, as an address bar or a chat passes it on.
      const params = read(linkParams(model, VIEW, scene).toString());
      assert.equal(params.get('model'), model);
      assert.deepEqual(viewFrom(params), VIEW);
      assert.deepEqual(sceneFrom(params), scene);
    }
  }
});

test('coordinates keep eight digits, for big and for tiny models', () => {
  const view: CameraView = { position: [1234.56789, -0.000123456789, 1 / 3], target: [-1e-9, 2.5e8, 0], aspect: 16 / 9 };
  assert.equal(linkParams('m', view, FIRST_SCENE).get('camera'), '1234.5679_-0.00012345679_0.33333333_-1e-9_250000000_0_1.7777778');
  assert.deepEqual(viewFrom(linkParams('m', view, FIRST_SCENE)), {
    position: [1234.5679, -0.00012345679, 0.33333333],
    target: [-1e-9, 250000000, 0],
    aspect: 1.7777778,
  });
});

test('a view of a small model far from the origin of its file is not blurred', () => {
  // A scan in map coordinates: 1 unit tall and 5 km out. A thousandth of a unit is about a pixel.
  const view: CameraView = { position: [5432.10987, 1.23456, -4321.98765], target: [5431.23456, 0.5, -4321.12345], aspect: 1.78 };
  const back = viewFrom(linkParams('m', view, FIRST_SCENE))!;
  for (const point of ['position', 'target'] as const) {
    back[point].forEach((value, i) => assert.ok(Math.abs(value - view[point][i]) < 1e-4, `${point} ${back[point]}`));
  }
});

test('an address without a view, or with a broken one, has no view', () => {
  assert.equal(viewFrom(read('model=eagle')), undefined);
  const broken = [
    '', '_', ' _ _ _ _ _ _1', '1_2_3', '1_2_3_4_5_6', '1_2_3_4_5_6_7_8', '1__3_4_5_6_1', '1_2_3_4_5_6_', 'a_b_c_d_e_f_g',
    '1_2_NaN_4_5_6_1', '1_2_Infinity_4_5_6_1', '1_2_3_4_5_6_0', '1_2_3_4_5_6_-1', '1,2,3,4,5,6,1',
  ];
  for (const camera of broken) assert.equal(viewFrom(new URLSearchParams({ camera })), undefined, `camera=${camera}`);
});

test('a setting that makes no sense keeps its starting value, the others still count', () => {
  const nonsense: Record<string, string[]> = {
    environment: ['', 'Mars', 'outdoor', 'constructor'],
    showBackground: ['', 'yes', '1'],
    environmentStrength: ['', ' ', '-0.1', '3.01', 'much', 'NaN', 'Infinity'],
    exposure: ['', '-1', '99', '1,5'],
    toneMapping: ['', 'Neutral', 'constructor'],
    keyLight: ['', '-1', '5.01'],
    keyLightColor: ['', 'red', '#fff', '#12345g', '#1234567', 'url(x)'],
    groundShadow: ['', '-0.01', '1.01'],
    section: ['', 'X', 'xy', 'constructor'],
    sectionPosition: ['', '-0.01', '1.01', 'half'],
    sectionFlip: ['', 'yes', '1'],
  };
  for (const [name, values] of Object.entries(nonsense)) {
    for (const value of values) {
      const params = new URLSearchParams({ keyLight: '2', exposure: '2', [name]: value });
      const expected = { ...FIRST_SCENE, keyLight: 2, exposure: 2, [name]: FIRST_SCENE[name as keyof SceneSettings] };
      assert.deepEqual(sceneFrom(params), expected, `${name}=${value}`);
    }
  }
});

test('both ends of every slider are allowed, and colours in either case', () => {
  const scene = sceneFrom(read('environmentStrength=0&exposure=3&keyLight=0&groundShadow=1&keyLightColor=%23FF8800'));
  assert.equal(scene.environmentStrength, 0);
  assert.equal(scene.exposure, 3);
  assert.equal(scene.keyLight, 0);
  assert.equal(scene.groundShadow, 1);
  assert.equal(scene.keyLightColor, '#ff8800'); // As the colour field writes it.
});
