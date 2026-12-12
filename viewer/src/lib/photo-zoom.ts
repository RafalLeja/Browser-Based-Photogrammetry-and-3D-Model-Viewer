// Zooming into a photo shown in place: the 3D view and the photo get the same CSS transform
// (translate, then scale from the top left), so they stay lined up.

export interface PhotoZoom {
  scale: number;
  /** CSS pixels. */
  x: number;
  y: number;
}

export const NO_ZOOM: PhotoZoom = { scale: 1, x: 0, y: 0 };
const MAX_SCALE = 8;

/** Clamped so the zoomed picture always covers a stage of this size. */
export function clampZoom(scale: number, x: number, y: number, width: number, height: number): PhotoZoom {
  const s = Math.min(MAX_SCALE, Math.max(1, scale));
  const clamp = (t: number, size: number) => Math.min(0, Math.max(size * (1 - s), t));
  return { scale: s, x: clamp(x, width), y: clamp(y, height) };
}

/** Zooms by `factor` about a point of the stage (CSS pixels from its top left), which stays put. */
export function zoomAbout(zoom: PhotoZoom, factor: number, px: number, py: number, width: number, height: number): PhotoZoom {
  const scale = Math.min(MAX_SCALE, Math.max(1, zoom.scale * factor));
  return clampZoom(scale, px - ((px - zoom.x) * scale) / zoom.scale, py - ((py - zoom.y) * scale) / zoom.scale, width, height);
}
