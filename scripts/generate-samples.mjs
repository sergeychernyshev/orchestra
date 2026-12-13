// Synthesises the instrument samples listed in src/public/instruments.json as 16-bit mono WAV files.
// These are stand-ins: drop real recordings at the same URLs (or edit instruments.json) to upgrade the sound.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'public');
const instruments = JSON.parse(readFileSync(join(root, 'instruments.json'), 'utf8'));
const RATE = 22050;
const TAU = Math.PI * 2;
const freq = (midi) => 440 * 2 ** ((midi - 69) / 12);

// deterministic noise so regenerating produces identical files
let seed = 1;
const noise = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 31 - 1;

/** Sum of harmonics with a shared vibrato; amp(n) gives the level of the n-th harmonic. */
function harmonic(f, seconds, { amp, vibratoHz = 0, vibratoDepth = 0, attack, breath = 0 }) {
  const out = new Float32Array(Math.floor(seconds * RATE));
  const max = Math.floor(RATE / 2 / f / 1.1);
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / RATE;
    const vib = 1 + vibratoDepth * Math.min(1, t / 0.4) * Math.sin(TAU * vibratoHz * t);
    phase += (TAU * f * vib) / RATE;
    let v = 0;
    for (let n = 1; n <= max && n <= 24; n++) v += amp(n) * Math.sin(n * phase);
    v += breath * noise();
    out[i] = v * Math.min(1, t / attack);
  }
  return out;
}

const synths = {
  flute: (f) =>
    harmonic(f, 2, { amp: (n) => [1, 0.28, 0.1, 0.03][n - 1] ?? 0, vibratoHz: 5, vibratoDepth: 0.003, attack: 0.06, breath: 0.015 }),
  violin: (f) => harmonic(f, 2, { amp: (n) => 1 / n ** 1.15, vibratoHz: 5.6, vibratoDepth: 0.005, attack: 0.07 }),
  cello: (f) => harmonic(f, 2, { amp: (n) => 1 / n ** 1.35, vibratoHz: 5, vibratoDepth: 0.004, attack: 0.09 }),
  marimba: (f) => {
    const out = new Float32Array(Math.floor(1.2 * RATE));
    for (let i = 0; i < out.length; i++) {
      const t = i / RATE;
      out[i] =
        (Math.sin(TAU * f * t) * Math.exp(-t * 5) +
          0.35 * Math.sin(TAU * f * 4 * t) * Math.exp(-t * 16) +
          0.3 * noise() * Math.exp(-t * 220)) *
        Math.min(1, t / 0.002);
    }
    return out;
  },
  timpani: (f) => {
    const out = new Float32Array(Math.floor(1.5 * RATE));
    let phase = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / RATE;
      phase += (TAU * f * (1 + 0.6 * Math.exp(-t * 40))) / RATE;
      out[i] =
        (Math.sin(phase) * Math.exp(-t * 3.2) + 0.4 * Math.sin(1.5 * phase) * Math.exp(-t * 7) + 0.5 * noise() * Math.exp(-t * 60)) *
        Math.min(1, t / 0.002);
    }
    return out;
  },
};

function wav(samples) {
  // normalise, fade the tail, convert to PCM16
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  const fade = Math.floor(0.05 * RATE);
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    const tail = Math.min(1, (samples.length - 1 - i) / fade);
    buf.writeInt16LE(Math.round((samples[i] / peak) * tail * 0.89 * 32767), 44 + i * 2);
  }
  return buf;
}

for (const [id, instrument] of Object.entries(instruments)) {
  for (const sample of instrument.samples) {
    const file = join(root, sample.url);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, wav(synths[id](freq(sample.midi))));
    console.log(sample.url);
  }
}
