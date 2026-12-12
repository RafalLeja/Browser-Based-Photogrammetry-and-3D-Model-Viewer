import type { LoadOptions } from '../index';

const BASE = import.meta.env.BASE_URL;

export interface ModelItem {
  id: string;
  title: string;
  date: string;
  tags: string[];
  url: string;
  options?: LoadOptions;
  hiddenInGallery?: boolean;
  thumbnail?: string;
}

export const MODELS: Record<string, ModelItem> = {
  DamagedHelmet: {
    id: 'DamagedHelmet',
    title: 'Damaged Helmet',
    date: '12.11.2026',
    tags: ['NEW', 'GLB'],
    url: `${BASE}models/DamagedHelmet.glb`,
    hiddenInGallery: false,
    thumbnail: `${BASE}thumbnails/DamagedHelmet.jpg`,
  },
  eagle: {
    id: 'eagle',
    title: 'Eagle (Pipeline PLY)',
    date: 'COLMAP Reconstruction',
    tags: ['NATURAL HISTORY', 'PLY'],
    url: `${BASE}models/eagle-dense.ply`,
    // A scan has no real size until someone calibrates it with a known length.
    options: { up: [0.2014, -0.6971, -0.6881], unitScale: null },
    hiddenInGallery: false,
    thumbnail: `${BASE}thumbnails/eagle.jpg`,
  },
  errorTest: {
    id: 'errorTest',
    title: 'Missing File (Error Test)',
    date: 'Test Record',
    tags: ['DEBUG'],
    url: `${BASE}models/does-not-exist.glb`,
    hiddenInGallery: true,
  },
};

export const MODELS_LIST = Object.values(MODELS).filter((model) => !model.hiddenInGallery);