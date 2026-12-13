import { cleanName } from './do';
import { midiToScore } from './midi.js';
import { Score, scoreDurationMs } from './scores';
import catalog from './instrument-catalog.json';
import percussion from './percussion-catalog.json';

/** Every instrument a part can be given to, for the menus on the conductor's page. */
export const INSTRUMENT_CHOICES: { id: string; name: string }[] = [...Object.entries(catalog), ...Object.entries(percussion)].map(
  ([id, { name }]) => ({ id, name }),
);
const CATALOGS = { instruments: INSTRUMENT_CHOICES.map((i) => i.id), percussion };

// MIDI files are tiny: a whole symphony is a few hundred kilobytes
const MAX_FILE_BYTES = 1_000_000;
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

/**
 * Converts the MIDI file in a form post into a score. Form fields: `file`; optionally `title`, `composer`,
 * `instruments` (JSON, track number -> instrument id) and `drop` (JSON, track numbers to leave out).
 */
export async function convertUpload(request: Request): Promise<UploadResult> {
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_FILE_BYTES + 100_000)
    return { error: 'That file is too big for a MIDI file (the limit is 1 MB).', status: 413 };
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { error: 'Expected a form with a MIDI file.', status: 400 };
  }
  const file = form.get('file') as unknown;
  if (!(file instanceof File)) return { error: 'Choose a MIDI file first.', status: 400 };
  if (file.size > MAX_FILE_BYTES) return { error: 'That file is too big for a MIDI file (the limit is 1 MB).', status: 413 };

  const instruments: Record<number, string> = {};
  for (const [number, id] of Object.entries((parseJson(form.get('instruments')) ?? {}) as object)) {
    if (CATALOGS.instruments.includes(id)) instruments[Number(number)] = id;
  }
  const dropList = parseJson(form.get('drop'));
  const drop = Array.isArray(dropList) ? dropList.map(Number).filter(Number.isInteger) : [];
  const fromFileName = cleanName(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '), TITLE_LENGTH);
  const title = cleanName(form.get('title'), TITLE_LENGTH) || fromFileName || 'Untitled';
  const composer = cleanName(form.get('composer'), TITLE_LENGTH);

  let converted;
  try {
    converted = midiToScore(new Uint8Array(await file.arrayBuffer()), { id: 'upload', title, composer, instruments, drop }, CATALOGS);
  } catch (err) {
    // our own messages say what is wrong with the file; anything else is a file the reader could not get through
    const known = err instanceof Error && !(err instanceof RangeError) && !(err instanceof TypeError);
    return { error: known ? (err as Error).message : 'That file could not be read as a MIDI file.', status: 400 };
  }

  // track names come out of the file: treat them like any other text a stranger typed
  const score = converted.score as Score;
  for (const part of score.parts) part.name = cleanName(part.name) || 'Part';
  if (score.parts.length > MAX_PARTS)
    return {
      error: `That is ${score.parts.length} parts; an orchestra here has ${MAX_PARTS} at most. Leave some tracks out.`,
      status: 400,
    };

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
      composer,
      bars: score.bars,
      beatsPerBar: score.beatsPerBar,
      bpm: score.bpm,
      durationMs: scoreDurationMs(score),
      tracks,
      warnings: converted.warnings as string[],
    },
  };
}
