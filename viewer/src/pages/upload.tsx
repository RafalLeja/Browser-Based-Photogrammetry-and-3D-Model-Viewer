// New scan: pick or drop photos (or a zip), check them in the browser, upload with progress,
// then follow the reconstruction on the job page.
import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, uploadPhotos } from '../api';
import { Icon } from '../components/icon';
import { Notice, useAsync, useDocumentTitle } from '../components/ui';
import { formatBytes } from '../lib/format';
import { ISSUE_LABELS, assessPhotos, checkPhoto, type PhotoIssue, type PhotoMeasure } from '../lib/photo-quality';
import { DEFAULT_LIMITS, coverageLevel, isZip, readyToUpload, selectPhotos } from '../lib/photos';
import { isVideo, videoFrames } from '../lib/video-frames';

const PREVIEW_LIMIT = 48;

const COVERAGE: Record<number, { label: string; color: string }> = {
  0: { label: 'Not enough photos yet', color: 'var(--danger)' },
  1: { label: 'Workable: 20 or more photos give a fuller model', color: 'var(--warning)' },
  2: { label: 'Good coverage', color: 'var(--success)' },
  3: { label: 'Great coverage', color: 'var(--success)' },
};

function Preview({ file, issues, onRemove }: { file: File; issues?: PhotoIssue[]; onRemove: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (isZip(file)) return;
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return (
    <div className="thumb">
      {url ? <img src={url} alt="" loading="lazy" decoding="async" /> : <div className="thumb-file">{file.name}</div>}
      {issues?.length ? (
        <span className="thumb-flag" title={issues.map((issue) => ISSUE_LABELS[issue]).join(', ')}>
          {ISSUE_LABELS[issues[0]]}
          {issues.length > 1 ? ` +${issues.length - 1}` : ''}
        </span>
      ) : null}
      <button type="button" aria-label={`Remove ${file.name}`} onClick={onRemove}>
        <Icon name="x" />
      </button>
    </div>
  );
}

export function Upload() {
  useDocumentTitle('New scan');
  const navigate = useNavigate();
  const pipeline = useAsync(() => api.pipeline(), []);
  const limits = pipeline.data?.limits ?? DEFAULT_LIMITS;
  const [files, setFiles] = useState<File[]>([]);
  const [rejected, setRejected] = useState<{ name: string; reason: string }[]>([]);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [measures, setMeasures] = useState<Map<File, PhotoMeasure | null>>(new Map());
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const abortRef = useRef<(() => void) | null>(null);
  const [extracting, setExtracting] = useState<string | null>(null);
  const extractRef = useRef<AbortController | null>(null);

  const selection = useMemo(() => selectPhotos([], files, limits), [files, limits]);
  const ready = readyToUpload(selection, limits);
  const level = coverageLevel(selection.photoCount + (selection.zipCount ? 30 : 0));

  // Leaving the page cancels an upload or a video read in flight.
  useEffect(
    () => () => {
      abortRef.current?.();
      extractRef.current?.abort();
    },
    [],
  );

  // Every new photo is checked in the background, two at a time; decoding happens off the main thread.
  useEffect(() => {
    const queue = files.filter((file) => !isZip(file) && !measures.has(file));
    if (queue.length === 0) return;
    let cancelled = false;
    const worker = async () => {
      for (let file = queue.shift(); file && !cancelled; file = queue.shift()) {
        const measure = await checkPhoto(file).catch(() => null);
        if (!cancelled) setMeasures((current) => new Map(current).set(file, measure));
      }
    };
    void Promise.all([worker(), worker()]);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run for new files only; measures grows as results arrive
  }, [files]);

  const photos = files.filter((file) => !isZip(file));
  const measured = photos.filter((file) => measures.get(file));
  const issueList = assessPhotos(measured.map((file) => measures.get(file)!));
  const issues = new Map(measured.map((file, index) => [file, issueList[index]]));
  const flagged = measured.filter((file) => issues.get(file)!.length > 0);
  // Low resolution alone only warns: removing it would empty a whole set of small video frames.
  const removable = flagged.filter((file) => issues.get(file)!.some((issue) => issue !== 'small'));
  const checking = photos.filter((file) => !measures.has(file)).length;
  const issueCounts = (Object.keys(ISSUE_LABELS) as PhotoIssue[])
    .map((issue) => [issue, issueList.filter((list) => list.includes(issue)).length] as const)
    .filter(([, count]) => count > 0);
  const shown = onlyFlagged ? files.filter((file) => issues.get(file)?.length) : files;

  function add(incoming: File[]) {
    const videos = incoming.filter(isVideo);
    const next = selectPhotos(files, incoming.filter((file) => !isVideo(file)), limits);
    const busy = extractRef.current !== null;
    setFiles(next.accepted);
    setRejected([
      ...next.rejected.map(({ file, reason }) => ({ name: file.name, reason })),
      ...(busy ? videos.map((file) => ({ name: file.name, reason: 'Add it again once the video before it has been read.' })) : []),
    ]);
    setError('');
    if (videos.length && !busy) void extract(videos);
  }

  /** Turns each video into its sharpest frames, which then join the photos like any others. */
  async function extract(videos: File[]) {
    const controller = new AbortController();
    extractRef.current = controller;
    for (const video of videos) {
      setExtracting(video.name);
      try {
        const frames = await videoFrames(video, (done, total) => setExtracting(`${video.name} · ${done} of ${total}`), controller.signal);
        setFiles((current) => selectPhotos(current, frames, limits).accepted);
      } catch (err) {
        if (controller.signal.aborted) return;
        setRejected((list) => [...list, { name: video.name, reason: err instanceof Error ? err.message : String(err) }]);
      }
    }
    extractRef.current = null;
    setExtracting(null);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    add([...event.dataTransfer.files]);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready.ok) return;
    const data = new FormData(event.currentTarget);
    const height = Number(data.get('height'));
    setError('');
    setProgress(0);
    const upload = uploadPhotos(
      {
        title: String(data.get('title') ?? ''),
        description: String(data.get('description') ?? ''),
        tags: String(data.get('tags') ?? ''),
        realHeightMm: height > 0 ? height : undefined,
      },
      files,
      setProgress,
    );
    abortRef.current = upload.abort;
    try {
      const result = await upload.promise;
      abortRef.current = null;
      navigate(`/jobs/${result.job.id}`);
    } catch (err) {
      abortRef.current = null;
      setProgress(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const uploading = progress !== null;

  return (
    <div className="page">
      <div className="container">
        <header className="page-head">
          <p className="eyebrow">New scan</p>
          <h1 className="page-title">Turn photos into a model.</h1>
          <p className="page-lede">
            Add 30 to 80 sharp, overlapping photos taken all around the object, or a 30 to 45 second video of the same walk. New to this? Read the <Link to="/guide">capture guide</Link> first.
          </p>
        </header>

        <form className="create-layout" onSubmit={submit}>
          <div>
            <div
              className="dropzone"
              data-dragging={dragging || undefined}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
            >
              <span className="dropzone-icon">
                <Icon name="upload" />
              </span>
              <h2>Drop photos or a video here</h2>
              <p className="muted">JPEG or PNG photos, a zip of them, or an MP4 video · up to {limits.max_photo_mb} MB per photo</p>
              <div className="row" style={{ justifyContent: 'center' }}>
                <button type="button" className="btn btn-sm" onClick={() => fileInput.current?.click()} disabled={uploading}>
                  Choose photos
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => folderInput.current?.click()} disabled={uploading}>
                  <Icon name="folder" /> Choose a folder
                </button>
              </div>
              <input
                ref={fileInput}
                type="file"
                multiple
                accept="image/jpeg,image/png,.zip,application/zip,video/*"
                hidden
                onChange={(event) => {
                  add([...(event.target.files ?? [])]);
                  event.target.value = '';
                }}
              />
              <input
                ref={folderInput}
                type="file"
                hidden
                // Chromium, Firefox and Safari all support picking a whole folder this way.
                {...{ webkitdirectory: '' }}
                onChange={(event) => {
                  add([...(event.target.files ?? [])]);
                  event.target.value = '';
                }}
              />
            </div>

            {rejected.length ? (
              <div style={{ marginTop: 16 }}>
                <Notice kind="warning">
                  <strong>
                    {rejected.length} {rejected.length === 1 ? 'file was' : 'files were'} skipped
                  </strong>
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                    {rejected.slice(0, 5).map((r) => (
                      <li key={r.name}>
                        {r.name}: {r.reason}
                      </li>
                    ))}
                    {rejected.length > 5 ? <li>and {rejected.length - 5} more</li> : null}
                  </ul>
                </Notice>
              </div>
            ) : null}

            {extracting ? (
              <div className="photo-check" aria-live="polite">
                <span className="photo-check-icon" data-state="busy">
                  <Icon name="scan" />
                </span>
                <div>
                  <strong>Taking frames from {extracting}</strong>
                  <p className="muted small">The sharpest frame of each moment becomes a photo; nothing is sent yet.</p>
                </div>
              </div>
            ) : null}

            {files.length ? (
              <>
                <div className="row row-between" style={{ marginTop: 24 }}>
                  <strong>
                    {selection.photoCount} {selection.photoCount === 1 ? 'photo' : 'photos'}
                    {selection.zipCount ? ` + ${selection.zipCount} zip` : ''} · {formatBytes(selection.totalBytes)}
                  </strong>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setFiles([])} disabled={uploading}>
                    Remove all
                  </button>
                </div>
                {photos.length ? (
                  <div className="photo-check" aria-live="polite">
                    <span className="photo-check-icon" data-state={checking ? 'busy' : flagged.length ? 'warn' : 'ok'}>
                      <Icon name={checking ? 'scan' : flagged.length ? 'alert' : 'check'} />
                    </span>
                    <div>
                      <strong>
                        {checking
                          ? `Checking photos · ${photos.length - checking} of ${photos.length}`
                          : flagged.length
                            ? `${flagged.length} ${flagged.length === 1 ? 'photo' : 'photos'} may weaken the model`
                            : 'Every photo looks sharp and well exposed'}
                      </strong>
                      <p className="muted small">
                        {issueCounts.length
                          ? issueCounts.map(([issue, count]) => `${count} ${ISSUE_LABELS[issue].toLowerCase()}`).join(' · ')
                          : 'Blur, exposure, duplicates and resolution are checked in your browser; nothing is sent yet.'}
                      </p>
                    </div>
                    {flagged.length ? (
                      <div className="row">
                        <button type="button" className="btn btn-sm btn-ghost" aria-pressed={onlyFlagged} onClick={() => setOnlyFlagged((v) => !v)}>
                          {onlyFlagged ? 'Show all' : 'Show them'}
                        </button>
                        {removable.length ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={uploading}
                            onClick={() => {
                              setFiles((list) => list.filter((file) => !removable.includes(file)));
                              setOnlyFlagged(false);
                            }}
                          >
                            Remove {removable.length}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                <div className="thumbs">
                  {shown.slice(0, PREVIEW_LIMIT).map((file) => (
                    <Preview key={`${file.name}:${file.size}:${file.lastModified}`} file={file} issues={issues.get(file)} onRemove={() => setFiles((list) => list.filter((f) => f !== file))} />
                  ))}
                </div>
                {shown.length > PREVIEW_LIMIT ? <p className="muted" style={{ marginTop: 8, fontSize: 14 }}>and {shown.length - PREVIEW_LIMIT} more</p> : null}
              </>
            ) : null}
          </div>

          <div className="card-panel">
            <div className="field">
              <label htmlFor="title">Object name</label>
              <input id="title" name="title" className="input" required maxLength={120} placeholder="e.g. Bronze figurine" disabled={uploading} />
            </div>
            <div className="field">
              <label htmlFor="description">Description</label>
              <textarea id="description" name="description" className="textarea" maxLength={4000} rows={3} placeholder="What it is, where it comes from" disabled={uploading} />
            </div>
            <div className="field">
              <label htmlFor="tags">Tags</label>
              <input id="tags" name="tags" className="input" placeholder="sculpture, bronze" disabled={uploading} />
              <span className="hint">Separate tags with commas.</span>
            </div>
            <div className="field">
              <label htmlFor="height">Real height in millimetres</label>
              <input id="height" name="height" className="input" type="number" min={1} max={100000} step="any" inputMode="decimal" placeholder="Optional" disabled={uploading} />
              <span className="hint">Makes the model true to scale, so the ruler shows real millimetres.</span>
            </div>

            <div className="quality" aria-live="polite">
              <div className="row row-between">
                <span className="label">Coverage</span>
                <span className="muted">{COVERAGE[level].label}</span>
              </div>
              <div className="quality-bar" data-level={level} style={{ ['--quality-color' as string]: COVERAGE[level].color }}>
                <span />
                <span />
                <span />
              </div>
            </div>

            {pipeline.data?.mode === 'demo' ? (
              <Notice kind="warning">
                <strong>Demo mode.</strong> {pipeline.data.reason[0].toUpperCase() + pipeline.data.reason.slice(1)}. Your photos are stored, and a sample scan is published so you can try the whole flow.
              </Notice>
            ) : null}
            {error ? <Notice kind="danger">{error}</Notice> : null}

            {uploading ? (
              <div className="group">
                <div className="row row-between" style={{ fontSize: 14 }}>
                  <span>Uploading…</span>
                  <span className="muted">{Math.round((progress ?? 0) * 100)}%</span>
                </div>
                <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((progress ?? 0) * 100)}>
                  <span style={{ width: `${(progress ?? 0) * 100}%` }} />
                </div>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => abortRef.current?.()}>
                  Cancel upload
                </button>
              </div>
            ) : (
              <button type="submit" className="btn btn-block" disabled={!ready.ok || extracting !== null}>
                Start reconstruction
              </button>
            )}
            {!ready.ok && !uploading ? <p className="hint muted" style={{ fontSize: 13, textAlign: 'center' }}>{ready.reason}</p> : null}
          </div>
        </form>
      </div>
    </div>
  );
}
