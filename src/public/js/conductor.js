import { Room, roomData, findScore } from './room.js';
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

    const score = () => findScore(data.scores, state);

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
    // What the room says about flashing: whether anyone, player or onlooker, asked for none (never who).
    let flash = { sensitive: false };
    noFlash.addEventListener('change', () => room.send({ type: 'no-flash', on: noFlash.checked }));
    room.addEventListener('flash', (e) => {
      flash = e.detail.flash;
      update();
    });
    const flashNote = $('[data-flash-note]');
    // light mode: the button switches it, the menu picks the colours (and changes them live while it is on)
    const lightsButton = $('[data-lights]');
    const lightTheme = $('[data-light-theme]');
    lightsButton.addEventListener('click', () => room.send({ type: 'lights', theme: state.lights === 'off' ? lightTheme.value : 'off' }));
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

    // ---------- the conductor's own pieces: MIDI files and saved pieces brought into this hall ----------

    const uploadsUrl = `/${data.roomId}/conduct/${data.token}/scores`;
    const fileInput = $('[data-upload-file]');
    const review = $('[data-upload-review]');
    const trackRows = $('[data-upload-tracks]');
    const uploadStatus = $('[data-upload-status]');
    const uploadList = $('[data-uploads]');
    // what the review form is showing: a file not added yet, or a piece of this hall being edited
    let reviewing = null;
    const addButton = review.querySelector('button.primary');

    const say = (text, tone = '') => {
      uploadStatus.textContent = text;
      uploadStatus.hidden = !text;
      uploadStatus.dataset.tone = tone;
    };
    const api = async (url, options) => {
      const response = await fetch(url, options);
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error ?? 'Something went wrong. Please try again.');
      return result;
    };
    const el = (tag, props = {}, ...children) => {
      const node = Object.assign(document.createElement(tag), props);
      node.append(...children);
      return node;
    };
    const minutes = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
    const closeReview = () => {
      reviewing = null;
      fileInput.value = '';
      review.hidden = true;
      trackRows.replaceChildren();
    };

    // choosing a file shows what is in it: nothing is kept until the conductor has looked it over
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files[0];
      closeReview();
      if (!file) return;
      say('Reading the file…');
      try {
        const body = new FormData();
        body.set('file', file);
        showReview(await api(`${uploadsUrl}?preview=1`, { method: 'POST', body }), { file });
        say('');
      } catch (err) {
        fileInput.value = '';
        say(err.message, 'poor');
      }
    });

    const showReview = (preview, source) => {
      reviewing = source;
      addButton.textContent = source.id ? 'Save changes' : 'Add to this concert hall';
      review.elements.title.value = preview.title;
      review.elements.composer.value = preview.composer;
      $('[data-upload-summary]').textContent =
        `${preview.bars} bars at ${preview.bpm} bpm, about ${minutes(preview.durationMs)}. Choose who plays each track.` +
        (source.id ? ' A track you untick is taken out of the piece for good.' : '');
      trackRows.replaceChildren(
        ...preview.tracks.map((track) => {
          const play = el('input', { type: 'checkbox', checked: true, name: 'play', value: String(track.number) });
          play.setAttribute('aria-label', `Play ${track.name}`);
          const instrument = el(
            'select',
            { name: `instrument-${track.number}` },
            ...data.instruments.map((i) => el('option', { value: i.id, selected: i.id === track.instrument }, i.name)),
          );
          instrument.setAttribute('aria-label', `Instrument for ${track.name}`);
          // the name players see on their instrument tile; files often carry odd ones
          const name = el('input', { name: `name-${track.number}`, value: track.name, maxLength: 24, required: true });
          name.setAttribute('aria-label', `Name of track ${track.number}`);
          return el(
            'tr',
            {},
            el('td', {}, play),
            el('td', { className: 'name' }, name),
            el('td', {}, instrument),
            el('td', { className: 'num' }, String(track.notes)),
            el('td', {}, track.range),
          );
        }),
      );
      const warnings = $('[data-upload-warnings]');
      warnings.replaceChildren(...preview.warnings.map((text) => el('li', {}, text)));
      warnings.hidden = preview.warnings.length === 0;
      review.hidden = false;
      review.scrollIntoView({ block: 'nearest' });
    };

    review.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!reviewing) return;
      const editing = reviewing.id;
      const fields = new FormData(review);
      const played = fields.getAll('play').map(Number);
      const numbers = [...trackRows.querySelectorAll('input[name="play"]')].map((box) => Number(box.value));
      const body = new FormData();
      if (!editing) body.set('file', reviewing.file);
      body.set('title', fields.get('title'));
      body.set('composer', fields.get('composer'));
      body.set('drop', JSON.stringify(numbers.filter((n) => !played.includes(n))));
      body.set('names', JSON.stringify(Object.fromEntries(numbers.map((n) => [n, fields.get(`name-${n}`)]))));
      body.set('instruments', JSON.stringify(Object.fromEntries(numbers.map((n) => [n, fields.get(`instrument-${n}`)]))));
      addButton.disabled = true;
      say(editing ? 'Saving…' : 'Adding…');
      try {
        const title = fields.get('title');
        if (editing) {
          await api(`${uploadsUrl}/${editing}`, { method: 'PUT', body });
          closeReview();
          say(`“${title}” has been changed.`, 'good');
        } else {
          const { id } = await api(uploadsUrl, { method: 'POST', body });
          closeReview();
          // put it on the stands straight away, unless something is being played
          if (!state.playback) room.send({ type: 'score', scoreId: id });
          say(`“${title}” is in the Score menu${state.playback ? '' : ' and selected'}.`, 'good');
        }
      } catch (err) {
        say(err.message, 'poor');
      } finally {
        addButton.disabled = false;
      }
    });
    $('[data-upload-cancel]').addEventListener('click', () => {
      closeReview();
      say('');
    });

    uploadList.addEventListener('click', async (event) => {
      const play = event.target.closest('button[data-play]');
      if (play) {
        // puts the piece on the stands, as choosing it in the Score menu does; Start is the next thing to press
        room.send({ type: 'score', scoreId: play.dataset.play });
        scoreSelect.scrollIntoView({ block: 'nearest' });
        $('[data-start]').focus({ preventScroll: true });
        return;
      }
      const edit = event.target.closest('button[data-edit]');
      if (edit) {
        closeReview();
        try {
          showReview(await api(`${uploadsUrl}/${edit.dataset.edit}`), { id: edit.dataset.edit });
          say('');
        } catch (err) {
          say(err.message, 'poor');
        }
        return;
      }
      const button = event.target.closest('button[data-remove]');
      if (!button) return;
      button.disabled = true;
      // a piece that is going away cannot stay open in the review
      if (reviewing?.id === button.dataset.remove) closeReview();
      try {
        await api(`${uploadsUrl}/${button.dataset.remove}`, { method: 'DELETE' });
        say('');
      } catch (err) {
        button.disabled = false;
        say(err.message, 'poor');
      }
    });

    // the Score menu and the list of uploads follow the hall's state; rebuilt only when the uploads change
    let uploadsKey = null;
    const renderUploads = () => {
      const key = JSON.stringify(state.uploads.map((s) => [s.id, s.title]));
      if (key === uploadsKey) return;
      uploadsKey = key;
      const option = (s) => el('option', { value: s.id }, s.title);
      scoreSelect.replaceChildren(...data.scores.map(option));
      if (state.uploads.length) scoreSelect.append(el('optgroup', { label: 'Uploaded to this hall' }, ...state.uploads.map(option)));
      uploadList.replaceChildren(
        ...state.uploads.map((s) => {
          const remove = el('button', { type: 'button' }, 'Remove');
          remove.dataset.remove = s.id;
          remove.setAttribute('aria-label', `Remove ${s.title}`);
          const play = el('button', { type: 'button', className: 'primary' }, 'Play');
          play.dataset.play = s.id;
          play.setAttribute('aria-label', `Play ${s.title}`);
          const about = [s.composer, `${s.parts.length} part${s.parts.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
          const edit = el('button', { type: 'button' }, 'Edit');
          edit.dataset.edit = s.id;
          edit.setAttribute('aria-label', `Edit ${s.title}`);
          // saved to the conductor's own device, to be brought into another hall later
          const save = el('a', { className: 'button', href: `/${data.roomId}/scores/${s.id}.json?download`, download: '' }, 'Download');
          save.setAttribute('aria-label', `Download ${s.title}`);
          return el('li', {}, el('span', {}, el('strong', {}, s.title), el('small', {}, about)), el('div', {}, play, edit, save, remove));
        }),
      );
      uploadList.hidden = state.uploads.length === 0;
    };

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

      renderUploads();
      scoreSelect.value = state.scoreId;
      scoreSelect.disabled = playing;
      // a piece's Play button rests while that piece is the one on the stands, or while anything is playing
      for (const button of uploadList.querySelectorAll('button[data-play]')) {
        const chosen = button.dataset.play === state.scoreId;
        button.disabled = playing || chosen;
        const label = chosen ? 'Selected' : 'Play';
        if (button.textContent !== label) button.textContent = label;
      }
      setSelect.value = state.setId;
      setSelect.disabled = playing;
      const lit = state.lights !== 'off';
      if (lit) lightTheme.value = state.lights;
      lightsButton.textContent = `Lights: ${lit ? 'on' : 'off'}`;
      lightsButton.setAttribute('aria-pressed', String(lit));
      noFlash.checked = state.noFlash;
      // The box is the conductor's own choice; it also shows ticked, and locked, while the room has not agreed
      // to flashing. The conductor can take back their own choice but cannot overrule the room.
      noFlash.disabled = !room.connected || (flash.sensitive && !state.flashRuledOut);
      flashNote.hidden = !flash.sensitive || state.flashRuledOut;
      lightsButton.disabled = !room.connected || state.noFlash;
      lightTheme.disabled = state.noFlash;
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
        idleTitle: count ? `${count} player${count === 1 ? '' : 's'} in the hall` : 'Waiting for players',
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
