// Small rendering helpers shared by the player and director pages.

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
    const beatMs = 60000 / playback.bpm;
    const beats = (clock.serverNow() - playback.startAt) / beatMs;
    const totalBeats = score.bars * score.beatsPerBar;
    if (beats < 0) {
      mode = 'countdown';
      text = String(Math.ceil((-beats * beatMs) / 1000));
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
