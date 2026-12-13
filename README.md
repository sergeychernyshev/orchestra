# Orchestra

One director, a room full of phones, every phone an instrument — all playing the same score in time.

Built on Cloudflare Workers: each room is a SQLite-backed Durable Object, and hibernatable WebSockets are the
coordination layer between the director and the players. Pages are server-rendered and enhanced with two small
custom elements (`<orchestra-player>`, `<orchestra-director>`); there is no framework and no build step for the client.

## How it works

1. **Create a room** on the landing page. You are redirected to `/ABC-123/direct/<token>` — that address is the
   director's key (only a hash of the token is stored), so bookmark it.
2. **Players join** at `/ABC-123` (QR code on the director page), type a name and tap _Join_. The tap also unlocks
   audio, which browsers require. A device is given a part only once it is fully ready (named, sounds downloaded,
   audio on, clock synced), so nobody who is still joining holds a part. Every part is always played by somebody: with fewer players than parts the
   missing parts are shared out as extra parts (a lone player plays the whole score), and the room re-deals
   whenever someone joins, leaves or is moved — also mid-piece. Players and the director can still pick a part;
   if that empties another part, a player who was doubling moves over.
3. **Every device prepares itself up front**: it downloads the score and all instrument samples, decodes them into
   memory, and synchronises its clock with the room.
4. **The director's table** shows, per player: readiness, download progress, audio state, sync quality, clock offset,
   network round trip, jitter, and output latency plus manual compensation.
5. **Sound check** makes all devices click and flash eight times at the same instants, so you can hear and see whether
   they agree. For a device that is audibly off (Bluetooth speakers usually are), its _Test_ button runs the check with
   only that device and the director's, and the director sets its _Compensation_ in milliseconds. Players cannot
   change it; the value is remembered for that device in the room.
6. **Start** schedules the piece a few seconds in the future in server time. Every device converts that to its own
   audio clock and plays its part. Late joiners and reconnecting devices drop in mid-piece at the right place.

The director page links to a **big-screen view** (`/ABC-123/screen`) to project behind you: the join QR code and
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

What software cannot measure is latency the device does not report (Bluetooth, some Android phones) — that is what
the sound check and the director's per-device compensation are for.

### Durable Object

`src/do.ts` — one `OrchestraDO` per room.

- **SQLite** holds what must survive: the director token hash, the selected score, the scheduled performance, and
  each player's name and part (so a reload or reconnect keeps them).
- **WebSocket attachments and tags** hold per-connection state (role, id, latest status), so nothing is lost when
  the object hibernates.
- **An alarm** returns the room to idle when the piece ends.

Messages are JSON with a `type`: `sync`, `hello`, `part`, `status` from players; `assign`, `trim`, `score`, `check`, `start`,
`stop` from the director; `welcome`, `state`, `you`, `roster`, `player`, `left`, `check` from the room.

## Scores and sounds

Scores are JSON files in `src/public/scores/`, one string of notes per part:

```
"E5 E5 F5 G5 | E5:1.5 D5:.5 D5:2 | r:4 | C3+G3:4"
```

`PITCH[:BEATS]` (one beat by default), `r` for a rest, `+` for chords, `|` is a bar line for the reader. Every part
must add up to `bars × beatsPerBar` beats. To add a score, add the file and list it in `src/scores.ts`.

Instruments are defined in `src/public/instruments.json` as a set of samples at known pitches; notes use the nearest
sample, re-pitched. The bundled WAV files are synthesised by `npm run samples` as stand-ins — replace them with real
recordings at the same URLs (or edit the JSON) for a better sound.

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
