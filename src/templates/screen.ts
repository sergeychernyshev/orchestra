import { RoomState } from '../do';
import { findScore, SCORE_META } from '../scores';
import { SET_META } from '../sets';
import { curtain, esc, joinQr, layout, credits } from './layout';

export const playersLabel = (count: number) => (count === 1 ? 'player' : 'players');

/** Projector view: join instructions and the size of the orchestra, readable from the back of the room. */
export function renderScreen(roomId: string, joinUrl: string, state: RoomState, count: number): string {
  const score = findScore(state);
  const shownUrl = joinUrl.replace(/^https?:\/\//, '');

  return layout({
    title: `Orchestra ${roomId}`,
    module: '/js/screen.js',
    bodyClass: `screen${state.noFlash ? ' no-flash' : ''}`,
    data: { roomId, state, count, scores: SCORE_META, sets: SET_META },
    body: `
    <orchestra-screen>
      <div class="screen-join" style="--chars: ${shownUrl.length}">
        <p class="screen-lede">Join the orchestra — your phone is the instrument</p>
        <p class="screen-url">${esc(shownUrl)}</p>
      </div>

      <div class="screen-qr" role="img" aria-label="QR code to join the concert hall">${joinQr(joinUrl)}</div>

      <div class="screen-info">
        <p class="screen-count" aria-live="polite">
          <strong data-count>${count}</strong> <span data-count-label>${playersLabel(count)}</span>
        </p>

        <p class="screen-piece">
          <strong data-piece-title>${esc(score.title)}</strong>
          <span data-piece-composer>${esc(score.composer)}</span>
        </p>
        <div class="now" data-now data-mode="idle">
          <strong data-now-title></strong>
          <span data-now-detail></span>
        </div>
        <progress data-progress value="0" max="1" hidden></progress>
      </div>
      ${credits(state, 'credit')}
      <button type="button" class="screen-full" data-fullscreen hidden>Full screen</button>
    </orchestra-screen>
    ${curtain(false)}`,
  });
}
