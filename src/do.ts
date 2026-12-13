import { DurableObject } from 'cloudflare:workers';
import { DEFAULT_SCORE_ID, getScore, Score, scoreDurationMs } from './scores';
import { DEFAULT_SET_ID, getSet } from './sets';
import { isLightTheme, LIGHTS_OFF } from './public/js/lights.js';

/** Scheduled performance: everything is expressed in server time (ms since epoch). */
const NAME_LENGTH = 40;

/**
 * Players type their own names and everybody's ends up on the conductor's screen, so keep them to plain,
 * single-line text: no control or invisible characters, no direction overrides, no stacks of combining marks.
 */
export function cleanName(input: unknown): string {
  const text = (typeof input === 'string' ? input : '')
    .normalize('NFC')
    // joiners (U+200C, U+200D) stay: emoji such as families and some scripts are built with them
    .replace(/(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim();
  // cut by character, not by UTF-16 unit, so an emoji is never left split in half
  const name = [...text].slice(0, NAME_LENGTH).join('').trim();
  // a name nobody can see is no name
  return /[^\s\u200C\u200D\p{M}]/u.test(name) ? name : '';
}

/** rate: how many times faster than written the conductor asked for (1 = as written). */
export type Playback = { scoreId: string; rate: number; startAt: number; endAt: number };

/** Room state shared with every connected client and used for server-side rendering. */
/** `lights` is 'off' or the id of a colour theme: while it is on, each phone's screen glows as it plays. */
export type RoomState = {
  scoreId: string;
  setId: string;
  lights: string;
  /** Nothing on any screen may flash: light mode is off and the sound check is sound only. */
  noFlash: boolean;
  playback: Playback | null;
  closed: boolean;
};

/** What every player's device reports about itself so the conductor can judge readiness. */
export type PlayerStatus = {
  offset: number; // server clock - device clock, ms
  rtt: number; // best round trip, ms
  jitter: number; // spread of the offset estimates, ms
  samples: number; // number of sync round trips taken
  loaded: number; // resources downloaded and decoded
  total: number; // resources needed
  audio: boolean; // audio output unlocked by a user gesture
  trim: number; // latency compensation the device is applying, ms
  latency: number; // output latency reported by the device, ms
};

/** partId is the player's own part; extra lists parts they also cover while the room is short of players. */
export type PlayerInfo = {
  id: string;
  name: string;
  partId: string | null;
  extra: string[];
  trim: number; // latency compensation set by the conductor, ms; positive plays earlier
  status: PlayerStatus | null;
};

type Role = 'conductor' | 'player' | 'screen';
type Attachment = {
  role: Role;
  id: string;
  name: string;
  partId: string | null;
  extra: string[];
  pref?: string | null; // the part this player last held or was given by hand; theirs again once they are ready
  trim: number;
  joinedAt: number;
  status: PlayerStatus | null;
  calm?: boolean; // this device asks for reduced motion; never sent to anyone
  vote?: number; // the flashing-lights question this device said yes to; never sent to anyone
};

/** A question put to every player: may the lights flash? One "no" settles it. */
type Poll = { id: number; endsAt: number; theme?: string }; // theme: light mode to switch on if the room agrees
/** What the conductor is told about flashing: totals only, never who. */
export type FlashStatus = {
  sensitive: boolean; // somebody in the room asks their device for reduced motion
  poll: { endsAt: number; answered: number; total: number } | null;
  result?: 'allowed' | 'refused' | 'unanswered';
};

const POLL_MS = 30_000;
const LEAD_MIN_MS = 2_000;
const LEAD_MAX_MS = 20_000;
const CLOSE_REPLACED = 4000;
const CLOSE_ENDED = 4001;

const RATE_MIN = 0.5;
const RATE_MAX = 1.5;

const num = (value: unknown, min: number, max: number): number => {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return Math.min(max, Math.max(min, n));
};

/** One room = one Durable Object: SQLite for anything that must survive, hibernatable WebSockets for coordination. */
export class OrchestraDO extends DurableObject<Env> {
  sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;

    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        part_id TEXT,
        updated_at INTEGER NOT NULL
      );
    `);
    // added after the first release: rooms created before it lack the column
    try {
      this.sql.exec('ALTER TABLE players ADD COLUMN trim INTEGER NOT NULL DEFAULT 0');
    } catch (err) {}
  }

  // ---------- storage helpers ----------

  private get(key: string): string | null {
    const rows = this.sql.exec<{ value: string }>('SELECT value FROM kv WHERE key = ?', key).toArray();
    return rows.length ? rows[0].value : null;
  }

  private put(key: string, value: string) {
    this.sql.exec('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
  }

  private delete(key: string) {
    this.sql.exec('DELETE FROM kv WHERE key = ?', key);
  }

  private savePlayer(a: Attachment) {
    this.sql.exec(
      `INSERT INTO players (id, name, part_id, trim, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         name = excluded.name, part_id = excluded.part_id, trim = excluded.trim, updated_at = excluded.updated_at`,
      a.id,
      a.name,
      a.pref ?? a.partId,
      a.trim ?? 0,
      Date.now(),
    );
  }

  // ---------- room state ----------

  private score(): Score {
    return getScore(this.get('score_id')) ?? getScore(DEFAULT_SCORE_ID)!;
  }

  /** Which set of instrument samples every device plays with. */
  private setId(): string {
    return getSet(this.get('set_id'))?.id ?? DEFAULT_SET_ID;
  }

  private noFlash(): boolean {
    return this.get('no_flash') === '1';
  }

  private lights(): string {
    const theme = this.get('lights');
    return theme && isLightTheme(theme) && !this.noFlash() ? theme : LIGHTS_OFF;
  }

  private playback(): Playback | null {
    const raw = this.get('playback');
    if (!raw) return null;
    const playback = JSON.parse(raw) as Playback;
    return playback.endAt > Date.now() ? playback : null;
  }

  /** A closed room keeps no connections: the concert is over and devices have been told to stand down. */
  private closed(): boolean {
    return this.get('closed') !== null;
  }

  private roomState(): RoomState {
    return {
      scoreId: this.score().id,
      setId: this.setId(),
      lights: this.lights(),
      noFlash: this.noFlash(),
      playback: this.playback(),
      closed: this.closed(),
    };
  }

  // ---------- RPC used by the worker for routing and server-side rendering ----------

  async exists(): Promise<boolean> {
    return this.get('token_hash') !== null;
  }

  async getState(): Promise<RoomState> {
    return this.roomState();
  }

  async getPlayerCount(): Promise<number> {
    return this.joinedCount();
  }

  /** Creates the room, making the bearer of this token its conductor. Fails if the room is taken. */
  async create(token: string): Promise<boolean> {
    if (!token || this.get('token_hash') !== null) return false;
    this.put('token_hash', await this.hashToken(token));
    this.put('score_id', DEFAULT_SCORE_ID);
    return true;
  }

  async checkToken(token: string): Promise<boolean> {
    const stored = this.get('token_hash');
    if (!token || !stored) return false;
    const hash = await this.hashToken(token);
    // constant-time comparison of the two hex digests
    let diff = hash.length ^ stored.length;
    for (let i = 0; i < hash.length; i++) diff |= hash.charCodeAt(i) ^ stored.charCodeAt(i % stored.length);
    return diff === 0;
  }

  private async hashToken(token: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // ---------- WebSocket handshake ----------

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected Upgrade: websocket', { status: 426 });
    }
    if (!(await this.exists())) {
      return new Response('No such room', { status: 404 });
    }
    if (this.closed()) {
      // answer with the same close code the room used, so a device that missed it stops reconnecting too
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      server.close(CLOSE_ENDED, 'Room closed');
      return new Response(null, { status: 101, webSocket: client });
    }

    const url = new URL(request.url);
    const token = url.searchParams.get('token');
    const sessionId = url.searchParams.get('sessionId') ?? '';

    let attachment: Attachment;
    if (url.searchParams.get('role') === 'screen') {
      // the big screen behind the conductor: read-only, shows nothing that is not public
      attachment = {
        role: 'screen',
        id: `screen:${crypto.randomUUID()}`,
        name: '',
        partId: null,
        extra: [],
        trim: 0,
        joinedAt: Date.now(),
        status: null,
      };
    } else if (token) {
      if (!(await this.checkToken(token))) return new Response('Invalid token', { status: 403 });
      attachment = {
        role: 'conductor',
        id: 'conductor',
        name: 'Conductor',
        partId: null,
        extra: [],
        trim: 0,
        joinedAt: Date.now(),
        status: null,
      };
    } else {
      const id = /^[0-9a-f-]{36}$/.test(sessionId) ? sessionId : crypto.randomUUID();
      const known = this.sql
        .exec<{ name: string; part_id: string | null; trim: number }>('SELECT name, part_id, trim FROM players WHERE id = ?', id)
        .toArray()[0];
      // a device that reconnects (or opens a second tab) replaces its previous connection
      for (const old of this.ctx.getWebSockets(`id:${id}`)) old.close(CLOSE_REPLACED, 'Replaced by a newer connection');

      // no part yet: parts are only dealt to devices that have reported they are ready to play
      attachment = {
        role: 'player',
        id,
        name: cleanName(known?.name),
        partId: null,
        extra: [],
        pref: known?.part_id ?? null,
        trim: known?.trim ?? 0,
        joinedAt: Date.now(),
        status: null,
      };
      this.savePlayer(attachment);
    }

    const { 0: client, 1: server } = new WebSocketPair();
    // hibernatable: the runtime keeps the socket open while this object is evicted from memory;
    // everything we need to know about the connection lives in its tags and attachment.
    this.ctx.acceptWebSocket(server, [attachment.role, `id:${attachment.id}`]);
    server.serializeAttachment(attachment);
    this.send(server, {
      type: 'welcome',
      you: this.info(attachment),
      state: this.roomState(),
      ...(attachment.role === 'conductor' ? { players: this.roster(), flash: this.flashStatus() } : {}),
      ...(attachment.role === 'screen' ? { count: this.joinedCount() } : {}),
    });
    if (attachment.role === 'player') {
      this.toConductors({ type: 'player', player: this.info(attachment) });
      this.toScreens();
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------- messaging helpers ----------

  private attachment(ws: WebSocket): Attachment {
    return ws.deserializeAttachment() as Attachment;
  }

  private info(a: Attachment): PlayerInfo {
    return { id: a.id, name: a.name, partId: a.partId, extra: a.extra ?? [], trim: a.trim ?? 0, status: a.status };
  }

  private roster(except?: WebSocket): PlayerInfo[] {
    return this.ctx
      .getWebSockets('player')
      .filter((ws) => ws !== except && ws.readyState === WebSocket.OPEN)
      .map((ws) => this.info(this.attachment(ws)));
  }

  /** A device can be given parts once it is named, has its sounds, has audio switched on and a synced clock. */
  private ready(a: Attachment): boolean {
    const s = a.status;
    return Boolean(a.name && s && s.audio && s.total > 0 && s.loaded === s.total && s.samples >= 5);
  }

  /**
   * Makes sure every part of the score is played by somebody who is ready to play right now.
   * Devices that are still joining (or have dropped out of readiness) hold no parts.
   *
   * 1. A device that just became ready takes the part it held before, or else the least crowded one.
   * 2. While a part has nobody and another part has several players, the newest of those moves over.
   * 3. Parts that still have nobody (fewer players than parts) are dealt out as extra parts, one at a time,
   *    to whoever is covering the fewest — so a single player ends up playing the whole score.
   *
   * `pinned` is a player whose own part was just chosen by hand and must not be moved in step 2.
   * `except` is a socket that is closing.
   */
  private distribute(options: { pinned?: string; except?: WebSocket } = {}) {
    const score = this.score();
    const all = this.ctx
      .getWebSockets('player')
      .filter((ws) => ws !== options.except && ws.readyState === WebSocket.OPEN)
      .map((ws) => ({ ws, a: this.attachment(ws) }))
      .sort((x, y) => (x.a.joinedAt ?? 0) - (y.a.joinedAt ?? 0) || x.a.id.localeCompare(y.a.id));
    if (all.length === 0) return;

    const key = (a: Attachment) => `${a.partId}|${(a.extra ?? []).join(',')}|${a.pref}`;
    const before = all.map(({ a }) => key(a));
    const valid = (partId: string | null | undefined) => score.parts.some((p) => p.id === partId);

    const sockets = all.filter(({ a }) => this.ready(a));
    for (const { a } of all) {
      a.extra = [];
      if (!this.ready(a) || !valid(a.partId)) a.partId = null;
      if (!valid(a.pref)) a.pref = null;
    }

    const playersOf = (partId: string) => sockets.filter(({ a }) => a.partId === partId);
    const unplayed = () => score.parts.filter((p) => playersOf(p.id).length === 0);

    for (const { a } of sockets) {
      if (a.partId) continue;
      const fewest = Math.min(...score.parts.map((p) => playersOf(p.id).length));
      a.partId = a.pref ?? score.parts.find((p) => playersOf(p.id).length === fewest)!.id;
    }

    for (let gap = unplayed()[0]; gap; gap = unplayed()[0]) {
      const movable = sockets.filter(({ a }) => a.id !== options.pinned && playersOf(a.partId!).length > 1);
      if (movable.length === 0) break;
      // take from the most crowded part, and from it the player who joined last
      const crowd = Math.max(...movable.map(({ a }) => playersOf(a.partId!).length));
      const crowded = movable.filter(({ a }) => playersOf(a.partId!).length === crowd);
      crowded[crowded.length - 1].a.partId = gap.id;
    }

    if (sockets.length > 0) {
      for (const gap of unplayed()) {
        const fewest = Math.min(...sockets.map(({ a }) => a.extra.length));
        sockets.find(({ a }) => a.extra.length === fewest)!.a.extra.push(gap.id);
      }
    }
    for (const { a } of sockets) a.pref = a.partId;

    all.forEach(({ ws, a }, i) => {
      if (before[i] === key(a)) return;
      ws.serializeAttachment(a);
      this.savePlayer(a);
      this.send(ws, { type: 'you', you: this.info(a) });
      this.toConductors({ type: 'player', player: this.info(a) });
    });
  }

  private send(ws: WebSocket, message: object) {
    try {
      ws.send(JSON.stringify(message));
    } catch (err) {
      // the socket is gone; webSocketClose will tidy up
    }
  }

  private broadcast(message: object, tag?: Role) {
    const text = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets(tag)) {
      try {
        ws.send(text);
      } catch (err) {}
    }
  }

  /** Players who have tapped Join (given a name), as opposed to pages that are merely open. */
  private joinedCount(except?: WebSocket): number {
    return this.roster(except).filter((player) => player.name).length;
  }

  private toScreens(except?: WebSocket) {
    this.broadcast({ type: 'count', count: this.joinedCount(except) }, 'screen');
  }

  private toConductors(message: object) {
    this.broadcast(message, 'conductor');
  }

  // ---------- flashing lights: who must not see them, and asking the room ----------

  /** Players who have joined, with their private attachments. */
  private joined(except?: WebSocket): { ws: WebSocket; a: Attachment }[] {
    return this.ctx
      .getWebSockets('player')
      .filter((ws) => ws !== except && ws.readyState === WebSocket.OPEN)
      .map((ws) => ({ ws, a: this.attachment(ws) }))
      .filter(({ a }) => a.name);
  }

  private poll(): Poll | null {
    const raw = this.get('poll');
    return raw ? (JSON.parse(raw) as Poll) : null;
  }

  private flashStatus(except?: WebSocket): FlashStatus {
    const players = this.joined(except);
    const poll = this.poll();
    return {
      sensitive: players.some(({ a }) => a.calm),
      poll: poll ? { endsAt: poll.endsAt, answered: players.filter(({ a }) => a.vote === poll.id).length, total: players.length } : null,
    };
  }

  private tellConductorsAboutFlashing(result?: FlashStatus['result'], except?: WebSocket) {
    this.toConductors({ type: 'flash', flash: { ...this.flashStatus(except), ...(result ? { result } : {}) } });
  }

  /** Flashing goes off for the whole room, and any question about allowing it is withdrawn. */
  private engageNoFlash() {
    this.put('no_flash', '1');
    this.put('lights', LIGHTS_OFF);
    if (this.poll()) {
      this.delete('poll');
      this.broadcast({ type: 'poll', endsAt: null }, 'player');
    }
    this.broadcast({ type: 'state', state: this.roomState() });
  }

  private async endPoll(result: NonNullable<FlashStatus['result']>, except?: WebSocket) {
    const poll = this.poll();
    this.delete('poll');
    this.broadcast({ type: 'poll', endsAt: null }, 'player');
    if (result === 'allowed') {
      this.put('no_flash', '0');
      if (poll?.theme) this.put('lights', poll.theme);
      this.broadcast({ type: 'state', state: this.roomState() });
    }
    this.tellConductorsAboutFlashing(result, except);
    await this.schedule();
  }

  /** The question is settled early once every player has said yes. (A "no" ends it on the spot.) */
  private async checkPoll(except?: WebSocket) {
    const poll = this.poll();
    if (!poll) return;
    const players = this.joined(except);
    if (players.length > 0 && players.every(({ a }) => a.vote === poll.id)) await this.endPoll('allowed', except);
    else this.tellConductorsAboutFlashing(undefined, except);
  }

  /** One alarm serves both deadlines: the end of the piece and the end of a question to the room. */
  private async schedule() {
    const times = [this.playback()?.endAt, this.poll()?.endsAt].filter((t): t is number => typeof t === 'number');
    if (times.length) await this.ctx.storage.setAlarm(Math.min(...times));
    else await this.ctx.storage.deleteAlarm();
  }

  private updatePlayer(ws: WebSocket, a: Attachment, persist: boolean) {
    ws.serializeAttachment(a);
    if (persist) this.savePlayer(a);
    this.toConductors({ type: 'player', player: this.info(a) });
  }

  // ---------- WebSocket events ----------

  async webSocketMessage(ws: WebSocket, raw: ArrayBuffer | string) {
    if (typeof raw !== 'string') return;
    let message: any;
    try {
      message = JSON.parse(raw);
    } catch (err) {
      return;
    }
    if (!message || typeof message.type !== 'string') return;

    // Time sync: echo the client's timestamp with ours. Kept first and free of storage access
    // so the reply leaves as quickly as possible after the message arrived.
    if (message.type === 'sync') {
      ws.send(JSON.stringify({ type: 'sync', t0: message.t0, t1: Date.now() }));
      return;
    }

    const a = this.attachment(ws);
    if (a.role === 'screen') return;
    const score = this.score();

    if (a.role === 'player') {
      switch (message.type) {
        case 'hello':
          a.name = cleanName(message.name);
          this.updatePlayer(ws, a, true);
          this.toScreens();
          this.distribute();
          // someone who joins while the room is being asked about flashing lights is asked too
          {
            const poll = this.poll();
            if (poll && a.name && a.vote !== poll.id) this.send(ws, { type: 'poll', endsAt: poll.endsAt });
            if (poll) this.tellConductorsAboutFlashing();
          }
          return;

        case 'motion': {
          // the device's own "reduce motion" setting, reported once its owner has joined
          const calm = message.reduced === true;
          if (calm === Boolean(a.calm)) return;
          a.calm = calm;
          ws.serializeAttachment(a);
          // Each device switches flashing off once. If the room later agrees to allow it, this device coming
          // back (a reload, a dropped connection) must not undo that; a different device still does.
          const counted = new Set<string>(JSON.parse(this.get('calm_ids') ?? '[]'));
          if (calm && !counted.has(a.id)) {
            counted.add(a.id);
            this.put('calm_ids', JSON.stringify([...counted]));
            this.engageNoFlash();
            await this.schedule();
          } else if (!calm && counted.delete(a.id)) {
            this.put('calm_ids', JSON.stringify([...counted]));
          }
          this.tellConductorsAboutFlashing();
          return;
        }

        case 'vote': {
          const poll = this.poll();
          if (!poll || !a.name) return;
          if (message.allow !== true) {
            // one objection is enough, and nobody is told whose it was
            await this.endPoll('refused');
            return;
          }
          a.vote = poll.id;
          ws.serializeAttachment(a);
          await this.checkPoll();
          return;
        }

        case 'part':
          // only a device that is ready to play holds a part, so only it can swap
          if (!this.ready(a) || !score.parts.some((p) => p.id === message.partId)) return;
          a.partId = a.pref = message.partId;
          this.updatePlayer(ws, a, true);
          // whoever shared the part they left may have to cover for them
          this.distribute({ pinned: a.id });
          this.send(ws, { type: 'you', you: this.info(this.attachment(ws)) });
          return;

        case 'status': {
          const s = message.status ?? {};
          a.status = {
            offset: num(s.offset, -1e13, 1e13),
            rtt: num(s.rtt, 0, 60_000),
            jitter: num(s.jitter, 0, 60_000),
            samples: num(s.samples, 0, 1e6),
            loaded: num(s.loaded, 0, 1000),
            total: num(s.total, 0, 1000),
            audio: s.audio === true,
            trim: num(s.trim, -1000, 1000),
            latency: num(s.latency, 0, 5000),
          };
          // statuses change every few seconds: keep them in the attachment only, no SQL write
          this.updatePlayer(ws, a, false);
          // becoming ready earns parts; losing readiness (audio suspended, say) hands them to the others
          if (this.ready(a) !== Boolean(a.partId)) this.distribute();
          return;
        }
      }
      return;
    }

    // conductor-only commands
    switch (message.type) {
      case 'assign': {
        if (!score.parts.some((p) => p.id === message.partId)) return;
        for (const target of this.ctx.getWebSockets(`id:${String(message.playerId)}`)) {
          const t = this.attachment(target);
          if (t.role !== 'player') continue;
          // for a device that is still joining this is remembered and applied once it is ready
          t.pref = message.partId;
          if (this.ready(t)) t.partId = message.partId;
          this.updatePlayer(target, t, true);
          this.distribute({ pinned: t.id });
          this.send(target, { type: 'you', you: this.info(this.attachment(target)) });
        }
        return;
      }

      case 'set': {
        const next = getSet(message.setId);
        if (!next || this.playback() || next.id === this.setId()) return;
        this.put('set_id', next.id);
        // Devices download the new sounds and report their progress as usual. Until a device has them all it is
        // not ready, so its parts are covered by the others and come back to it when it is.
        this.broadcast({ type: 'state', state: this.roomState() });
        return;
      }

      case 'score': {
        const next = getScore(message.scoreId);
        if (!next || this.playback()) return;
        this.put('score_id', next.id);
        // parts differ between scores: forget the old ones and deal the ready players out evenly
        for (const target of this.ctx.getWebSockets('player')) {
          const t = this.attachment(target);
          t.partId = t.pref = null;
          t.extra = [];
          target.serializeAttachment(t);
        }
        this.distribute();
        for (const target of this.ctx.getWebSockets('player')) this.send(target, { type: 'you', you: this.info(this.attachment(target)) });
        this.broadcast({ type: 'state', state: this.roomState() });
        this.toConductors({ type: 'roster', players: this.roster() });
        return;
      }

      case 'no-flash': {
        const on = message.on === true;
        if (on === this.noFlash()) return;
        if (on) {
          // light mode goes dark with it, and stays off when flashing is allowed again
          this.engageNoFlash();
          await this.schedule();
          this.tellConductorsAboutFlashing();
          return;
        }
        // with someone in the room who asks for reduced motion, only the room itself can allow flashing
        if (this.flashStatus().sensitive) return;
        this.put('no_flash', '0');
        this.broadcast({ type: 'state', state: this.roomState() });
        return;
      }

      case 'flash-poll': {
        // The conductor wants light mode on, or flashing back although someone asked for reduced motion.
        // Either way every player is asked first.
        const theme = isLightTheme(message.theme) ? (message.theme as string) : undefined;
        if (this.poll() || (!theme && !this.noFlash())) return;
        const poll: Poll = { id: Date.now(), endsAt: Date.now() + POLL_MS, ...(theme ? { theme } : {}) };
        this.put('poll', JSON.stringify(poll));
        if (this.joined().length === 0) {
          // an empty room has nobody to ask
          await this.endPoll('allowed');
          return;
        }
        for (const { ws: player } of this.joined()) this.send(player, { type: 'poll', endsAt: poll.endsAt });
        await this.schedule();
        this.tellConductorsAboutFlashing();
        return;
      }

      case 'lights': {
        // Switching it off or changing the colours is free, mid-performance included. Switching it on is not:
        // that takes the room's agreement (see 'flash-poll').
        const next = isLightTheme(message.theme) ? (message.theme as string) : LIGHTS_OFF;
        if (next === this.lights() || (next !== LIGHTS_OFF && this.lights() === LIGHTS_OFF)) return;
        this.put('lights', next);
        this.broadcast({ type: 'state', state: this.roomState() });
        return;
      }

      case 'start': {
        if (this.playback()) return;
        const startAt = Date.now() + num(message.leadMs, LEAD_MIN_MS, LEAD_MAX_MS);
        const rate = typeof message.rate === 'number' ? num(message.rate, RATE_MIN, RATE_MAX) : 1;
        const playback: Playback = { scoreId: score.id, rate, startAt, endAt: startAt + scoreDurationMs(score, rate) + 1500 };
        this.put('playback', JSON.stringify(playback));
        // the alarm returns the room to idle when the piece is over, even if everyone is hibernating
        await this.schedule();
        this.broadcast({ type: 'state', state: this.roomState() });
        return;
      }

      case 'stop':
        this.delete('playback');
        await this.schedule();
        this.broadcast({ type: 'state', state: this.roomState() });
        return;

      case 'close': {
        // The concert is over. Dropping every connection lets this object be evicted for good, and the
        // close code tells each device to release its audio, timers and wake lock instead of reconnecting.
        await this.ctx.storage.deleteAlarm();
        this.delete('playback');
        this.delete('poll');
        this.put('closed', '1');
        this.sql.exec('DELETE FROM players');
        for (const socket of this.ctx.getWebSockets()) {
          try {
            socket.close(CLOSE_ENDED, 'Room closed');
          } catch (err) {}
        }
        return;
      }

      case 'trim': {
        // latency compensation is the conductor's call: they are the one who can hear which device is off
        for (const target of this.ctx.getWebSockets(`id:${String(message.playerId)}`)) {
          const t = this.attachment(target);
          if (t.role !== 'player') continue;
          t.trim = Math.round(num(message.trim, -500, 500));
          this.updatePlayer(target, t, true);
          this.send(target, { type: 'you', you: this.info(t) });
        }
        return;
      }

      case 'chirp': {
        // automatic calibration: one player plays a chirp pattern at a known time while the conductor's
        // microphone listens. The conductor is told the same schedule so it knows when to listen.
        if (this.playback()) return;
        const chirp = { type: 'chirp', playerId: String(message.playerId), startAt: Date.now() + 1200 };
        for (const target of this.ctx.getWebSockets(`id:${chirp.playerId}`)) this.send(target, chirp);
        this.send(ws, chirp);
        return;
      }

      case 'check': {
        // sound / time check: every device plays the same clicks at the same server times
        if (this.playback()) return;
        const intervalMs = 500;
        const startAt = Math.ceil((Date.now() + 1500) / intervalMs) * intervalMs;
        const check = { type: 'check', startAt, count: 8, intervalMs };
        if (message.playerId === undefined) {
          this.broadcast(check);
          return;
        }
        // solo check: one player against the conductor's own device, to judge and correct that player's latency
        for (const target of this.ctx.getWebSockets(`id:${String(message.playerId)}`)) this.send(target, check);
        this.toConductors(check);
        return;
      }
    }
  }

  async alarm() {
    const poll = this.poll();
    if (poll && poll.endsAt <= Date.now()) {
      // Time is up and nobody objected. Silence from a device that asks for reduced motion is not agreement,
      // though: flashing comes back only if every one of those said yes.
      const agreed = this.joined().every(({ a }) => !a.calm || a.vote === poll.id);
      await this.endPoll(agreed ? 'allowed' : 'unanswered');
    }
    if (this.get('playback') && !this.playback()) {
      this.delete('playback');
      this.broadcast({ type: 'state', state: this.roomState() });
    }
    await this.schedule();
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, wasClean: boolean) {
    this.left(ws);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'Closing');
    } catch (err) {}
  }

  async webSocketError(ws: WebSocket) {
    this.left(ws);
  }

  private left(ws: WebSocket) {
    const a = this.attachment(ws);
    // when the room closes everybody leaves at once: nothing to announce or re-deal
    if (a?.role !== 'player' || this.closed()) return;
    // a replaced connection has a live successor with the same id: the player did not leave
    const successor = this.ctx.getWebSockets(`id:${a.id}`).some((other) => other !== ws && other.readyState === WebSocket.OPEN);
    if (successor) return;
    this.toConductors({ type: 'left', id: a.id });
    this.toScreens(ws);
    // the room may now be unanimous about flashing lights, or no longer have anyone who minds
    if (this.poll()) void this.checkPoll(ws);
    else this.tellConductorsAboutFlashing(undefined, ws);
    // the remaining players take over whatever this one was playing
    this.distribute({ except: ws });
  }
}
