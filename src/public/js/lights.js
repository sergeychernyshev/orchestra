// Light mode: while a device is sounding a note its whole screen glows, so the conductor and the audience can
// see who is playing. Shared with the worker, which only needs the list of themes.
import { parsePart } from './score.js';
import { tempoMap } from './tempo.js';

const FAMILIES = {
  woodwind: ['piccolo', 'flute', 'oboe', 'clarinet', 'bassoon'],
  brass: ['horn', 'trumpet', 'trombone', 'tuba'],
  keys: ['marimba', 'xylophone', 'glockenspiel', 'harp', 'piano', 'organ'],
  strings: ['violin', 'viola', 'cello', 'contrabass'],
};
const ORDER = Object.values(FAMILIES).flat();
// everything else is percussion: timpani and the long list of drums, cymbals, shakers and bells
const familyOf = (instrument) => Object.keys(FAMILIES).find((f) => FAMILIES[f].includes(instrument)) ?? 'percussion';

// a theme is either one colour for everyone, a colour per family, or a function of the instrument
const byFamily = (colors) => (instrument) => colors[familyOf(instrument)];
const THEMES = [
  { id: 'yellow', name: 'Yellow', color: () => '#ffd21f' },
  { id: 'white', name: 'Warm white', color: () => '#ffe9c4' },
  {
    id: 'sections',
    name: 'By section',
    color: byFamily({ woodwind: '#35e07c', brass: '#ffb000', percussion: '#ff4332', keys: '#f25cff', strings: '#3a8dff' }),
  },
  {
    id: 'rainbow',
    name: 'Rainbow, by instrument',
    // every instrument its own hue, in score order from the piccolo round to the double basses
    color: (instrument) => {
      const place = ORDER.indexOf(instrument);
      // the percussion section is not in the list: each of its instruments gets a hue from its own name
      const hue = place >= 0 ? (place * 360) / ORDER.length : [...instrument].reduce((sum, ch) => sum * 31 + ch.charCodeAt(0), 7) % 360;
      return `hsl(${Math.round(hue)} 100% 55%)`;
    },
  },
  {
    id: 'fire',
    name: 'Fire',
    color: byFamily({ woodwind: '#ffd21f', brass: '#ff8a00', percussion: '#ff2a1a', keys: '#ffb36b', strings: '#ff5a1f' }),
  },
  {
    id: 'ice',
    name: 'Ice',
    color: byFamily({ woodwind: '#7dffd9', brass: '#3aa0ff', percussion: '#f2fbff', keys: '#9db4ff', strings: '#22d3ee' }),
  },
];

export const LIGHTS_OFF = 'off';
export const LIGHT_THEMES = THEMES.map(({ id, name }) => ({ id, name }));
export const isLightTheme = (id) => THEMES.some((t) => t.id === id);
export const lightColor = (themeId, instrument) => THEMES.find((t) => t.id === themeId)?.color(instrument) ?? null;

const HELD_DIM = 0.35; // how far a held note dims by its end
const FADE_MS = 220; // afterglow once a note stops
const MIN_MS = 110; // the shortest notes still have to be seen

/**
 * When each of this device's notes lights up: [{ on, off, color }] in milliseconds from the start of the piece,
 * sorted by `on`.
 */
export function lightTrack(score, rate, partIds, themeId) {
  if (!isLightTheme(themeId)) return [];
  const tempo = tempoMap(score, rate);
  const track = [];
  for (const part of score.parts) {
    if (!partIds.includes(part.id)) continue;
    const color = lightColor(themeId, part.instrument);
    for (const event of parsePart(part.notes).events) {
      const on = tempo.msAt(event.beat);
      track.push({ on, off: Math.max(on + MIN_MS, tempo.msAt(event.beat + event.dur)), color });
    }
  }
  return track.sort((a, b) => a.on - b.on);
}

/**
 * The glow at `ms` into the piece: { color, level 0..1 }, or null when dark. A note is brightest as it starts,
 * dims a little while held and leaves a short afterglow, so fast passages shimmer rather than strobe.
 */
export function glowAt(track, ms) {
  // the last note that has started
  let lo = 0;
  let hi = track.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (track[mid].on <= ms) lo = mid + 1;
    else hi = mid;
  }
  let best = null;
  // chords and held notes under a moving line: look a little way back as well
  for (let i = lo - 1; i >= 0 && i >= lo - 12; i--) {
    const note = track[i];
    const held = Math.min(1, (ms - note.on) / (note.off - note.on));
    let level = 1 - HELD_DIM * held;
    if (ms > note.off) level *= Math.exp(-(ms - note.off) / FADE_MS);
    if (level > 0.02 && (!best || level > best.level)) best = { color: note.color, level };
  }
  return best;
}
