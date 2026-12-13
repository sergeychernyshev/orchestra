// Score notation: space separated tokens "PITCH[:BEATS]", e.g. "E4 E4:1.5 F#4:.5 r:2 C3+G3:4".
// "r" is a rest, "+" builds a chord, "|" is a bar line for the reader and is ignored. Default length is one beat.
// A part whose notes overlap (a held note under a moving line) is written as several such lines, in an array.

const SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function pitchToMidi(pitch) {
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(pitch);
  if (!m) throw new Error(`Bad pitch "${pitch}"`);
  return 12 * (Number(m[3]) + 1) + SEMITONES[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
}

/** Returns the notes of a part as {beat, dur, midi} sorted by beat, plus the part's total length in beats. */
export function parsePart(notes) {
  const events = [];
  let beats = 0;
  for (const line of Array.isArray(notes) ? notes : [notes]) {
    let beat = 0;
    for (const token of line.split(/\s+/)) {
      if (!token || token === '|') continue;
      const [pitches, length] = token.split(':');
      const dur = length ? parseFloat(length) : 1;
      if (pitches !== 'r') {
        for (const pitch of pitches.split('+')) events.push({ beat, dur, midi: pitchToMidi(pitch) });
      }
      beat += dur;
    }
    beats = Math.max(beats, beat);
  }
  events.sort((a, b) => a.beat - b.beat);
  // lengths such as a third of a beat do not add up exactly
  return { events, beats: Math.round(beats * 1000) / 1000 };
}
