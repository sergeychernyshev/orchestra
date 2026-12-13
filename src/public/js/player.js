import { Room, roomData, findScore } from './room.js';
import { ClockSync, syncQuality } from './clock.js';
import { Performer, runCheck, keepAwake, releaseAwake } from './audio.js';
import { renderNow, renderParts, renderCredit, renderScoreCredit, showCurtain, QUALITY_LABEL } from './ui.js';
import { CHIRP_HZ, PATTERN } from './calibrate.js';
import { lightTrack, glowAt } from './lights.js';

const NAME_KEY = 'orchestra:name';

class OrchestraPlayer extends HTMLElement {
  connectedCallback() {
    const data = roomData();
    const $ = (selector) => this.querySelector(selector);

    const room = new Room({ roomId: data.roomId });
    const clock = new ClockSync(room);
    const performer = new Performer(clock);

    let state = data.state;
    let you = null;
    let joined = false;
    let replaced = false;
    let playingKey = null;
    let ended = false;

    const score = () => findScore(data.scores, state);

    // ---------- joining (the tap that also unlocks audio) ----------

    const form = $('[data-join]');
    const stage = $('[data-stage]');
    // The server pre-fills the name from a cookie; this covers devices that only have the older local copy.
    if (!form.elements.name.value) form.elements.name.value = localStorage.getItem(NAME_KEY) ?? '';

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = form.elements.name.value.trim();
      // the question about flashing lights has to be answered, unless the conductor has ruled them out
      if (!name || (!state.flashRuledOut && !flashChoice())) return;
      localStorage.setItem(NAME_KEY, name);
      // remembered for a year, so the field is already filled in the next time this device opens any room
      document.cookie = `name=${encodeURIComponent(name)}; Path=/; Max-Age=31536000; SameSite=Lax`;
      joined = true;
      form.hidden = true;
      stage.hidden = false;
      performer.unlock();
      keepAwake();
      room.send({ type: 'hello', name, flash: flashChoice() });
      update();
    });

    // ---------- flashing lights: anyone with this page open can ask for none, joined or not ----------

    // Nothing is selected until the person chooses, and nothing is remembered: every time the page is opened
    // the question is asked again, and until it is answered the room treats this page as a "no".
    const flashRadios = [...document.querySelectorAll('input[name="flash"]')];
    const flashChoice = () => flashRadios.find((radio) => radio.checked)?.value ?? null;
    // a concert the conductor has decided to run without flashing lights has nothing to ask
    const flashSection = document.querySelector('[data-flash-choice]');
    const renderFlashQuestion = () => {
      flashSection.hidden = state.flashRuledOut;
      for (const radio of flashRadios) radio.required = !state.flashRuledOut;
    };
    for (const radio of flashRadios) {
      radio.checked = false; // some browsers put back what was ticked before a reload
      radio.addEventListener('change', () => room.send({ type: 'flash', choice: flashChoice() }));
    }

    // ---------- part and sound settings ----------

    const partTiles = $('[data-parts]');
    partTiles.addEventListener('click', (event) => {
      const tile = event.target.closest('button[data-part]');
      if (tile && tile.dataset.state !== 'primary') room.send({ type: 'part', partId: tile.dataset.part });
    });

    const testButton = $('[data-test]');
    // once the conductor has started the piece (count-in included), nobody should be making stray sounds
    const showOn = () => Boolean(state.playback && clock.serverNow() < state.playback.endAt);
    testButton.addEventListener('click', async () => {
      if (showOn()) return;
      await performer.unlock();
      performer.testNote(you?.partId ?? score().parts[0].id);
    });

    // ---------- room events ----------

    const applyScore = () => {
      const s = score();
      $('[data-score-title]').textContent = s.title;
      $('[data-score-composer]').textContent = s.composer;
      performer.load(s.id, state.setId);
      renderCredit(document, data.sets, state.setId);
      renderScoreCredit(document, score());
    };

    const applyState = (next) => {
      const changed = next.scoreId !== state.scoreId || next.setId !== state.setId;
      state = next;
      if (changed) applyScore();
      update();
    };

    room.addEventListener('welcome', (e) => {
      you = e.detail.you;
      applyState(e.detail.state);
      if (joined) room.send({ type: 'hello', name: localStorage.getItem(NAME_KEY), flash: flashChoice() });
      else if (flashChoice()) room.send({ type: 'flash', choice: flashChoice() });
    });
    room.addEventListener('state', (e) => applyState(e.detail.state));
    room.addEventListener('you', (e) => {
      you = e.detail.you;
      update();
    });
    room.addEventListener('check', (e) => runCheck(performer, clock, e.detail));
    // calibration: the conductor's microphone listens for these to measure this device's real latency
    room.addEventListener('chirp', (e) => PATTERN.forEach((ms) => performer.chirp(e.detail.startAt + ms, CHIRP_HZ)));
    room.addEventListener('close', () => update());
    // the conductor closed the room: stop everything this page was keeping alive and say goodbye
    room.addEventListener('ended', () => {
      ended = true;
      clearTimeout(reportTimer);
      performer.shutdown();
      releaseAwake();
      showCurtain();
    });
    room.addEventListener('replaced', () => {
      replaced = true;
      performer.stop();
      update();
    });

    clock.addEventListener('update', () => update());
    performer.addEventListener('change', () => update());

    // ---------- keep playback, the checklist and the conductor's view in step with reality ----------

    const reconcile = () => {
      const pb = state.playback;
      if (!pb || replaced) {
        if (performer.playing) performer.stop();
        playingKey = null;
        return;
      }
      if (!you?.partId) {
        // parts are taken away from a device that is no longer ready (and given back when it is)
        if (performer.playing) performer.stop();
        playingKey = null;
        return;
      }
      if (!joined || performer.score?.id !== pb.scoreId) return;
      const parts = [you.partId, ...you.extra];
      const key = `${pb.startAt}:${parts.join(',')}`;
      if (key !== playingKey || !performer.playing) {
        playingKey = key;
        performer.play(pb, parts);
      }
    };

    const setCheck = (name, status, text) => {
      const item = $(`[data-check="${name}"]`);
      item.dataset.status = status;
      item.querySelector('span').textContent = text;
    };

    const renderChecks = () => {
      setCheck(
        'connection',
        room.connected ? 'good' : 'poor',
        room.connected ? 'connected' : replaced ? 'open in another tab' : 'reconnecting…',
      );
      const quality = syncQuality({ samples: clock.count, rtt: clock.rtt, jitter: clock.jitter });
      setCheck(
        'clock',
        quality,
        quality === 'syncing'
          ? 'syncing…'
          : `${QUALITY_LABEL[quality]} · ±${Math.max(1, Math.round(clock.jitter))} ms · ${Math.round(clock.rtt)} ms round trip`,
      );
      setCheck(
        'resources',
        performer.error ? 'poor' : performer.ready ? 'good' : 'syncing',
        performer.error
          ? `failed: ${performer.error}`
          : performer.ready
            ? 'downloaded'
            : `downloading ${performer.loaded}/${performer.total}`,
      );
      setCheck('audio', performer.audioReady ? 'good' : 'poor', performer.audioReady ? 'on' : 'tap “Play a test note” to enable');
    };

    let reportTimer = 0;
    const report = () => {
      clearTimeout(reportTimer);
      reportTimer = setTimeout(() => {
        room.send({
          type: 'status',
          status: {
            offset: clock.offset,
            rtt: Number.isFinite(clock.rtt) ? clock.rtt : 0,
            jitter: Number.isFinite(clock.jitter) ? clock.jitter : 0,
            samples: clock.count,
            loaded: performer.loaded,
            total: performer.total,
            audio: joined && performer.audioReady,
            trim: performer.trim,
            latency: performer.latency,
          },
        });
      }, 250);
    };

    const renderExtra = () => {
      const names = (you?.extra ?? []).map((id) => score().parts.find((p) => p.id === id)?.name).filter(Boolean);
      const line = $('[data-extra]');
      // the tiles only respond once the room has given this device a part
      renderParts(partTiles, score(), { primary: you?.partId, extra: you?.extra, enabled: Boolean(you?.partId) });
      const own = score().parts.find((p) => p.id === you?.partId);
      line.textContent = !own
        ? 'You will be given a part as soon as everything below is ready.'
        : names.length
          ? `You play ${own.name}, and also cover ${names.join(', ')} until more players join.`
          : `You play ${own.name}. Tap another instrument to switch.`;
    };

    function update() {
      if (ended) return;
      renderFlashQuestion();
      // latency compensation is set by the conductor, who can hear which device is off
      performer.trim = you?.trim ?? 0;
      reconcile();
      renderExtra();
      renderChecks();
      report();
    }

    // ---------- light mode: the screen glows while this device is sounding a note ----------

    const glow = document.querySelector('[data-glow]');
    let track = [];
    let trackKey = '';
    const renderGlow = () => {
      const pb = state.playback;
      const lit = state.lights !== 'off' && pb && you?.partId && performer.playing && performer.score?.id === pb.scoreId;
      const key = lit ? `${state.lights}:${pb.scoreId}:${pb.rate}:${playingKey}` : '';
      if (key !== trackKey) {
        trackKey = key;
        track = lit ? lightTrack(performer.score, pb.rate ?? 1, [you.partId, ...you.extra], state.lights) : [];
      }
      const now = lit ? glowAt(track, clock.serverNow() - pb.startAt) : null;
      glow.style.opacity = now ? now.level.toFixed(3) : '0';
      if (now) glow.style.backgroundColor = now.color;
    };

    const frame = () => {
      if (ended) {
        glow.style.opacity = '0';
        return;
      }
      renderGlow();
      testButton.disabled = showOn();
      const allSet = room.connected && clock.synced && performer.ready && performer.audioReady;
      renderNow(this, {
        playback: state.playback,
        score: score(),
        clock,
        idleTitle: replaced ? 'Paused' : allSet ? 'Ready' : 'Getting ready…',
        idleDetail: replaced ? 'This concert hall is open in another tab.' : allSet ? 'Waiting for the conductor to start.' : '',
      });
      requestAnimationFrame(frame);
    };

    applyScore();
    update();
    room.connect();
    requestAnimationFrame(frame);
  }
}

customElements.define('orchestra-player', OrchestraPlayer);
