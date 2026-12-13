// Automatic latency calibration: the conductor's device listens, through its microphone, to chirps that a
// player's device plays at known instants, and works out how late (or early) that device really sounds.
//
// Every measurement goes through the same microphone and the same clock mapping, so their unknown delays are
// identical for every device. The conductor's own speaker is measured first as the reference, and each player is
// corrected to land where the reference does. Distance counts too: sound takes about 3 ms per metre.

export const CHIRP_HZ = 3000;
/** Chirp times within one measurement, in ms. Unevenly spaced so the pattern only lines up one way. */
export const PATTERN = [0, 450, 1050, 1800];

const WINDOW_S = 0.004;
const workletReady = new WeakMap();

/**
 * Finds by how many milliseconds the chirp pattern in a recording is shifted from where it was expected.
 *
 * @param samples   mono recording
 * @param sampleRate
 * @param expected  expected chirp onsets, in seconds from the start of the recording
 * @param minLagMs / maxLagMs  range of shifts to consider
 * @returns {{ lagMs: number, ok: boolean }}  ok is false when the pattern was not clearly heard
 */
export function findLag(samples, sampleRate, expected, minLagMs, maxLagMs) {
  // 1. loudness of the chirp frequency, once per millisecond (Goertzel filter over a short window)
  const hop = sampleRate / 1000;
  const size = Math.round(sampleRate * WINDOW_S);
  const count = Math.max(0, Math.floor((samples.length - size) / hop));
  const envelope = new Float32Array(count);
  const coefficient = 2 * Math.cos((2 * Math.PI * CHIRP_HZ) / sampleRate);
  for (let i = 0; i < count; i++) {
    const start = Math.round(i * hop);
    let s1 = 0;
    let s2 = 0;
    for (let j = 0; j < size; j++) {
      const s0 = samples[start + j] + coefficient * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    envelope[i] = Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coefficient * s1 * s2));
  }

  // 2. keep only the rises: a chirp's onset is sharp, while its echoes and steady noise are not
  const onset = new Float32Array(count);
  for (let i = 3; i < count; i++) onset[i] = Math.max(0, envelope[i] - envelope[i - 3]);

  // 3. slide the expected pattern over the recording and keep the shift where the onsets line up best
  const at = (index) => (index >= 1 && index < count - 1 ? Math.max(onset[index - 1], onset[index], onset[index + 1]) : 0);
  let best = { score: 0, lagMs: 0, hits: [] };
  let total = 0;
  let lags = 0;
  for (let lagMs = minLagMs; lagMs <= maxLagMs; lagMs++) {
    const hits = expected.map((seconds) => at(Math.round(seconds * 1000) + lagMs));
    // the quietest chirps decide the score, so one loud bang cannot win on its own
    const score = hits.reduce((sum, v) => sum + Math.sqrt(v), 0) ** 2;
    total += score;
    lags++;
    if (score > best.score) best = { score, lagMs, hits };
  }

  const strongest = Math.max(...best.hits, 0);
  const heard = best.hits.filter((v) => v >= strongest * 0.2).length;
  const ok = best.score > 0 && heard >= expected.length - 1 && best.score > 5 * (total / lags);
  return { lagMs: best.lagMs, ok };
}

/** Opens the microphone into the performer's audio context and keeps the last few seconds of what it hears. */
export async function openMic(performer) {
  const ctx = performer.context;
  // iOS only records in the play-and-record session
  if (navigator.audioSession) {
    try {
      navigator.audioSession.type = 'play-and-record';
    } catch {}
  }
  // the browser's call-quality processing would remove exactly the sounds we are listening for
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
  // a worklet may only be registered once per audio context
  workletReady.has(ctx) || workletReady.set(ctx, ctx.audioWorklet.addModule('/js/recorder-worklet.js'));
  await workletReady.get(ctx);
  const source = ctx.createMediaStreamSource(stream);
  const recorder = new AudioWorkletNode(ctx, 'orchestra-recorder', { numberOfOutputs: 0 });
  source.connect(recorder);

  let chunks = [];
  recorder.port.onmessage = (event) => {
    chunks.push(event.data);
    // ten seconds is far more than one measurement needs
    while (chunks.length && chunks[0].time < event.data.time - 10) chunks.shift();
  };

  return {
    /** The recording between two context times, as one array starting at `from`. */
    take(from, to) {
      const samples = new Float32Array(Math.ceil((to - from) * ctx.sampleRate));
      for (const chunk of chunks) {
        const offset = Math.round((chunk.time - from) * ctx.sampleRate);
        for (let i = Math.max(0, -offset); i < chunk.data.length && offset + i < samples.length; i++) {
          samples[offset + i] = chunk.data[i];
        }
      }
      return samples;
    },
    close() {
      source.disconnect();
      recorder.port.onmessage = null;
      for (const track of stream.getTracks()) track.stop();
      if (navigator.audioSession) {
        try {
          navigator.audioSession.type = 'playback';
        } catch {}
      }
    },
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Listens for one chirp pattern that starts at server time `startAt` and reports how far off it was heard.
 * The lag is in the microphone's own terms; only the difference between two measurements means anything.
 */
export async function measure(mic, performer, startAt, minLagMs, maxLagMs) {
  const ctx = performer.context;
  const scheduled = PATTERN.map((ms) => performer.contextTimeOf(startAt + ms));
  const from = scheduled[0] + minLagMs / 1000 - 0.05;
  const to = scheduled[scheduled.length - 1] + maxLagMs / 1000 + 0.1;
  while (ctx.currentTime < to + 0.15) await sleep(50);
  return findLag(
    mic.take(from, to),
    ctx.sampleRate,
    scheduled.map((time) => time - from),
    minLagMs,
    maxLagMs,
  );
}
