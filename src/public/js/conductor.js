import { Room, roomData } from './room.js';
import { ClockSync, syncQuality } from './clock.js';
import { Performer, runCheck } from './audio.js';
import { renderNow, renderParts, renderCredit, renderScoreCredit, formatOffset, QUALITY_LABEL } from './ui.js';
import { CHIRP_HZ, PATTERN, openMic, measure } from './calibrate.js';

const isReady = (p) =>
  Boolean(p.name && p.status && p.status.audio && p.status.samples >= 5 && p.status.total > 0 && p.status.loaded === p.status.total);

class OrchestraConductor extends HTMLElement {
  connectedCallback() {
    const data = roomData();
    const $ = (selector) => this.querySelector(selector);

    const room = new Room({ roomId: data.roomId, token: data.token });
    const clock = new ClockSync(room);
    const performer = new Performer(clock);

    let state = data.state;
    const players = new Map(); // id -> { info, row }
    let playingKey = null;
    let ended = false;

    const score = () => data.scores.find((s) => s.id === state.scoreId);

    const scoreSelect = $('[data-score]');
    const setSelect = $('[data-set]');
    const monitor = $('[data-monitor]');
    const checkButton = $('[data-check]');
    const startButton = $('[data-start]');
    const stopButton = $('[data-stop]');
    const roster = $('[data-roster]');
    const emptyRow = roster.querySelector('.empty');

    // ---------- controls ----------

    scoreSelect.addEventListener('change', () => room.send({ type: 'score', scoreId: scoreSelect.value }));
    setSelect.addEventListener('change', () => room.send({ type: 'set', setId: setSelect.value }));
    const noFlash = $('[data-no-flash]');
    // What the room says about flashing: whether somebody asks for reduced motion (never who), and the
    // progress of a question put to every player.
    let flash = { sensitive: false, poll: null };
    const confirmFlash = $('[data-flash-confirm]');
    noFlash.addEventListener('change', () => {
      if (!noFlash.checked && flash.sensitive) {
        // overriding somebody's reduced-motion setting takes the whole room's agreement, every time
        noFlash.checked = true;
        askRoom(null);
        return;
      }
      room.send({ type: 'no-flash', on: noFlash.checked });
    });
    // theme: the light mode to switch on if the room agrees, or null to only allow flashing again
    let wanted = null;
    const askRoom = (theme) => {
      if (flash.poll || confirmFlash.open) return;
      wanted = theme;
      $('[data-flash-sensitive]').hidden = !flash.sensitive;
      confirmFlash.returnValue = 'cancel';
      confirmFlash.showModal();
    };
    confirmFlash.addEventListener(
      'close',
      () => confirmFlash.returnValue === 'ask' && room.send({ type: 'flash-poll', ...(wanted ? { theme: wanted } : {}) }),
    );
    room.addEventListener('flash', (e) => {
      flash = e.detail.flash;
      update();
    });
    const flashNote = $('[data-flash-note]');
    const renderFlashNote = () => {
      const { sensitive, poll, result } = flash;
      const text = poll
        ? `Asking every player about flashing lights: ${poll.answered} of ${poll.total} said yes, ${Math.max(0, Math.ceil((poll.endsAt - clock.serverNow()) / 1000))} s left. One “no” keeps them off.`
        : result === 'refused'
          ? 'Flashing lights stay off: somebody in the room said no.'
          : result === 'unanswered'
            ? 'Flashing lights stay off: not everyone who needed to answer did.'
            : result === 'allowed' && !state.noFlash
              ? `Nobody objected: ${state.lights !== 'off' ? 'light mode is on' : 'flashing lights are allowed again'}.`
              : sensitive && state.noFlash
                ? 'Flashing lights are off because somebody in the room has asked their device to reduce motion.'
                : '';
      flashNote.textContent = text;
      flashNote.hidden = !text;
      flashNote.dataset.tone = poll ? 'asking' : result === 'allowed' && !state.noFlash ? 'good' : 'warn';
    };
    setInterval(() => flash.poll && renderFlashNote(), 500);
    // light mode: the button switches it, the menu picks the colours (and changes them live while it is on)
    const lightsButton = $('[data-lights]');
    const lightTheme = $('[data-light-theme]');
    lightsButton.addEventListener('click', () => {
      if (state.lights !== 'off') room.send({ type: 'lights', theme: 'off' });
      // switching it on always goes through the room: a warning here, then a question on every phone
      else askRoom(lightTheme.value);
    });
    lightTheme.addEventListener('change', () => state.lights !== 'off' && room.send({ type: 'lights', theme: lightTheme.value }));
    checkButton.addEventListener('click', () => room.send({ type: 'check' }));
    startButton.addEventListener('click', () =>
      room.send({ type: 'start', leadMs: Number($('[data-lead]').value), rate: Number($('[data-rate]').value) }),
    );
    stopButton.addEventListener('click', () => room.send({ type: 'stop' }));
    $('[data-unlock]').addEventListener('click', () => performer.unlock());
    monitor.addEventListener('change', async () => {
      if (monitor.value === 'all') await performer.unlock();
      update();
    });

    // ---------- roster ----------

    // each cell carries its column's heading, shown when the table is laid out as cards on narrow screens
    const headings = [...roster.closest('table').querySelectorAll('thead th')].map((th) => th.textContent);
    const cell = (row, className = '') => {
      const td = row.insertCell();
      td.className = className;
      td.dataset.label = headings[td.cellIndex] ?? '';
      return td;
    };

    const createRow = (info) => {
      const row = roster.insertRow();
      const cells = {
        name: cell(row, 'name'),
        part: cell(row, 'parts-cell'),
        ready: cell(row),
        sounds: cell(row),
        audio: cell(row),
        // everything about timing stays together when the row is laid out as a card
        sync: cell(row, 'timing'),
        offset: cell(row, 'num timing'),
        rtt: cell(row, 'num timing'),
        jitter: cell(row, 'num timing'),
        latency: cell(row, 'num timing'),
        trim: cell(row, 'trim timing'),
      };
      const trim = document.createElement('input');
      trim.type = 'number';
      trim.min = -500;
      trim.max = 500;
      trim.step = 5;
      trim.setAttribute('aria-label', 'Latency compensation in milliseconds');
      trim.addEventListener('change', () => room.send({ type: 'trim', playerId: info.id, trim: Number(trim.value) || 0 }));
      const test = document.createElement('button');
      test.type = 'button';
      test.textContent = 'Test';
      test.title = 'Sound check with only this player and this device';
      test.addEventListener('click', async () => {
        await performer.unlock();
        room.send({ type: 'check', playerId: info.id });
      });
      const auto = document.createElement('button');
      auto.type = 'button';
      auto.textContent = 'Calibrate';
      auto.title = 'Measure this device with the microphone and set its compensation';
      auto.addEventListener('click', () => calibrate([info.id]));
      cells.trim.append(trim, ' ms ', test, auto);
      const tiles = document.createElement('div');
      tiles.className = 'parts compact';
      tiles.setAttribute('role', 'group');
      tiles.setAttribute('aria-label', 'Part');
      tiles.addEventListener('click', (event) => {
        const tile = event.target.closest('button[data-part]');
        if (tile && tile.dataset.state !== 'primary') room.send({ type: 'assign', playerId: info.id, partId: tile.dataset.part });
      });
      cells.part.append(tiles);
      return { row, cells, tiles, trim, test, auto };
    };

    const badge = (td, status, text) => {
      td.innerHTML = '';
      const span = document.createElement('span');
      span.className = 'badge';
      span.dataset.status = status;
      span.textContent = text;
      td.append(span);
    };

    const renderRow = (entry) => {
      const { info, cells, tiles, trim, test } = entry;
      if (document.activeElement !== trim) trim.value = info.trim ?? 0;
      test.disabled = Boolean(state.playback);
      entry.auto.disabled = Boolean(state.playback) || calibrating || !isReady(info);
      const s = info.status;
      cells.name.textContent = info.name || '(joining…)';
      cells.name.title = info.name; // long names are cut short by the column; hovering shows the whole name

      // a player who is still joining holds no part yet; picking one here reserves it for them
      renderParts(tiles, score(), { primary: info.partId, extra: info.extra });

      badge(cells.ready, isReady(info) ? 'good' : 'syncing', isReady(info) ? 'ready' : 'not yet');
      if (!s) {
        for (const key of ['sounds', 'audio', 'sync', 'offset', 'rtt', 'jitter', 'latency']) cells[key].textContent = '…';
        return;
      }
      const quality = syncQuality(s);
      cells.sounds.textContent = s.total ? `${s.loaded}/${s.total}` : '…';
      badge(cells.audio, s.audio ? 'good' : 'poor', s.audio ? 'on' : 'locked');
      badge(cells.sync, quality, QUALITY_LABEL[quality]);
      cells.offset.textContent = s.samples ? formatOffset(s.offset) : '…';
      cells.rtt.textContent = s.samples ? `${Math.round(s.rtt)} ms` : '…';
      cells.jitter.textContent = quality === 'syncing' ? '…' : `±${s.jitter.toFixed(1)} ms`;
      cells.latency.textContent = `${Math.round(s.latency)} ms`;
    };

    const upsert = (info) => {
      let entry = players.get(info.id);
      if (!entry) {
        entry = { info, ...createRow(info) };
        players.set(info.id, entry);
      }
      entry.info = info;
      renderRow(entry);
    };

    const remove = (id) => {
      players.get(id)?.row.remove();
      players.delete(id);
    };

    const resetRoster = (list) => {
      const ids = new Set(list.map((p) => p.id));
      for (const id of [...players.keys()]) if (!ids.has(id)) remove(id);
      list.forEach(upsert);
    };

    // ---------- automatic latency calibration ----------

    let calibrating = false;
    const calibrateAll = $('[data-calibrate]');
    const calibrationStatus = $('[data-calibration]');
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    /** Resolves with the schedule the room gave this player's chirps, or null if the room did not answer. */
    const requestChirp = (playerId) =>
      new Promise((resolve) => {
        const done = (value) => {
          clearTimeout(timer);
          room.removeEventListener('chirp', onChirp);
          resolve(value);
        };
        const onChirp = (e) => e.detail.playerId === playerId && done(e.detail);
        const timer = setTimeout(() => done(null), 3000);
        room.addEventListener('chirp', onChirp);
        room.send({ type: 'chirp', playerId });
      });

    async function calibrate(ids) {
      if (calibrating || state.playback) return;
      calibrating = true;
      update();
      const say = (text) => (calibrationStatus.textContent = text);
      const results = [];
      let mic;
      try {
        await performer.unlock();
        say('Waiting for microphone access…');
        mic = await openMic(performer);

        // 1. the reference: where this device's own chirps land in its own microphone
        say('Listening to this device as the reference…');
        const referenceStart = clock.serverNow() + 600;
        PATTERN.forEach((ms) => performer.chirp(referenceStart + ms, CHIRP_HZ));
        const reference = await measure(mic, performer, referenceStart, -100, 400);
        if (!reference.ok) {
          say('Could not hear this device. Turn its volume up, unplug headphones, and try again in a quieter moment.');
          return;
        }

        // 2. each player in turn, corrected to land where the reference did
        for (const id of ids) {
          const entry = players.get(id);
          if (!entry || !isReady(entry.info)) continue;
          const name = entry.info.name;
          say(`Listening to ${name}…`);
          const chirp = await requestChirp(id);
          if (!chirp) {
            results.push(`${name}: no answer`);
            continue;
          }
          const heard = await measure(mic, performer, chirp.startAt, -300, 900);
          if (!heard.ok) {
            results.push(`${name}: not heard`);
            continue;
          }
          const late = heard.lagMs - reference.lagMs;
          const trim = Math.max(-500, Math.min(500, (players.get(id)?.info.trim ?? 0) + late));
          room.send({ type: 'trim', playerId: id, trim });
          results.push(`${name}: ${late === 0 ? 'on time' : `${Math.abs(late)} ms ${late > 0 ? 'late' : 'early'}`} → ${trim} ms`);
          await sleep(200);
        }
        say(results.length ? `Calibrated — ${results.join(' · ')}` : 'Nobody was ready to calibrate.');
      } catch (err) {
        console.error(err);
        say(
          err?.name === 'NotAllowedError'
            ? 'Calibration needs microphone access on this device.'
            : `Calibration failed: ${err?.message ?? err}`,
        );
      } finally {
        mic?.close();
        calibrating = false;
        update();
      }
    }

    calibrateAll.addEventListener('click', () => calibrate([...players.keys()]));

    // ---------- room events ----------

    const applyState = (next) => {
      state = next;
      performer.load(state.scoreId, state.setId);
      for (const entry of players.values()) renderRow(entry);
      update();
    };

    room.addEventListener('welcome', (e) => {
      resetRoster(e.detail.players);
      if (e.detail.flash) flash = e.detail.flash;
      applyState(e.detail.state);
    });
    room.addEventListener('state', (e) => applyState(e.detail.state));
    room.addEventListener('roster', (e) => {
      resetRoster(e.detail.players);
      update();
    });
    room.addEventListener('player', (e) => {
      upsert(e.detail.player);
      update();
    });
    room.addEventListener('left', (e) => {
      remove(e.detail.id);
      update();
    });
    room.addEventListener('check', (e) => runCheck(performer, clock, e.detail));
    room.addEventListener('close', () => update());
    room.addEventListener('ended', () => {
      ended = true;
      performer.shutdown();
      this.classList.add('closed');
      $('[data-closed]').hidden = false;
      $('[data-conn]').textContent = 'closed';
    });

    $('[data-close]').addEventListener('click', () => {
      const count = players.size;
      const who = count ? `${count} player${count === 1 ? '' : 's'}` : 'everyone';
      if (confirm(`Close the room? This disconnects ${who} and cannot be undone.`)) room.send({ type: 'close' });
    });
    clock.addEventListener('update', () => update());
    performer.addEventListener('change', () => update());

    // ---------- derived UI ----------

    const reconcile = () => {
      const pb = state.playback;
      const wanted = pb && monitor.value === 'all' && performer.score?.id === pb.scoreId;
      if (!wanted) {
        if (performer.playing) performer.stop();
        playingKey = null;
        return;
      }
      if (playingKey !== pb.startAt || !performer.playing) {
        playingKey = pb.startAt;
        performer.play(
          pb,
          score().parts.map((p) => p.id),
        );
      }
    };

    function update() {
      if (ended) return;
      reconcile();

      const playing = Boolean(state.playback);
      const list = [...players.values()].map((entry) => entry.info);
      const ready = list.filter(isReady).length;

      $('[data-conn]').textContent = room.connected ? 'connected' : 'reconnecting…';
      $('[data-conn]').dataset.status = room.connected ? 'good' : 'poor';

      scoreSelect.value = state.scoreId;
      scoreSelect.disabled = playing;
      setSelect.value = state.setId;
      setSelect.disabled = playing;
      const lit = state.lights !== 'off';
      if (lit) lightTheme.value = state.lights;
      lightsButton.textContent = `Lights: ${lit ? 'on' : 'off'}`;
      lightsButton.setAttribute('aria-pressed', String(lit));
      noFlash.checked = state.noFlash;
      noFlash.disabled = !room.connected || Boolean(flash.poll);
      renderFlashNote();
      lightsButton.disabled = !room.connected || Boolean(flash.poll);
      renderCredit(document, data.sets, state.setId);
      renderScoreCredit(document, score());
      checkButton.disabled = playing || calibrating || !room.connected || list.length === 0;
      calibrateAll.disabled = playing || calibrating || !room.connected || ready === 0;
      for (const entry of players.values()) entry.auto.disabled = playing || calibrating || !isReady(entry.info);
      startButton.disabled = !room.connected || list.length === 0;
      startButton.hidden = playing;
      stopButton.hidden = !playing;
      startButton.textContent = ready === list.length ? 'Start' : `Start (${list.length - ready} not ready)`;

      emptyRow.hidden = list.length > 0;
      const perPart = score()
        .parts.map((p) => `${p.name} ${list.filter((i) => i.partId === p.id || i.extra?.includes(p.id)).length}`)
        .join(' · ');
      $('[data-summary]').textContent = list.length ? `${ready} of ${list.length} ready — ${perPart}` : '';

      const quality = syncQuality({ samples: clock.count, rtt: clock.rtt, jitter: clock.jitter });
      $('[data-own-status]').textContent =
        (quality === 'syncing'
          ? 'clock syncing…'
          : `clock ${QUALITY_LABEL[quality]} (±${Math.max(1, Math.round(clock.jitter))} ms, ${Math.round(clock.rtt)} ms round trip)`) +
        (performer.audioReady ? ', audio on.' : ', audio locked.');
      $('[data-unlock-hint]').hidden = performer.audioReady;
    }

    const frame = () => {
      if (ended) return;
      const count = players.size;
      renderNow(this, {
        playback: state.playback,
        score: score(),
        clock,
        idleTitle: count ? `${count} player${count === 1 ? '' : 's'} in the room` : 'Waiting for players',
        idleDetail: count ? 'Run a sound check, then start when everyone is ready.' : 'Share the code or the QR code.',
      });
      requestAnimationFrame(frame);
    };

    performer.load(state.scoreId, state.setId);
    update();
    room.connect();
    requestAnimationFrame(frame);
  }
}

customElements.define('orchestra-conductor', OrchestraConductor);
