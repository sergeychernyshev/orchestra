import { RoomState } from '../do';
import { Score, SCORES, SCORE_META } from '../scores';
import { SETS, SET_META } from '../sets';
import { LIGHT_THEMES } from '../public/js/lights.js';
import { INSTRUMENT_CHOICES } from '../upload';
import { esc, joinQr, layout, credits } from './layout';

export function renderConductor(roomId: string, token: string, joinUrl: string, state: RoomState): string {
  const qrSvg = joinQr(joinUrl);
  const option = (s: Score) => `<option value="${esc(s.id)}"${s.id === state.scoreId ? ' selected' : ''}>${esc(s.title)}</option>`;

  return layout({
    title: `Conducting ${roomId}`,
    module: state.closed ? undefined : '/js/conductor.js',
    icons: true,
    bodyClass: `conductor${state.noFlash ? ' no-flash' : ''}`,
    data: { roomId, token, state, scores: SCORE_META, sets: SET_META, instruments: INSTRUMENT_CHOICES },
    body: `
    <orchestra-conductor${state.closed ? ' class="closed"' : ''}>
      <header>
        <a href="/" class="brand">Orchestra</a>
        <span class="room-code">${esc(roomId)}</span>
        <label class="no-flash-toggle" title="For audiences and players who may be sensitive to flashing light: switches off light mode and the flash of the sound check on every device">
          <input type="checkbox" data-no-flash${state.noFlash ? ' checked' : ''} /> No flashing lights
        </label>
        <span class="conn" data-conn>connecting…</span>
      </header>

      <main>
        <p class="notice" data-flash-note role="status" hidden>Flashing lights are off: someone has asked for none, or has not answered yet. They stay off until everyone has said they are fine with them.</p>
        <section class="card" data-closed${state.closed ? '' : ' hidden'}>
          <h2>This concert hall is closed</h2>
          <p>Everyone has been disconnected and thanked. <a href="/">Open a new concert hall</a> for the next concert.</p>
        </section>

        <section class="card invite">
          <a class="qr" href="${esc(joinUrl)}" target="_blank" rel="noopener" aria-label="QR code to join the concert hall; opens the players' page in a new tab">${qrSvg}</a>
          <div>
            <h2>Players join at</h2>
            <p class="join-url"><a href="${esc(joinUrl)}" target="_blank" rel="noopener">${esc(joinUrl.replace(/^https?:\/\//, ''))}</a></p>
            <p class="hint">Bookmark this page: its address is your conductor's key to concert hall ${esc(roomId)}.</p>
            <p class="hint"><a href="/${esc(roomId)}/screen" target="_blank" rel="noopener">Open the big-screen view</a> to project the QR code and player count behind you.</p>
          </div>
        </section>

        <section class="card controls">
          <div class="field">
            <label for="score">Score</label>
            <select id="score" data-score>
              ${SCORES.map(option).join('')}
              ${state.uploads.length ? `<optgroup label="Uploaded to this hall">${state.uploads.map(option).join('')}</optgroup>` : ''}
            </select>
          </div>
          <div class="field">
            <label for="set">Instruments</label>
            <select id="set" data-set>
              ${SETS.map((s) => `<option value="${esc(s.id)}"${s.id === state.setId ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}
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
            <label for="rate">Tempo</label>
            <select id="rate" data-rate>
              ${[60, 70, 80, 90, 100, 110, 120, 130, 140].map((p) => `<option value="${p / 100}"${p === 100 ? ' selected' : ''}>${p === 100 ? 'as written' : `${p}%`}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="lights">Light colours</label>
            <select id="lights" data-light-theme>
              ${LIGHT_THEMES.map((t) => `<option value="${esc(t.id)}"${t.id === state.lights ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}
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
            <button type="button" data-calibrate disabled>Calibrate all</button>
            <button type="button" data-lights aria-pressed="${state.lights !== 'off'}" title="Each phone's screen glows while it is playing a note">Lights: ${state.lights === 'off' ? 'off' : 'on'}</button>
            <button type="button" data-start class="primary" disabled>Start</button>
            <button type="button" data-stop class="danger" hidden>Stop</button>
          </div>
          ${credits(state)}
          <p class="hint" data-own>
            This device: <span data-own-status>syncing…</span>
            <span data-unlock-hint><button type="button" data-unlock class="link">Enable audio here</button> to hear the sound check.</span>
          </p>
        </section>

        <section class="card upload">
          <h2>Your own music</h2>
          <p class="hint">Add a piece from a MIDI file. It stays in this concert hall only and is deleted when the hall closes. To use it again, download it once it is set up and add that file to your next hall.</p>
          <label for="midi">MIDI file (.mid) or a downloaded piece (.json)</label>
          <input id="midi" type="file" accept=".mid,.midi,.json,audio/midi,audio/x-midi,application/json" data-upload-file />
          <p class="hint" data-upload-status role="status" hidden></p>
          <form data-upload-review hidden>
            <div class="upload-fields">
              <div class="field">
                <label for="upload-title">Title</label>
                <input id="upload-title" name="title" maxlength="80" required />
              </div>
              <div class="field">
                <label for="upload-composer">Composer</label>
                <input id="upload-composer" name="composer" maxlength="80" />
              </div>
            </div>
            <p class="hint" data-upload-summary></p>
            <div class="tracks-wrap">
              <table class="tracks">
                <thead>
                  <tr>
                    <th scope="col">Play</th>
                    <th scope="col">Track</th>
                    <th scope="col">Instrument</th>
                    <th scope="col" class="num">Notes</th>
                    <th scope="col">Range</th>
                  </tr>
                </thead>
                <tbody data-upload-tracks></tbody>
              </table>
            </div>
            <ul class="hint" data-upload-warnings hidden></ul>
            <div class="buttons">
              <button class="primary">Add to this concert hall</button>
              <button type="button" data-upload-cancel>Cancel</button>
            </div>
          </form>
          <ul class="uploads" data-uploads hidden></ul>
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
                  <th scope="col" class="num" title="Output latency the device reports about itself; already accounted for">Latency</th>
                  <th scope="col" title="Extra milliseconds this device plays early, for latency it does not report. Raise it if the device sounds late, lower it if early.">Compensation</th>
                </tr>
              </thead>
              <tbody data-roster>
                <tr class="empty"><td colspan="11">Nobody has joined yet.</td></tr>
              </tbody>
            </table>
          </div>
          <p class="hint" data-calibration role="status"></p>
          <p class="hint">
            <strong>Calibrate</strong> measures a device's real latency: it chirps, this device listens through its microphone and sets
            the compensation for you. Keep the room quiet, this device's volume up, and the player within earshot.
          </p>
          <p class="hint">
            <strong>Sound check</strong> makes every device click and flash (unless “No flashing lights” is ticked) eight times at the same instants. Tight clicks mean you are ready;
            for a device that is audibly off, press its <strong>Test</strong> button to hear it against this device alone, then raise its
            compensation if it is late (Bluetooth speakers usually are) or lower it if it is early, and test again.
          </p>
        </section>
      
        <section class="card end">
          <div>
            <h2>After the concert</h2>
            <p class="hint">
              Closing the concert hall disconnects every device, deletes the pieces you uploaded, draws a curtain with a thank-you on the players' screens, and lets their phones
              stop keeping time, audio and the screen awake. It cannot be reopened.
            </p>
          </div>
          <button type="button" data-close class="danger">Close concert hall</button>
        </section>
      </main>
    </orchestra-conductor>`,
  });
}
