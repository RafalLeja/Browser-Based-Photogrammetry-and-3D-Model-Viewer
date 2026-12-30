// The link to a view: the model, the camera and the Scene tab as address parameters, for example
// /viewer?model=eagle&camera=1_0.5_2_0_0.2_0_1.78&exposure=1.5. Settings left at their starting value stay
// out, so links are short. An address can be typed by hand, so reading one never trusts it.
// No React and no three here, so the unit tests can check it.
import type { CameraView, Section, ToneMappingName } from '../types';

export const ENVIRONMENT_NAMES = ['Studio HDR', 'Studio', 'Outdoor', 'Room', 'None'] as const;
export type EnvironmentName = (typeof ENVIRONMENT_NAMES)[number];

const TONE_MAPPING_NAMES: ToneMappingName[] = ['neutral', 'aces', 'agx', 'none'];
const SECTIONS: SceneSettings['section'][] = ['none', 'x', 'y', 'z'];

/** What the Scene tab sets. In a link each one is a parameter of the same name. */
export interface SceneSettings {
  environment: EnvironmentName;
  showBackground: boolean;
  environmentStrength: number;
  exposure: number;
  toneMapping: ToneMappingName;
  keyLight: number;
  keyLightColor: string;
  groundShadow: number;
  section: Section['axis'] | 'none';
  sectionPosition: number;
  sectionFlip: boolean;
}

export const FIRST_SCENE: SceneSettings = {
  environment: 'Studio HDR',
  showBackground: false,
  environmentStrength: 1,
  exposure: 1,
  toneMapping: 'neutral',
  keyLight: 1,
  keyLightColor: '#ffffff',
  groundShadow: 0.5,
  section: 'none',
  sectionPosition: 0.5,
  sectionFlip: false,
};

/** Where the sliders end; they all start at 0. */
export const SCENE_MAX = { environmentStrength: 3, exposure: 3, keyLight: 5, groundShadow: 1, sectionPosition: 1 };

/** The address parameters that open `model` in this view with these settings. */
export function linkParams(model: string, view: CameraView, scene: SceneSettings): URLSearchParams {
  // Eight digits, as a vertex in the file has seven. Underscores, because an address escapes commas.
  const camera = [...view.position, ...view.target, view.aspect].map((value) => Number(value.toPrecision(8))).join('_');
  const params = new URLSearchParams({ model, camera });
  putScene(params, scene);
  return params;
}

/** Makes the settings in an address those of `scene`. */
export function putScene(params: URLSearchParams, scene: SceneSettings): void {
  for (const key of Object.keys(FIRST_SCENE) as (keyof SceneSettings)[]) {
    if (scene[key] === FIRST_SCENE[key]) params.delete(key);
    else params.set(key, String(scene[key]));
  }
}

/** Like Number(), but not 0 for a blank text. */
const number = (text: string) => (text.trim() === '' ? NaN : Number(text));

/** The view in an address, or undefined when there is none or it cannot be read. */
export function viewFrom(params: URLSearchParams): CameraView | undefined {
  const numbers = (params.get('camera') ?? '').split('_').map(number);
  if (numbers.length !== 7 || !numbers.every(Number.isFinite)) return undefined;
  const [px, py, pz, tx, ty, tz, aspect] = numbers;
  return aspect > 0 ? { position: [px, py, pz], target: [tx, ty, tz], aspect } : undefined;
}

/** The settings in an address; what is missing or makes no sense keeps its starting value. */
export function sceneFrom(params: URLSearchParams): SceneSettings {
  const text = (key: keyof SceneSettings) => params.get(key) ?? '';
  const slider = (key: keyof typeof SCENE_MAX) => {
    const value = number(text(key));
    return value >= 0 && value <= SCENE_MAX[key] ? value : FIRST_SCENE[key];
  };
  return {
    environment: ENVIRONMENT_NAMES.find((name) => name === text('environment')) ?? FIRST_SCENE.environment,
    showBackground: text('showBackground') === 'true',
    environmentStrength: slider('environmentStrength'),
    exposure: slider('exposure'),
    toneMapping: TONE_MAPPING_NAMES.find((name) => name === text('toneMapping')) ?? FIRST_SCENE.toneMapping,
    keyLight: slider('keyLight'),
    keyLightColor: /^#[0-9a-f]{6}$/i.test(text('keyLightColor')) ? text('keyLightColor').toLowerCase() : FIRST_SCENE.keyLightColor,
    groundShadow: slider('groundShadow'),
    section: SECTIONS.find((name) => name === text('section')) ?? FIRST_SCENE.section,
    sectionPosition: slider('sectionPosition'),
    sectionFlip: text('sectionFlip') === 'true',
  };
}
