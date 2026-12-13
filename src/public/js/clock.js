// Clock synchronisation with the room's Durable Object, NTP style, over the WebSocket.
//
//   t0 = device time when the ping leaves        t1 = server time when it arrives
//   t3 = device time when the reply comes back
//   round trip = t3 - t0                         offset = t1 - (t0 + t3) / 2
//
// The estimate is off by at most half the round trip (when the two legs are unequal), so we keep a window
// of recent samples and trust the one with the shortest round trip.

/** Monotonic device time in epoch milliseconds: immune to the wall clock being adjusted mid-performance. */
export const deviceNow = () => performance.timeOrigin + performance.now();

const WINDOW = 24;
const BURST = 10;
const BURST_INTERVAL_MS = 160;
const STEADY_INTERVAL_MS = 5000;

export class ClockSync extends EventTarget {
  offset = 0;
  rtt = Infinity;
  jitter = Infinity;
  count = 0;
  #samples = [];
  #room;
  #timer = 0;
  #burstLeft = 0;

  constructor(room) {
    super();
    this.#room = room;
    room.addEventListener('open', () => this.burst());
    room.addEventListener('close', () => clearTimeout(this.#timer));
    room.addEventListener('sync', (e) => this.#onReply(e.detail));
    // a phone that was asleep or in the background needs a fresh estimate
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && room.connected) this.burst();
    });
  }

  get synced() {
    return this.count >= 5;
  }

  serverNow() {
    return deviceNow() + this.offset;
  }

  /** Quick succession of pings to converge fast (on connect, and before anything time critical). */
  burst() {
    this.#burstLeft = BURST;
    this.#ping();
  }

  #ping() {
    clearTimeout(this.#timer);
    if (!this.#room.connected) return;
    this.#room.send({ type: 'sync', t0: deviceNow() });
    const delay = this.#burstLeft-- > 0 ? BURST_INTERVAL_MS : STEADY_INTERVAL_MS;
    this.#timer = setTimeout(() => this.#ping(), delay);
  }

  #onReply({ t0, t1 }) {
    const t3 = deviceNow();
    const rtt = t3 - t0;
    if (!(rtt >= 0) || rtt > 5000) return;
    this.#samples.push({ rtt, offset: t1 - (t0 + t3) / 2 });
    if (this.#samples.length > WINDOW) this.#samples.shift();
    this.count++;

    const best = [...this.#samples].sort((a, b) => a.rtt - b.rtt).slice(0, 5);
    this.offset = best[0].offset;
    this.rtt = best[0].rtt;
    const mean = best.reduce((sum, s) => sum + s.offset, 0) / best.length;
    this.jitter = best.length < 3 ? Infinity : Math.sqrt(best.reduce((sum, s) => sum + (s.offset - mean) ** 2, 0) / best.length);

    this.dispatchEvent(new Event('update'));
  }
}

/** Shared verdict used on the player's own screen and in the conductor's table. */
export function syncQuality({ samples, rtt, jitter }) {
  if (!(samples >= 5) || !Number.isFinite(jitter)) return 'syncing';
  if (jitter <= 8 && rtt <= 250) return 'good';
  if (jitter <= 25 && rtt <= 600) return 'ok';
  return 'poor';
}
