import { Room, roomData } from './room.js';
import { ClockSync } from './clock.js';
import { keepAwake, releaseAwake } from './audio.js';
import { renderNow, renderCredit, renderScoreCredit, showCurtain } from './ui.js';

// Projector view: shows how to join, how many players are in, and follows the performance. It makes no sound.
class OrchestraScreen extends HTMLElement {
  connectedCallback() {
    const data = roomData();
    const room = new Room({ roomId: data.roomId, role: 'screen' });
    const clock = new ClockSync(room);
    let state = data.state;
    let ended = false;

    const score = () => data.scores.find((s) => s.id === state.scoreId);

    const setCount = (count) => {
      this.querySelector('[data-count]').textContent = count;
      this.querySelector('[data-count-label]').textContent = count === 1 ? 'player' : 'players';
    };

    room.addEventListener('welcome', (e) => {
      state = e.detail.state;
      renderCredit(document, data.sets, state.setId);
      renderScoreCredit(document, score());
      setCount(e.detail.count);
    });
    room.addEventListener('state', (e) => {
      state = e.detail.state;
      renderCredit(document, data.sets, state.setId);
      renderScoreCredit(document, score());
    });
    room.addEventListener('count', (e) => setCount(e.detail.count));
    room.addEventListener('ended', () => {
      ended = true;
      releaseAwake();
      showCurtain();
    });
    // flash with everyone's clicks during the sound check, as a visual reference
    room.addEventListener('check', (e) => {
      const { startAt, count, intervalMs } = e.detail;
      for (let i = 0; i < count; i++) {
        const delay = startAt + i * intervalMs - clock.serverNow();
        if (delay < 0) continue;
        setTimeout(() => {
          document.body.classList.add('flash');
          setTimeout(() => document.body.classList.remove('flash'), 90);
        }, delay);
      }
    });

    const frame = () => {
      if (ended) return;
      renderNow(this, { playback: state.playback, score: score(), clock, idleTitle: score().title, idleDetail: score().composer });
      requestAnimationFrame(frame);
    };

    keepAwake();
    room.connect();
    requestAnimationFrame(frame);
  }
}

customElements.define('orchestra-screen', OrchestraScreen);
