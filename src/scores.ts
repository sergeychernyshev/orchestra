import odeToJoy from './public/scores/ode-to-joy.json';
import frereJacques from './public/scores/frere-jacques.json';

export type Part = { id: string; name: string; instrument: string };
export type Score = {
  id: string;
  title: string;
  composer: string;
  bpm: number;
  beatsPerBar: number;
  bars: number;
  parts: Part[];
};

/**
 * The score files live in src/public/scores so players' devices can download them;
 * the worker imports the same files to know titles, parts and durations.
 */
export const SCORES: Score[] = [odeToJoy, frereJacques];
export const DEFAULT_SCORE_ID = SCORES[0].id;

export function getScore(id: string | null | undefined): Score | undefined {
  return SCORES.find((score) => score.id === id);
}

export function scoreDurationMs(score: Score, bpm: number = score.bpm): number {
  return (score.bars * score.beatsPerBar * 60_000) / bpm;
}

/** Scores without their notes: what pages need for rendering before the full score is downloaded. */
export const SCORE_META: Score[] = SCORES.map(({ id, title, composer, bpm, beatsPerBar, bars, parts }) => ({
  id,
  title,
  composer,
  bpm,
  beatsPerBar,
  bars,
  parts: parts.map(({ id, name, instrument }) => ({ id, name, instrument })),
}));
