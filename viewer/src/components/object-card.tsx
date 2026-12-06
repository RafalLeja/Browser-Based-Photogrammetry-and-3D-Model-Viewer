// One object of the collection on its own card: the cover, and once pointed at, the object turning.
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import type { CollectionObject } from '../api';
import { formatCount, formatRelative } from '../lib/format';
import { licenseBadge } from '../lib/museum';
import { Icon } from './icon';

/** The object page captures the turntable in the card's own shape. */
const FRAME_ASPECT = 4 / 3;

export function ObjectCard({ object }: { object: CollectionObject }) {
  const card = useRef<HTMLAnchorElement>(null);
  const url = object.turntable_url;
  // The strip is only downloaded once someone points at the card, so the page stays light.
  const [wanted, setWanted] = useState(false);
  const [frames, setFrames] = useState(0);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    if (!wanted || !url) return;
    let current = true;
    const strip = new Image();
    strip.src = url;
    strip.decode().then(
      () => current && setFrames(Math.max(2, Math.round(strip.naturalWidth / strip.naturalHeight / FRAME_ASPECT))),
      () => undefined, // Without its turntable the card keeps the cover.
    );
    return () => {
      current = false;
    };
  }, [wanted, url]);

  // A touch screen has no hover, so there the object turns while most of its card is on screen.
  useEffect(() => {
    const element = card.current;
    if (!url || !element || !matchMedia('(hover: none)').matches) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        setInView(entry.isIntersecting);
        if (entry.isIntersecting) setWanted(true);
      },
      { threshold: 0.6 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [url]);

  return (
    <Link
      ref={card}
      to={object.status === 'ready' ? `/objects/${object.id}` : `/jobs/${object.job_id}`}
      className="card"
      data-turning={inView || undefined}
      onPointerEnter={() => setWanted(true)}
      onFocus={() => setWanted(true)}
    >
      <div className="card-media" data-turntable={frames > 0 || undefined}>
        {object.thumbnail_url ? (
          <img src={object.thumbnail_url} alt="" loading="lazy" decoding="async" />
        ) : (
          <div className="card-placeholder">
            <Icon name="box" />
          </div>
        )}
        {frames > 0 ? (
          <div className="card-turntable" style={{ backgroundImage: `url("${url}")`, '--frames': frames } as CSSProperties} aria-hidden="true" />
        ) : null}
        <div className="card-badges">
          {object.status !== 'ready' ? <span className="badge">{object.status === 'processing' ? 'Processing' : 'Failed'}</span> : null}
          {object.is_demo ? <span className="badge">Demo</span> : null}
          {object.license ? <span className="badge" title="Licence">{licenseBadge(object.license)}</span> : null}
          {object.annotation_count > 0 ? (
            <span className="badge">
              <Icon name="pin" /> {object.annotation_count}
            </span>
          ) : null}
        </div>
      </div>
      <div className="card-body">
        <h3 className="card-title">{object.title}</h3>
        <div className="card-meta">
          {object.tags.slice(0, 3).map((tag) => (
            <span key={tag} className="tag">
              {tag}
            </span>
          ))}
          <span>
            {object.triangles ? `${formatCount(object.triangles)} triangles · ` : ''}
            {formatRelative(object.created_at)}
          </span>
        </div>
      </div>
    </Link>
  );
}
