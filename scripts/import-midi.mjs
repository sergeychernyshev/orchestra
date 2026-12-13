// Turns a Standard MIDI File into a score for the orchestra.
//
//   npm run import-midi -- path/to/piece.mid [options]
//
//   --id canon-in-d            file name and id of the score (default: from the MIDI file's name)
//   --title "Canon in D"       (default: the MIDI file's own title, or its file name)
//   --composer "J. Pachelbel"  (default: empty)
//   --bpm 96                   one tempo throughout, ignoring the file's own
//   --tempo "1=100,25=100~,60=180"  a tempo plan by bar: 100 from bar 1, gliding from bar 25 to reach 180 at bar 60
//                              (default: every tempo change found in the file)
//   --grid 4                   steps per beat that notes are snapped to: 4 = sixteenths, 12 also allows triplets
//                              (default: the coarsest of 4, 8, 12, 24, 48 that fits the file)
//   --credit "Typeset by …"    who made the file and its licence, shown with the piece (needed for CC BY files)
//   --instrument 2=cello       play part 2 (as numbered in the summary) with another instrument; repeatable
//   --name 2="Violin II"       what part 2 is called; repeatable
//   --drop 5                   leave part 5 out; repeatable
//   --dry-run                  print the summary without writing anything
//
// The score is written to src/public/scores/<id>.json and registered in src/scores.ts.
//
// What carries over: every pitched note of every track, its start and length (snapped to the grid), tempo
// changes and the first time signature. What does not: dynamics, pedalling, and drums other than the bass drum, snare, cymbals and triangle.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempoMap } from '../src/public/js/tempo.js';
import { midiToScore as convert } from '../src/midi.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PERCUSSION = JSON.parse(readFileSync(join(root, 'src/percussion-catalog.json'), 'utf8'));
const CATALOGS = {
  instruments: [...Object.keys(JSON.parse(readFileSync(join(root, 'src/instrument-catalog.json'), 'utf8'))), ...Object.keys(PERCUSSION)],
  percussion: PERCUSSION,
};

// the conversion itself lives in src/midi.js, where the worker can use it too
export { HIT, notate, parseMidi, pitchName, toVoices } from '../src/midi.js';
export const midiToScore = (bytes, options) => convert(bytes, options, CATALOGS);

// ---------- command line ----------

function main(argv) {
  const options = { instruments: {}, names: {}, drop: [] };
  let file = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === '--id') options.id = value();
    else if (arg === '--title') options.title = value();
    else if (arg === '--composer') options.composer = value();
    else if (arg === '--bpm') options.bpm = Number(value());
    else if (arg === '--tempo') options.tempo = value();
    else if (arg === '--grid') options.grid = Number(value());
    else if (arg === '--drop') options.drop.push(Number(value()));
    else if (arg === '--instrument') {
      const [number, instrument] = value().split('=');
      options.instruments[Number(number)] = instrument;
    } else if (arg === '--name') {
      const [number, ...name] = value().split('=');
      options.names[Number(number)] = name.join('=');
    } else if (arg === '--credit') options.credit = value();
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
    else file = arg;
  }
  if (!file)
    throw new Error(
      'Usage: npm run import-midi -- path/to/piece.mid [--id …] [--title …] [--composer …] (see the top of scripts/import-midi.mjs)',
    );

  options.id ??= basename(file)
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(options.id)) throw new Error('--id may only contain lower-case letters, digits and dashes');

  const { score, summary, warnings, grid } = midiToScore(new Uint8Array(readFileSync(file)), options);
  const minutes = tempoMap(score).msAt(score.bars * score.beatsPerBar) / 60000;
  console.log(
    `${score.title} — ${score.bars} bars of ${score.beatsPerBar} beats at ${score.bpm} bpm (${Math.floor(minutes)}:${String(Math.round((minutes % 1) * 60)).padStart(2, '0')}), notes snapped to 1/${grid} beat`,
  );
  for (const p of summary) {
    console.log(
      `  ${String(p.number).padStart(2)}. ${p.name.padEnd(24)} ${p.dropped ? '(dropped)' : `→ ${p.instrument}`.padEnd(10)} ${String(p.notes).padStart(5)} notes, ${p.range}${p.voices > 1 ? `, ${p.voices} overlapping lines` : ''}  [MIDI program ${p.program + 1}]`,
    );
  }
  for (const warning of warnings) console.log(`  ! ${warning}`);
  if (options.dryRun) return;

  const scoreFile = join(root, 'src/public/scores', `${score.id}.json`);
  writeFileSync(scoreFile, JSON.stringify(score, null, 2) + '\n');
  console.log(`Wrote ${scoreFile}`);

  // register it in src/scores.ts, unless it is there already (re-importing a piece)
  const registry = join(root, 'src/scores.ts');
  let source = readFileSync(registry, 'utf8');
  const importLine = `from './public/scores/${score.id}.json';`;
  if (!source.includes(importLine)) {
    const name = score.id.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase()).replace(/^[0-9]/, 's$&');
    const imports = [...source.matchAll(/^import .* from '\.\/public\/scores\/.*';\n/gm)];
    const last = imports[imports.length - 1];
    const list = /export const SCORES: Score\[\] = \[([^\]]*)\];/.exec(source);
    if (!last || !list) throw new Error(`Could not find where to register the score in ${registry}; add it by hand.`);
    source = source.replace(list[0], `export const SCORES: Score[] = [${list[1].trim().replace(/,$/, '')}, ${name}];`);
    source = source.replace(last[0], `${last[0]}import ${name} ${importLine}\n`);
    writeFileSync(registry, source);
    console.log(`Registered it in ${registry}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
