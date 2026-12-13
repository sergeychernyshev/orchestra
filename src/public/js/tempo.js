// Turns "which beat" into "when" and back. Every device does this the same way from the same score,
// which is what keeps an orchestra together through an accelerando.
//
// A score has a base tempo (`bpm`) and may have a tempo plan: `tempo: [{ beat, bpm, ramp? }, …]`.
// Each mark sets the tempo from its beat on. With `ramp: true` the tempo then glides evenly to the next
// mark's tempo instead of holding until it.

/**
 * @param {{ bpm: number, tempo?: { beat: number, bpm: number, ramp?: boolean }[] }} score
 * @param {number} [rate] plays everything this many times faster (1 = as written)
 * @returns {{ msAt: (beat: number) => number, beatAt: (ms: number) => number }}
 */
export function tempoMap(score, rate = 1) {
  const marks = [...(score.tempo ?? [])].filter((m) => m.bpm > 0 && m.beat >= 0).sort((a, b) => a.beat - b.beat);
  if (marks.length === 0 || marks[0].beat > 0) marks.unshift({ beat: 0, bpm: marks[0]?.bpm ?? score.bpm });

  // segments of constant or evenly changing tempo; the last one runs on for ever
  const segments = [];
  let ms = 0;
  marks.forEach((mark, i) => {
    const next = marks[i + 1];
    const from = mark.bpm * rate;
    const to = next && mark.ramp ? next.bpm * rate : from;
    const end = next ? next.beat : Infinity;
    const segment = { beat: mark.beat, end, from, to, ms };
    segments.push(segment);
    if (next) ms += span(segment, end);
  });

  /** Milliseconds from the start of a segment to a beat inside it. */
  function span(s, beat) {
    const beats = beat - s.beat;
    if (s.from === s.to) return (beats * 60000) / s.from;
    // tempo changes linearly with the beat, so time is the integral of 1/tempo: a logarithm
    const slope = (s.to - s.from) / (s.end - s.beat);
    return (60000 / slope) * Math.log((s.from + slope * beats) / s.from);
  }

  return {
    /** Milliseconds from the start of the piece to this beat (negative beats count back at the opening tempo). */
    msAt(beat) {
      let s = segments[0];
      for (const candidate of segments) if (candidate.beat <= beat) s = candidate;
      return s.ms + span(s, beat);
    },
    /** The beat sounding this many milliseconds after the start of the piece. */
    beatAt(time) {
      let s = segments[0];
      for (const candidate of segments) if (candidate.ms <= time) s = candidate;
      const t = time - s.ms;
      if (s.from === s.to) return s.beat + (t * s.from) / 60000;
      const slope = (s.to - s.from) / (s.end - s.beat);
      return s.beat + (s.from * (Math.exp((t * slope) / 60000) - 1)) / slope;
    },
  };
}
