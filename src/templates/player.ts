import { RoomState } from '../do';
import { Score, SCORE_META } from '../scores';
import { esc, layout } from './layout';

export function renderPlayer(roomId: string, state: RoomState, score: Score): string {
  return layout({
    title: `Orchestra ${roomId}`,
    module: '/js/player.js',
    data: { roomId, state, scores: SCORE_META },
    body: `
    <orchestra-player>
      <header>
        <a href="/" class="brand">Orchestra</a>
        <span class="room-code">${esc(roomId)}</span>
      </header>

      <main>
        <p class="piece"><span data-score-title>${esc(score.title)}</span> <small data-score-composer>${esc(score.composer)}</small></p>

        <form data-join class="card">
          <label for="name">Your name</label>
          <input id="name" name="name" maxlength="40" autocomplete="nickname" required />
          <button class="primary">Join the orchestra</button>
          <p class="hint">Turn your volume up. Keep this page open — your phone is the instrument.</p>
        </form>

        <section data-stage hidden>
          <p class="part-line">
            <label for="part">You play</label>
            <select id="part" data-part>
              ${score.parts.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} · ${esc(p.instrument)}</option>`).join('')}
            </select>
          </p>
          <p class="hint" data-extra hidden></p>

          <div class="now" data-now aria-live="polite">
            <strong data-now-title>Getting ready…</strong>
            <span data-now-detail></span>
          </div>
          <progress data-progress value="0" max="1" hidden></progress>

          <ul class="checks">
            <li data-check="connection">Connection <span></span></li>
            <li data-check="clock">Clock sync <span></span></li>
            <li data-check="resources">Score &amp; sounds <span></span></li>
            <li data-check="audio">Audio <span></span></li>
          </ul>

          <details class="card">
            <summary>Sound settings</summary>
            <p><button type="button" data-test>Play a test note</button></p>
            <label for="trim">Latency compensation <output data-trim-out>0 ms</output></label>
            <input id="trim" data-trim type="range" min="-300" max="300" step="5" value="0" />
            <p class="hint">During the director's sound check, raise this if your clicks are late (Bluetooth speakers usually are), lower it if they are early.</p>
          </details>
        </section>

        <noscript><p class="error">This page needs JavaScript to keep time and make sound.</p></noscript>
      </main>
    </orchestra-player>`,
  });
}
