import { cleanName, OrchestraDO } from './do';
import { findScore, UPLOAD_PREFIX } from './scores';
import { convertUpload, reviseUpload } from './upload';
import { serveSet } from './sets';
import { renderLanding } from './templates/landing';
import { renderPlayer } from './templates/player';
import { renderConductor } from './templates/conductor';
import { renderScreen } from './templates/screen';
import { renderClosed } from './templates/layout';

export { OrchestraDO } from './do';

const ROOM_PATTERN = /^[A-Z]{3}-[0-9]{3}$/;
// no I, L or O: room codes get read aloud and typed on phones
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ';

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** The name this device joined with last time, from the cookie the player page sets. */
function rememberedName(request: Request): string {
  const match = /(?:^|;\s*)name=([^;]*)/.exec(request.headers.get('Cookie') ?? '');
  if (!match) return '';
  try {
    return cleanName(decodeURIComponent(match[1]));
  } catch {
    return '';
  }
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function randomRoomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  const letters = [...bytes.slice(0, 3)].map((b) => LETTERS[b % LETTERS.length]).join('');
  const digits = [...bytes.slice(3)].map((b) => b % 10).join('');
  return `${letters}-${digits}`;
}

/** Accepts "abc123", "ABC 123", "abc-123"… and returns the canonical "ABC-123" or null. */
function normalizeRoomId(input: string | null): string | null {
  const compact = (input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const id = `${compact.slice(0, 3)}-${compact.slice(3)}`;
  return ROOM_PATTERN.test(id) ? id : null;
}

function room(env: Env, roomId: string): DurableObjectStub<OrchestraDO> {
  return env.ORCHESTRA_DO.get(env.ORCHESTRA_DO.idFromName(roomId));
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);

    // Landing page
    if (parts.length === 0) {
      return html(renderLanding());
    }

    // Open a concert hall (a room, in the code): the creator becomes its conductor through a secret link.
    // /rooms is the address the form used before halls were called halls.
    if ((parts[0] === 'halls' || parts[0] === 'rooms') && parts.length === 1) {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      const token = crypto.randomUUID();
      for (let attempt = 0; attempt < 5; attempt++) {
        const roomId = randomRoomId();
        if (await room(env, roomId).create(token)) {
          return Response.redirect(`${url.origin}/${roomId}/conduct/${token}`, 303);
        }
      }
      return new Response('Could not open a concert hall, please try again', { status: 503 });
    }

    // Instrument sets: sample lists, and the samples themselves out of R2
    if (parts[0] === 'sets') {
      return serveSet(request, env, ctx, parts);
    }

    // Join form (works without JavaScript)
    if (parts[0] === 'join' && parts.length === 1) {
      const roomId = normalizeRoomId(url.searchParams.get('code'));
      if (!roomId) return html(renderLanding('That does not look like a concert hall code. It should look like ABC-123.'), 400);
      return Response.redirect(`${url.origin}/${roomId}`, 303);
    }

    // WebSocket: all coordination happens inside the room's Durable Object
    if (parts[0] === 'websocket' && parts.length === 1) {
      const roomId = normalizeRoomId(url.searchParams.get('room'));
      if (!roomId) return new Response('Unknown room', { status: 404 });
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected Upgrade: websocket', { status: 426 });
      }
      return room(env, roomId).fetch(request);
    }

    // Room pages: /ABC-123 for players, /ABC-123/screen for the projector, /ABC-123/conduct/TOKEN for the conductor
    const roomId = normalizeRoomId(parts[0]);
    if (roomId && parts[0].length <= 7) {
      if (parts[0] !== roomId) {
        return Response.redirect(`${url.origin}/${[roomId, ...parts.slice(1)].join('/')}`, 302);
      }
      const stub = room(env, roomId);
      if (!(await stub.exists())) {
        return html(renderLanding(`There is no concert hall ${roomId}. Check the code with your conductor.`), 404);
      }

      if (parts.length === 1) {
        const state = await stub.getState();
        if (state.closed) return html(renderClosed(roomId));
        return html(renderPlayer(roomId, state, findScore(state), rememberedName(request)));
      }

      // Big-screen view to project behind the conductor: QR code and head count, nothing secret
      if (parts.length === 2 && parts[1] === 'screen') {
        const [state, count] = await Promise.all([stub.getState(), stub.getPlayerCount()]);
        if (state.closed) return html(renderClosed(roomId));
        return html(renderScreen(roomId, `${url.origin}/${roomId}`, state, count));
      }

      // A piece the conductor uploaded to this hall, as players' devices download it. Never cached: it is
      // gone the moment the hall closes.
      if (parts.length === 3 && parts[1] === 'scores' && parts[2].startsWith(UPLOAD_PREFIX) && parts[2].endsWith('.json')) {
        const score = await stub.getScoreJson(parts[2].slice(0, -'.json'.length));
        if (score === null) return new Response('No such piece', { status: 404 });
        const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        // ?download: the conductor is saving the piece to bring it into another hall later
        if (url.searchParams.has('download')) {
          const title = String((JSON.parse(score) as { title?: unknown }).title ?? '');
          const name = `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'piece'}.orchestra.json`;
          const plain = name.replace(/[^\x20-\x7e]+/g, '_');
          headers.set('Content-Disposition', `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`);
        }
        return new Response(score, { headers });
      }

      // The conductor's pieces: POST a MIDI file or a saved piece to see what is in it (preview=1) or to add it to the hall;
      // DELETE to take one out again.
      if (parts.length >= 4 && parts[1] === 'conduct' && parts[3] === 'scores') {
        if (!(await stub.checkToken(parts[2]))) return json({ error: 'Invalid conductor link' }, 403);
        if (parts.length === 4 && request.method === 'POST') {
          const result = await convertUpload(request);
          if ('error' in result) return json({ error: result.error }, result.status);
          if (url.searchParams.get('preview') === '1') return json(result.preview);
          const added = await stub.addScore(result.score);
          return 'error' in added ? json(added, 409) : json(added, 201);
        }
        // one piece: GET shows it as the review does, PUT changes its title, instruments or which parts play
        if (parts.length === 5 && (request.method === 'GET' || request.method === 'PUT')) {
          const stored = await stub.getScoreJson(parts[4]);
          if (stored === null) return json({ error: 'That piece is not here any more.' }, 404);
          const result = await reviseUpload(stored, request.method === 'PUT' ? request : null);
          if ('error' in result) return json({ error: result.error }, result.status);
          if (request.method === 'GET') return json(result.preview);
          const replaced = await stub.replaceScore(parts[4], result.score);
          return 'error' in replaced ? json(replaced, 409) : json(replaced);
        }
        if (parts.length === 5 && request.method === 'DELETE') {
          const removed = await stub.removeScore(parts[4]);
          return 'error' in removed ? json(removed, 409) : json(removed);
        }
        return json({ error: 'Method not allowed' }, 405);
      }

      // links handed out before the conductor was called a conductor
      if (parts.length === 3 && parts[1] === 'direct') {
        return Response.redirect(`${url.origin}/${roomId}/conduct/${parts[2]}`, 302);
      }

      if (parts.length === 3 && parts[1] === 'conduct') {
        if (!(await stub.checkToken(parts[2]))) return new Response('Invalid conductor link', { status: 403 });
        const state = await stub.getState();
        return html(renderConductor(roomId, parts[2], `${url.origin}/${roomId}`, state));
      }
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
