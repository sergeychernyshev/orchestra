import { cleanName } from './do';
import { midiToScore, pitchName } from './midi.js';
import { parsePart } from './public/js/score.js';
import { Part, Score, scoreDurationMs } from './scores';
import catalog from './instrument-catalog.json';
import percussion from './percussion-catalog.json';

/** Every instrument a part can be given to, for the menus on the conductor's page. */
export const INSTRUMENT_CHOICES: { id: string; name: string }[] = [...Object.entries(catalog), ...Object.entries(percussion)].map(
  ([id, { name }]) => ({ id, name }),
);
const CATALOGS = { instruments: INSTRUMENT_CHOICES.map((i) => i.id), percussion };

// MIDI files are tiny: a whole symphony is a few hundred kilobytes
const MAX_FILE_BYTES = 1_000_000;
// a piece saved from a hall is the same music written out as text, which takes more room
const MAX_SAVED_BYTES = 1_600_000;
const MAX_PARTS = 32;
const TITLE_LENGTH = 80;

export type UploadTrack = { number: number; name: string; instrument: string; notes: number; range: string; dropped: boolean };
/** What the conductor is shown before a piece is added: the tracks found and the instrument chosen for each. */
export type UploadPreview = {
  title: string;
  composer: string;
  bars: number;
  beatsPerBar: number;
  bpm: number;
  durationMs: number;
  tracks: UploadTrack[];
  warnings: string[];
};
export type UploadResult = { error: string; status: number } | { preview: UploadPreview; score: Score };

const parseJson = (value: unknown): unknown => {
  try {
    return typeof value === 'string' ? JSON.parse(value) : null;
  } catch {
    return null;
  }
};

type Choices = {
  title: string;
  composer: string | null;
  instruments: Record<number, string>;
  names: Record<number, string>;
  drop: number[];
};
type Fail = { error: string; status: number };
const NOT_SAVED = 'That file is not a piece saved from a concert hall.';
const bad = (error: string): Fail => ({ error, status: 400 });
const within = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

const PITCH = '[A-G][#b]?-?\\d';
const TOKEN = new RegExp(`^(?:\\||(?:r|${PITCH}(?:\\+${PITCH})*)(?::(?:\\d+(?:\\.\\d+)?|\\.\\d+))?)$`);
const MAX_LINES = 64;

/**
 * Reads a piece that was downloaded from a hall (or written by the importer) and is being brought into another.
 * The file comes from a stranger's disk, so nothing in it is trusted: every field is checked or rewritten.
 */
function readSaved(text: string, choices: Choices): UploadResult {
  const saved = parseJson(text) as Record<string, unknown> | null;
  if (!saved || typeof saved !== 'object' || !Array.isArray(saved.parts)) return bad(NOT_SAVED);
  if (!within(saved.bpm, 20, 400) || !within(saved.beatsPerBar, 1, 32) || !within(saved.bars, 1, 20_000)) return bad(NOT_SAVED);
  if (!Number.isInteger(saved.beatsPerBar) || !Number.isInteger(saved.bars)) return bad(NOT_SAVED);
  const totalBeats = saved.bars * saved.beatsPerBar;

  let tempo: Score['tempo'];
  if (saved.tempo !== undefined) {
    if (!Array.isArray(saved.tempo) || saved.tempo.length > 2_000) return bad(NOT_SAVED);
    tempo = [];
    for (const mark of saved.tempo as Record<string, unknown>[]) {
      const after = tempo.length ? tempo[tempo.length - 1].beat : -1;
      if (!mark || !within(mark.beat, 0, totalBeats) || mark.beat <= after || !within(mark.bpm, 20, 400)) return bad(NOT_SAVED);
      tempo.push({ beat: mark.beat, bpm: mark.bpm, ...(mark.ramp === true ? { ramp: true } : {}) });
    }
  }

  const parts: (Part & { notes: string | string[] })[] = [];
  const tracks: UploadTrack[] = [];
  for (const [index, part] of (saved.parts as Record<string, unknown>[]).entries()) {
    const number = index + 1;
    if (!part || typeof part !== 'object') return bad(NOT_SAVED);
    const lines = Array.isArray(part.notes) ? part.notes : [part.notes];
    if (lines.length === 0 || lines.length > MAX_LINES || lines.some((line) => typeof line !== 'string')) return bad(NOT_SAVED);
    const notes = (lines as string[]).map((line) => line.trim().split(/\s+/).join(' '));
    if (notes.some((line) => line.split(' ').some((token) => !TOKEN.test(token)))) return bad(NOT_SAVED);
    const { events, beats } = parsePart(notes) as { events: { midi: number }[]; beats: number };
    if (beats > totalBeats + 0.01) return bad(NOT_SAVED);
    const instrument = choices.instruments[number] ?? part.instrument;
    if (typeof instrument !== 'string' || !CATALOGS.instruments.includes(instrument)) {
      return bad(`That file asks for an instrument the orchestra does not have ("${cleanName(part.instrument) || '?'}").`);
    }
    const name = choices.names[number] || cleanName(part.name) || `Part ${number}`;
    const pitches = events.map((e) => e.midi).sort((a, b) => a - b);
    const dropped = choices.drop.includes(number) || pitches.length === 0;
    tracks.push({
      number,
      name,
      instrument,
      notes: pitches.length,
      range: pitches.length ? `${pitchName(pitches[0])}–${pitchName(pitches[pitches.length - 1])}` : '',
      dropped,
    });
    if (!dropped) parts.push({ id: `part-${number}`, name, instrument, notes: notes.length === 1 ? notes[0] : notes });
    if (tracks.length > 200) return bad(NOT_SAVED);
  }
  if (parts.length === 0) return bad(tracks.length ? 'Every part was left out.' : NOT_SAVED);
  if (parts.length > MAX_PARTS) return tooManyParts(parts.length);

  const credit = cleanName(saved.credit, 200);
  const title = choices.title || cleanName(saved.title, TITLE_LENGTH) || 'Untitled';
  const composer = choices.composer ?? cleanName(saved.composer, TITLE_LENGTH);
  const score: Score = {
    id: 'upload',
    title,
    composer,
    ...(credit ? { credit } : {}),
    bpm: saved.bpm,
    ...(tempo?.length ? { tempo } : {}),
    beatsPerBar: saved.beatsPerBar,
    bars: saved.bars,
    parts,
  };
  return {
    score,
    preview: {
      title,
      composer,
      bars: score.bars,
      beatsPerBar: score.beatsPerBar,
      bpm: score.bpm,
      durationMs: scoreDurationMs(score),
      tracks,
      warnings: [],
    },
  };
}

const tooManyParts = (count: number): Fail => ({
  error: `That is ${count} parts; an orchestra here has ${MAX_PARTS} at most. Leave some tracks out.`,
  status: 400,
});

/** What the conductor chose in the review: the form fields that go with a file, or with a piece being edited. */
function choicesFrom(form: FormData | null): Choices {
  const instruments: Record<number, string> = {};
  for (const [number, id] of Object.entries((parseJson(form?.get('instruments')) ?? {}) as object)) {
    if (CATALOGS.instruments.includes(id)) instruments[Number(number)] = id;
  }
  const names: Record<number, string> = {};
  for (const [number, name] of Object.entries((parseJson(form?.get('names')) ?? {}) as object)) {
    const cleaned = cleanName(name);
    if (cleaned) names[Number(number)] = cleaned;
  }
  const dropList = parseJson(form?.get('drop'));
  return {
    names,
    title: cleanName(form?.get('title'), TITLE_LENGTH),
    composer: form?.has('composer') ? cleanName(form.get('composer'), TITLE_LENGTH) : null,
    instruments,
    drop: Array.isArray(dropList) ? dropList.map(Number).filter(Number.isInteger) : [],
  };
}

/**
 * A piece already in the hall, as the review shows it; with a form post, the same piece with the changes in the
 * form applied (`title`, `composer`, `instruments`, `drop`, as for a new file).
 */
export async function reviseUpload(stored: string, request: Request | null): Promise<UploadResult> {
  let form: FormData | null = null;
  try {
    form = request ? await request.formData() : null;
  } catch {
    return bad('Expected a form with the changes.');
  }
  return readSaved(stored, choicesFrom(form));
}

/**
 * Converts the file in a form post into a score: a MIDI file, or a piece saved from a hall. Form fields: `file`;
 * optionally `title`, `composer`, `instruments` (JSON, track number -> instrument id) and `drop` (JSON, track
 * numbers to leave out).
 */
export async function convertUpload(request: Request): Promise<UploadResult> {
  const tooBig = { error: 'That file is too big for a MIDI file (the limit is 1 MB).', status: 413 };
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_SAVED_BYTES + 100_000) return tooBig;
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { error: 'Expected a form with a file.', status: 400 };
  }
  const file = form.get('file') as unknown;
  if (!(file instanceof File)) return { error: 'Choose a file first.', status: 400 };
  if (file.size > MAX_SAVED_BYTES) return tooBig;

  const choices = choicesFrom(form);
  const { composer, instruments, names, drop } = choices;
  const bytes = new Uint8Array(await file.arrayBuffer());

  // a saved piece is JSON, so it opens with a brace (after a byte-order mark or blank space, at most)
  const opening = new TextDecoder().decode(bytes.subarray(0, 64)).trimStart();
  if (opening.startsWith('{')) {
    return readSaved(new TextDecoder().decode(bytes), choices);
  }
  if (file.size > MAX_FILE_BYTES) return tooBig;
  const fromFileName = cleanName(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '), TITLE_LENGTH);
  const title = choices.title || fromFileName || 'Untitled';

  let converted;
  try {
    converted = midiToScore(bytes, { id: 'upload', title, composer: composer ?? '', instruments, names, drop }, CATALOGS);
  } catch (err) {
    // our own messages say what is wrong with the file; anything else is a file the reader could not get through
    const known = err instanceof Error && !(err instanceof RangeError) && !(err instanceof TypeError);
    return { error: known ? (err as Error).message : 'That file could not be read as a MIDI file.', status: 400 };
  }

  // track names come out of the file: treat them like any other text a stranger typed
  const score = converted.score as Score;
  for (const part of score.parts) part.name = cleanName(part.name) || 'Part';
  if (score.parts.length > MAX_PARTS) return tooManyParts(score.parts.length);

  const tracks: UploadTrack[] = (converted.summary as UploadTrack[]).map((t) => ({
    number: t.number,
    name: cleanName(t.name) || `Track ${t.number}`,
    instrument: t.instrument,
    notes: t.notes,
    range: t.range,
    dropped: Boolean(t.dropped),
  }));
  return {
    score,
    preview: {
      title,
      composer: composer ?? '',
      bars: score.bars,
      beatsPerBar: score.beatsPerBar,
      bpm: score.bpm,
      durationMs: scoreDurationMs(score),
      tracks,
      warnings: converted.warnings as string[],
    },
  };
}
