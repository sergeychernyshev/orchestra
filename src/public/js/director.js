import { Room, roomData } from './room.js';
import { ClockSync, syncQuality } from './clock.js';
import { Performer, runCheck } from './audio.js';
import { renderNow, formatOffset, QUALITY_LABEL } from './ui.js';

const isReady = (p) =>
  Boolean(p.name && p.status && p.status.audio && p.status.samples >= 5 && p.status.total > 0 && p.status.loaded === p.status.total);

class OrchestraDirector extends HTMLElement {
  connectedCallback() {
    const data = roomData();
    const $ = (selector) => this.querySelector(selector);

    const room = new Room({ roomId: data.roomId, token: data.token });
    const clock = new ClockSync(room);
    const performer = new Performer(clock);

    let state = data.state;
    const players = new Map(); // id -> { info, row }
    let playingKey = null;

    const score = () => data.scores.find((s) => s.id === state.scoreId);

    const scoreSelect = $('[data-score]');
    const monitor = $('[data-monitor]');
    const checkButton = $('[data-check]');
    const startButton = $('[data-start]');
    const stopButton = $('[data-stop]');
    const roster = $('[data-roster]');
    const emptyRow = roster.querySelector('.empty');

    // ---------- controls ----------

    scoreSelect.addEventListener('change', () => room.send({ type: 'score', scoreId: scoreSelect.value }));
    checkButton.addEventListener('click', () => room.send({ type: 'check' }));
    startButton.addEventListener('click', () => room.send({ type: 'start', leadMs: Number($('[data-lead]').value) }));
    stopButton.addEventListener('click', () => room.send({ type: 'stop' }));
    $('[data-unlock]').addEventListener('click', () => performer.unlock());
    monitor.addEventListener('change', async () => {
      if (monitor.value === 'all') await performer.unlock();
      update();
    });

    // ---------- roster ----------

    const cell = (row, className = '') => {
      const td = row.insertCell();
      td.className = className;
      return td;
    };

    const createRow = (info) => {
      const row = roster.insertRow();
      const cells = {
        name: cell(row, 'name'),
        part: cell(row),
        ready: cell(row),
        sounds: cell(row),
        audio: cell(row),
        sync: cell(row),
        offset: cell(row, 'num'),
        rtt: cell(row, 'num'),
        jitter: cell(row, 'num'),
        latency: cell(row, 'num'),
        trim: cell(row, 'trim'),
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
      cells.trim.append(trim, ' ms ', test);
      const select = document.createElement('select');
      select.setAttribute('aria-label', 'Part');
      select.addEventListener('change', () => room.send({ type: 'assign', playerId: info.id, partId: select.value }));
      const extra = document.createElement('small');
      extra.className = 'extra';
      cells.part.append(select, extra);
      return { row, cells, select, extra, trim, test, scoreId: null };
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
      const { info, cells, select, extra, trim, test } = entry;
      if (document.activeElement !== trim) trim.value = info.trim ?? 0;
      test.disabled = Boolean(state.playback);
      const s = info.status;
      cells.name.textContent = info.name || '(joining…)';

      if (entry.scoreId !== state.scoreId) {
        entry.scoreId = state.scoreId;
        const none = new Option('—', '');
        none.hidden = true;
        select.replaceChildren(none, ...score().parts.map((p) => new Option(p.name, p.id)));
      }
      if (document.activeElement !== select) select.value = info.partId ?? '';
      select.title = info.partId ? '' : 'Gets a part once ready; choosing one here reserves it';
      const names = (info.extra ?? []).map((id) => score().parts.find((p) => p.id === id)?.name).filter(Boolean);
      extra.textContent = names.length ? ` + ${names.join(', ')}` : '';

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

    // ---------- room events ----------

    const applyState = (next) => {
      const scoreChanged = next.scoreId !== state.scoreId;
      state = next;
      if (scoreChanged || performer.score?.id !== state.scoreId) performer.load(state.scoreId);
      for (const entry of players.values()) renderRow(entry);
      update();
    };

    room.addEventListener('welcome', (e) => {
      resetRoster(e.detail.players);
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
      reconcile();

      const playing = Boolean(state.playback);
      const list = [...players.values()].map((entry) => entry.info);
      const ready = list.filter(isReady).length;

      $('[data-conn]').textContent = room.connected ? 'connected' : 'reconnecting…';
      $('[data-conn]').dataset.status = room.connected ? 'good' : 'poor';

      scoreSelect.value = state.scoreId;
      scoreSelect.disabled = playing;
      checkButton.disabled = playing || !room.connected || list.length === 0;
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

    performer.load(state.scoreId);
    update();
    room.connect();
    requestAnimationFrame(frame);
  }
}

customElements.define('orchestra-director', OrchestraDirector);
