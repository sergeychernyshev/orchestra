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

        <section class="card choice" data-flash-choice role="radiogroup" aria-labelledby="flash-title"${state.flashRuledOut ? ' hidden' : ''}>
          <h2 id="flash-title">Flashing lights during the concert</h2>
          <p class="please">Please choose one</p>
          <label><input type="radio" name="flash" value="ok" form="join" autocomplete="off"${state.flashRuledOut ? '' : ' required'} /> Fine with me</label>
          <label><input type="radio" name="flash" value="no" form="join" autocomplete="off"${state.flashRuledOut ? '' : ' required'} /> No flashing lights, please</label>
          <p class="hint">We’d like phone screens to flash along with the music. If that’s a problem for you, just say no. The lights will stay off for everyone, and no one will know who asked.</p>
        </section>

        <form id="join" data-join class="card">
          <label for="name">Your name</label>
          <input id="name" name="name" maxlength="40" autocomplete="nickname" value="${esc(name)}" required />
          <button class="primary">Join the orchestra</button>
          <p class="hint">Turn your volume up. Keep this page open — your phone is the instrument.</p>
        </form>

        <section data-stage hidden>
          <h2 id="parts-title">Select your main instrument</h2>
          <div class="parts" data-parts data-score="${esc(score.id)}" role="group" aria-labelledby="parts-title">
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

    ${curtain(false)}`,
  });
}
