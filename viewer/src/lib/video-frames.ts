// Turns a short video circling the object into photos for the pipeline, in the browser: the
// video is cut into equal slots, a few frames of each slot are compared, and the sharpest one is
// saved as a JPEG. The frames then go through the same checks and upload as picked photos.
import { grayscale, laplacianVariance } from './photo-quality.ts'; // the extension lets Node tests load this module
import type { FileLike } from './photos';

/** Two frames per second of video, so a 30 to 45 second clip gives the 60 photos a scan wants. */
const FRAMES_PER_SECOND = 2;
const MAX_FRAMES = 60;
/** Frames compared per slot; the sharpest wins, which drops most motion blur. */
const CANDIDATES = 3;
const SAMPLE_WIDTH = 512;
const STALL_MS = 20_000;

const VIDEO = /\.(mp4|m4v|mov|webm)$/i;

export function isVideo(file: FileLike): boolean {
  return file.type.startsWith('video/') || VIDEO.test(file.name);
}

/** Seek times grouped by slot: the video cut into equal slots, candidate times spread evenly inside each. */
export function frameTimes(duration: number): number[][] {
  const slots = Math.min(MAX_FRAMES, Math.max(1, Math.round(duration * FRAMES_PER_SECOND)));
  const slot = duration / slots;
  return Array.from({ length: slots }, (_, s) => Array.from({ length: CANDIDATES }, (_, c) => (s + (c + 0.5) / CANDIDATES) * slot));
}

/** Resolves on `event`, rejects if the browser cannot decode the video or it stalls. */
function wait(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      video.removeEventListener(event, onEvent);
      video.removeEventListener('error', onError);
      if (error) reject(error);
      else resolve();
    };
    const onEvent = () => finish();
    const onError = () => finish(new Error(`This browser cannot play “${name}”. Save it as an MP4 (H.264) video, or use photos.`));
    const timer = setTimeout(() => finish(new Error(`“${name}” stopped loading. Try again, or save it as an MP4 (H.264) video.`)), STALL_MS);
    video.addEventListener(event, onEvent);
    video.addEventListener('error', onError);
  });
}

/** The sharpest frame of every slot of `file`, as full-resolution JPEG files named after the video. */
export async function videoFrames(file: File, onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<File[]> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(file);
  try {
    video.src = url;
    await wait(video, 'loadeddata', file.name);
    const { duration, videoWidth: width, videoHeight: height } = video;
    // A video track the browser cannot decode still loads its audio, with a width of 0.
    if (!width || !height || !Number.isFinite(duration) || duration <= 0) {
      throw new Error(`This browser cannot read the picture of “${file.name}”. Save it as an MP4 (H.264) video, or use photos.`);
    }
    const sampleWidth = Math.min(SAMPLE_WIDTH, width);
    const sampleHeight = Math.max(1, Math.round((height * sampleWidth) / width));
    const sample = new OffscreenCanvas(sampleWidth, sampleHeight).getContext('2d', { willReadFrequently: true });
    const full = new OffscreenCanvas(width, height);
    const fullContext = full.getContext('2d');
    if (!sample || !fullContext) throw new Error('2D canvas is not available');

    const slots = frameTimes(duration);
    const base = file.name.replace(/\.[^.]+$/, '');
    const frames: File[] = [];
    for (const [index, times] of slots.entries()) {
      let best = -1;
      for (const time of times) {
        signal?.throwIfAborted();
        video.currentTime = time;
        await wait(video, 'seeked', file.name);
        sample.drawImage(video, 0, 0, sampleWidth, sampleHeight);
        const sharpness = laplacianVariance(grayscale(sample.getImageData(0, 0, sampleWidth, sampleHeight).data, sampleWidth, sampleHeight), sampleWidth, sampleHeight);
        if (sharpness > best) {
          best = sharpness;
          fullContext.drawImage(video, 0, 0, width, height);
        }
      }
      const blob = await full.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
      frames.push(new File([blob], `${base}-${String(index + 1).padStart(3, '0')}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified }));
      onProgress?.(index + 1, slots.length);
    }
    return frames;
  } finally {
    video.removeAttribute('src');
    video.load(); // releases the decoder
    URL.revokeObjectURL(url);
  }
}
