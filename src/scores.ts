import { tempoMap } from './public/js/tempo.js';
import odeToJoy from './public/scores/ode-to-joy.json';
import frereJacques from './public/scores/frere-jacques.json';
import canonInD from './public/scores/canon-in-d.json';
import mountainKing from './public/scores/mountain-king.json';

export type Part = { id: string; name: string; instrument: string };
export type Score = {
  id: string;
  title: string;
  composer: string;
  /** Who entered the notes and under which licence, when the file asks to be credited. */
  credit?: string;
  bpm: number;
  /** Tempo changes: each mark sets the tempo from its beat on; with ramp it glides to the next mark's tempo. */
  tempo?: { beat: number; bpm: number; ramp?: boolean }[];
  beatsPerBar: number;
  bars: number;
  parts: Part[];
};

/**
 * The score files live in src/public/scores so players' devices can download them;
 * the worker imports the same files to know titles, parts and durations.
 */
export const SCORES: Score[] = [odeToJoy, frereJacques, canonInD, mountainKing];
export const DEFAULT_SCORE_ID = SCORES[0].id;

export function getScore(id: string | null | undefined): Score | undefined {
  return SCORES.find((score) => score.id === id);
}

/** How long the piece lasts, tempo changes included, when played `rate` times faster than written. */
export function scoreDurationMs(score: Score, rate = 1): number {
  return tempoMap(score, rate).msAt(score.bars * score.beatsPerBar);
}

/** A score without its notes: what pages need for rendering before the full score is downloaded. */
export function scoreMeta({ id, title, composer, credit, bpm, tempo, beatsPerBar, bars, parts }: Score): Score {
  return {
    id,
    title,
    composer,
    credit,
    bpm,
    tempo,
    beatsPerBar,
    bars,
    parts: parts.map(({ id, name, instrument }) => ({ id, name, instrument })),
  };
}

export const SCORE_META: Score[] = SCORES.map(scoreMeta);

/** Pieces a conductor uploaded live only in their concert hall; their ids start with this. */
export const UPLOAD_PREFIX = 'u-';

/** The piece a hall is set to: one that ships with the project, or one uploaded to that hall. */
export function findScore(state: { scoreId: string; uploads: Score[] }): Score {
  return SCORE_META.find((s) => s.id === state.scoreId) ?? state.uploads.find((s) => s.id === state.scoreId) ?? SCORE_META[0];
}
