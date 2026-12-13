import builtin from './public/instruments.json';
import catalog from './instrument-catalog.json';
import percussionCatalog from './percussion-catalog.json';

export type Sample = { midi: number; url: string };
export type Instrument = { name: string; sustain: boolean; gain: number; normalize?: boolean; unpitched?: boolean; samples: Sample[] };
export type Instruments = Record<string, Instrument>;

/** A sample file as it is fetched from its publisher the first time anybody asks for it. */
type Upstream = { url: string };

export type InstrumentSet = {
  id: string;
  name: string;
  /** Who made the sounds; shown wherever the set is offered (the Creative Commons sets require it). */
  credit: string;
  license: string;
  licenseUrl: string;
  instruments: Instruments;
};

export type SetMeta = Omit<InstrumentSet, 'instruments'>;

export const DEFAULT_SET_ID = 'fluid';

const NOTE_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

/**
 * Every instrument a score may ask for: its General MIDI sound font folder, the lowest and highest note sampled
 * (one sample every minor third in between), and which built-in synthesised sound stands in for it.
 */
const CATALOG: Record<string, { name: string; gm: string; sustain: boolean; gain: number; low: number; high: number; fallback: string }> =
  catalog;
const SAMPLE_EVERY = 3;

const upstreams = new Map<string, Upstream>(); // R2 key -> where the file comes from

/** A General MIDI sound font rendered to one MP3 per note (github.com/gleitz/midi-js-soundfonts). */
function soundfont(id: string, folder: string): Instruments {
  const instruments: Instruments = {};
  for (const [instrument, { low, high, gm, fallback, ...rest }] of Object.entries(CATALOG)) {
    const samples: Sample[] = [];
    for (let midi = low; midi <= high; midi += SAMPLE_EVERY) {
      const key = `sets/${id}/${instrument}/${midi}.mp3`;
      const note = `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
      upstreams.set(key, {
        url: `https://raw.githubusercontent.com/gleitz/midi-js-soundfonts/gh-pages/${folder}/${gm}-mp3/${note}.mp3`,
      });
      samples.push({ midi, url: `/${key}` });
    }
    // the rendered notes are quiet and uneven; devices bring each one to the same level after decoding
    instruments[instrument] = { ...rest, normalize: true, samples };
  }
  return { ...instruments, ...percussion() };
}

/**
 * Unpitched percussion: one recording each, from the VSCO 2 Community Edition orchestra (public domain, CC0;
 * github.com/sgossner/VSCO-2-CE). The same recordings serve every set, the synthesised one included.
 */
function percussion(): Instruments {
  const instruments: Instruments = {};
  for (const [instrument, { name, gain, source }] of Object.entries(percussionCatalog)) {
    const key = `sets/vsco/${instrument}/60.wav`;
    upstreams.set(key, {
      url: `https://raw.githubusercontent.com/sgossner/VSCO-2-CE/master/${source.split('/').map(encodeURIComponent).join('/')}`,
    });
    instruments[instrument] = { name, gain, sustain: false, normalize: true, unpitched: true, samples: [{ midi: 60, url: `/${key}` }] };
  }
  return instruments;
}

/** The built-in set only has five real sounds; every other instrument borrows the closest of them. */
function synthesised(): Instruments {
  const sounds: Instruments = builtin;
  const borrowed = Object.fromEntries(Object.entries(CATALOG).map(([id, { name, fallback }]) => [id, { ...sounds[fallback], name }]));
  return { ...borrowed, ...percussion() };
}

export const SETS: InstrumentSet[] = [
  {
    id: 'fluid',
    name: 'FluidR3 sound font',
    credit: 'FluidR3 GM by Frank Wen, rendered by Benjamin Gleitzman',
    license: 'CC BY 3.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
    instruments: soundfont('fluid', 'FluidR3_GM'),
  },
  {
    id: 'builtin',
    name: 'Synthesised (small, built in)',
    credit: 'Generated for this project',
    license: '',
    licenseUrl: '',
    instruments: synthesised(),
  },
  {
    id: 'musyng',
    name: 'Musyng Kite sound font',
    credit: 'Musyng Kite by Michael Cowgill (“Musyng”), rendered by Benjamin Gleitzman',
    license: 'CC BY-SA 3.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
    instruments: soundfont('musyng', 'MusyngKite'),
  },
];

export function getSet(id: string | null | undefined): InstrumentSet | undefined {
  return SETS.find((set) => set.id === id);
}

/** Sets without their sample lists: what pages need to offer the choice and credit the makers. */
export const SET_META: SetMeta[] = SETS.map(({ instruments, ...meta }) => meta);

const IMMUTABLE = 'public, max-age=31536000, immutable';

/**
 * Serves /sets/<id>.json (which samples make up a set) and /sets/<id>/<instrument>/<midi>.mp3 (the samples).
 *
 * Sample files are kept in the R2 bucket, not in the repository. A file that is not in the bucket yet is fetched
 * once from its publisher and stored, so a new set fills the bucket the first time it is selected.
 */
export async function serveSet(request: Request, env: Env, ctx: ExecutionContext, path: string[]): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });

  if (path.length === 2 && path[1].endsWith('.json')) {
    const set = getSet(path[1].slice(0, -5));
    if (!set) return new Response('Unknown instrument set', { status: 404 });
    return Response.json(set.instruments, { headers: { 'Cache-Control': 'public, max-age=300' } });
  }

  const key = path.join('/');
  const upstream = upstreams.get(key);
  if (!upstream) return new Response('Not found', { status: 404 });

  // only the path identifies a sample: query strings must not multiply cache entries
  const cacheKey = new Request(new URL(`/${key}`, request.url), { method: 'GET' });
  const cached = await caches.default.match(cacheKey);
  if (cached) return cached;

  const headers = { 'Content-Type': key.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg', 'Cache-Control': IMMUTABLE };
  let body: ArrayBuffer;
  const stored = await env.SAMPLES.get(key);
  if (stored) {
    body = await stored.arrayBuffer();
  } else {
    const fetched = await fetch(upstream.url);
    if (!fetched.ok) return new Response(`Sample unavailable (${fetched.status})`, { status: 502 });
    body = await fetched.arrayBuffer();
    ctx.waitUntil(env.SAMPLES.put(key, body, { httpMetadata: { contentType: headers['Content-Type'] } }));
  }

  const response = new Response(body, { headers });
  ctx.waitUntil(caches.default.put(cacheKey, response.clone()));
  return response;
}
