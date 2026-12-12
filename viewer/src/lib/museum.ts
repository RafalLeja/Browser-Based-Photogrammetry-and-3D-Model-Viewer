// The museum vocabulary of the app: record fields, licences, note categories and severities, and
// how to cite an object. Labels live here once, so every page says the same thing.
import type { Annotation, CollectionObject, LicenseKey, NoteCategory, RecordField, Severity } from '../api';

/** `max` is the API's limit for the field (ObjectRecord in backend/app/schemas/object.py). */
/** `group`: 'object' describes the thing itself, 'scan' the 3D record of it (who, how, where, under which identifier). */
export const RECORD_FIELDS: { key: RecordField; label: string; max: number; multiline?: boolean; hint?: string; group?: 'scan' }[] = [
  { key: 'accession_number', label: 'Accession number', max: 64, hint: 'The number in your collection register.' },
  { key: 'maker', label: 'Maker', max: 200 },
  { key: 'date', label: 'Date', max: 100, hint: 'Free text, such as “c. 1890” or “2nd century BC”.' },
  { key: 'place', label: 'Place or culture', max: 200 },
  { key: 'material', label: 'Material and technique', max: 200 },
  { key: 'credit_line', label: 'Credit line', max: 300 },
  { key: 'provenance', label: 'Provenance', max: 2000, multiline: true },
  { key: 'identifier', label: 'Persistent identifier', max: 200, hint: 'A DOI, ARK or Handle, such as 10.26301/abcd-1234.', group: 'scan' },
  { key: 'captured_by', label: 'Captured by', max: 300, hint: 'The people or team who photographed it.', group: 'scan' },
  { key: 'funded_by', label: 'Funded by', max: 300, group: 'scan' },
  { key: 'partners', label: 'Partners', max: 300, group: 'scan' },
  { key: 'rights_holder', label: 'Rights holder', max: 200, hint: 'The museum, site authority or person who holds the rights.', group: 'scan' },
  { key: 'coordinates', label: 'Location', max: 60, hint: 'Latitude, longitude, such as 51.1079, 17.0385. Leave it empty to keep the place private.', group: 'scan' },
  { key: 'scan_notes', label: 'Notes on the scan', max: 2000, multiline: true, hint: 'How it was captured and how accurate it is.', group: 'scan' },
];

/** A link for a persistent identifier: a DOI, ARK, Handle or web address; null for anything else. */
export function identifierUrl(identifier: string): string | null {
  const id = identifier.trim();
  if (/^https?:\/\//i.test(id)) return id;
  const doi = id.replace(/^doi:\s*/i, '');
  if (/^10\.\d{4,9}\/\S+$/.test(doi)) return `https://doi.org/${doi}`;
  if (/^ark:\/?\d+\/\S+$/i.test(id)) return `https://n2t.net/${id}`;
  if (/^hdl:\s*\S+\/\S+$/i.test(id)) return `https://hdl.handle.net/${id.replace(/^hdl:\s*/i, '')}`;
  return null;
}

/** "51.1079, 17.0385" as latitude and longitude; null unless both are numbers in range. */
export function parseCoordinates(text: string): [number, number] | null {
  const parts = text.split(/[,;\s]+/).filter(Boolean).map(Number);
  if (parts.length !== 2 || !parts.every(Number.isFinite)) return null;
  const [lat, lon] = parts;
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lat, lon] : null;
}

type Reusable = Pick<CollectionObject, 'record' | 'downloadable' | 'unit_scale' | 'alt_text'>;

/**
 * How ready a scan is for others to reuse, A (ready) to D, after the reuse score of open heritage
 * archives: what can be checked here, with what to add for a better grade.
 */
export function reuseGrade(object: Reusable): { grade: 'A' | 'B' | 'C' | 'D'; missing: string[] } {
  const r = object.record;
  const checks: [boolean, string][] = [
    [object.downloadable, 'an open licence'],
    [object.unit_scale !== null, 'the real size'],
    [Boolean(r.identifier), 'a persistent identifier'],
    [Boolean(r.maker || r.date || r.place || r.accession_number), 'the object record'],
    [Boolean(r.captured_by || r.credit_line), 'who captured it'],
    [Boolean(object.alt_text), 'a text description'],
  ];
  const missing = checks.filter(([met]) => !met).map(([, what]) => what);
  const met = checks.length - missing.length;
  return { grade: met === checks.length ? 'A' : met >= 4 ? 'B' : met >= 2 ? 'C' : 'D', missing };
}

export const LICENSES: Record<LicenseKey, { label: string; url: string | null; open: boolean }> = {
  cc0: { label: 'CC0 1.0 · Public domain', url: 'https://creativecommons.org/publicdomain/zero/1.0/', open: true },
  'cc-by': { label: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/', open: true },
  'cc-by-sa': { label: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/', open: true },
  'cc-by-nc': { label: 'CC BY-NC 4.0', url: 'https://creativecommons.org/licenses/by-nc/4.0/', open: true },
  'cc-by-nc-nd': { label: 'CC BY-NC-ND 4.0', url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/', open: true },
  'all-rights-reserved': { label: 'All rights reserved', url: null, open: false },
};

/** Short badge text: "CC0", "CC BY-NC", "©". */
export function licenseBadge(key: LicenseKey): string {
  if (key === 'all-rights-reserved') return '©';
  return LICENSES[key].label.split(' · ')[0].replace(/ [\d.]+$/, '');
}

export const NOTE_CATEGORIES: { key: NoteCategory; label: string; plural: string }[] = [
  { key: 'note', label: 'Note', plural: 'Notes' },
  { key: 'detail', label: 'Detail', plural: 'Details' },
  { key: 'inscription', label: 'Inscription', plural: 'Inscriptions' },
  { key: 'damage', label: 'Damage', plural: 'Damage' },
  { key: 'repair', label: 'Repair', plural: 'Repairs' },
];

export const categoryLabel = (key: NoteCategory): string => NOTE_CATEGORIES.find((c) => c.key === key)?.label ?? 'Note';

/** The severity scale of museum condition reports, from least to most serious. */
export const SEVERITIES: { key: Severity; label: string }[] = [
  { key: 'negligible', label: 'Negligible' },
  { key: 'slight', label: 'Slight' },
  { key: 'moderate', label: 'Moderate' },
  { key: 'marked', label: 'Marked' },
  { key: 'extreme', label: 'Extreme' },
];

export const severityLabel = (key: Severity | null): string => SEVERITIES.find((s) => s.key === key)?.label ?? '';

type Citable = Pick<CollectionObject, 'id' | 'title' | 'record' | 'created_at'>;

/**
 * A citation in two forms: a sentence in the style of a museum or Chicago reference, and BibTeX.
 * Parts the record does not have are left out rather than guessed.
 */
export function citation(object: Citable, url: string, accessed = new Date()): { text: string; bibtex: string } {
  const { maker, date, accession_number: accession, credit_line: credit, captured_by: capturedBy, identifier } = object.record;
  const day = accessed.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const sentence = [maker, `“${object.title}”`, date, credit, accession].filter(Boolean).join(', ');
  const link = (identifier && identifierUrl(identifier)) || url; // a persistent identifier outlives the page address
  const text = `${sentence}. 3D model${capturedBy ? ` by ${capturedBy}` : ''}, Vitrine. ${link} (accessed ${day}).`;
  const doi = identifier && identifierUrl(identifier)?.match(/^https:\/\/doi\.org\/(.+)$/)?.[1];

  const year = date?.match(/\d{3,4}/)?.[0] ?? object.created_at.slice(0, 4);
  const escape = (value: string) => value.replace(/([{}\\&%$#_])/g, '\\$1');
  const fields: [string, string | undefined][] = [
    ['title', object.title],
    ['author', maker],
    ['year', year],
    ['note', ['3D model', capturedBy && `captured by ${capturedBy}`, accession && `accession number ${accession}`, credit].filter(Boolean).join('; ')],
    ['doi', doi],
    ['howpublished', `\\url{${link}}`],
    ['urldate', accessed.toISOString().slice(0, 10)],
  ];
  const body = fields
    .filter(([, value]) => value)
    .map(([key, value]) => `  ${key} = {${key === 'howpublished' ? value : escape(value!)}}`)
    .join(',\n');
  return { text, bibtex: `@misc{vitrine-${object.id},\n${body}\n}` };
}

/** What a condition report reads first: damage and repairs, then inscriptions, details and general notes. */
const REPORT_ORDER: NoteCategory[] = ['damage', 'repair', 'inscription', 'detail', 'note'];

/** Notes in report order; damage is sorted by severity, the most severe first. */
export function reportOrder(notes: Annotation[]): Annotation[] {
  const category = (key: NoteCategory) => REPORT_ORDER.indexOf(key);
  const severity = (note: Annotation) => (note.severity ? -SEVERITIES.findIndex((s) => s.key === note.severity) : 0);
  return [...notes].sort((a, b) => category(a.category) - category(b.category) || severity(a) - severity(b) || a.id - b.id);
}
