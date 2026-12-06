// The photoreal view: the scan's Gaussian splats, drawn by Spark (World Labs, MIT) with WebGL 2.
// It overlays the mesh viewer in the same frame and starts from its camera, so turning it on
// keeps the view. Loaded on demand: Spark and a second renderer are weight most visits skip.
import { SparkRenderer, SplatFileType, SplatMesh } from '@sparkjsdev/spark';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { fitDistance } from '../framing';
import type { ViewState } from '../types';
import { Icon } from './icon';

export interface SplatControls {
  reset(): void;
  zoom(factor: number): void;
  getView(): ViewState;
}

interface Props {
  url: string;
  label: string;
  /** Where the camera starts: the mesh viewer's view. Without it, the whole object is framed. */
  view: ViewState | null;
  autoRotate?: boolean;
  onReady?: (controls: SplatControls | null) => void;
}

const VIEW_DIRECTION = new THREE.Vector3(1, 0.6, 1).normalize(); // as the mesh viewer's default
const FOV = 45;

export default function SplatStage({ url, label, view, autoRotate, onReady }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const orbit = useRef<OrbitControls | null>(null);
  const [state, setState] = useState<{ kind: 'loading'; percent: number | null } | { kind: 'ready' } | { kind: 'error'; message: string }>({
    kind: 'loading',
    percent: null,
  });
  // Read once: a later view or callback must not reload the splats.
  const start = useRef({ view, onReady });

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.domElement.setAttribute('role', 'img');
    renderer.domElement.setAttribute('aria-label', label);
    element.append(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 1000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    orbit.current = controls;
    scene.add(new SparkRenderer({ renderer }));
    const splats = new SplatMesh({
      url,
      fileType: SplatFileType.SPZ, // the API's URL has no file extension
      onProgress: (event) => setState({ kind: 'loading', percent: event.total ? Math.round((event.loaded / event.total) * 100) : null }),
    });
    scene.add(splats);

    const apply = (next: ViewState) => {
      camera.position.set(...next.position);
      controls.target.set(...next.target);
      controls.update();
    };
    let home: ViewState | null = null;
    const resize = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (!width || !height) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();

    let disposed = false;
    splats.initialized.then(
      () => {
        if (disposed) return;
        const sphere = splats.getBoundingBox(true).getBoundingSphere(new THREE.Sphere());
        const distance = fitDistance(Math.max(sphere.radius, 1e-3), THREE.MathUtils.degToRad(FOV), camera.aspect);
        const center = sphere.center.toArray() as [number, number, number];
        home = { position: sphere.center.clone().addScaledVector(VIEW_DIRECTION, distance).toArray() as [number, number, number], target: center };
        camera.near = distance / 100;
        camera.far = distance * 100;
        camera.updateProjectionMatrix();
        apply(start.current.view ?? home);
        setState({ kind: 'ready' });
      },
      (error: unknown) => {
        if (!disposed) setState({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
      },
    );
    renderer.setAnimationLoop(() => {
      controls.update();
      renderer.render(scene, camera);
    });
    start.current.onReady?.({
      reset: () => home && apply(home),
      zoom: (factor) => {
        camera.position.sub(controls.target).multiplyScalar(factor).add(controls.target);
        controls.update();
      },
      getView: () => ({ position: camera.position.toArray() as [number, number, number], target: controls.target.toArray() as [number, number, number] }),
    });

    return () => {
      disposed = true;
      start.current.onReady?.(null);
      renderer.setAnimationLoop(null);
      observer.disconnect();
      controls.dispose();
      splats.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      orbit.current = null;
    };
  }, [url, label]);

  useEffect(() => {
    if (orbit.current) orbit.current.autoRotate = Boolean(autoRotate);
  }, [autoRotate, state.kind]);

  return (
    <div className="splat-stage">
      <div ref={host} className="stage-canvas" />
      {state.kind === 'loading' ? (
        <div className="stage-loading" role="status" aria-live="polite">
          <div className="ring" data-indeterminate={state.percent === null || undefined} style={{ ['--p' as string]: state.percent ?? 0 }} />
          <span>{state.percent === null ? 'Loading the photoreal view…' : `Loading the photoreal view · ${state.percent}%`}</span>
        </div>
      ) : null}
      {state.kind === 'error' ? (
        <div className="stage-loading" role="alert">
          <Icon name="alert" className="brand-mark" />
          <p className="stage-error">The photoreal view could not be shown ({state.message}).</p>
        </div>
      ) : null}
    </div>
  );
}
