import { DurableObject } from 'cloudflare:workers';
import { DEFAULT_SCORE_ID, getScore, Score, scoreDurationMs, scoreMeta, UPLOAD_PREFIX } from './scores';
import { DEFAULT_SET_ID, getSet } from './sets';
import { isLightTheme, LIGHTS_OFF } from './public/js/lights.js';

/** Scheduled performance: everything is expressed in server time (ms since epoch). */
const NAME_LENGTH = 40;

/**
 * Players type their own names and everybody's ends up on the conductor's screen, so keep them to plain,
 * single-line text: no control or invisible characters, no direction overrides, no stacks of combining marks.
 */
export function cleanName(input: unknown, maxLength = NAME_LENGTH): string {
  const text = (typeof input === 'string' ? input : '')
    .normalize('NFC')
    // joiners (U+200C, U+200D) stay: emoji such as families and some scripts are built with them
    .replace(/(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim();
  // cut by character, not by UTF-16 unit, so an emoji is never left split in half
  const name = [...text].slice(0, maxLength).join('').trim();
  // a name nobody can see is no name
  return /[^\s\u200C\u200D\p{M}]/u.test(name) ? name : '';
}

/** rate: how many times faster than written the conductor asked for (1 = as written). */
export type Playback = { scoreId: string; rate: number; startAt: number; endAt: number };

/** Room state shared with every connected client and used for server-side rendering. */
/** `lights` is 'off' or the id of a colour theme: while it is on, each phone's screen glows as it plays. */
export type RoomState = {
  scoreId: string;
  /** Pieces the conductor uploaded to this hall, without their notes. They go when the hall closes. */
  uploads: Score[];
  setId: string;
  lights: string;
  /** Nothing on any screen may flash: light mode is off and the sound check is sound only. */
  noFlash: boolean;
  /** The conductor has chosen a concert without flashing lights, so nobody needs to be asked about them. */
  flashRuledOut: boolean;
  playback: Playback | null;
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
  /** The answer about flashing lights: true = none please, false = fine. Unanswered counts as none. Never sent. */
  calm?: boolean;
  joined?: boolean; // has entered a name and pressed Join on this connection; until then the page is only open
};

/** What the conductor is told about flashing: that somebody asked for none, never who. */
export type FlashStatus = { sensitive: boolean };

const MAX_UPLOADS = 12;
// a row of the SQLite store holds 2 MB at most; the longest symphonic movement is a fraction of this
const MAX_SCORE_CHARS = 1_500_000;
// a hall nobody has been connected to for this long is deleted, as if its conductor had closed it
const EXPIRY_MS = 14 * 24 * 60 * 60 * 1000;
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
export class ConcertHallDO extends DurableObject<Env> {
  sql: SqlStorage;
  /**
   * Whether this hall has its tables. A code nobody opened a hall with, or one whose hall has closed, has
   * nothing stored at all: the object is only looked at, never written to, so nothing of it is kept.
   */
  private stored: boolean;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.stored = this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kv'").toArray().length > 0;
    if (!this.stored) return;
    // added after the first release: rooms created before it lack the column
    try {
      this.sql.exec('ALTER TABLE players ADD COLUMN trim INTEGER NOT NULL DEFAULT 0');
    } catch (err) {}
    // halls closed before closing deleted them only left a mark: clear those out when they are next touched
    if (this.get('closed') !== null) ctx.waitUntil(this.wipe());
    // and halls opened before abandoned ones were cleared away have no alarm set to check on them
    else ctx.waitUntil(ctx.storage.getAlarm().then((alarm) => (alarm === null ? this.checkBackLater() : undefined)));
  }

  /** How long a hall may stand empty. The variable is for trying this out without waiting two weeks. */
  private expiryMs(): number {
    return Number((this.env as { HALL_EXPIRY_MS?: string }).HALL_EXPIRY_MS) || EXPIRY_MS;
  }

  /** Sets the alarm that looks whether the hall has been abandoned (see alarm()). */
  private async checkBackLater(at = Date.now() + this.expiryMs()) {
    await this.ctx.storage.setAlarm(at);
  }

  /** The tables of a hall that is being opened. */
  private setup() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        part_id TEXT,
        trim INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS scores (
        id TEXT PRIMARY KEY,
        meta TEXT NOT NULL,
        json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    this.stored = true;
  }

  /** Deletes everything this hall stored, tables included, so that the object itself ceases to exist. */
  private async wipe() {
    this.stored = false;
    this.uploadsCache = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  // ---------- storage helpers ----------

  private get(key: string): string | null {
    if (!this.stored) return null;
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
    return this.findScore(this.get('score_id')) ?? getScore(DEFAULT_SCORE_ID)!;
  }

  private findScore(id: unknown): Score | undefined {
    if (typeof id !== 'string') return undefined;
    return getScore(id) ?? this.uploads().find((score) => score.id === id);
  }

  /** Pieces uploaded to this hall, without their notes; read from storage once and then kept in memory. */
  private uploads(): Score[] {
    if (!this.stored) return [];
    this.uploadsCache ??= this.sql
      .exec<{ meta: string }>('SELECT meta FROM scores ORDER BY created_at, id')
      .toArray()
      .map((row) => JSON.parse(row.meta) as Score);
    return this.uploadsCache;
  }
  private uploadsCache: Score[] | null = null;

  /** Puts a different piece on the stands: parts differ between scores, so the ready players are dealt anew. */
  private selectScore(next: Score) {
    this.put('score_id', next.id);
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
  }

  /** Which set of instrument samples every device plays with. */
  private setId(): string {
    return getSet(this.get('set_id'))?.id ?? DEFAULT_SET_ID;
  }

  /** The conductor's own switch, or anyone with the players' page open who has not said flashing is fine. */
  private noFlash(): boolean {
    return this.get('no_flash') === '1' || this.flashStatus().sensitive;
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

  private roomState(): RoomState {
    return {
      scoreId: this.score().id,
      uploads: this.uploads(),
      setId: this.setId(),
      lights: this.lights(),
      noFlash: this.noFlash(),
      flashRuledOut: this.get('no_flash') === '1',
      playback: this.playback(),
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
    this.setup();
    this.put('token_hash', await this.hashToken(token));
    this.put('score_id', DEFAULT_SCORE_ID);
    this.put('last_active', String(Date.now()));
    await this.checkBackLater();
    return true;
  }

  // ---------- pieces uploaded by the conductor (the worker checks the conductor's token first) ----------

  /** Keeps an uploaded piece for as long as this hall is open. */
  async addScore(score: Score): Promise<{ id: string } | { error: string }> {
    if (!(await this.exists())) return { error: 'This concert hall is closed.' };
    if (this.uploads().length >= MAX_UPLOADS)
      return { error: `A concert hall holds ${MAX_UPLOADS} uploaded pieces. Remove one to add another.` };
    const id = `${UPLOAD_PREFIX}${crypto.randomUUID().slice(0, 8)}`;
    const json = JSON.stringify({ ...score, id });
    if (json.length > MAX_SCORE_CHARS) return { error: 'This piece is too long to keep. Try leaving some tracks out.' };
    this.sql.exec(
      'INSERT INTO scores (id, meta, json, created_at) VALUES (?, ?, ?, ?)',
      id,
      JSON.stringify(scoreMeta({ ...score, id })),
      json,
      Date.now(),
    );
    this.uploadsCache = null;
    this.broadcast({ type: 'state', state: this.roomState() });
    return { id };
  }

  async removeScore(id: string): Promise<{ ok: true } | { error: string }> {
    if (!this.uploads().some((score) => score.id === id)) return { error: 'That piece is not here any more.' };
    const current = this.score().id === id;
    if (current && this.playback()) return { error: 'That piece is being played. Stop it first.' };
    this.sql.exec('DELETE FROM scores WHERE id = ?', id);
    this.uploadsCache = null;
    if (current) this.selectScore(getScore(DEFAULT_SCORE_ID)!);
    else this.broadcast({ type: 'state', state: this.roomState() });
    return { ok: true };
  }

  /**
   * Swaps a piece for an edited version of itself. The new version gets a new id, so that every device
   * downloads it again instead of playing the notes it already has.
   */
  async replaceScore(id: string, score: Score): Promise<{ id: string } | { error: string }> {
    if (!this.uploads().some((s) => s.id === id)) return { error: 'That piece is not here any more.' };
    const current = this.score().id === id;
    if (current && this.playback()) return { error: 'That piece is being played. Stop it first.' };
    const next = { ...score, id: `${UPLOAD_PREFIX}${crypto.randomUUID().slice(0, 8)}` };
    const json = JSON.stringify(next);
    if (json.length > MAX_SCORE_CHARS) return { error: 'This piece is too long to keep. Try leaving some tracks out.' };
    // the edited piece keeps its place in the list
    this.sql.exec('UPDATE scores SET id = ?, meta = ?, json = ? WHERE id = ?', next.id, JSON.stringify(scoreMeta(next)), json, id);
    this.uploadsCache = null;
    if (current) this.selectScore(next);
    else this.broadcast({ type: 'state', state: this.roomState() });
    return { id: next.id };
  }

  /** The whole piece, notes included, as players' devices download it. */
  async getScoreJson(id: string): Promise<string | null> {
    if (!this.stored) return null;
    return this.sql.exec<{ json: string }>('SELECT json FROM scores WHERE id = ?', id).toArray()[0]?.json ?? null;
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
      // A hall that has closed is gone without a trace. Answer with the close code it used, so that a device
      // which missed the closing stops reconnecting too.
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
        joined: false,
      };
      this.savePlayer(attachment);
    }

    const { 0: client, 1: server } = new WebSocketPair();
    // hibernatable: the runtime keeps the socket open while this object is evicted from memory;
    // everything we need to know about the connection lives in its tags and attachment.
    const flashingAllowed = !this.noFlash();
    this.ctx.acceptWebSocket(server, [attachment.role, `id:${attachment.id}`]);
    server.serializeAttachment(attachment);
    if (attachment.role === 'player') {
      // a newly opened page has not answered about flashing lights yet, which counts as a no until it does
      if (flashingAllowed) this.broadcast({ type: 'state', state: this.roomState() });
      this.tellConductorsAboutFlashing();
    }
    this.send(server, {
      type: 'welcome',
      you: this.info(attachment),
      state: this.roomState(),
      ...(attachment.role === 'conductor' ? { players: this.roster(), flash: this.flashStatus() } : {}),
      ...(attachment.role === 'screen' ? { count: this.joinedCount() } : {}),
    });
    // An open page is not a player yet: the conductor and the big screen hear of it when its owner joins.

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
      .map((ws) => this.attachment(ws))
      .filter((a) => this.hasJoined(a))
      .map((a) => this.info(a));
  }

  /** Pressed Join with a name, as opposed to a page that is merely open (even one whose name we remember). */
  private hasJoined(a: Attachment): boolean {
    return a.joined ?? Boolean(a.name);
  }

  /** A device can be given parts once it is named, has its sounds, has audio switched on and a synced clock. */
  private ready(a: Attachment): boolean {
    const s = a.status;
    return Boolean(this.hasJoined(a) && a.name && s && s.audio && s.total > 0 && s.loaded === s.total && s.samples >= 5);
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
    return this.roster(except).length;
  }

  private toScreens(except?: WebSocket) {
    this.broadcast({ type: 'count', count: this.joinedCount(except) }, 'screen');
  }

  private toConductors(message: object) {
    this.broadcast(message, 'conductor');
  }

  // ---------- flashing lights: one player asking for none is enough ----------

  /**
   * Everyone with the players' page open is asked about flashing lights, whether or not they join. Until a page
   * has answered "fine" it counts as a no. The answers are only ever used together: flashing is allowed when
   * every open page said fine, and nobody learns which page did not.
   *
   * A "no" outlasts the connection it came from: closing the page does not take it back. Only the same device
   * saying "fine" does.
   */
  private flashStatus(): FlashStatus {
    return {
      sensitive:
        this.refusals().size > 0 ||
        this.ctx
          .getWebSockets('player')
          .some((ws) => ws !== this.gone && ws.readyState === WebSocket.OPEN && this.attachment(ws).calm !== false),
    };
  }

  /** Devices that asked for no flashing lights, by their private id. Kept on the server, sent to nobody. */
  private refusals(): Set<string> {
    return new Set<string>(JSON.parse(this.get('flash_no') ?? '[]'));
  }

  /** A connection that is closing right now; it may still be listed among the open ones. */
  private gone: WebSocket | null = null;

  /** Records one page's answer. */
  private answer(ws: WebSocket, a: Attachment, choice: unknown) {
    // no answer (the question is not shown while the conductor has ruled flashing out) changes nothing
    if (choice !== 'ok' && choice !== 'no') return;
    const calm = choice === 'no';
    a.calm = calm;
    ws.serializeAttachment(a);
    const refusals = this.refusals();
    if (calm ? !refusals.has(a.id) : refusals.has(a.id)) {
      if (calm) refusals.add(a.id);
      else refusals.delete(a.id);
      this.put('flash_no', JSON.stringify([...refusals]));
    }
    this.broadcast({ type: 'state', state: this.roomState() });
    this.tellConductorsAboutFlashing();
  }

  private tellConductorsAboutFlashing() {
    this.toConductors({ type: 'flash', flash: this.flashStatus() });
  }

  private updatePlayer(ws: WebSocket, a: Attachment, persist: boolean) {
    ws.serializeAttachment(a);
    if (persist) this.savePlayer(a);
    if (this.hasJoined(a)) this.toConductors({ type: 'player', player: this.info(a) });
  }

  // ---------- WebSocket events ----------

  async webSocketMessage(ws: WebSocket, raw: ArrayBuffer | string) {
    // a message that was on its way while the hall closed
    if (typeof raw !== 'string' || !this.stored) return;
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
          a.joined = true;
          this.updatePlayer(ws, a, true);
          this.toScreens();
          this.distribute();
          // a player has to have answered about flashing lights: anything but a clear yes counts as a no
          this.answer(ws, this.attachment(ws), message.flash);
          return;

        case 'flash':
          // the same question, answered by someone who has the page open without (or before) joining
          this.answer(ws, a, message.choice);
          return;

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
        const next = this.findScore(message.scoreId);
        if (!next || this.playback()) return;
        this.selectScore(next);
        return;
      }

      case 'no-flash': {
        const on = message.on === true;
        // This is the conductor's own choice. Unticking it does not overrule the room: flashing still waits
        // for everyone to say it is fine (see noFlash()).
        if (on === (this.get('no_flash') === '1')) return;
        this.put('no_flash', on ? '1' : '0');
        // light mode goes dark with it, and stays off when flashing is allowed again
        if (on) this.put('lights', LIGHTS_OFF);
        this.broadcast({ type: 'state', state: this.roomState() });
        return;
      }

      case 'lights': {
        if (this.noFlash()) return;
        // purely visual, so it can be switched at any time, mid-performance included
        const next = isLightTheme(message.theme) ? (message.theme as string) : LIGHTS_OFF;
        if (next === this.lights()) return;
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
        await this.ctx.storage.setAlarm(playback.endAt);
        this.broadcast({ type: 'state', state: this.roomState() });
        return;
      }

      case 'stop':
        // the alarm goes back to watching for an abandoned hall
        await this.checkBackLater();
        this.delete('playback');
        this.broadcast({ type: 'state', state: this.roomState() });
        return;

      case 'close': {
        // The concert is over. The close code tells each device to release its audio, timers and wake lock
        // instead of reconnecting. Then everything the hall stored is deleted, the conductor's uploaded pieces
        // and the conductor's key included: with nothing stored and nobody connected, the object is gone.
        for (const socket of this.ctx.getWebSockets()) {
          try {
            socket.close(CLOSE_ENDED, 'Room closed');
          } catch (err) {}
        }
        await this.wipe();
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

  /**
   * One alarm does two jobs. At the end of a piece it returns the hall to idle. Otherwise it looks whether the
   * hall has been abandoned: with nobody connected since the last one left, two weeks ago or more, the hall is
   * deleted just as if its conductor had closed it.
   */
  async alarm() {
    if (!this.stored) return;
    if (this.get('playback') !== null) {
      this.delete('playback');
      this.broadcast({ type: 'state', state: this.roomState() });
    }
    // sleeping connections count: a phone left on a stand is still in the hall
    if (this.ctx.getWebSockets().length > 0) return this.checkBackLater();
    const emptySince = Number(this.get('last_active') ?? 0);
    if (emptySince + this.expiryMs() <= Date.now()) return this.wipe();
    return this.checkBackLater(emptySince + this.expiryMs());
  }

  /** Notes when a device left, so that the alarm can tell how long the hall has stood empty. */
  private seen() {
    if (this.stored) this.put('last_active', String(Date.now()));
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, wasClean: boolean) {
    this.seen();
    this.left(ws);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'Closing');
    } catch (err) {}
  }

  async webSocketError(ws: WebSocket) {
    this.seen();
    this.left(ws);
  }

  private left(ws: WebSocket) {
    const a = this.attachment(ws);
    // when the room closes everybody leaves at once: nothing to announce or re-deal
    if (a?.role !== 'player' || !this.stored) return;
    // a replaced connection has a live successor with the same id: the player did not leave
    const successor = this.ctx.getWebSockets(`id:${a.id}`).some((other) => other !== ws && other.readyState === WebSocket.OPEN);
    if (successor) return;
    // its answer about flashing lights goes with it, which may be what the room was waiting for
    this.gone = ws;
    this.broadcast({ type: 'state', state: this.roomState() });
    this.tellConductorsAboutFlashing();
    this.gone = null;
    // a page that was only open: nobody was told it was there
    if (!this.hasJoined(a)) return;
    this.toConductors({ type: 'left', id: a.id });
    this.toScreens(ws);
    // the remaining players take over whatever this one was playing
    this.distribute({ except: ws });
  }
}
