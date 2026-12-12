// A photo shown in place over the 3D view, with the camera standing where it was taken.
import { useEffect, type RefObject } from 'react';
import type { Photo } from '../api';
import { Icon } from './icon';
import { clampZoom, zoomAbout, type PhotoZoom } from '../lib/photo-zoom';

export function PhotoOverlay(props: {
  photo: Photo;
  index: number;
  count: number;
  opacity: number;
  stage: RefObject<HTMLElement | null>;
  onIndex: (index: number) => void;
  onOpacity: (opacity: number) => void;
  onZoom: (update: (zoom: PhotoZoom) => PhotoZoom) => void;
  onClose: () => void;
}) {
  const { photo, index, count, stage, onZoom } = props;

  // Scroll zooms and a drag pans the photo and the view together; the camera itself stays put.
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    let last: { x: number; y: number } | null = null;
    const onWheel = (event: WheelEvent) => {
      if (!(event.target instanceof HTMLCanvasElement)) return;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      onZoom((zoom) => zoomAbout(zoom, Math.exp(-event.deltaY * 0.002), event.clientX - box.left, event.clientY - box.top, box.width, box.height));
    };
    const onDown = (event: PointerEvent) => {
      if (event.button === 0 && event.target instanceof HTMLCanvasElement) last = { x: event.clientX, y: event.clientY };
    };
    const onMove = (event: PointerEvent) => {
      if (!last) return;
      const [dx, dy] = [event.clientX - last.x, event.clientY - last.y];
      last = { x: event.clientX, y: event.clientY };
      const box = element.getBoundingClientRect();
      onZoom((zoom) => clampZoom(zoom.scale, zoom.x + dx, zoom.y + dy, box.width, box.height));
    };
    const onUp = () => {
      last = null;
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [stage, onZoom]);

  return (
    <>
      <img className="photo-image" src={photo.url} alt={`Photo ${index + 1}, seen from where it was taken`} style={{ opacity: props.opacity }} />
      <div className="glass photo-bar" role="group" aria-label="Photo in place">
        <button type="button" className="dock-btn" aria-label="Previous photo" title="Previous photo (←)" onClick={() => props.onIndex((index - 1 + count) % count)}>
          <Icon name="chevronLeft" />
        </button>
        <span className="photo-count">
          Photo {index + 1} of {count}
        </span>
        <button type="button" className="dock-btn" aria-label="Next photo" title="Next photo (→)" onClick={() => props.onIndex((index + 1) % count)}>
          <Icon name="chevronRight" />
        </button>
        <label className="photo-fade">
          <span>Model</span>
          <input type="range" className="range" min={0} max={1} step={0.05} value={props.opacity} aria-label="Photo opacity" onChange={(event) => props.onOpacity(Number(event.target.value))} />
          <span>Photo</span>
        </label>
        <a className="dock-btn" href={photo.url} target="_blank" rel="noreferrer" aria-label="Open the photo" title="Open the photo">
          <Icon name="image" />
        </a>
        <button type="button" className="btn btn-sm" onClick={props.onClose} title="Back to the model (Esc)">
          Back to the model
        </button>
      </div>
    </>
  );
}
