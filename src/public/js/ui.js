// Small rendering helpers shared by the player and conductor pages.
import { tempoMap } from './tempo.js';

let cached = { score: null, rate: 0, tempo: null };
/** The tempo map of what is playing, rebuilt only when the piece or its speed changes. */
function tempoOf(score, rate) {
  if (cached.score !== score || cached.rate !== rate) cached = { score, rate, tempo: tempoMap(score, rate) };
  return cached.tempo;
}

/** Updates the big "what is happening now" block and the progress bar from the shared clock. */
export function renderNow(root, { playback, score, clock, idleTitle, idleDetail = '' }) {
  const title = root.querySelector('[data-now-title]');
  const detail = root.querySelector('[data-now-detail]');
  const progress = root.querySelector('[data-progress]');
  const now = root.querySelector('[data-now]');
  let text = idleTitle;
  let sub = idleDetail;
  let mode = 'idle';
  let value = null;

  if (playback && score) {
    const elapsed = clock.serverNow() - playback.startAt;
    const beats = elapsed < 0 ? -1 : tempoOf(score, playback.rate ?? 1).beatAt(elapsed);
    const totalBeats = score.bars * score.beatsPerBar;
    if (elapsed < 0) {
      mode = 'countdown';
      text = String(Math.ceil(-elapsed / 1000));
      sub = 'Get ready…';
      value = 0;
    } else if (beats < totalBeats) {
      mode = 'playing';
      const beat = Math.floor(beats) % score.beatsPerBar;
      text = `Bar ${Math.floor(beats / score.beatsPerBar) + 1} of ${score.bars}`;
      sub = Array.from({ length: score.beatsPerBar }, (_, i) => (i === beat ? '●' : '○')).join(' ');
      value = beats / totalBeats;
    } else {
      mode = 'done';
      text = 'Bravo!';
      sub = '';
      value = 1;
    }
  }

  if (title.textContent !== text) title.textContent = text;
  if (detail.textContent !== sub) detail.textContent = sub;
  now.dataset.mode = mode;
  progress.hidden = value === null;
  if (value !== null) progress.value = value;
}

export function formatOffset(ms) {
  const abs = Math.abs(ms);
  if (abs < 0.5) return '0 ms';
  const sign = ms < 0 ? '−' : '+';
  if (abs >= 60000) return `${sign}${(abs / 60000).toFixed(1)} min`;
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(2)} s`;
  return `${sign}${abs.toFixed(0)} ms`;
}

export const QUALITY_LABEL = { syncing: 'syncing…', good: 'good', ok: 'fair', poor: 'poor' };

const SVG = 'http://www.w3.org/2000/svg';

/**
 * Draws a score's parts as instrument tiles and marks each one for a given player:
 * "primary" is the part they play, "extra" a part they also cover for now, "other" one they could switch to.
 * The tiles are rebuilt only when the score changes, so focus survives the frequent status updates.
 */
export function renderParts(container, score, { primary = null, extra = [], enabled = true } = {}) {
  if (container.dataset.score !== score.id) {
    container.dataset.score = score.id;
    container.replaceChildren(
      ...score.parts.map((part) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'part';
        button.dataset.part = part.id;
        button.title = part.name;
        const icon = document.createElementNS(SVG, 'svg');
        icon.setAttribute('class', 'icon');
        icon.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS(SVG, 'use');
        use.setAttribute('href', `#i-${part.instrument}`);
        icon.append(use);
        const name = document.createElement('span');
        name.textContent = part.name;
        const instrument = document.createElement('small');
        instrument.textContent = part.instrument;
        button.append(icon, name, instrument);
        return button;
      }),
    );
  }

  for (const button of container.children) {
    const part = score.parts.find((p) => p.id === button.dataset.part);
    const state = part.id === primary ? 'primary' : extra.includes(part.id) ? 'extra' : 'other';
    const note = { primary: 'playing', extra: 'also covering', other: 'tap to switch' }[state];
    button.dataset.state = state;
    button.disabled = !enabled;
    button.setAttribute('aria-pressed', String(state === 'primary'));
    button.title = `${part.name} · ${part.instrument} (${note})`;
  }
}

/** The room has closed: draw the curtain over the page. */
export function showCurtain() {
  const curtain = document.querySelector('[data-curtain]');
  if (curtain) curtain.hidden = false;
}

/** Keeps the "Sounds: …" credit line in step with the instrument set in use. */
export function renderScoreCredit(root, score) {
  const credit = root.querySelector('[data-score-credit]');
  if (!credit) return;
  credit.textContent = score?.credit ?? '';
  credit.hidden = !score?.credit;
}

export function renderCredit(root, sets, setId) {
  const credit = root.querySelector('[data-set-credit]');
  if (!credit || credit.dataset.set === setId) return;
  const set = sets.find((s) => s.id === setId);
  credit.dataset.set = setId;
  credit.hidden = !set?.license;
  if (!set?.license) return credit.replaceChildren();
  const link = Object.assign(document.createElement('a'), {
    href: set.licenseUrl,
    textContent: set.license,
    target: '_blank',
    rel: 'noopener',
  });
  credit.replaceChildren(`Sounds: ${set.credit}, `, link, '.');
}
