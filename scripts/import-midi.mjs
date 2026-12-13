// Turns a Standard MIDI File into a score for the orchestra.
//
//   npm run import-midi -- path/to/piece.mid [options]
//
//   --id canon-in-d            file name and id of the score (default: from the MIDI file's name)
//   --title "Canon in D"       (default: the MIDI file's own title, or its file name)
//   --composer "J. Pachelbel"  (default: empty)
//   --bpm 96                   one tempo throughout, ignoring the file's own
//   --tempo "1=100,25=100~,60=180"  a tempo plan by bar: 100 from bar 1, gliding from bar 25 to reach 180 at bar 60
//                              (default: every tempo change found in the file)
//   --grid 4                   steps per beat that notes are snapped to: 4 = sixteenths, 12 also allows triplets
//                              (default: the coarsest of 4, 8, 12, 24, 48 that fits the file)
//   --credit "Typeset by …"    who made the file and its licence, shown with the piece (needed for CC BY files)
//   --instrument 2=cello       play part 2 (as numbered in the summary) with another instrument; repeatable
//   --name 2="Violin II"       what part 2 is called; repeatable
//   --drop 5                   leave part 5 out; repeatable
//   --dry-run                  print the summary without writing anything
//
// The score is written to src/public/scores/<id>.json and registered in src/scores.ts.
//
// What carries over: every pitched note of every track, its start and length (snapped to the grid), tempo
// changes and the first time signature. What does not: dynamics, pedalling, and drums other than the bass drum, snare, cymbals and triangle.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempoMap } from '../src/public/js/tempo.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PERCUSSION = JSON.parse(readFileSync(join(root, 'src/percussion-catalog.json'), 'utf8'));
const INSTRUMENTS = [
  ...Object.keys(JSON.parse(readFileSync(join(root, 'src/instrument-catalog.json'), 'utf8'))),
  ...Object.keys(PERCUSSION),
];
// General MIDI drum note -> the percussion instrument that plays it
const DRUM_NOTES = new Map(Object.entries(PERCUSSION).flatMap(([id, { gmNotes }]) => gmNotes.map((note) => [note, id])));
// what an unpitched hit is written as in a score: the pitch is ignored when it is played
export const HIT = 60;

// ---------- reading the file ----------

/** Parses a Standard MIDI File into { division, tracks: [{ name, events: [{ tick, ... }] }] }. */
export function parseMidi(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const tag = () => String.fromCharCode(...bytes.subarray(pos, (pos += 4)));
  const u32 = () => view.getUint32((pos += 4) - 4);
  const u16 = () => view.getUint16((pos += 2) - 2);
  const u8 = () => bytes[pos++];
  const varLength = () => {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const byte = u8();
      value = (value << 7) | (byte & 0x7f);
      if (!(byte & 0x80)) break;
    }
    return value;
  };

  if (tag() !== 'MThd') throw new Error('Not a MIDI file (no MThd header)');
  const headerLength = u32();
  const format = u16();
  const trackCount = u16();
  const division = u16();
  pos += headerLength - 6;
  if (format > 1) throw new Error(`MIDI format ${format} is not supported (only 0 and 1)`);
  if (division & 0x8000) throw new Error('SMPTE time division is not supported');

  const tracks = [];
  for (let t = 0; t < trackCount && pos < bytes.length; t++) {
    const id = tag();
    const length = u32();
    const end = pos + length;
    if (id !== 'MTrk') {
      pos = end; // unknown chunk: skip
      t--;
      continue;
    }
    const track = { name: '', events: [] };
    let tick = 0;
    let status = 0;
    while (pos < end) {
      tick += varLength();
      let byte = u8();
      if (byte === 0xff) {
        const type = u8();
        const size = varLength();
        const data = bytes.subarray(pos, pos + size);
        pos += size;
        if (type === 0x03 && !track.name) track.name = new TextDecoder('latin1').decode(data).trim();
        else if (type === 0x51 && size === 3) track.events.push({ tick, tempo: (data[0] << 16) | (data[1] << 8) | data[2] });
        else if (type === 0x58 && size >= 2) track.events.push({ tick, numerator: data[0], denominator: 2 ** data[1] });
        continue;
      }
      if (byte === 0xf0 || byte === 0xf7) {
        pos += varLength(); // system exclusive
        continue;
      }
      if (byte & 0x80) status = byte;
      else pos--; // running status: this byte is already data
      const kind = status & 0xf0;
      const channel = status & 0x0f;
      const a = u8();
      const b = kind === 0xc0 || kind === 0xd0 ? 0 : u8();
      if (kind === 0x90 && b > 0) track.events.push({ tick, channel, on: a });
      else if (kind === 0x80 || kind === 0x90) track.events.push({ tick, channel, off: a });
      else if (kind === 0xc0) track.events.push({ tick, channel, program: a });
    }
    pos = end;
    tracks.push(track);
  }
  return { division, tracks };
}

// ---------- choosing instruments ----------

const GM_FAMILIES = ['Piano', 'Tuned percussion', 'Organ', 'Guitar', 'Bass', 'Strings', 'Ensemble', 'Brass', 'Reed', 'Pipe'];

/** The closest of our instruments to a General MIDI program (0-based), given how high the part sits. */
function instrumentFor(program, medianPitch) {
  const strings = medianPitch < 48 ? 'contrabass' : medianPitch < 57 ? 'cello' : medianPitch < 65 ? 'viola' : 'violin';
  if (program < 8) return 'piano';
  if (program < 16) return 'marimba'; // celesta, glockenspiel, vibraphone, xylophone…
  if (program < 24) return medianPitch < 55 ? 'bassoon' : 'clarinet'; // organs and accordions
  if (program < 32) return 'harp'; // guitars
  if (program < 40) return 'contrabass'; // basses
  if (program === 40) return 'violin';
  if (program === 41) return 'viola';
  if (program === 42) return 'cello';
  if (program === 43) return 'contrabass';
  if (program === 45 || program === 46) return 'harp'; // pizzicato strings, harp
  if (program === 47) return 'timpani';
  if (program < 56) return strings; // tremolo strings, string ensembles, choirs
  if (program === 56 || program === 59) return 'trumpet';
  if (program === 57) return 'trombone';
  if (program === 58) return 'tuba';
  if (program === 60) return 'horn';
  if (program < 64) return medianPitch < 55 ? 'trombone' : 'trumpet'; // brass sections
  if (program < 68) return medianPitch < 55 ? 'bassoon' : 'clarinet'; // saxophones
  if (program === 68 || program === 69) return 'oboe';
  if (program === 70) return 'bassoon';
  if (program === 71) return 'clarinet';
  if (program < 80) return 'flute'; // piccolo, flute, recorder, whistles
  if (program >= 112 && program < 120) return 'timpani'; // drums
  return strings;
}

// ---------- building the score ----------

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const pitchName = (midi) => `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
const length = (beats) => (beats === 1 ? '' : `:${String(Math.round(beats * 1e4) / 1e4).replace(/^0\./, '.')}`);

/**
 * Lays notes out as as few voices as possible. Our notation is a line of notes and chords, one after another,
 * so notes that overlap (a held bass under a moving tune, say) have to go into separate lines.
 */
export function toVoices(notes) {
  // notes that start and end together are one chord
  const chords = new Map();
  for (const note of notes) {
    const key = `${note.start}:${note.end}`;
    if (!chords.has(key)) chords.set(key, { start: note.start, end: note.end, pitches: new Set() });
    chords.get(key).pitches.add(note.midi);
  }
  const ordered = [...chords.values()].sort((a, b) => a.start - b.start || Math.max(...b.pitches) - Math.max(...a.pitches));
  const voices = [];
  for (const chord of ordered) {
    let voice = voices.find((v) => v[v.length - 1].end <= chord.start);
    if (!voice) voices.push((voice = []));
    voice.push(chord);
  }
  return voices;
}

/** One voice as notation, in steps of 1/grid beat, with bar lines and rests filled in up to totalSteps. */
export function notate(voice, grid, stepsPerBar, totalSteps) {
  const tokens = [];
  let at = 0;
  const emit = (what, from, to) => {
    // a bar line is written wherever a note or rest starts exactly on one
    if (from > 0 && from % stepsPerBar === 0) tokens.push('|');
    tokens.push(what + length((to - from) / grid));
  };
  const rest = (to) => {
    // rests are split at bar lines so the text stays readable
    while (at < to) {
      const next = Math.min(to, (Math.floor(at / stepsPerBar) + 1) * stepsPerBar);
      emit('r', at, next);
      at = next;
    }
  };
  for (const chord of voice) {
    rest(chord.start);
    emit(
      [...chord.pitches]
        .sort((a, b) => a - b)
        .map(pitchName)
        .join('+'),
      chord.start,
      chord.end,
    );
    at = chord.end;
  }
  rest(totalSteps);
  return tokens.join(' ');
}

export function midiToScore(bytes, options = {}) {
  const { division, tracks } = parseMidi(bytes);
  const warnings = [];

  // tempo and metre: the orchestra plays at one tempo, so the first of each wins
  const meta = tracks.flatMap((t) => t.events).sort((a, b) => a.tick - b.tick);
  const tempos = meta.filter((e) => e.tempo);
  const signatures = meta.filter((e) => e.numerator);
  const fileBpm = tempos.length ? Math.round(60_000_000 / tempos[0].tempo) : 120;
  const signature = signatures[0] ?? { numerator: 4, denominator: 4 };
  if (new Set(signatures.map((e) => `${e.numerator}/${e.denominator}`)).size > 1)
    warnings.push('The file changes time signature; bars are counted in the first one throughout.');
  const beatsPerBar = (signature.numerator * 4) / signature.denominator;

  // notes, grouped by track and channel: that is what a sequencer shows as one instrument
  const groups = new Map();
  let percussion = 0;
  tracks.forEach((track, trackIndex) => {
    const sounding = new Map(); // channel:pitch -> start ticks (a stack: the same pitch can be struck again)
    const programs = new Map();
    for (const event of track.events) {
      if (event.program !== undefined) programs.set(event.channel, event.program);
      if (event.on === undefined && event.off === undefined) continue;
      if (event.channel === 9) {
        // the drum channel: each note number is a different drum, and how long the key is held means nothing
        if (event.on === undefined) continue;
        const drum = DRUM_NOTES.get(event.on);
        if (!drum) {
          percussion++;
          continue;
        }
        if (!groups.has(drum)) groups.set(drum, { name: PERCUSSION[drum].name, program: 0, percussion: drum, notes: [] });
        const start = event.tick / division;
        groups.get(drum).notes.push({ midi: HIT, start, end: start });
        continue;
      }
      const key = `${trackIndex}:${event.channel}`;
      if (!groups.has(key)) groups.set(key, { name: track.name, program: programs.get(event.channel) ?? 0, notes: [] });
      const group = groups.get(key);
      const pitch = event.on ?? event.off;
      const id = `${event.channel}:${pitch}`;
      if (event.on !== undefined) {
        if (!sounding.has(id)) sounding.set(id, []);
        sounding.get(id).push(event.tick);
      } else {
        const start = sounding.get(id)?.shift();
        if (start !== undefined) group.notes.push({ midi: pitch, start: start / division, end: event.tick / division });
      }
    }
  });
  if (percussion)
    warnings.push(`${percussion} hits on the percussion channel were left out (only ${Object.keys(PERCUSSION).join(', ')} are available).`);

  let parts = [...groups.values()].filter((g) => g.notes.length > 0);
  if (parts.length === 0) throw new Error('The file contains no notes');

  // snap to a grid: the coarsest of these steps per beat that fits where the notes actually start
  const starts = parts.flatMap((p) => p.notes.map((n) => n.start));
  const error = (grid) => starts.reduce((sum, start) => sum + Math.abs(start * grid - Math.round(start * grid)) / grid, 0) / starts.length;
  const GRIDS = [4, 8, 12, 24, 48];
  const grid = options.grid ?? GRIDS.find((g) => error(g) < 0.004) ?? GRIDS.reduce((best, g) => (error(g) < error(best) ? g : best));
  for (const part of parts) {
    part.notes = part.notes.map((n) => {
      const start = Math.round(n.start * grid);
      return { midi: n.midi, start, end: Math.max(start + 1, Math.round(n.end * grid)) };
    });
  }

  // drop whole empty bars before the music starts (many files begin with a bar or two of set-up)
  const stepsPerBar = Math.round(beatsPerBar * grid);
  const lead = Math.floor(Math.min(...parts.flatMap((p) => p.notes.map((n) => n.start))) / stepsPerBar) * stepsPerBar;
  for (const part of parts) for (const n of part.notes) ((n.start -= lead), (n.end -= lead));
  const bars = Math.ceil(Math.max(...parts.flatMap((p) => p.notes.map((n) => n.end))) / stepsPerBar);

  // the tempo plan: given by hand as "bar=bpm" marks, or else every tempo change in the file
  let tempo;
  if (options.tempo) {
    tempo = options.tempo.split(',').map((mark) => {
      const m = /^\s*(\d+(?:\.\d+)?)\s*=\s*(\d+(?:\.\d+)?)(~?)\s*$/.exec(mark);
      if (!m) throw new Error(`Bad --tempo mark "${mark}": write bar=bpm, with ~ after the bpm to glide to the next mark`);
      return { beat: (Number(m[1]) - 1) * beatsPerBar, bpm: Number(m[2]), ...(m[3] ? { ramp: true } : {}) };
    });
  } else {
    const byBeat = new Map();
    for (const e of tempos)
      byBeat.set(Math.max(0, Math.round((e.tick / division - lead / grid) * 1000) / 1000), Math.round(60_000_000 / e.tempo));
    tempo = [...byBeat].sort((a, b) => a[0] - b[0]).map(([beat, bpm]) => ({ beat, bpm }));
    tempo = tempo.filter((mark, i) => i === 0 || mark.bpm !== tempo[i - 1].bpm);
  }
  if (tempo.length > 0 && tempo[0].beat > 0) tempo.unshift({ beat: 0, bpm: tempo[0].bpm });

  const raw = parts;
  const used = new Map();
  const summary = [];
  parts = parts.map((part, index) => {
    const number = index + 1;
    const pitches = part.notes.map((n) => n.midi).sort((a, b) => a - b);
    const instrument = options.instruments?.[number] ?? part.percussion ?? instrumentFor(part.program, pitches[pitches.length >> 1]);
    if (!INSTRUMENTS.includes(instrument)) throw new Error(`Unknown instrument "${instrument}". Available: ${INSTRUMENTS.join(', ')}`);
    const voices = toVoices(part.notes);
    const baseName =
      options.names?.[number] ?? (part.name.replace(/[:\s]+$/, '') || `${GM_FAMILIES[part.program >> 3] ?? 'Part'} ${number}`);
    const count = (used.get(baseName) ?? 0) + 1;
    used.set(baseName, count);
    const name = count > 1 ? `${baseName} ${count}` : baseName;
    const dropped = options.drop?.includes(number);
    summary.push({
      number,
      name,
      program: part.program,
      instrument,
      notes: part.notes.length,
      voices: voices.length,
      range: `${pitchName(pitches[0])}–${pitchName(pitches[pitches.length - 1])}`,
      dropped,
    });
    if (dropped) return null;
    const lines = voices.map((voice) => notate(voice, grid, stepsPerBar, bars * stepsPerBar));
    return { id: `part-${number}`, name, instrument, notes: lines.length === 1 ? lines[0] : lines };
  });

  const score = {
    id: options.id,
    title: options.title || tracks.find((t) => t.name)?.name || options.id,
    composer: options.composer ?? '',
    ...(options.credit ? { credit: options.credit } : {}),
    bpm: options.bpm ?? tempo[0]?.bpm ?? fileBpm,
    ...(tempo.length > 1 && !options.bpm ? { tempo } : {}),
    beatsPerBar,
    bars,
    parts: parts.filter(Boolean),
  };
  if (score.parts.length === 0) throw new Error('Every part was dropped');
  return { score, summary, warnings, grid, stepsPerBar, raw: raw.map((part) => ({ name: part.name, notes: part.notes })) };
}

// ---------- command line ----------

function main(argv) {
  const options = { instruments: {}, names: {}, drop: [] };
  let file = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === '--id') options.id = value();
    else if (arg === '--title') options.title = value();
    else if (arg === '--composer') options.composer = value();
    else if (arg === '--bpm') options.bpm = Number(value());
    else if (arg === '--tempo') options.tempo = value();
    else if (arg === '--grid') options.grid = Number(value());
    else if (arg === '--drop') options.drop.push(Number(value()));
    else if (arg === '--instrument') {
      const [number, instrument] = value().split('=');
      options.instruments[Number(number)] = instrument;
    } else if (arg === '--name') {
      const [number, ...name] = value().split('=');
      options.names[Number(number)] = name.join('=');
    } else if (arg === '--credit') options.credit = value();
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
    else file = arg;
  }
  if (!file)
    throw new Error(
      'Usage: npm run import-midi -- path/to/piece.mid [--id …] [--title …] [--composer …] (see the top of scripts/import-midi.mjs)',
    );

  options.id ??= basename(file)
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(options.id)) throw new Error('--id may only contain lower-case letters, digits and dashes');

  const { score, summary, warnings, grid } = midiToScore(new Uint8Array(readFileSync(file)), options);
  const minutes = tempoMap(score).msAt(score.bars * score.beatsPerBar) / 60000;
  console.log(
    `${score.title} — ${score.bars} bars of ${score.beatsPerBar} beats at ${score.bpm} bpm (${Math.floor(minutes)}:${String(Math.round((minutes % 1) * 60)).padStart(2, '0')}), notes snapped to 1/${grid} beat`,
  );
  for (const p of summary) {
    console.log(
      `  ${String(p.number).padStart(2)}. ${p.name.padEnd(24)} ${p.dropped ? '(dropped)' : `→ ${p.instrument}`.padEnd(10)} ${String(p.notes).padStart(5)} notes, ${p.range}${p.voices > 1 ? `, ${p.voices} overlapping lines` : ''}  [MIDI program ${p.program + 1}]`,
    );
  }
  for (const warning of warnings) console.log(`  ! ${warning}`);
  if (options.dryRun) return;

  const scoreFile = join(root, 'src/public/scores', `${score.id}.json`);
  writeFileSync(scoreFile, JSON.stringify(score, null, 2) + '\n');
  console.log(`Wrote ${scoreFile}`);

  // register it in src/scores.ts, unless it is there already (re-importing a piece)
  const registry = join(root, 'src/scores.ts');
  let source = readFileSync(registry, 'utf8');
  const importLine = `from './public/scores/${score.id}.json';`;
  if (!source.includes(importLine)) {
    const name = score.id.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase()).replace(/^[0-9]/, 's$&');
    const imports = [...source.matchAll(/^import .* from '\.\/public\/scores\/.*';\n/gm)];
    const last = imports[imports.length - 1];
    const list = /export const SCORES: Score\[\] = \[([^\]]*)\];/.exec(source);
    if (!last || !list) throw new Error(`Could not find where to register the score in ${registry}; add it by hand.`);
    source = source.replace(list[0], `export const SCORES: Score[] = [${list[1].trim().replace(/,$/, '')}, ${name}];`);
    source = source.replace(last[0], `${last[0]}import ${name} ${importLine}\n`);
    writeFileSync(registry, source);
    console.log(`Registered it in ${registry}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
