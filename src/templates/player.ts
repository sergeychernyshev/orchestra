import { RoomState } from '../do';
import { Score, SCORE_META } from '../scores';
import { SET_META } from '../sets';
import { curtain, esc, layout, credits } from './layout';
import { icon } from './icons';

export function renderPlayer(roomId: string, state: RoomState, score: Score, name = ''): string {
  return layout({
    title: `Orchestra ${roomId}`,
    module: '/js/player.js',
    icons: true,
    data: { roomId, state, scores: SCORE_META, sets: SET_META },
    bodyClass: state.noFlash ? 'no-flash' : '',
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
          <input id="name" name="name" maxlength="40" autocomplete="nickname" value="${esc(name)}" required />
          <button class="primary">Join the orchestra</button>
          <p class="hint">Turn your volume up. Keep this page open — your phone is the instrument.</p>
        </form>

        <section data-stage hidden>
          <div class="parts" data-parts data-score="${esc(score.id)}" role="group" aria-label="Your part">
            ${score.parts
              .map(
                (p) =>
                  `<button type="button" class="part" data-part="${esc(p.id)}" title="${esc(p.name)}" data-state="other" aria-pressed="false" disabled>${icon(p.instrument)}<span>${esc(p.name)}</span><small>${esc(p.instrument)}</small></button>`,
              )
              .join('')}
          </div>
          <p class="hint" data-extra>You will be given a part as soon as everything below is ready.</p>

          <div class="now" data-now aria-live="polite">
            <strong data-now-title>Getting ready…</strong>
            <span data-now-detail></span>
          </div>
          <progress data-progress value="0" max="1" hidden></progress>
          <p class="test"><button type="button" data-test>Play a test note</button></p>

          <ul class="checks">
            <li data-check="connection">Connection <span></span></li>
            <li data-check="clock">Clock sync <span></span></li>
            <li data-check="resources">Score &amp; sounds <span></span></li>
            <li data-check="audio">Audio <span></span></li>
          </ul>

        </section>

        <noscript><p class="error">This page needs JavaScript to keep time and make sound.</p></noscript>
        ${credits(state, 'credit')}
      </main>
    </orchestra-player>
    <div class="glow" data-glow aria-hidden="true"></div>
    <dialog class="ask" data-flash-poll>
      <h2>Flashing lights?</h2>
      <p>The conductor would like to use flashing lights: phone screens that flash in time with the music.</p>
      <p>Is that all right for you? <strong>Your answer is anonymous</strong> — nobody is told who said what — and a single “no” keeps the lights off for everyone.</p>
      <div class="ask-buttons">
        <button type="button" data-vote="no" class="primary">No, please don't</button>
        <button type="button" data-vote="yes">Yes, that's fine</button>
      </div>
    </dialog>
    ${curtain(false)}`,
  });
}
