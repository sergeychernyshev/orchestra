// Downloads the score and instrument samples up front, then plays this device's part
// at the moments the shared (server) clock says each note is due.

import { parsePart } from './score.js';
import { roomData, scoreUrl } from './room.js';
import { tempoMap } from './tempo.js';

const LOOKAHEAD_MS = 1200; // how far ahead notes are handed to the audio thread
const TICK_MS = 200;
const LATE_TOLERANCE_MS = 40; // notes later than this are dropped rather than played out of time

async function fetchOk(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

export class Performer extends EventTarget {
  loaded = 0;
  total = 0;
  error = null;
  trim = 0; // ms; positive plays earlier to compensate for a slow output (e.g. Bluetooth)
  score = null;

  #clock;
  #ctx = null;
  #master = null;
  #bus = null;
  #request = ''; // the score and instrument set last asked for
  #buffers = new Map(); // sample url -> { buffer, offset, level }
  #parts = new Map(); // part id -> { instrument, events }
  #loadId = 0;
  #playback = null;
  #tempo = null; // beat <-> time for the piece being played, tempo changes included
  #events = [];
  #cursor = 0;
  #timer = 0;

  constructor(clock) {
    super();
    this.#clock = clock;
  }

  // ---------- audio context ----------

  #context() {
    if (!this.#ctx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      this.#ctx = new AudioContextClass({ latencyHint: 'interactive' });
      this.#master = this.#ctx.createGain();
      this.#master.connect(this.#ctx.destination);
      this.#ctx.addEventListener('statechange', () => this.#changed());
    }
    return this.#ctx;
  }

  get audioReady() {
    return this.#ctx?.state === 'running';
  }

  get ready() {
    return this.total > 0 && this.loaded === this.total;
  }

  /** Output latency the browser reports, in ms (0 when unknown). */
  get latency() {
    const ctx = this.#ctx;
    return ctx ? Math.round((ctx.outputLatency || ctx.baseLatency || 0) * 1000) : 0;
  }

  /** Must be called from a tap or click: browsers keep audio locked until the user interacts. */
  async unlock() {
    const ctx = this.#context();
    ignoreSilentSwitch();
    // a silent blip inside the gesture is what actually unlocks audio on iOS
    const blip = ctx.createBufferSource();
    blip.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    blip.connect(ctx.destination);
    blip.start();
    await ctx.resume();
    this.#changed();
  }

  #changed() {
    this.dispatchEvent(new Event('change'));
  }

  // ---------- resources ----------

  /**
   * Fetches and decodes everything the score needs, with the sounds of the given instrument set.
   * Call it whenever the room's state arrives: it only does work when the score or the set has changed.
   */
  async load(scoreId, setId) {
    const request = `${scoreId} ${setId}`;
    if (request === this.#request && !this.error) return;
    this.#request = request;
    const loadId = ++this.#loadId;
    this.stop();
    this.score = null;
    this.error = null;
    this.loaded = 0;
    this.total = 2;
    this.#changed();

    try {
      const ctx = this.#context();
      const step = () => {
        if (loadId !== this.#loadId) return;
        this.loaded++;
        this.#changed();
      };

      const [score, instruments] = await Promise.all([
        fetchOk(scoreUrl(roomData().roomId, scoreId))
          .then((r) => r.json())
          .then((v) => (step(), v)),
        fetchOk(`/sets/${setId}.json`).then((r) => r.json()),
      ]);
      if (loadId !== this.#loadId) return;
      step();

      const parts = new Map();
      const urls = new Set();
      for (const part of score.parts) {
        const instrument = instruments[part.instrument];
        if (!instrument) throw new Error(`Unknown instrument "${part.instrument}"`);
        const { events, beats } = parsePart(part.notes);
        if (beats !== score.bars * score.beatsPerBar)
          console.warn(`Part ${part.id} is ${beats} beats long, expected ${score.bars * score.beatsPerBar}`);
        parts.set(part.id, { instrument, events });
        // every instrument is fetched, not just our own: the conductor may reassign parts at any moment
        for (const sample of instrument.samples) urls.add(sample.url);
      }
      this.total += urls.size;
      this.#changed();

      await Promise.all(
        [...urls].map(async (url) => {
          if (!this.#buffers.has(url)) {
            const data = await (await fetchOk(url)).arrayBuffer();
            // callback form: older Safari has no promise-returning decodeAudioData
            const buffer = await new Promise((resolve, reject) => ctx.decodeAudioData(data, resolve, reject));
            this.#buffers.set(url, { buffer, ...measure(buffer) });
          }
          step();
        }),
      );
      if (loadId !== this.#loadId) return;
      // sounds of a set that is no longer in use would only take up memory
      for (const url of [...this.#buffers.keys()]) if (!urls.has(url)) this.#buffers.delete(url);

      this.score = score;
      this.#parts = parts;
      this.#changed();
    } catch (err) {
      if (loadId !== this.#loadId) return;
      console.error(err);
      this.error = String(err.message ?? err);
      this.#changed();
    }
  }

  // ---------- timing ----------

  /** Converts a server timestamp (ms) into the audio context's timeline (s). */
  #audioTime(serverMs, trim = this.trim) {
    const ctx = this.#ctx;
    // device time expressed on the performance.now() timeline
    const perf = serverMs - this.#clock.offset - performance.timeOrigin - trim;
    // Preferred: the browser tells us which context time is leaving the speakers at which performance time,
    // so output latency is accounted for.
    const stamp = ctx.getOutputTimestamp?.();
    if (stamp && stamp.performanceTime > 0 && stamp.contextTime > 0) {
      return stamp.contextTime + (perf - stamp.performanceTime) / 1000;
    }
    return ctx.currentTime + (perf - performance.now()) / 1000 - (ctx.outputLatency || ctx.baseLatency || 0);
  }

  /** The audio context, for code that needs to record into the same timeline (calibration). */
  get context() {
    return this.#context();
  }

  /** Where a server time falls on the audio context's timeline, ignoring this device's own compensation. */
  contextTimeOf(serverMs) {
    return this.#audioTime(serverMs, 0);
  }

  // ---------- playback ----------

  get playing() {
    return this.#playback !== null;
  }

  /** Schedules the given parts of the loaded score. Works mid-piece too (late joiners, reconnects). */
  play(playback, partIds) {
    this.stop();
    if (!this.score || this.score.id !== playback.scoreId) return;

    this.#events = partIds
      .flatMap((id) => {
        const part = this.#parts.get(id);
        return part ? part.events.map((event) => ({ ...event, instrument: part.instrument })) : [];
      })
      .sort((a, b) => a.beat - b.beat);
    this.#cursor = 0;
    this.#playback = playback;
    this.#tempo = tempoMap(this.score, playback.rate ?? 1);

    this.#bus = this.#ctx.createGain();
    // a device covering several parts must not get louder (and clip) with each one
    this.#bus.gain.value = 1 / Math.sqrt(Math.max(1, partIds.length));
    this.#bus.connect(this.#master);

    this.#timer = setInterval(() => this.#tick(), TICK_MS);
    this.#tick();
    this.#changed();
  }

  /** The room has closed: give the audio hardware back to the device. */
  shutdown() {
    this.stop();
    this.#loadId++;
    silentLoop?.pause();
    this.#ctx?.close().catch(() => {});
  }

  stop() {
    if (!this.#playback) return;
    clearInterval(this.#timer);
    this.#playback = null;
    const bus = this.#bus;
    this.#bus = null;
    // fade out whatever is already scheduled or sounding
    const now = this.#ctx.currentTime;
    bus.gain.setValueAtTime(bus.gain.value, now);
    bus.gain.linearRampToValueAtTime(0, now + 0.08);
    setTimeout(() => bus.disconnect(), 300);
    this.#changed();
  }

  #tick() {
    const pb = this.#playback;
    if (!pb || !this.audioReady) return;
    const tempo = this.#tempo;
    const now = this.#clock.serverNow();

    while (this.#cursor < this.#events.length) {
      const event = this.#events[this.#cursor];
      const offset = tempo.msAt(event.beat);
      const at = pb.startAt + offset;
      if (at > now + LOOKAHEAD_MS) break;
      this.#cursor++;
      if (at < now - LATE_TOLERANCE_MS) continue;
      this.#note(event.instrument, event.midi, this.#audioTime(at), (tempo.msAt(event.beat + event.dur) - offset) / 1000, this.#bus);
    }
  }

  #note(instrument, midi, when, seconds, destination) {
    const ctx = this.#ctx;
    const sample = instrument.samples.reduce((a, b) => (Math.abs(b.midi - midi) < Math.abs(a.midi - midi) ? b : a));
    const loaded = this.#buffers.get(sample.url);
    if (!loaded) return;
    const level = (instrument.gain ?? 1) * (instrument.normalize ? loaded.level : 1);

    const start = Math.max(when, ctx.currentTime);
    const source = ctx.createBufferSource();
    source.buffer = loaded.buffer;
    // drums and cymbals have one recording and no pitch to follow
    if (!instrument.unpitched) source.playbackRate.value = 2 ** ((midi - sample.midi) / 12);

    const gain = ctx.createGain();
    gain.gain.value = level;
    source.connect(gain).connect(destination);
    // skip the silence before the sound (it differs per file and per decoder) so the note starts on time
    source.start(start, loaded.offset);

    if (instrument.sustain) {
      // bowed and blown notes last as long as written, then release; struck notes simply ring out
      const end = start + seconds * 0.96;
      gain.gain.setValueAtTime(level, end);
      gain.gain.linearRampToValueAtTime(0, end + 0.07);
      source.stop(end + 0.1);
    }
  }

  /** A single note right now, so a player can hear what their instrument sounds like. */
  testNote(partId) {
    const part = this.#parts.get(partId);
    if (!part || !this.audioReady) return;
    const midi = part.events[0]?.midi ?? 60;
    this.#note(part.instrument, midi, this.#ctx.currentTime + 0.03, 0.8, this.#master);
  }

  /** Sound check: a short click at an exact server time. Returns the delay in ms until it sounds. */
  click(serverMs, accent = false) {
    if (!this.audioReady) return null;
    const ctx = this.#ctx;
    const when = this.#audioTime(serverMs);
    if (when < ctx.currentTime) return null;

    const osc = ctx.createOscillator();
    osc.frequency.value = accent ? 1760 : 1175;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, when);
    gain.gain.linearRampToValueAtTime(0.8, when + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.07);
    osc.connect(gain).connect(this.#master);
    osc.start(when);
    osc.stop(when + 0.08);
    return serverMs - this.#clock.serverNow() - this.trim;
  }

  /** Calibration: a short, sharp burst at an exact server time, for the conductor's microphone to find. */
  chirp(serverMs, frequency) {
    if (!this.audioReady) return;
    const ctx = this.#ctx;
    const when = this.#audioTime(serverMs);
    if (when < ctx.currentTime) return;

    const osc = ctx.createOscillator();
    osc.frequency.value = frequency;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, when);
    gain.gain.linearRampToValueAtTime(1, when + 0.001);
    gain.gain.setValueAtTime(1, when + 0.03);
    gain.gain.linearRampToValueAtTime(0, when + 0.04);
    osc.connect(gain).connect(this.#master);
    osc.start(when);
    osc.stop(when + 0.05);
  }
}

/**
 * Where the sound of a sample really begins, and the gain that brings its peak to full scale.
 * Recorded and MP3-encoded samples start with a little silence and come at very different volumes.
 */
function measure(buffer) {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  let peak = 0;
  for (const data of channels) for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
  if (peak === 0) return { offset: 0, level: 1 };
  const threshold = peak * 0.02;
  let onset = buffer.length;
  for (const data of channels) {
    for (let i = 0; i < onset; i++) {
      if (Math.abs(data[i]) > threshold) {
        onset = i;
        break;
      }
    }
  }
  // start a touch before the threshold crossing so the attack is not clipped
  return { offset: Math.max(0, onset / buffer.sampleRate - 0.002), level: 1 / peak };
}

let silentLoop = null;

/**
 * iOS treats Web Audio as "ambient" sound, which the ring/silent switch mutes. Declaring the page as media
 * playback makes it behave like a music app. Must run inside a tap.
 */
function ignoreSilentSwitch() {
  if (navigator.audioSession) {
    // Audio Session API (Safari 16.4+)
    try {
      navigator.audioSession.type = 'playback';
      return;
    } catch {}
  }
  // Older iOS: a playing media element moves the whole page to the playback category, so loop a silent one.
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIOS || silentLoop) return;
  const samples = 4410; // half a second of 8-bit silence at 8820 Hz
  const wav = new Uint8Array(44 + samples).fill(128);
  const view = new DataView(wav.buffer);
  const tag = (offset, text) => [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  tag(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8820, true);
  view.setUint32(28, 8820, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  tag(36, 'data');
  view.setUint32(40, samples, true);
  silentLoop = new Audio(URL.createObjectURL(new Blob([wav], { type: 'audio/wav' })));
  silentLoop.loop = true;
  silentLoop.setAttribute('playsinline', '');
  silentLoop.play().catch(() => {});
}

/** Runs the conductor's sound check on this device: clicks through the speaker, flashes on the screen. */
export function runCheck(performer, clock, { startAt, count, intervalMs }) {
  for (let i = 0; i < count; i++) {
    const at = startAt + i * intervalMs;
    performer.click(at, i % 4 === 0);
    const delay = at - clock.serverNow();
    if (delay < 0) continue;
    setTimeout(() => {
      document.body.classList.add('flash');
      setTimeout(() => document.body.classList.remove('flash'), 90);
    }, delay);
  }
}

/** Keeps the screen on: a sleeping phone suspends its audio and timers. */
let wantAwake = false;
let wakeLock = null;

async function requestWakeLock() {
  if (!wantAwake || document.hidden) return;
  try {
    wakeLock = (await navigator.wakeLock?.request('screen')) ?? null;
  } catch {}
}

export function keepAwake() {
  if (wantAwake) return;
  wantAwake = true;
  requestWakeLock();
  // the browser drops the lock whenever the page is hidden
  document.addEventListener('visibilitychange', requestWakeLock);
}

/** The room has closed: let the screen sleep again. */
export function releaseAwake() {
  wantAwake = false;
  document.removeEventListener('visibilitychange', requestWakeLock);
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}
