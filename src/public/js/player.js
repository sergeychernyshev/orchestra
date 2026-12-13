import { Room, roomData } from './room.js';
import { ClockSync, syncQuality } from './clock.js';
import { Performer, runCheck, keepAwake } from './audio.js';
import { renderNow, QUALITY_LABEL } from './ui.js';
import { CHIRP_HZ, PATTERN } from './calibrate.js';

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

    const score = () => data.scores.find((s) => s.id === state.scoreId);

    // ---------- joining (the tap that also unlocks audio) ----------

    const form = $('[data-join]');
    const stage = $('[data-stage]');
    form.elements.name.value = localStorage.getItem(NAME_KEY) ?? '';

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = form.elements.name.value.trim();
      if (!name) return;
      localStorage.setItem(NAME_KEY, name);
      joined = true;
      form.hidden = true;
      stage.hidden = false;
      performer.unlock();
      keepAwake();
      room.send({ type: 'hello', name });
      update();
    });

    // ---------- part and sound settings ----------

    const partSelect = $('[data-part]');
    partSelect.addEventListener('change', () => room.send({ type: 'part', partId: partSelect.value }));

    $('[data-test]').addEventListener('click', async () => {
      await performer.unlock();
      performer.testNote(you?.partId ?? score().parts[0].id);
    });

    // ---------- room events ----------

    const applyScore = () => {
      const s = score();
      $('[data-score-title]').textContent = s.title;
      $('[data-score-composer]').textContent = s.composer;
      partSelect.replaceChildren(...s.parts.map((p) => new Option(`${p.name} · ${p.instrument}`, p.id)));
      if (performer.score?.id !== s.id) performer.load(s.id);
    };

    const applyState = (next) => {
      const scoreChanged = next.scoreId !== state.scoreId;
      state = next;
      if (scoreChanged) applyScore();
      update();
    };

    room.addEventListener('welcome', (e) => {
      you = e.detail.you;
      applyState(e.detail.state);
      if (joined) room.send({ type: 'hello', name: localStorage.getItem(NAME_KEY) });
    });
    room.addEventListener('state', (e) => applyState(e.detail.state));
    room.addEventListener('you', (e) => {
      you = e.detail.you;
      update();
    });
    room.addEventListener('check', (e) => runCheck(performer, clock, e.detail));
    // calibration: the director's microphone listens for these to measure this device's real latency
    room.addEventListener('chirp', (e) => PATTERN.forEach((ms) => performer.chirp(e.detail.startAt + ms, CHIRP_HZ)));
    room.addEventListener('close', () => update());
    room.addEventListener('replaced', () => {
      replaced = true;
      performer.stop();
      update();
    });

    clock.addEventListener('update', () => update());
    performer.addEventListener('change', () => update());

    // ---------- keep playback, the checklist and the director's view in step with reality ----------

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
      // the part picker only means something once the room has given this device a part
      if (!partSelect.querySelector('option[value=""]')) {
        const waiting = new Option('assigned when you are ready', '');
        waiting.hidden = true;
        partSelect.prepend(waiting);
      }
      if (document.activeElement !== partSelect) partSelect.value = you?.partId ?? '';
      partSelect.disabled = !you?.partId;
      line.hidden = names.length === 0;
      line.textContent = names.length ? `Also covering ${names.join(', ')} until more players join.` : '';
    };

    function update() {
      // latency compensation is set by the director, who can hear which device is off
      performer.trim = you?.trim ?? 0;
      reconcile();
      renderExtra();
      renderChecks();
      report();
    }

    const frame = () => {
      const allSet = room.connected && clock.synced && performer.ready && performer.audioReady;
      renderNow(this, {
        playback: state.playback,
        score: score(),
        clock,
        idleTitle: replaced ? 'Paused' : allSet ? 'Ready' : 'Getting ready…',
        idleDetail: replaced ? 'This room is open in another tab.' : allSet ? 'Waiting for the director to start.' : '',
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
