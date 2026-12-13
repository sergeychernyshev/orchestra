// WebSocket connection to the room's Durable Object. Messages arrive as events named after their type.

const SESSION_KEY = 'orchestra:session';
const CLOSE_REPLACED = 4000;
const CLOSE_ENDED = 4001;

export class Room extends EventTarget {
  connected = false;
  #ws = null;
  #url;
  #retry = 0;
  #closed = false;

  constructor({ roomId, token, role }) {
    super();
    const url = new URL('/websocket', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('room', roomId);
    if (token) url.searchParams.set('token', token);
    if (role) url.searchParams.set('role', role);
    this.#url = url;

    // the server remembers a device by its session id, so a reconnect keeps name and part
    this.addEventListener('welcome', (e) => {
      if (!token && !role) localStorage.setItem(SESSION_KEY, e.detail.you.id);
    });
  }

  connect() {
    const session = localStorage.getItem(SESSION_KEY);
    if (session && !this.#url.searchParams.has('token') && !this.#url.searchParams.has('role'))
      this.#url.searchParams.set('sessionId', session);

    const ws = new WebSocket(this.#url);
    this.#ws = ws;

    ws.addEventListener('open', () => {
      this.connected = true;
      this.#retry = 0;
      this.dispatchEvent(new Event('open'));
    });

    ws.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      // the conductor's "No flashing lights" switch applies to every page of the room
      if (message.state) document.body.classList.toggle('no-flash', message.state.noFlash === true);
      this.dispatchEvent(new CustomEvent(message.type, { detail: message }));
    });

    ws.addEventListener('close', (event) => {
      if (this.#ws !== ws) return;
      this.connected = false;
      this.#ws = null;
      this.dispatchEvent(new Event('close'));
      if (event.code === CLOSE_REPLACED || event.code === CLOSE_ENDED) {
        // deliberate: another tab took over, or the conductor closed the room. Do not come back.
        this.#closed = true;
        this.dispatchEvent(new Event(event.code === CLOSE_ENDED ? 'ended' : 'replaced'));
        return;
      }
      if (this.#closed) return;
      const delay = Math.min(5000, 500 * 2 ** this.#retry++);
      setTimeout(() => this.connect(), delay);
    });
  }

  send(message) {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(message));
  }
}

export function roomData() {
  return JSON.parse(document.getElementById('room-data').textContent);
}

/** The piece the hall is set to: one that ships with the project, or one the conductor uploaded to this hall. */
export function findScore(scores, state) {
  return [...scores, ...(state.uploads ?? [])].find((s) => s.id === state.scoreId) ?? scores[0];
}

/** Where a device downloads a piece from. Uploaded pieces (ids starting "u-") are kept by their hall. */
export function scoreUrl(roomId, scoreId) {
  return scoreId.startsWith('u-') ? `/${roomId}/scores/${scoreId}.json` : `/scores/${scoreId}.json`;
}
