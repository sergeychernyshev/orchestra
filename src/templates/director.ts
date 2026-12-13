import qrcode from 'qrcode-generator';
import { RoomState } from '../do';
import { SCORES, SCORE_META } from '../scores';
import { esc, layout } from './layout';

export function renderDirector(roomId: string, token: string, joinUrl: string, state: RoomState): string {
  const qr = qrcode(0, 'M');
  qr.addData(joinUrl);
  qr.make();
  // the QR standard requires a quiet zone of 4 modules on every side; margin is in the same units as cellSize
  const qrSvg = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });

  return layout({
    title: `Directing ${roomId}`,
    module: '/js/director.js',
    bodyClass: 'director',
    data: { roomId, token, state, scores: SCORE_META },
    body: `
    <orchestra-director>
      <header>
        <a href="/" class="brand">Orchestra</a>
        <span class="room-code">${esc(roomId)}</span>
        <span class="conn" data-conn>connecting…</span>
      </header>

      <main>
        <section class="card invite">
          <div class="qr" role="img" aria-label="QR code to join the room">${qrSvg}</div>
          <div>
            <h2>Players join at</h2>
            <p class="join-url"><a href="${esc(joinUrl)}">${esc(joinUrl.replace(/^https?:\/\//, ''))}</a></p>
            <p class="hint">Bookmark this page: its address is your director's key to room ${esc(roomId)}.</p>
          </div>
        </section>

        <section class="card controls">
          <div class="field">
            <label for="score">Score</label>
            <select id="score" data-score>
              ${SCORES.map((s) => `<option value="${esc(s.id)}"${s.id === state.scoreId ? ' selected' : ''}>${esc(s.title)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="lead">Count-in</label>
            <select id="lead" data-lead>
              <option value="3000">3 seconds</option>
              <option value="5000" selected>5 seconds</option>
              <option value="10000">10 seconds</option>
            </select>
          </div>
          <div class="field">
            <label for="monitor">This device</label>
            <select id="monitor" data-monitor>
              <option value="silent">silent</option>
              <option value="all">plays all parts</option>
            </select>
          </div>
          <div class="buttons">
            <button type="button" data-check disabled>Sound check</button>
            <button type="button" data-start class="primary" disabled>Start</button>
            <button type="button" data-stop class="danger" hidden>Stop</button>
          </div>
          <p class="hint" data-own>
            This device: <span data-own-status>syncing…</span>
            <span data-unlock-hint><button type="button" data-unlock class="link">Enable audio here</button> to hear the sound check.</span>
          </p>
        </section>

        <div class="now" data-now aria-live="polite">
          <strong data-now-title>Waiting for players</strong>
          <span data-now-detail></span>
        </div>
        <progress data-progress value="0" max="1" hidden></progress>

        <section class="card">
          <h2>Players <small data-summary></small></h2>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Player</th>
                  <th scope="col">Part</th>
                  <th scope="col">Ready</th>
                  <th scope="col">Sounds</th>
                  <th scope="col">Audio</th>
                  <th scope="col" title="Quality of the clock estimate">Sync</th>
                  <th scope="col" class="num" title="How far the device's clock is from the server's">Clock offset</th>
                  <th scope="col" class="num" title="Best network round trip; the estimate is accurate to within half of it">Round trip</th>
                  <th scope="col" class="num" title="Spread of the best offset estimates">Jitter</th>
                  <th scope="col" class="num" title="Output latency reported by the device plus the player's manual compensation">Latency + trim</th>
                </tr>
              </thead>
              <tbody data-roster>
                <tr class="empty"><td colspan="10">Nobody has joined yet.</td></tr>
              </tbody>
            </table>
          </div>
          <p class="hint">
            <strong>Sound check</strong> makes every device click and flash eight times at the same instants. Tight clicks mean you are ready;
            a device that is audibly off should adjust its latency compensation.
          </p>
        </section>
      </main>
    </orchestra-director>`,
  });
}
