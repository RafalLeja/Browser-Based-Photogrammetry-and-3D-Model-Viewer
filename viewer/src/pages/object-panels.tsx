// The side panels of the object page. Each one receives plain data and callbacks; the page owns
// the viewer and the API calls.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Annotation, CollectionObject, EnvironmentName, LicenseKey, NoteCategory, NoteFields, ObjectPatch, Severity } from '../api';
import { ELEVATION_COLORS, LENGTH_UNITS, MEASURE_KINDS, cameraPathView, MIN_POINTS, POINTS_NEEDED, formatQuantity, formatResult, measurementLabel, parseLength, profileBounds, scaleFromKnownLength } from '../index';
import type { ClipBoxOptions, ClipKeep, InspectedPoint, LengthUnit, MeasureKind, Measurement, ModelInfo, Navigation, PointShape, ProfileSegment, Projection, RenderMode, RendererBackend, Units, Vec3, Viewer, ViewState } from '../index';
import { Icon, type IconName } from '../components/icon';
import { Dialog, Notice } from '../components/ui';
import { formatBytes, formatCount, formatDimensions, formatRelative } from '../lib/format';
import { DEFAULT_LIGHT, RAKING_LIGHT, type LightState } from '../lib/light';
import { LICENSES, NOTE_CATEGORIES, RECORD_FIELDS, SEVERITIES, categoryLabel, citation, identifierUrl, parseCoordinates, reuseGrade, severityLabel } from '../lib/museum';

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="group">
      <div className="row row-between">
        <h3 className="group-title">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

// ---------- Overview ----------

export type ExportFormat = 'stl' | 'obj';

export function OverviewPanel(props: {
  object: CollectionObject;
  info: ModelInfo | null;
  curator: boolean;
  exporting: ExportFormat | null;
  onEdit: () => void;
  onCover: () => void;
  onDelete: () => void;
  onCite: () => void;
  onExport: (format: ExportFormat) => void;
}) {
  const { object, info, curator } = props;
  const record = RECORD_FIELDS.filter((field) => !field.group && object.record[field.key]);
  const scan = RECORD_FIELDS.filter((field) => field.group === 'scan' && object.record[field.key]);
  const license = object.license ? LICENSES[object.license] : null;
  const canDownload = object.downloadable || curator;
  const [downloading, setDownloading] = useState(false);
  const reuse = reuseGrade(object);

  return (
    <>
      {object.is_demo ? (
        <Notice kind="warning">
          <strong>Demo reconstruction.</strong> This server could not run COLMAP, so the demo pipeline published a sample scan instead of a model built from the uploaded photos.
        </Notice>
      ) : null}
      {object.description ? <p style={{ whiteSpace: 'pre-wrap' }}>{object.description}</p> : <p className="muted">No description yet.</p>}
      {object.tags.length ? (
        <div className="chips">
          {object.tags.map((tag) => (
            <Link key={tag} to={`/collection?tag=${encodeURIComponent(tag)}`} className="tag">
              {tag}
            </Link>
          ))}
        </div>
      ) : null}

      {record.length || curator ? (
        <Section
          title="Object record"
          action={
            curator ? (
              <button type="button" className="link-button" onClick={props.onEdit}>
                {record.length ? 'Edit' : 'Add'}
              </button>
            ) : undefined
          }
        >
          {record.length ? (
            <dl className="record">
              {record.map((field) => (
                <div key={field.key}>
                  <dt>{field.label}</dt>
                  <dd>{object.record[field.key]}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="muted small">No museum record yet: accession number, maker, date, material and credit line.</p>
          )}
        </Section>
      ) : null}

      <Section title="Rights and reuse">
        <div className="rights">
          {license ? (
            license.url ? (
              <a className="license" href={license.url} target="_blank" rel="noopener noreferrer license">
                <Icon name="badge" /> {license.label}
              </a>
            ) : (
              <span className="license">
                <Icon name="lock" /> {license.label}
              </span>
            )
          ) : (
            <span className="muted small">Rights not stated yet{curator ? ': choose a licence in Edit details.' : '.'}</span>
          )}
          <div className="row">
            <button type="button" className="btn btn-sm btn-ghost" onClick={props.onCite}>
              <Icon name="quote" /> Cite
            </button>
            {canDownload && object.model_url ? (
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDownloading(true)}>
                <Icon name="download" /> Download…
              </button>
            ) : null}
          </div>
          {canDownload && !object.downloadable ? <p className="muted small">Only curators see downloads until the object has an open licence.</p> : null}
        </div>
      </Section>

      <Section
        title="About the scan"
        action={
          curator ? (
            <button type="button" className="link-button" onClick={props.onEdit}>
              {scan.length ? 'Edit' : 'Add'}
            </button>
          ) : undefined
        }
      >
        {scan.length ? (
          <dl className="record">
            {scan.map((field) => (
              <div key={field.key}>
                <dt>{field.label}</dt>
                <dd>
                  <RecordValue field={field.key} value={object.record[field.key]!} />
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        {object.capture ? (
          <dl className="record">
            <div>
              <dt>Cameras</dt>
              <dd>{object.capture.devices.map((d) => `${d.name} (${d.photos} ${d.photos === 1 ? 'photo' : 'photos'})`).join(', ') || 'Not recorded'}</dd>
            </div>
            {object.capture.first ? (
              <div>
                <dt>Photographed</dt>
                <dd>{captureDates(object.capture.first, object.capture.last ?? object.capture.first)}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        <div className="reuse" title="How ready the scan is for others to reuse">
          <span className={`reuse-grade reuse-${reuse.grade.toLowerCase()}`} aria-hidden="true">
            {reuse.grade}
          </span>
          <p className="small">
            <strong>Reuse grade {reuse.grade}.</strong> {reuse.missing.length ? `Missing: ${reuse.missing.join(', ')}.` : 'Licence, size, identifier and record are all in place.'}
          </p>
        </div>
      </Section>
      <DownloadDialog object={object} info={info} open={downloading} exporting={props.exporting} onClose={() => setDownloading(false)} onExport={props.onExport} />

      <dl className="facts">
        <div className="fact">
          <dt>Real size</dt>
          <dd>{formatDimensions(object.dimensions_mm)}</dd>
        </div>
        <div className="fact">
          <dt>Triangles</dt>
          <dd>{formatCount(info?.triangles ?? object.triangles)}</dd>
        </div>
        <div className="fact">
          <dt>File size</dt>
          <dd>{formatBytes(object.file_size)}</dd>
        </div>
        <div className="fact">
          <dt>Format</dt>
          <dd>{object.model_format === 'ply' ? 'PLY (raw)' : 'glTF binary'}</dd>
        </div>
        <div className="fact">
          <dt>Added</dt>
          <dd>{formatRelative(object.created_at)}</dd>
        </div>
        <div className="fact">
          <dt>{curator ? 'Visits' : 'Notes'}</dt>
          <dd>{curator ? formatCount(object.visits) : object.annotation_count}</dd>
        </div>
      </dl>

      {curator ? (
        <Section title="Curator">
          {!object.alt_text ? (
            <Notice>
              Add a text description so screen-reader users know what the model shows.{' '}
              <button type="button" className="link-button" onClick={props.onEdit}>
                Add one
              </button>
            </Notice>
          ) : null}
          <div className="row">
            <button type="button" className="btn btn-sm btn-ghost" onClick={props.onEdit}>
              <Icon name="pencil" /> Edit details
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={props.onCover}>
              <Icon name="image" /> Use view as cover
            </button>
            {object.job_id ? (
              <Link to={`/jobs/${object.job_id}`} className="btn btn-sm btn-ghost">
                <Icon name="layers" /> Reconstruction job
              </Link>
            ) : null}
            <button type="button" className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }} onClick={props.onDelete}>
              <Icon name="trash" /> Delete
            </button>
          </div>
        </Section>
      ) : null}
    </>
  );
}

/** A record value, with identifiers and places as links. */
function RecordValue({ field, value }: { field: string; value: string }) {
  if (field === 'identifier') {
    const url = identifierUrl(value);
    return url ? (
      <a href={url} target="_blank" rel="noopener noreferrer">
        {value}
      </a>
    ) : (
      <>{value}</>
    );
  }
  const place = field === 'coordinates' ? parseCoordinates(value) : null;
  if (place) {
    const [lat, lon] = place;
    // A link, not an embedded map: the page asks no map server for tiles until someone follows it.
    return (
      <a href={`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`} target="_blank" rel="noopener noreferrer">
        {value} (map)
      </a>
    );
  }
  return <span style={{ whiteSpace: 'pre-wrap' }}>{value}</span>;
}

/** "20 November 2026", or "20 – 21 November 2026" across days. */
function captureDates(first: string, last: string): string {
  const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  return first.slice(0, 10) === last.slice(0, 10) ? day(first) : `${day(first)} – ${day(last)}`;
}

/**
 * Downloads, after the visitor agrees to the licence and to cite the source, as open heritage
 * archives ask. The original file comes from the server; STL and OBJ are made in the browser.
 */
function DownloadDialog(props: {
  object: CollectionObject;
  info: ModelInfo | null;
  open: boolean;
  exporting: ExportFormat | null;
  onClose: () => void;
  onExport: (format: ExportFormat) => void;
}) {
  const { object, info } = props;
  const [agreed, setAgreed] = useState(false);
  const license = object.license ? LICENSES[object.license] : null;
  const cite = citation(object, `${location.origin}/objects/${object.id}`).text;
  const off = !agreed;
  return (
    <Dialog open={props.open} onClose={props.onClose} label="Download">
      <h2>Download</h2>
      <p className="muted">
        {license ? (
          <>
            Licence:{' '}
            {license.url ? (
              <a href={license.url} target="_blank" rel="noopener noreferrer license">
                {license.label}
              </a>
            ) : (
              license.label
            )}
            .{' '}
          </>
        ) : (
          'No licence stated: ask the museum before you reuse it. '
        )}
        Cite it as:
      </p>
      <blockquote className="code-box">{cite}</blockquote>
      <label className="switch">
        <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />I will follow the licence and cite the source as above
      </label>
      <table className="download-table">
        <thead>
          <tr>
            <th scope="col">File</th>
            <th scope="col">Size</th>
            <th scope="col">For</th>
            <th scope="col">
              <span className="visually-hidden">Download</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>{object.model_format === 'ply' ? 'PLY, as reconstructed' : 'glTF binary (GLB), as published'}</td>
            <td>{formatBytes(object.file_size)}</td>
            <td>Viewers, Blender, game engines</td>
            <td>
              {off ? (
                <button type="button" className="btn btn-sm" disabled>
                  {object.model_format === 'ply' ? 'PLY' : 'GLB'}
                </button>
              ) : (
                <a className="btn btn-sm" href={`/api/v1/objects/${object.id}/download`} download>
                  {object.model_format === 'ply' ? 'PLY' : 'GLB'}
                </a>
              )}
            </td>
          </tr>
          <tr>
            <td>STL, in millimetres when the real size is known</td>
            <td>Made now</td>
            <td>3D printing</td>
            <td>
              <button type="button" className="btn btn-sm" onClick={() => props.onExport('stl')} disabled={off || !info || props.exporting !== null}>
                {props.exporting === 'stl' ? 'Preparing…' : 'STL'}
              </button>
            </td>
          </tr>
          <tr>
            <td>OBJ, in metres when the real size is known</td>
            <td>Made now</td>
            <td>CAD and modelling programs</td>
            <td>
              <button type="button" className="btn btn-sm" onClick={() => props.onExport('obj')} disabled={off || !info || props.exporting !== null}>
                {props.exporting === 'obj' ? 'Preparing…' : 'OBJ'}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <div className="dialog-actions">
        <button type="button" className="btn btn-ghost" onClick={props.onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}

/** The inputs of one group of record fields: the object's, or the scan's. */
function RecordInputs({ object, scan }: { object: CollectionObject; scan: boolean }) {
  return (
    <div className="field-grid">
      {RECORD_FIELDS.filter((field) => (field.group === 'scan') === scan).map((field) => (
        <div key={field.key} className={`field ${field.multiline ? 'field-wide' : ''}`}>
          <label htmlFor={`record-${field.key}`}>{field.label}</label>
          {field.multiline ? (
            <textarea id={`record-${field.key}`} name={`record-${field.key}`} className="textarea" rows={3} maxLength={field.max} defaultValue={object.record[field.key] ?? ''} />
          ) : (
            <input id={`record-${field.key}`} name={`record-${field.key}`} className="input" maxLength={field.max} defaultValue={object.record[field.key] ?? ''} />
          )}
          {field.hint ? <span className="hint">{field.hint}</span> : null}
        </div>
      ))}
    </div>
  );
}

/** Edits the title, the museum record, the licence and the text description in one dialog. */
export function EditObjectDialog(props: { object: CollectionObject; open: boolean; onClose: () => void; onSave: (patch: ObjectPatch) => Promise<void> }) {
  const { object } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const license = text('license') as LicenseKey | '';
    setBusy(true);
    setError('');
    try {
      await props.onSave({
        title: text('title'),
        description: text('description'),
        tags: text('tags')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        record: Object.fromEntries(RECORD_FIELDS.map((field) => [field.key, text(`record-${field.key}`)])),
        license: license || null,
        alt_text: text('alt_text') || null,
        ...(object.photo_count ? { photos_public: data.get('photos_public') === 'on' } : {}),
      });
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={props.open} onClose={props.onClose} label="Edit details" wide>
      <form className="edit-form" onSubmit={submit}>
        <h2>Edit details</h2>
        <fieldset>
          <legend>Basics</legend>
          <div className="field">
            <label htmlFor="edit-title">Title</label>
            <input id="edit-title" name="title" className="input" defaultValue={object.title} required maxLength={120} />
          </div>
          <div className="field">
            <label htmlFor="edit-description">Description</label>
            <textarea id="edit-description" name="description" className="textarea" defaultValue={object.description} maxLength={4000} rows={4} />
          </div>
          <div className="field">
            <label htmlFor="edit-tags">Tags</label>
            <input id="edit-tags" name="tags" className="input" defaultValue={object.tags.join(', ')} />
            <span className="hint">Separate tags with commas.</span>
          </div>
        </fieldset>
        <fieldset>
          <legend>Museum record</legend>
          <RecordInputs object={object} scan={false} />
        </fieldset>
        <fieldset>
          <legend>About the scan</legend>
          <RecordInputs object={object} scan />
        </fieldset>
        <fieldset>
          <legend>Rights and access</legend>
          <div className="field">
            <label htmlFor="edit-license">Licence</label>
            <select id="edit-license" name="license" className="select" defaultValue={object.license ?? ''}>
              <option value="">Not stated</option>
              {(Object.keys(LICENSES) as LicenseKey[]).map((key) => (
                <option key={key} value={key}>
                  {LICENSES[key].label}
                </option>
              ))}
            </select>
            <span className="hint">With an open licence, visitors can download the model as GLB, STL or OBJ.</span>
          </div>
          <div className="field">
            <label htmlFor="edit-alt">Text description</label>
            <textarea id="edit-alt" name="alt_text" className="textarea" rows={2} maxLength={1000} defaultValue={object.alt_text ?? ''} />
            <span className="hint">One or two sentences on what the model shows, read out to screen-reader users.</span>
          </div>
          {object.photo_count ? (
            <label className="switch">
              <input type="checkbox" name="photos_public" defaultChecked={object.photos_public} />
              Show the {object.photo_count} photos to visitors
            </label>
          ) : null}
        </fieldset>
        {error ? <Notice kind="danger">{error}</Notice> : null}
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="btn" disabled={busy}>
            Save changes
          </button>
        </div>
      </form>
    </Dialog>
  );
}

// ---------- Notes ----------

export interface DraftPin {
  position: [number, number, number];
  normal: [number, number, number];
}

export type NoteFilter = NoteCategory | 'all';

function NoteFieldset({ note, idPrefix }: { note?: Pick<Annotation, 'title' | 'text' | 'category' | 'severity'>; idPrefix: string }) {
  const [category, setCategory] = useState<NoteCategory>(note?.category ?? 'note');
  return (
    <>
      <div className="field">
        <label htmlFor={`${idPrefix}-title`}>Title</label>
        <input id={`${idPrefix}-title`} name="title" className="input" defaultValue={note?.title} required maxLength={80} autoFocus />
      </div>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor={`${idPrefix}-category`}>Category</label>
          <select id={`${idPrefix}-category`} name="category" className="select" value={category} onChange={(event) => setCategory(event.target.value as NoteCategory)}>
            {NOTE_CATEGORIES.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        {category === 'damage' ? (
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor={`${idPrefix}-severity`}>Severity</label>
            <select id={`${idPrefix}-severity`} name="severity" className="select" defaultValue={note?.severity ?? 'slight'}>
              {SEVERITIES.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>
      <div className="field">
        <label htmlFor={`${idPrefix}-text`}>Note</label>
        <textarea id={`${idPrefix}-text`} name="text" className="textarea" defaultValue={note?.text} maxLength={2000} rows={3} />
      </div>
    </>
  );
}

function readNote(form: HTMLFormElement): NoteFields {
  const data = new FormData(form);
  const category = String(data.get('category') ?? 'note') as NoteCategory;
  return {
    title: String(data.get('title') ?? ''),
    text: String(data.get('text') ?? ''),
    category,
    severity: category === 'damage' ? (String(data.get('severity') ?? 'slight') as Severity) : null,
  };
}

export function NotesPanel(props: {
  annotations: Annotation[];
  activeId: string | null;
  curator: boolean;
  placing: boolean;
  draft: DraftPin | null;
  touring: boolean;
  filter: NoteFilter;
  onFilter: (filter: NoteFilter) => void;
  onSelect: (id: string) => void;
  onStartPlacing: () => void;
  onSaveDraft: (note: NoteFields) => Promise<void>;
  onCancelDraft: () => void;
  onUpdate: (id: number, note: NoteFields) => Promise<void>;
  onDelete: (id: number) => void;
  onTour: () => void;
  onReport: () => void;
}) {
  const { annotations, activeId, curator, draft, filter } = props;
  const [editingId, setEditingId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef<HTMLOListElement>(null);
  const counts = new Map<NoteCategory, number>();
  for (const note of annotations) counts.set(note.category, (counts.get(note.category) ?? 0) + 1);
  const shown = filter === 'all' ? annotations : annotations.filter((note) => note.category === filter);

  useEffect(() => {
    if (!activeId) return;
    listRef.current?.querySelector(`[data-id="${CSS.escape(activeId)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [activeId]);

  async function run(event: FormEvent<HTMLFormElement>, action: (note: NoteFields) => Promise<void>) {
    event.preventDefault();
    const note = readNote(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await action(note);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="row row-between">
        <p className="muted" style={{ fontSize: 14 }}>
          {annotations.length ? `${annotations.length} ${annotations.length === 1 ? 'note' : 'notes'} on this object` : 'No notes yet.'}
        </p>
        <div className="row">
          {annotations.length > 1 ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={props.onTour}>
              <Icon name={props.touring ? 'pause' : 'play'} /> {props.touring ? 'Stop tour' : 'Tour'}
            </button>
          ) : null}
          {curator && !draft ? (
            <button type="button" className="btn btn-sm" onClick={props.onStartPlacing} aria-pressed={props.placing}>
              <Icon name="plus" /> Add note
            </button>
          ) : null}
        </div>
      </div>

      {counts.size > 1 ? (
        <div className="chips" role="group" aria-label="Show notes of one category">
          <button type="button" className="chip" aria-pressed={filter === 'all'} onClick={() => props.onFilter('all')}>
            All <span className="count">{annotations.length}</span>
          </button>
          {NOTE_CATEGORIES.filter((c) => counts.has(c.key)).map((c) => (
            <button key={c.key} type="button" className="chip" aria-pressed={filter === c.key} onClick={() => props.onFilter(filter === c.key ? 'all' : c.key)}>
              <span className="kind-dot" data-kind={c.key} /> {c.plural} <span className="count">{counts.get(c.key)}</span>
            </button>
          ))}
        </div>
      ) : null}

      {props.placing && !draft ? <Notice>Click the model where the note belongs. Press Escape to stop.</Notice> : null}

      {draft ? (
        <form className="card-panel" style={{ padding: 20, gap: 14 }} onSubmit={(event) => run(event, props.onSaveDraft)}>
          <strong>New note</strong>
          <NoteFieldset idPrefix="note" />
          {error ? <Notice kind="danger">{error}</Notice> : null}
          <div className="row">
            <button type="submit" className="btn btn-sm" disabled={busy}>
              Save note
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={props.onCancelDraft}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      <ol className="list" ref={listRef}>
        {shown.map((annotation) => {
          const id = String(annotation.id);
          const number = annotations.indexOf(annotation) + 1;
          if (editingId === annotation.id) {
            return (
              <li key={id} className="list-item" style={{ display: 'block' }}>
                <form
                  className="group"
                  onSubmit={(event) =>
                    run(event, async (note) => {
                      await props.onUpdate(annotation.id, note);
                      setEditingId(null);
                    })
                  }
                >
                  <NoteFieldset idPrefix={`edit-note-${id}`} note={annotation} />
                  {error ? <Notice kind="danger">{error}</Notice> : null}
                  <div className="row">
                    <button type="submit" className="btn btn-sm" disabled={busy}>
                      Save
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditingId(null)}>
                      Cancel
                    </button>
                  </div>
                </form>
              </li>
            );
          }
          return (
            <li key={id} className="list-item" data-id={id} data-active={activeId === id || undefined}>
              <span className="num" data-kind={annotation.category}>
                {number}
              </span>
              <button type="button" className="list-main" onClick={() => props.onSelect(id)}>
                <span className="note-kind" data-kind={annotation.category}>
                  {categoryLabel(annotation.category)}
                  {annotation.severity ? ` · ${severityLabel(annotation.severity)}` : ''}
                </span>
                <h4>{annotation.title}</h4>
                {annotation.text ? <p>{annotation.text}</p> : null}
                <span className="muted" style={{ fontSize: 12 }}>
                  {annotation.author ?? 'Curator'} · {formatRelative(annotation.created_at)}
                </span>
              </button>
              {curator ? (
                <div className="row" style={{ gap: 0 }}>
                  <button type="button" className="icon-btn" style={{ width: 34, height: 34 }} aria-label={`Edit note ${number}`} onClick={() => setEditingId(annotation.id)}>
                    <Icon name="pencil" />
                  </button>
                  <button type="button" className="icon-btn" style={{ width: 34, height: 34 }} aria-label={`Delete note ${number}`} onClick={() => props.onDelete(annotation.id)}>
                    <Icon name="trash" />
                  </button>
                </div>
              ) : (
                <span />
              )}
            </li>
          );
        })}
      </ol>

      {annotations.length ? (
        <button type="button" className="btn btn-sm btn-ghost" style={{ justifySelf: 'start' }} onClick={props.onReport}>
          <Icon name="file" /> Condition report
        </button>
      ) : null}
    </>
  );
}

// ---------- View ----------

/** Directions from the model's centre towards the camera. North is -Z, up is +Y. */
export const VIEW_PRESETS: { label: string; hint: string; direction: Vec3 }[] = [
  { label: 'Top', hint: 'Look straight down, north up', direction: [0, 1, 1e-4] },
  { label: 'Bottom', hint: 'Look straight up from below', direction: [0, -1, 1e-4] },
  { label: 'Front', hint: 'From the south, looking north', direction: [0, 0, 1] },
  { label: 'Back', hint: 'From the north, looking south', direction: [0, 0, -1] },
  { label: 'Left', hint: 'From the west, looking east', direction: [-1, 0, 0] },
  { label: 'Right', hint: 'From the east, looking west', direction: [1, 0, 0] },
];

export interface CameraSettings {
  projection: Projection;
  fov: number;
  navigation: Navigation;
  /** Fly speed as a power of two: 0 is the default speed. */
  speed: number;
  locked: boolean;
}

const NAVIGATION_LABELS: Record<Navigation, string> = { orbit: 'Orbit', fly: 'Fly', helicopter: 'Helicopter', earth: 'Earth' };

export const DEFAULT_CAMERA: CameraSettings = { projection: 'perspective', fov: 45, navigation: 'orbit', speed: 0, locked: false };

export function ViewPanel(props: {
  settings: CameraSettings;
  disabled: boolean;
  gamepad: boolean;
  onChange: (next: CameraSettings) => void;
  onPreset: (direction: Vec3) => void;
  onWhole: () => void;
  children?: ReactNode;
}) {
  const { settings, disabled } = props;
  const set = (patch: Partial<CameraSettings>) => props.onChange({ ...settings, ...patch });
  const flying = settings.navigation === 'fly' || settings.navigation === 'helicopter';
  return (
    <>
      <Section
        title="Look from"
        action={
          <button type="button" className="btn btn-sm btn-ghost" onClick={props.onWhole} disabled={disabled}>
            <Icon name="maximize" /> Whole model
          </button>
        }
      >
        <div className="mode-grid view-presets" role="group" aria-label="Look from">
          {VIEW_PRESETS.map((preset) => (
            <button key={preset.label} type="button" className="mode" onClick={() => props.onPreset(preset.direction)} disabled={disabled}>
              <strong>{preset.label}</strong>
              <span className="muted small">{preset.hint}</span>
            </button>
          ))}
        </div>
      </Section>
      <Section title="Camera">
        <div className="segmented" role="group" aria-label="Projection">
          {(['perspective', 'orthographic'] as Projection[]).map((projection) => (
            <button
              key={projection}
              type="button"
              aria-pressed={settings.projection === projection && !(flying && projection === 'orthographic')}
              onClick={() => set({ projection })}
              disabled={disabled || (flying && projection === 'orthographic')}
            >
              {projection === 'perspective' ? 'Perspective' : 'Orthographic'}
            </button>
          ))}
        </div>
        <p className="muted small">
          {settings.projection === 'orthographic' && !flying
            ? 'Orthographic: no perspective, so parallel edges stay parallel and sizes compare across the view, as in a drawing.'
            : 'Perspective: as the eye or a camera sees.'}
          {flying ? ' Flying always uses perspective.' : ''}
        </p>
        <div className="field">
          <label htmlFor="camera-fov">
            Field of view <output htmlFor="camera-fov">{Math.round(settings.fov)}°</output>
          </label>
          <input id="camera-fov" className="range" type="range" min={20} max={100} step={1} value={settings.fov} onChange={(event) => set({ fov: Number(event.target.value) })} disabled={disabled} />
        </div>
        <label className="switch">
          <input type="checkbox" checked={settings.locked} onChange={(event) => set({ locked: event.target.checked })} disabled={disabled} />
          Lock the view
        </label>
      </Section>
      <Section title="Move">
        <div className="segmented" role="group" aria-label="Navigation">
          {(Object.keys(NAVIGATION_LABELS) as Navigation[]).map((navigation) => (
            <button key={navigation} type="button" aria-pressed={settings.navigation === navigation} onClick={() => set({ navigation })} disabled={disabled}>
              {NAVIGATION_LABELS[navigation]}
            </button>
          ))}
        </div>
        {flying ? (
          <>
            <p className="muted small">
              W A S D or the arrow keys move{settings.navigation === 'helicopter' ? ' level with the ground' : ''}, Q and E go down and up, drag to look around. Hold Shift to go faster.
            </p>
            <div className="field">
              <label htmlFor="fly-speed">
                Speed <output htmlFor="fly-speed">×{(2 ** settings.speed).toFixed(settings.speed < 0 ? 2 : 1)}</output>
              </label>
              <input id="fly-speed" className="range" type="range" min={-4} max={4} step={0.5} value={settings.speed} onChange={(event) => set({ speed: Number(event.target.value) })} disabled={disabled} />
            </div>
          </>
        ) : settings.navigation === 'earth' ? (
          <p className="muted small">Drag to slide over the ground, right-drag to turn, scroll to zoom towards the pointer.</p>
        ) : (
          <p className="muted small">Drag to turn around the model, right-drag or two fingers to pan, scroll or pinch to zoom.</p>
        )}
        <p className="muted small">
          {props.gamepad
            ? flying
              ? 'Game controller: the left stick moves, the right stick looks, the triggers go down and up.'
              : 'Game controller: the left stick turns, the right stick zooms.'
            : 'A game controller works too: press any of its buttons.'}
        </p>
      </Section>
      {props.children}
    </>
  );
}

/** Where the photos were taken: their cameras drawn in the view, and a way to look through them. */
export function PhotosSection(props: { count: number; shown: boolean; disabled: boolean; onShow: (shown: boolean) => void; onOpen: () => void }) {
  return (
    <Section title="Photos in place">
      <p className="muted small">
        {props.count} {props.count === 1 ? 'photo has' : 'photos have'} a known camera position. Look through one to compare the photo with the model; click a camera in the view to open its photo.
      </p>
      <label className="switch">
        <input type="checkbox" checked={props.shown} onChange={(event) => props.onShow(event.target.checked)} disabled={props.disabled} />
        Show where they were taken
      </label>
      <button type="button" className="btn btn-sm" onClick={props.onOpen} disabled={props.disabled}>
        <Icon name="camera" /> Look through the photos
      </button>
    </Section>
  );
}

export interface CameraPath {
  views: ViewState[];
  /** Seconds for the whole path. */
  seconds: number;
  loop: boolean;
}

/**
 * A camera path: views kept one by one, played as a smooth flight through them, scrubbed with a
 * slider, or saved as a video.
 */
export function CameraPathSection(props: {
  viewer: Viewer | null;
  path: CameraPath;
  disabled: boolean;
  onChange: (next: CameraPath) => void;
  onRecord: () => Promise<void>;
}) {
  const { viewer, path, disabled } = props;
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const scrub = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!viewer) return;
    return viewer.on('path-progress', ({ t, playing: on }) => {
      if (scrub.current) scrub.current.value = String(t);
      setPlaying(on);
    });
  }, [viewer]);
  const enough = path.views.length >= 2;
  const set = (patch: Partial<CameraPath>) => props.onChange({ ...path, ...patch });

  async function record() {
    setRecording(true);
    try {
      await props.onRecord();
    } finally {
      setRecording(false);
    }
  }

  return (
    <Section title="Camera path">
      <p className="muted small">Keep views one by one; the camera then flies through them in order.</p>
      <div className="row">
        <button type="button" className="btn btn-sm" onClick={() => viewer && set({ views: [...path.views, viewer.getView()] })} disabled={disabled || !viewer}>
          <Icon name="plus" /> Keep this view
        </button>
        {playing ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => viewer?.stopCameraPath()}>
            <Icon name="pause" /> Stop
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => viewer?.playCameraPath(path.views, { duration: path.seconds * 1000, loop: path.loop, at: Number(scrub.current?.value ?? 0) % 1 })}
            disabled={disabled || !enough}
          >
            <Icon name="play" /> Play
          </button>
        )}
      </div>
      {path.views.length ? (
        <ol className="list">
          {path.views.map((view, index) => (
            <li key={index} className="list-item">
              <span className="num">{index + 1}</span>
              <span>View {index + 1}</span>
              <div className="row">
                <button type="button" className="icon-btn" style={{ width: 34, height: 34 }} aria-label={`Go to view ${index + 1}`} title="Go to" onClick={() => viewer?.setView(view)}>
                  <Icon name="search" />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 34, height: 34 }}
                  aria-label={`Remove view ${index + 1}`}
                  title="Remove"
                  onClick={() => set({ views: path.views.filter((_, i) => i !== index) })}
                >
                  <Icon name="trash" />
                </button>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      {enough ? (
        <>
          <div className="field">
            <label htmlFor="path-time">Along the path</label>
            <input
              id="path-time"
              ref={scrub}
              className="range"
              type="range"
              min={0}
              max={1}
              step={0.001}
              defaultValue={0}
              onChange={(event) => {
                viewer?.stopCameraPath();
                viewer?.setView(cameraPathView(path.views, Number(event.target.value)), { animate: false });
              }}
              disabled={disabled}
            />
          </div>
          <div className="field">
            <label htmlFor="path-seconds">
              Length <output htmlFor="path-seconds">{path.seconds} s</output>
            </label>
            <input id="path-seconds" className="range" type="range" min={2} max={60} step={1} value={path.seconds} onChange={(event) => set({ seconds: Number(event.target.value) })} disabled={disabled} />
          </div>
          <label className="switch">
            <input type="checkbox" checked={path.loop} onChange={(event) => set({ loop: event.target.checked })} disabled={disabled} />
            Loop
          </label>
          <button type="button" className="btn btn-sm btn-ghost" onClick={record} disabled={disabled || recording || playing}>
            <Icon name="camera" /> {recording ? 'Recording…' : 'Save as video'}
          </button>
        </>
      ) : null}
    </Section>
  );
}

// ---------- Measure ----------

export type MeasureExport = 'csv' | 'geojson' | 'dxf';

const KIND_ICONS: Record<MeasureKind, IconName> = {
  distance: 'ruler',
  path: 'trend',
  height: 'chart',
  angle: 'aperture',
  area: 'grid',
  circle: 'sphere',
  point: 'pin',
  azimuth: 'compass',
  profile: 'columns',
};

export function MeasurePanel(props: {
  measurements: Measurement[];
  active: boolean;
  kind: MeasureKind;
  /** Points of the measurement in progress. */
  progress: number;
  labels: boolean;
  units: Units;
  /** The model's bounding box in model units, for setting the real size from its height. */
  size: Vec3 | null;
  onKind: (kind: MeasureKind) => void;
  onUnit: (unit: LengthUnit) => void;
  onLabels: (show: boolean) => void;
  /** Curators only: saves metres per model unit, or null to forget the real size. */
  onScale?: (scale: number | null) => Promise<void>;
  onStart: () => void;
  onFinish: () => void;
  onUndo: () => void;
  onClear: () => void;
  onFocus: (id: string) => void;
  onRemove: (id: string) => void;
  onExport: (format: MeasureExport) => void;
  /** The cross-section of each 'profile' measurement, by id. */
  profiles: Record<string, ProfileSegment[]>;
  onExportProfile: (id: string, format: 'csv' | 'dxf') => void;
}) {
  const { measurements, units, kind, progress } = props;
  const latest = measurements.at(-1);
  const tool = MEASURE_KINDS.find((k) => k.value === kind) ?? MEASURE_KINDS[0];
  const byHand = !Number.isFinite(POINTS_NEEDED[kind]);
  const label = (m: Measurement) => (m.kind === 'path' ? formatResult(m.results[0], units) : measurementLabel(m, units));
  return (
    <>
      <div className="mode-grid" role="group" aria-label="What to measure">
        {MEASURE_KINDS.map((k) => (
          <button key={k.value} type="button" className="mode" aria-pressed={kind === k.value} title={k.hint} onClick={() => props.onKind(k.value)}>
            <Icon name={KIND_ICONS[k.value]} />
            {k.label}
          </button>
        ))}
      </div>
      <div className="row row-between">
        <button type="button" className="btn btn-sm" onClick={props.onStart} aria-pressed={props.active}>
          <Icon name="ruler" /> {props.active ? 'Measuring…' : 'Start measuring'}
        </button>
        <div className="row">
          {byHand && props.active ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={props.onFinish} disabled={progress < MIN_POINTS[kind]}>
              <Icon name="check" /> Finish
            </button>
          ) : null}
          <button type="button" className="btn btn-sm btn-ghost" onClick={props.onUndo} disabled={!measurements.length && !progress}>
            <Icon name="undo" /> Undo
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={props.onClear} disabled={!measurements.length}>
            Clear
          </button>
        </div>
      </div>
      <p className="muted" style={{ fontSize: 14 }}>
        {tool.hint} {progress ? `${progress} ${progress === 1 ? 'point' : 'points'} so far. ` : ''}Escape stops.
      </p>
      <div className="segmented" role="group" aria-label="Length unit">
        {LENGTH_UNITS.map((u) => (
          <button key={u.value} type="button" aria-pressed={units.unit === u.value} onClick={() => props.onUnit(u.value)}>
            {u.label}
          </button>
        ))}
      </div>
      {units.scale === null ? (
        <Notice>
          This scan has no real size yet, so lengths are in model units.{' '}
          {props.onScale ? 'Measure something whose length you know and set the real size below.' : 'A curator can set it from one known length.'}
        </Notice>
      ) : null}
      <div aria-live="polite" className="visually-hidden">
        {latest ? `Measured ${label(latest)}` : ''}
      </div>
      <ol className="list">
        {measurements.map((m, index) => (
          <li key={m.id} className="list-item">
            <span className="num">{index + 1}</span>
            <div className="measure-body">
              <span className="muted small">{MEASURE_KINDS.find((k) => k.value === m.kind)?.label}</span>
              <span className="measure-value">{label(m)}</span>
              {m.results.length > 1 ? (
                <dl className="measure-details">
                  {m.results.slice(1).map((r) => (
                    <div key={r.name}>
                      <dt>{r.name}</dt>
                      <dd>{formatResult(r, units)}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {m.kind === 'profile' ? (
                <ProfileChart segments={props.profiles[m.id] ?? []} units={units} label={`Profile ${index + 1}`} onExport={(format) => props.onExportProfile(m.id, format)} />
              ) : null}
            </div>
            <div className="row">
              <button type="button" className="icon-btn" style={{ width: 34, height: 34 }} aria-label={`Show measurement ${index + 1}`} title="Show" onClick={() => props.onFocus(m.id)}>
                <Icon name="search" />
              </button>
              <button type="button" className="icon-btn" style={{ width: 34, height: 34 }} aria-label={`Delete measurement ${index + 1}`} title="Delete" onClick={() => props.onRemove(m.id)}>
                <Icon name="trash" />
              </button>
            </div>
          </li>
        ))}
      </ol>
      <label className="switch">
        <input type="checkbox" checked={props.labels} onChange={(event) => props.onLabels(event.target.checked)} />
        Show labels on the model
      </label>
      {measurements.length ? (
        <div className="row" role="group" aria-label="Save the measurements">
          <span className="muted small">Save as</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => props.onExport('csv')} title="A table for spreadsheets">
            <Icon name="download" /> CSV
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => props.onExport('geojson')} title="Points, lines and areas for GIS programs">
            GeoJSON
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => props.onExport('dxf')} title="A drawing for CAD programs">
            DXF
          </button>
        </div>
      ) : null}
      {props.onScale ? <RealSizeForm measurements={measurements} units={units} size={props.size} onScale={props.onScale} /> : null}
    </>
  );
}

/**
 * A cross-section drawn to scale: distance along the line across, height up, both in the same
 * units so slopes look as steep as they are.
 */
function ProfileChart(props: { segments: ProfileSegment[]; units: Units; label: string; onExport: (format: 'csv' | 'dxf') => void }) {
  const bounds = profileBounds(props.segments);
  if (!bounds) return <p className="muted small">The line misses the surface.</p>;
  const width = Math.max(bounds.t1 - bounds.t0, 1e-9);
  const height = Math.max(bounds.y1 - bounds.y0, width / 50); // a flat profile still gets a visible band
  const pad = width * 0.04;
  const length = (value: number) => formatQuantity(value, 'length', props.units);
  // y is flipped: SVG grows down, heights grow up.
  const path = props.segments.map((s) => `M${s.t0 - bounds.t0} ${bounds.y1 - s.y0}L${s.t1 - bounds.t0} ${bounds.y1 - s.y1}`).join('');
  return (
    <figure className="profile">
      <svg
        role="img"
        aria-label={`${props.label}: ${length(bounds.t1 - bounds.t0)} long, heights from ${length(bounds.y0)} to ${length(bounds.y1)}`}
        viewBox={`${-pad} ${-pad - (height - (bounds.y1 - bounds.y0)) / 2} ${width + 2 * pad} ${height + 2 * pad}`}
        preserveAspectRatio="xMidYMid meet"
      >
        <path d={path} vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="row row-between">
        <span className="muted small">
          {length(bounds.t1 - bounds.t0)} across · {length(bounds.y1 - bounds.y0)} high
        </span>
        <span className="row">
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => props.onExport('csv')} title="Distance and height, for spreadsheets" aria-label={`Save ${props.label.toLowerCase()} as CSV`}>
            <Icon name="download" /> CSV
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => props.onExport('dxf')} title="The section as a CAD drawing" aria-label={`Save ${props.label.toLowerCase()} as DXF`}>
            DXF
          </button>
        </span>
      </figcaption>
    </figure>
  );
}

/**
 * Sets the real size from one known length: a measurement across a scale bar, a label or a tile,
 * or the object's height. Scans come out of photogrammetry in arbitrary units until then.
 */
function RealSizeForm(props: { measurements: Measurement[]; units: Units; size: Vec3 | null; onScale: (scale: number | null) => Promise<void> }) {
  const { measurements, units, size } = props;
  const latest = measurements.filter((m) => m.results[0]?.quantity === 'length').at(-1);
  const [source, setSource] = useState('');
  const [real, setReal] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const chosen = source || latest?.id || (size ? 'height' : '');
  const length = (value: number) => formatQuantity(value, 'length', units);

  async function save(scale: number | null) {
    setBusy(true);
    try {
      await props.onScale(scale);
      setReal('');
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The real size could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const modelLength = chosen === 'height' ? size?.[1] : measurements.find((m) => m.id === chosen)?.results[0]?.value;
    const metres = parseLength(real);
    const scale = modelLength === undefined || metres === null ? null : scaleFromKnownLength(modelLength, metres);
    if (scale === null) {
      setError('Type the real length with its unit, such as 30 cm, 450 mm or 1.2 m.');
      return;
    }
    void save(scale);
  }

  return (
    <form className="group" onSubmit={submit}>
      <h3 className="group-title">Real size</h3>
      <p className="muted small">
        {units.scale === null ? 'Not set yet.' : `Set: 1 model unit is ${formatQuantity(1, 'length', { ...units, unit: 'auto' })}.`} Measure something whose length you know, such as a scale bar, then type its real length.
      </p>
      <div className="field-grid">
        <div className="field">
          <label htmlFor="real-size-from">Known length</label>
          <select id="real-size-from" className="select" value={chosen} onChange={(event) => setSource(event.target.value)} disabled={!measurements.length && !size}>
            {measurements.map((m, index) =>
              m.results[0]?.quantity === 'length' ? (
                <option key={m.id} value={m.id}>
                  Measurement {index + 1} ({length(m.results[0].value)})
                </option>
              ) : null,
            )}
            {size ? <option value="height">The object's height ({length(size[1])})</option> : null}
          </select>
        </div>
        <div className="field">
          <label htmlFor="real-size-value">Is really</label>
          <input id="real-size-value" className="input" value={real} onChange={(event) => setReal(event.target.value)} placeholder="30 cm" inputMode="decimal" autoComplete="off" />
        </div>
      </div>
      {error ? <Notice kind="danger">{error}</Notice> : null}
      <div className="row">
        <button type="submit" className="btn btn-sm" disabled={busy || !chosen || !real.trim()}>
          <Icon name="ruler" /> Set real size
        </button>
        {units.scale !== null ? (
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void save(null)}>
            Forget real size
          </button>
        ) : null}
      </div>
    </form>
  );
}

// ---------- Light ----------

const ENVIRONMENTS: { value: EnvironmentName; label: string }[] = [
  { value: 'studio', label: 'Studio' },
  { value: 'outdoor', label: 'Outdoor' },
  { value: 'room', label: 'Room' },
  { value: 'none', label: 'Key only' },
];

function Slider(props: { id: string; label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; onChange: (v: number) => void }) {
  return (
    <div className="slider-row">
      <div className="row row-between">
        <label htmlFor={props.id}>{props.label}</label>
        <output htmlFor={props.id}>{props.format(props.value)}</output>
      </div>
      <input
        id={props.id}
        className="range"
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={(event) => props.onChange(Number(event.target.value))}
      />
    </div>
  );
}

export function LightPanel(props: {
  backdrop: Backdrop;
  onBackdrop: (backdrop: Backdrop) => void;
  light: LightState;
  autoRotate: boolean;
  sweeping: boolean;
  onChange: (light: LightState) => void;
  onAutoRotate: (on: boolean) => void;
  onSweep: () => void;
}) {
  const { light } = props;
  const set = (patch: Partial<LightState>) => props.onChange({ ...light, ...patch });
  const raking = light.environment === 'none' && light.elevation <= 15;
  return (
    <>
      <div className="presets" role="group" aria-label="Lighting presets">
        <button type="button" className="preset" aria-pressed={!raking && light.environment === 'studio'} onClick={() => props.onChange({ ...DEFAULT_LIGHT, azimuth: light.azimuth })}>
          <Icon name="sun" />
          <strong>Studio</strong>
          <span>Soft, even light</span>
        </button>
        <button type="button" className="preset" aria-pressed={raking} onClick={() => props.onChange({ ...light, ...RAKING_LIGHT })}>
          <Icon name="raking" />
          <strong>Raking light</strong>
          <span>Low and from one side: reveals relief, tool marks and cracks</span>
        </button>
      </div>
      {raking ? (
        <button type="button" className="btn btn-sm btn-ghost" style={{ justifySelf: 'start' }} onClick={props.onSweep} aria-pressed={props.sweeping}>
          <Icon name={props.sweeping ? 'pause' : 'refresh'} /> {props.sweeping ? 'Stop sweep' : 'Sweep the light around'}
        </button>
      ) : null}
      <div className="group">
        <h3 className="group-title">Environment</h3>
        <div className="segmented" role="group" aria-label="Environment">
          {ENVIRONMENTS.map((env) => (
            <button key={env.value} type="button" aria-pressed={light.environment === env.value} onClick={() => set({ environment: env.value })}>
              {env.label}
            </button>
          ))}
        </div>
        {light.environment === 'studio' ? (
          <label className="switch">
            <input type="checkbox" checked={light.background} onChange={(event) => set({ background: event.target.checked })} />
            Show studio backdrop
          </label>
        ) : null}
        <div className="segmented" role="group" aria-label="Background">
          {BACKDROPS.map((item) => (
            <button key={item.value} type="button" aria-pressed={props.backdrop === item.value} onClick={() => props.onBackdrop(item.value)}>
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="group">
        <h3 className="group-title">Exposure and light</h3>
        <Slider id="exposure" label="Exposure" value={light.exposure} min={0.2} max={2.5} step={0.05} format={(v) => v.toFixed(2)} onChange={(exposure) => set({ exposure })} />
        <Slider id="intensity" label="Key light" value={light.intensity} min={0} max={5} step={0.1} format={(v) => v.toFixed(1)} onChange={(intensity) => set({ intensity })} />
        <Slider id="azimuth" label="Key light direction" value={light.azimuth} min={0} max={359} step={1} format={(v) => `${v}°`} onChange={(azimuth) => set({ azimuth })} />
        <Slider id="elevation" label="Key light height" value={light.elevation} min={2} max={88} step={1} format={(v) => `${v}°`} onChange={(elevation) => set({ elevation })} />
        <Slider id="shadow" label="Ground shadow" value={light.shadow} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(shadow) => set({ shadow })} />
      </div>
      <div className="group">
        <label className="switch">
          <input type="checkbox" checked={props.autoRotate} onChange={(event) => props.onAutoRotate(event.target.checked)} />
          Turn slowly
        </label>
        <button type="button" className="btn btn-sm btn-ghost" style={{ justifySelf: 'start' }} onClick={() => props.onChange(DEFAULT_LIGHT)}>
          <Icon name="reset" /> Reset lighting
        </button>
      </div>
    </>
  );
}

// ---------- Inspect ----------

export const RENDER_MODES: { mode: RenderMode; label: string; icon: IconName; hint: string }[] = [
  { mode: 'standard', label: 'Colour', icon: 'image', hint: 'The photographed colours and materials' },
  { mode: 'clay', label: 'Clay', icon: 'sphere', hint: 'Matte grey: the shape alone, without colour' },
  { mode: 'wireframe', label: 'Wireframe', icon: 'grid', hint: 'The triangles of the mesh' },
  { mode: 'normals', label: 'Normals', icon: 'compass', hint: 'Coloured by the direction each surface faces' },
  { mode: 'elevation', label: 'Elevation', icon: 'layers', hint: 'Coloured by height, from violet low down to yellow high up' },
];

export type Backdrop = 'gradient' | 'black' | 'grey' | 'white';
export const BACKDROPS: { value: Backdrop; label: string }[] = [
  { value: 'gradient', label: 'Gradient' },
  { value: 'black', label: 'Black' },
  { value: 'grey', label: 'Grey' },
  { value: 'white', label: 'White' },
];

export function InspectPanel(props: {
  object: CollectionObject;
  info: ModelInfo | null;
  backend: RendererBackend | null;
  renderMode: RenderMode;
  dimensions: boolean;
  units: Units;
  onRenderMode: (mode: RenderMode) => void;
  onDimensions: (on: boolean) => void;
  inspecting: boolean;
  inspected: { point: InspectedPoint | null; held: boolean } | null;
  onInspect: () => void;
  clipBox: Required<ClipBoxOptions>;
  onClipBox: (next: Required<ClipBoxOptions>) => void;
  elevation: [number, number];
  onElevation: (range: [number, number]) => void;
  pointSize: number;
  onPointSize: (pixels: number) => void;
  pointShape: PointShape;
  onPointShape: (shape: PointShape) => void;
}) {
  const { info } = props;
  const stats = info?.stats;
  const points = Boolean(stats && stats.meshes === 0 && stats.points > 0);
  return (
    <>
      <Section title="Surface">
        <div className="mode-grid" role="group" aria-label="Render mode">
          {RENDER_MODES.map((item, index) => (
            <button
              key={item.mode}
              type="button"
              className="mode"
              aria-pressed={props.renderMode === item.mode}
              onClick={() => props.onRenderMode(item.mode)}
              disabled={!info || (points && item.mode !== 'standard' && item.mode !== 'elevation')}
              title={`${item.hint} (${index + 1})`}
            >
              <Icon name={item.icon} />
              {item.label}
            </button>
          ))}
        </div>
        <p className="muted small">
          {points && props.renderMode !== 'elevation' ? 'A point cloud is drawn with its own colours, or by height.' : RENDER_MODES.find((m) => m.mode === props.renderMode)?.hint}
        </p>
        {props.renderMode === 'elevation' && info ? <ElevationLegend info={info} range={props.elevation} units={props.units} onChange={props.onElevation} /> : null}
        {points ? (
          <>
            <Slider id="point-size" label="Point size" value={props.pointSize} min={1} max={10} step={1} format={(v) => `${v} px`} onChange={props.onPointSize} />
            <div className="segmented" role="group" aria-label="Point shape">
              {(['square', 'round'] as PointShape[]).map((shape) => (
                <button key={shape} type="button" aria-pressed={props.pointShape === shape} onClick={() => props.onPointShape(shape)} disabled={props.pointSize <= 1}>
                  {shape === 'square' ? 'Square' : 'Round'}
                </button>
              ))}
            </div>
          </>
        ) : null}
        <label className="switch">
          <input type="checkbox" checked={props.dimensions} onChange={(event) => props.onDimensions(event.target.checked)} disabled={!info} />
          Show overall dimensions
        </label>
      </Section>
      <Section title="Point">
        <button type="button" className="btn btn-sm" aria-pressed={props.inspecting} onClick={props.onInspect} disabled={!info || points}>
          <Icon name="scan" /> {props.inspecting ? 'Inspecting…' : 'Inspect a point'}
        </button>
        {props.inspecting ? <PointReadout inspected={props.inspected} units={props.units} /> : <p className="muted small">Read the position, direction and colour of any point of the surface.</p>}
      </Section>
      <Section title="Clip box">
        <label className="switch">
          <input type="checkbox" checked={props.clipBox.enabled} onChange={(event) => props.onClipBox({ ...props.clipBox, enabled: event.target.checked })} disabled={!info} />
          Clip to a box
        </label>
        {props.clipBox.enabled && info ? (
          <ClipBoxForm box={props.clipBox} size={info.size} units={props.units} onChange={props.onClipBox} />
        ) : (
          <p className="muted small">Show only part of the model, or cut a part away, to see inside it.</p>
        )}
      </Section>
      <Section title="Model">
        <dl className="facts">
          <div className="fact">
            <dt>Triangles</dt>
            <dd>{formatCount(info?.triangles)}</dd>
          </div>
          <div className="fact">
            <dt>Vertices</dt>
            <dd>{formatCount(stats?.vertices)}</dd>
          </div>
          <div className="fact">
            <dt>Meshes</dt>
            <dd>{stats ? stats.meshes + stats.points : '–'}</dd>
          </div>
          <div className="fact">
            <dt>Materials</dt>
            <dd>{stats?.materials ?? '–'}</dd>
          </div>
          <div className="fact">
            <dt>Textures</dt>
            <dd>{stats ? (stats.textures ? `${stats.textures} · up to ${stats.maxTextureSize} px` : 'None') : '–'}</dd>
          </div>
          <div className="fact">
            <dt>Colour</dt>
            <dd>{stats ? (stats.vertexColors ? 'Per vertex' : stats.textures ? 'Textures' : 'Material') : '–'}</dd>
          </div>
          <div className="fact">
            <dt>Bounding box</dt>
            <dd>{info ? info.size.map((v) => formatQuantity(v, 'length', props.units)).join(' × ') : '–'}</dd>
          </div>
          <div className="fact">
            <dt>Renderer</dt>
            <dd>{props.backend === 'webgpu' ? 'WebGPU' : props.backend === 'webgl2' ? 'WebGL 2' : '–'}</dd>
          </div>
        </dl>
        <p className="muted small">
          File: {formatBytes(props.object.file_size)}, {props.object.model_format === 'ply' ? 'PLY' : 'glTF binary'}.
        </p>
      </Section>
    </>
  );
}

/**
 * What the point inspector reads. Coordinates use the frame of the saved measurements: x east,
 * y north, z up, from the centre of the model.
 */
function PointReadout(props: { inspected: { point: InspectedPoint | null; held: boolean } | null; units: Units }) {
  const point = props.inspected?.point;
  const [copied, setCopied] = useState(false);
  if (!point) return <p className="muted small">Point at the surface. A click holds the point; another click lets it go.</p>;
  const [x, y, z] = point.world;
  const east = [x, -z, y]; // Y up, -Z north in the viewer; x east, y north, z up here
  const [nx, ny, nz] = point.normal;
  const length = (value: number) => formatQuantity(value, 'length', props.units);
  const k = props.units.scale ?? 1;
  const text = east.map((v) => (v * k).toFixed(4)).join(', ');
  const slope = Math.round((Math.acos(Math.min(1, Math.abs(ny))) * 180) / Math.PI);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // The browser refused; the numbers are on screen.
    }
  }
  return (
    <>
      <dl className="facts" aria-live="polite">
        {(['x (east)', 'y (north)', 'z (up)'] as const).map((name, i) => (
          <div key={name} className="fact">
            <dt>{name}</dt>
            <dd>{length(east[i])}</dd>
          </div>
        ))}
        <div className="fact">
          <dt>Faces</dt>
          <dd>
            {nx.toFixed(2)}, {(-nz).toFixed(2)}, {ny.toFixed(2)} · {slope}° from flat
          </dd>
        </div>
        <div className="fact">
          <dt>Colour</dt>
          <dd>
            {point.color ? (
              <span className="row">
                <span className="swatch" style={{ background: point.color }} aria-hidden="true" />
                {point.color}
              </span>
            ) : (
              'None'
            )}
          </dd>
        </div>
      </dl>
      <div className="row">
        <span className="muted small">{props.inspected?.held ? 'Held. Click again to let go.' : 'Click to hold this point.'}</span>
        <button type="button" className="btn btn-sm btn-ghost" onClick={copy} title={`x, y, z in ${props.units.scale === null ? 'model units' : 'metres'}`}>
          <Icon name="copy" /> {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </>
  );
}

const CLIP_AXES = [
  [0, 'Width', 'wide'],
  [2, 'Depth', 'deep'],
  [1, 'Height', 'high'],
] as const;

export const WHOLE_BOX: Required<ClipBoxOptions> = { enabled: false, from: [0, 0, 0], to: [1, 1, 1], keep: 'inside' };

/** The clip box's sides as two sliders per axis, and its size in real units. */
function ClipBoxForm(props: { box: Required<ClipBoxOptions>; size: Vec3; units: Units; onChange: (next: Required<ClipBoxOptions>) => void }) {
  const { box, size } = props;
  const side = (i: number) => Math.abs(box.to[i] - box.from[i]) * size[i];
  const set = (end: 'from' | 'to', i: number, value: number) => {
    const next = [...box[end]] as Vec3;
    next[i] = value;
    props.onChange({ ...box, [end]: next });
  };
  return (
    <>
      <div className="segmented" role="group" aria-label="Keep">
        {(['inside', 'outside'] as ClipKeep[]).map((keep) => (
          <button key={keep} type="button" aria-pressed={box.keep === keep} onClick={() => props.onChange({ ...box, keep })}>
            {keep === 'inside' ? 'Keep inside' : 'Cut away'}
          </button>
        ))}
      </div>
      {CLIP_AXES.map(([i, name]) => (
        <fieldset key={name} className="clip-axis">
          <legend className="small">
            {name} <span className="muted">{formatQuantity(side(i), 'length', props.units)}</span>
          </legend>
          {(['from', 'to'] as const).map((end) => (
            <input
              key={end}
              className="range"
              type="range"
              min={0}
              max={1}
              step={0.005}
              value={box[end][i]}
              aria-label={`${name}: ${end}`}
              onChange={(event) => set(end, i, Number(event.target.value))}
            />
          ))}
        </fieldset>
      ))}
      <p className="muted small" aria-live="polite">
        The box: {CLIP_AXES.map(([i, , word]) => `${formatQuantity(side(i), 'length', props.units)} ${word}`).join(' × ')}, {formatQuantity(side(0) * side(1) * side(2), 'volume', props.units)}.
      </p>
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => props.onChange({ ...WHOLE_BOX, enabled: true, keep: box.keep })}>
        <Icon name="reset" /> Whole model
      </button>
    </>
  );
}

/** The elevation colours as a bar with the heights they span, and where they start and end. */
function ElevationLegend(props: { info: ModelInfo; range: [number, number]; units: Units; onChange: (range: [number, number]) => void }) {
  const { info, range } = props;
  const bottom = info.center[1] - info.size[1] / 2;
  const height = (t: number) => formatQuantity(bottom + info.size[1] * t, 'length', props.units);
  return (
    <div className="elevation-legend">
      <div className="elevation-bar" style={{ background: `linear-gradient(to right, ${ELEVATION_COLORS.join(', ')})` }} aria-hidden="true" />
      <div className="row row-between muted small">
        <span>{height(range[0])}</span>
        <span>{height(range[1])}</span>
      </div>
      <input className="range" type="range" min={0} max={1} step={0.01} value={range[0]} aria-label="Elevation colours from" onChange={(event) => props.onChange([Number(event.target.value), range[1]])} />
      <input className="range" type="range" min={0} max={1} step={0.01} value={range[1]} aria-label="Elevation colours to" onChange={(event) => props.onChange([range[0], Number(event.target.value)])} />
    </div>
  );
}
