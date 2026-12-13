#!/usr/bin/env node
// Spreads Grieg's own piano version of "In the Hall of the Mountain King" over a full orchestra.
//
//   node scripts/arrange-mountain-king.mjs path/to/mountain-king-piano.mid
//
// The piano MIDI is built from the Mutopia Project's LilyPond source (ftp/GriegE/O46/grieg-peer-gynt-1-4).
// Every note here is one Grieg wrote for the piano; what this script decides is who plays it, loosely
// following his orchestral score: bassoons and low strings start, the violins and oboes take over,
// then brass, timpani, bass drum and cymbals pile in for the last pages. The drum and cymbal strokes
// are the only notes added.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HIT, midiToScore, notate, toVoices } from './import-midi.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG = JSON.parse(readFileSync(join(root, 'src/instrument-catalog.json'), 'utf8'));

const file = process.argv[2];
if (!file) throw new Error('Usage: node scripts/arrange-mountain-king.mjs piano.mid');
const {
  score: piano,
  grid,
  stepsPerBar,
  raw,
} = midiToScore(readFileSync(file), { id: 'mountain-king', tempo: '1=108,18=108~,50=154~,74=200' });
const [RH, LH] = raw.map((part) => part.notes);
const BEAT = grid;

// ---------- picking lines out of the two hands ----------

const inBars = (notes, from, to) => notes.filter((n) => n.start >= (from - 1) * stepsPerBar && n.start < to * stepsPerBar);
/** Groups notes by the moment they start. */
const onsets = (notes) => {
  const map = new Map();
  for (const n of notes) map.set(n.start, [...(map.get(n.start) ?? []), n]);
  return [...map.values()].map((chord) => chord.sort((a, b) => a.midi - b.midi));
};
const top = (notes) => onsets(notes).map((chord) => chord[chord.length - 1]);
const bottom = (notes) => onsets(notes).map((chord) => chord[0]);
const under = (notes) => onsets(notes).flatMap((chord) => chord.slice(0, -1)); // everything below the top line
const above = (notes) => onsets(notes).flatMap((chord) => chord.slice(1)); // everything above the bass line
const onBeats = (notes, ...beats) => notes.filter((n) => beats.includes((n.start % stepsPerBar) / BEAT + 1));

const sources = {
  tune: (a, b) => top(inBars(RH, a, b)),
  inner: (a, b) => under(inBars(RH, a, b)),
  right: (a, b) => inBars(RH, a, b),
  bass: (a, b) => bottom(inBars(LH, a, b)),
  chords: (a, b) => above(inBars(LH, a, b)),
  left: (a, b) => inBars(LH, a, b),
  // the bass notes that fall on the first and third beat: what a timpanist would play
  pulse: (a, b) => onBeats(bottom(inBars(LH, a, b)), 1, 3),
  // every bass note as the same low B: the roll before the last chord
  roll: (a, b) => inBars(LH, a, b).map((n) => ({ ...n, midi: 47 })),
  // unpitched strokes
  beats13: (a, b) => strokes(a, b, (bar) => [0, 2 * BEAT].map((s) => bar + s)),
  downbeat: (a, b) => strokes(a, b, (bar) => [bar]),
  beat3: (a, b) => strokes(a, b, (bar) => [bar + 2 * BEAT]),
  // with every full chord of the left hand
  crashes: (a, b) =>
    onsets(inBars(LH, a, b))
      .filter((chord) => chord.length >= 3)
      .map((chord) => ({ midi: HIT, start: chord[0].start, end: chord[0].start + 1 })),
};
function strokes(from, to, at) {
  const out = [];
  for (let bar = from; bar <= to; bar++) for (const start of at((bar - 1) * stepsPerBar)) out.push({ midi: HIT, start, end: start + 1 });
  return out;
}

// ---------- who plays what: [first bar, last bar, source, octaves to move it if it fits] ----------

const PLAN = [
  ['flute', 'Flutes', [34, 41, 'tune'], [46, 73, 'tune'], [74, 88, 'right']],
  ['oboe', 'Oboes', [26, 73, 'tune'], [74, 88, 'right']],
  ['clarinet', 'Clarinets', [10, 17, 'tune', 1], [22, 25, 'tune', 1], [26, 73, 'inner'], [74, 88, 'right', -1]],
  ['bassoon', 'Bassoons', [2, 25, 'tune'], [26, 88, 'bass']],
  ['horn', 'Horns', [1, 1, 'right'], [26, 49, 'chords'], [50, 73, 'inner', -1], [74, 88, 'chords']],
  ['trumpet', 'Trumpets', [50, 73, 'tune', -1], [74, 88, 'right', -1]],
  ['trombone', 'Trombones', [42, 49, 'pulse'], [50, 73, 'bass'], [74, 88, 'chords']],
  ['tuba', 'Tuba', [50, 88, 'bass']],
  ['timpani', 'Timpani', [42, 85, 'pulse'], [86, 87, 'roll'], [88, 88, 'bass']],
  ['bass-drum', 'Bass drum', [50, 73, 'beats13'], [74, 88, 'crashes'], [88, 88, 'downbeat']],
  ['cymbals', 'Cymbals', [50, 73, 'beat3'], [74, 88, 'crashes']],
  ['violin', 'Violins I', [18, 25, 'tune', 2], [26, 73, 'tune'], [74, 88, 'right']],
  ['violin', 'Violins II', [22, 25, 'tune', 1], [26, 73, 'inner'], [74, 88, 'right', -1]],
  ['viola', 'Violas', [14, 25, 'tune'], [26, 49, 'chords'], [50, 73, 'left', 1], [74, 88, 'chords']],
  ['cello', 'Cellos', [2, 5, 'bass'], [6, 9, 'tune'], [10, 13, 'bass'], [14, 25, 'tune'], [26, 88, 'bass']],
  ['contrabass', 'Double basses', [2, 88, 'bass']],
];

// ---------- fitting a phrase to an instrument ----------

/** Moves a phrase by whole octaves so it sits in the instrument's range, keeping its shape where it can. */
function fit(notes, { low, high }, preferred = 0) {
  if (notes.length === 0) return [];
  const shifts = [0, 1, -1, 2, -2, 3, -3, 4, -4].map((d) => preferred + d);
  const misses = (shift) => notes.filter((n) => n.midi + 12 * shift < low || n.midi + 12 * shift > high).length;
  const shift = shifts.find((s) => misses(s) === 0) ?? shifts.reduce((best, s) => (misses(s) < misses(best) ? s : best));
  return notes.map((n) => {
    let midi = n.midi + 12 * shift;
    while (midi < low) midi += 12;
    while (midi > high) midi -= 12;
    return { ...n, midi };
  });
}

const PHRASE = 4; // bars; the tune moves in four-bar phrases from bar 2
const parts = PLAN.map(([instrument, name, ...rules], index) => {
  const range = CATALOG[instrument];
  const notes = new Map(); // start:pitch -> note, so two rules never double a note
  for (const [from, to, source, octaves] of rules) {
    for (let bar = from; bar <= to;) {
      const end = Math.min(to, bar === 1 ? 1 : bar + PHRASE - 1 - ((bar - 2) % PHRASE));
      const phrase = sources[source](bar, end);
      for (const n of range ? fit(phrase, range, octaves) : phrase) {
        const key = `${n.start}:${n.midi}`;
        if (!notes.has(key) || notes.get(key).end < n.end) notes.set(key, n);
      }
      bar = end + 1;
    }
  }
  const lines = toVoices([...notes.values()]).map((voice) => notate(voice, grid, stepsPerBar, piano.bars * stepsPerBar));
  return { id: `part-${index + 1}`, name, instrument, notes: lines.length === 1 ? lines[0] : lines };
});

const score = {
  ...piano,
  credit: 'Piano score typeset by Coyau for the Mutopia Project, public domain; spread over the orchestra for this project',
  parts,
};
writeFileSync(join(root, 'src/public/scores/mountain-king.json'), JSON.stringify(score, null, 2) + '\n');
for (const part of parts) console.log(part.name.padEnd(14), part.instrument.padEnd(11), [part.notes].flat().length, 'line(s)');
