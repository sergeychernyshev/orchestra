# Orchestra

One conductor, a room full of phones, every phone an instrument — all playing the same score in time.

Built on Cloudflare Workers: each concert hall is a SQLite-backed Durable Object, and hibernatable WebSockets are the
coordination layer between the conductor and the players. Pages are server-rendered and enhanced with two small
custom elements (`<orchestra-player>`, `<orchestra-conductor>`); there is no framework and no build step for the client.

## How it works

1. **Open a concert hall** on the landing page. You are redirected to `/ABC-123/conduct/<token>` — that address is the
   conductor's key (only a hash of the token is stored), so bookmark it.
2. **Players join** at `/ABC-123` (QR code on the conductor page), type a name and tap _Join_. The tap also unlocks
   audio, which browsers require. A device is given a part only once it is fully ready (named, sounds downloaded,
   audio on, clock synced), so nobody who is still joining holds a part. Every part is always played by somebody: with fewer players than parts the
   missing parts are shared out as extra parts (a lone player plays the whole score), and the hall re-deals
   whenever someone joins, leaves or is moved — also mid-piece. Players and the conductor can still pick a part;
   if that empties another part, a player who was doubling moves over.
   Parts are shown as instrument icons: the part you play is highlighted, parts you also cover are outlined, and
   the rest are dimmed — tap one to switch.
3. **Every device prepares itself up front**: it downloads the score and all instrument samples, decodes them into
   memory, and synchronises its clock with the hall.
4. **The conductor's table** shows, per player: readiness, download progress, audio state, sync quality, clock offset,
   network round trip, jitter, and output latency plus manual compensation.
5. **Sound check** makes all devices click and flash eight times at the same instants, so you can hear and see whether
   they agree. **Calibrate** corrects a device that is off: it plays a pattern of chirps, the conductor's device listens
   through its microphone and sets that device's _Compensation_. _Calibrate all_ does every ready player in turn. The
   value can also be typed in by hand, and _Test_ runs the check with only that device and the conductor's. Players
   cannot change it; it is remembered for that device in the hall.
6. **Start** schedules the piece a few seconds in the future in server time. Every device converts that to its own
   audio clock and plays its part. Late joiners and reconnecting devices drop in mid-piece at the right place.

7. **Close concert hall** ends the session: every connection is dropped, players' screens draw a curtain with a thank-you,
   and each device closes its audio, stops its timers and releases the screen wake lock. The hall's Durable Object
   then deletes everything it stored (`deleteAll()`), so the object itself is gone: a closed hall cannot be
   reopened, and its address answers "There is no concert hall" like any code that was never used. A code that
   has no hall never gets storage either: the tables are made when a hall is opened, not when it is looked up.
   A hall that is never closed is deleted the same way once nobody has been connected to it for two weeks.

The conductor page links to a **big-screen view** (`/ABC-123/screen`) to project behind you: the join QR code and
address, the number of players who have joined, and the countdown and bar position during the piece. It is public and
read-only.

### Time synchronisation

`src/public/js/clock.js` runs an NTP-style exchange over the WebSocket: the device sends `t0`, the Durable Object
replies with its own time `t1`, the device notes the arrival time `t3`. Then `offset = t1 − (t0 + t3) / 2`, accurate
to within half the round trip. A burst of ten pings runs on connect (and whenever the page becomes visible again),
then one every five seconds; of the last 24 samples, the one with the shortest round trip wins. Device time is
`performance.timeOrigin + performance.now()`, which is monotonic, so a wall-clock adjustment mid-performance does no harm.

Notes are scheduled on the Web Audio clock, not with timers: `AudioContext.getOutputTimestamp()` maps the shared
clock onto the audio timeline (including the device's reported output latency), and a look-ahead scheduler hands
notes to the audio thread about a second in advance.

What a device cannot know by itself is latency it does not report (Bluetooth, some Android phones). Calibration
measures it from outside (`src/public/js/calibrate.js`): the conductor's device first records its own chirps as a
reference, then each player's, and corrects the player by the difference — so the microphone's own delay cancels out
and everyone is aligned to the conductor's speaker as heard from where the conductor stands (sound travels about 3 ms
per metre). The chirps are found by tracking the loudness of their 3 kHz tone and sliding the expected, unevenly
spaced pattern over the recording; a device that is not clearly heard is left unchanged.

### Durable Object

`src/do.ts` — one `ConcertHallDO` per concert hall.

- **SQLite** holds what must survive: the conductor token hash, the selected score, the scheduled performance, and
  each player's name and part (so a reload or reconnect keeps them).
- **WebSocket attachments and tags** hold per-connection state (role, id, latest status), so nothing is lost when
  the object hibernates.
- **An alarm** returns the hall to idle when the piece ends.

Messages are JSON with a `type`: `sync`, `hello`, `part`, `status` from players; `assign`, `trim`, `chirp`, `score`, `check`, `start`,
`stop`, `close` from the conductor; `welcome`, `state`, `you`, `roster`, `player`, `left`, `check` from the hall.

## Scores and sounds

Scores are JSON files in `src/public/scores/`, one string of notes per part:

```
"E5 E5 F5 G5 | E5:1.5 D5:.5 D5:2 | r:4 | C3+G3:4"
```

`PITCH[:BEATS]` (one beat by default), `r` for a rest, `+` for chords, `|` is a bar line for the reader. Every part
must add up to `bars × beatsPerBar` beats. To add a score, add the file and list it in `src/scores.ts`.

## Tempo

A score has a base tempo (`bpm`) and may have a tempo plan:

```json
"tempo": [{ "beat": 0, "bpm": 108 }, { "beat": 68, "bpm": 108, "ramp": true }, { "beat": 196, "bpm": 154 }]
```

Each mark sets the tempo from its beat on; with `ramp` the tempo glides evenly to the next mark's tempo instead of
holding. Every device turns beats into moments with the same arithmetic (`src/public/js/tempo.js`), so an
accelerando stays together. The conductor's **Tempo** menu plays the whole piece between 60% and 140% of what is
written. The importer keeps a MIDI file's tempo changes, or takes a plan by bar:
`--tempo "1=108,18=108~,50=154"` (a `~` glides to the next mark).

## Importing a MIDI file

```bash
npm run import-midi -- path/to/piece.mid --title "Canon in D" --composer "Johann Pachelbel"
```

writes `src/public/scores/<id>.json` and registers it in `src/scores.ts`. Add `--dry-run` to see what the file
contains first: one line per part with the instrument chosen for it. Other options (`--id`, `--bpm`, `--grid`,
`--instrument 2=cello`, `--drop 5`) are described at the top of `scripts/import-midi.mjs`.

Each track and channel of the file becomes a part, played by the closest of the instruments in
`src/instrument-catalog.json` (woodwinds, brass, strings, piano, organ, harp, tuned percussion, timpani). Notes are snapped to
sixteenths, or to a finer step when the piece needs it. A part whose notes overlap is written as several lines of
notation (an array). Tempo changes in the file are kept. Each drum on the percussion channel becomes a part of its own; the
few with no counterpart here (whistles, cuica, surdo) are left out and named in a warning. Dynamics are not carried
over.

A composition being in the public domain does not make every MIDI file of it free to use: check the licence of the
file itself, and credit it where the licence asks for that.

### Uploading a piece to a concert hall

The conductor can also add a MIDI file from their page ("Your own music"), without touching the repository. The
file is posted to the Worker, which converts it with the same code (`src/midi.js`) and answers with what it found:
the tracks and the instrument picked for each. The conductor can rename the piece and its tracks, change instruments and
leave tracks out, then adds it. It appears in the Score menu of that hall only.

Uploaded pieces are kept in the hall's Durable Object (a `scores` table) and served to players from
`/ABC-123/scores/<id>.json`. They are deleted when the conductor removes them or closes the hall. Limits: 1 MB per
file, 32 parts per piece, 12 pieces per hall.

- `POST /ABC-123/conduct/<token>/scores?preview=1` — form field `file`; answers with the preview, keeps nothing.
- `POST /ABC-123/conduct/<token>/scores` — `file`, plus optional `title`, `composer`, `instruments` (JSON, track
  number to instrument id), `names` (JSON, track number to the name players see) and `drop` (JSON list of track
  numbers); answers `{ "id": "u-…" }`.
- `GET /ABC-123/conduct/<token>/scores/<id>` — the same preview, for a piece already in the hall.
- `PUT /ABC-123/conduct/<token>/scores/<id>` — `title`, `composer`, `instruments`, `names` and `drop` as above, numbered by
  the piece's parts; answers with the piece's new id. Not while that piece is playing.
- `DELETE /ABC-123/conduct/<token>/scores/<id>` — not while that piece is playing.

A piece in the hall can be edited from the same list ("Edit"): its title, composer, the instrument of each part,
and which parts play. A part that is unticked there is taken out for good. An edited piece gets a new id, so every
device downloads it again.

To keep a piece beyond the hall, the conductor downloads it ("Download", or `/ABC-123/scores/<id>.json?download`).
That file is the converted score, instruments and all, and can be added to any other hall through the same file
field and the same `POST`: a file that starts with `{` is read as a saved piece, not as MIDI. Nothing in such a
file is trusted. Every field is checked, the notes against the score notation, and a file that does not pass is
refused. The score files in `src/public/scores` and the importer's output are in the same format, so they can be
uploaded too. A saved piece may be up to 1.6 MB.

In the code a concert hall is still called a room (`roomId`, `RoomState`).

## Instrument sets

The conductor picks which set of sounds the orchestra plays with ("Instruments" on the conductor page). Changing it
tells every device to download the new set; each one shows as not ready until it has, and its parts are covered by
the others in the meantime. The choice cannot be changed while a piece is playing.

The instruments a score can use are listed in `src/instrument-catalog.json`. The sound font sets have a sound for
each; the synthesised set has five and lends the closest one to the rest.

Unpitched percussion is listed in `src/percussion-catalog.json`: the drums, cymbals, shakers, bells and blocks of
the [VSCO 2 Community Edition](https://github.com/sgossner/VSCO-2-CE) orchestra (public domain, CC0), one recording
each, mirrored into the same bucket and used by every set. In a score a stroke is written as any pitch (`C4` by
convention); the pitch is ignored. Each entry lists the General MIDI drum notes it plays when a file is imported.
The library has no drum kit, so a few stand in: toms are tenor drums, hi-hats are a shaker (closed) and a
suspended cymbal (open, also the ride), a hand clap is a slapstick, a side stick and castanets are claves.

## The orchestral Mountain King

`src/public/scores/mountain-king.json` is generated: `scripts/arrange-mountain-king.mjs` takes a MIDI file of
Grieg's own piano version (built from the Mutopia Project's LilyPond source) and spreads its notes over sixteen
parts, adding bass drum and cymbal strokes. Edit the plan at the top of the script and run it again to change who
plays what.

An instrument is a handful of samples at known pitches; a note uses the nearest sample, re-pitched. Devices skip the
silence at the start of each sample and (for the recorded sets) even out their volume after decoding.

| Set                    | Sounds                                                                                                                                     | Licence                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Synthesised            | Generated by `npm run samples` into `src/public/samples`, described in `src/public/instruments.json`. Tiny, so it is the fallback.         | —                                                               |
| FluidR3 (default)      | FluidR3 GM by Frank Wen, rendered to MP3 by Benjamin Gleitzman ([midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts))        | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)       |
| Musyng Kite sound font | Musyng Kite by Michael Cowgill, rendered to MP3 by Benjamin Gleitzman ([midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts)) | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) |

The sound font samples are **not in this repository**: they live in the `orchestra-samples` R2 bucket (binding
`SAMPLES`) and are served from `/sets/<set>/<instrument>/<midi>.mp3` with a one-year immutable cache. `src/sets.ts`
lists which notes each set uses and where each file originally comes from; a file that is not in the bucket yet is
fetched from there once and stored, so the bucket fills itself the first time a set is selected. To add a set, add
it to `SETS` in `src/sets.ts`.

## Development

```bash
npm install
npm run dev        # http://localhost:8787 — open several windows to simulate players
npm run typecheck
npm run deploy
```

## Tips for a performance

- Phones need their volume up. The page asks iOS to play even in silent mode and keeps the screen awake where the
  browser allows it.
- Ask players to stay on the page: backgrounded tabs get their timers throttled.
- Run the sound check after everyone shows _ready_, and again if someone connects a speaker.

## Light mode

"Lights" on the conductor page makes every phone's screen glow while it is sounding a note, so the conductor and the
audience can see who is playing. "Light colours" picks the theme: one colour for everyone (yellow, warm white) or a
colour that depends on the instrument (by section, rainbow, fire, ice). Both can be changed while a piece is playing.
The themes live in `src/public/js/lights.js`.

**Everyone who opens the players' page is asked.** Above the join form: "Flashing lights during the concert" with two options,
"Fine with me" and "No flashing lights, please". Neither is selected in advance and nothing is remembered on the
device, so the question is asked again every time the page is opened. Someone who only watches can answer without
joining; a player cannot join without answering.

Flashing is allowed only while every open page has said "fine". An unanswered page counts as a no. While it is not
allowed, light mode is dark and cannot be switched on, and the sound check is sound only; light mode comes back by
itself when the last answer arrives. A "no" outlasts the page it came from: closing the page does not take it back,
only the same device saying "fine" does (or the conductor closing the hall).

The answers are only used together. They are kept on the server and sent to nobody: the conductor sees that not
everyone is fine with flashing, never who, and cannot overrule it.

A page that is merely open is not a player: it appears on the conductor's list and in the big screen's count only
once its owner has entered a name and pressed "Join the orchestra", also after a reload.

**No flashing lights**, at the top of the conductor page, is the conductor's own choice to run the concert without
them. While it is ticked the question is not shown to anyone and players join without answering it. Unticking it
brings the question back for everyone, and flashing stays off until they have all said "fine". The box also shows
ticked, and locked, while the hall has not agreed to flashing.

A device set to reduce motion never flashes or glows itself, whatever was chosen.
