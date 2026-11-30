// The observe relay (Cloudflare Worker + one Durable Object per game). Game servers push what's happening in them
// (Spotlight Admin's Observe module); dashboard viewers watch it live over a WebSocket. The Mac never has to be
// reachable from the internet: both sides only talk to Cloudflare.
//
//   POST /v1/push/<universe id>   a game server's push (state.js has its shape). Authorization: Bearer <INGEST_KEY>.
//                                 Answers { watch, map, every, idle }: whether anyone watches this server now (send
//                                 frames every `every` s, else only a push every `idle` s) and whether to send the map.
//   POST /v1/map/<universe id>    the top-down map of a place version, made by a game server when asked (same key)
//   GET  /v1/watch/<universe id>?token=..   a viewer's WebSocket; the token comes from the collector (token.js).
//        Viewer -> relay: { type: "watch", server: <job id> | null }, { type: "ping" }
//        Relay -> viewer: hello (servers), servers, snapshot, map, players, events, frames, left, closed, pong
//
// Secrets (wrangler secret put): INGEST_KEY (the same value as each game's Roblox secret) and VIEW_KEY (the same as
// OBSERVE_VIEW_KEY in the collector's .env). Optional var UNIVERSES: the only universe ids accepted, comma-separated.

import { DurableObject } from 'cloudflare:workers';
import { applyPush, createGame, prune, serverInfo, snapshot } from './state.js';
import { checkToken } from './token.js';

const MAX_PUSH = 512 * 1024; // bytes
const MAX_MAP = 1024 * 1024;
const EVERY = 0.5; // seconds between pushes while watched
const IDLE = 20; // seconds between pushes while nobody watches
const MAP_RETRY = 120; // seconds before asking again for a map that didn't come

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

function sameText(a, b) {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  return left.byteLength === right.byteLength && crypto.subtle.timingSafeEqual(left, right);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/') return new Response('Game Stats observe relay\n', { headers: { 'Content-Type': 'text/plain' } });
    const match = url.pathname.match(/^\/v1\/(push|map|watch)\/(\d{1,20})$/);
    if (!match) return json({ error: 'not found' }, 404);
    const [, kind, universe] = match;
    const allowed = String(env.UNIVERSES || '').split(',').map((id) => id.trim()).filter(Boolean);
    if (allowed.length && !allowed.includes(universe)) return json({ error: 'unknown game' }, 404);

    if (kind === 'watch') {
      if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'expected a WebSocket' }, 426);
      if (!(await checkToken(env.VIEW_KEY, url.searchParams.get('token'), universe))) return json({ error: 'sign in again' }, 401);
    } else {
      if (request.method !== 'POST') return json({ error: 'POST only' }, 405);
      const auth = request.headers.get('Authorization') || '';
      if (!env.INGEST_KEY || !sameText(auth, `Bearer ${env.INGEST_KEY}`)) return json({ error: 'wrong key' }, 401);
      const size = Number(request.headers.get('Content-Length') || 0);
      if (size > (kind === 'map' ? MAX_MAP : MAX_PUSH)) return json({ error: 'too large' }, 413);
    }
    return env.GAMES.get(env.GAMES.idFromName(universe)).fetch(request);
  },
};

export class Game extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.game = createGame();
    this.maps = new Map(); // place -> { version } of the stored map (null: none), read once
    this.mapAsked = new Map(); // "place:version" -> when a server was asked for it
    this.lastList = '';
    // Viewers' keep-alive pings are answered by Cloudflare without waking the object
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
  }

  now() {
    return Date.now() / 1000;
  }

  sockets() {
    return this.ctx.getWebSockets().map((ws) => ({ ws, server: ws.deserializeAttachment()?.server ?? null }));
  }

  watchers() {
    const counts = new Map();
    for (const { server } of this.sockets()) if (server) counts.set(server, (counts.get(server) || 0) + 1);
    return counts;
  }

  send(ws, message) {
    try {
      ws.send(typeof message === 'string' ? message : JSON.stringify(message));
    } catch {
      // closed meanwhile
    }
  }

  serverList() {
    const counts = this.watchers();
    return [...this.game.servers.values()].map((server) => serverInfo(server, counts.get(server.id) || 0));
  }

  // The server list to everyone, when it changed (servers, player counts, watchers)
  announce(force = false) {
    const servers = this.serverList();
    const key = JSON.stringify(servers.map((server) => [server.id, server.players, server.watchers, server.version]));
    if (!force && key === this.lastList) return;
    this.lastList = key;
    const message = JSON.stringify({ type: 'servers', servers, now: this.now() });
    for (const { ws } of this.sockets()) this.send(ws, message);
  }

  broadcast(serverId, messages) {
    if (!messages.length) return;
    const texts = messages.map((message) => JSON.stringify(message));
    for (const { ws, server } of this.sockets()) if (server === serverId) for (const text of texts) this.send(ws, text);
  }

  sweep() {
    for (const id of prune(this.game, this.now())) this.broadcast(id, [{ type: 'closed', server: id }]);
  }

  async storedMap(place) {
    if (!this.maps.has(place)) {
      const meta = await this.ctx.storage.get(`mapmeta:${place}`);
      this.maps.set(place, meta || null);
    }
    return this.maps.get(place);
  }

  async needsMap(server) {
    if (!server.place) return false;
    const stored = await this.storedMap(server.place);
    if (stored && stored.version === server.version) return false;
    const key = `${server.place}:${server.version}`;
    const asked = this.mapAsked.get(key) || 0;
    if (this.now() - asked < MAP_RETRY) return false;
    this.mapAsked.set(key, this.now());
    return true;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const kind = url.pathname.split('/')[2];

    if (kind === 'watch') {
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment({ server: null });
      this.sweep();
      this.send(pair[1], { type: 'hello', servers: this.serverList(), now: this.now() });
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    let body;
    try {
      const raw = await request.text();
      if (raw.length > (kind === 'map' ? MAX_MAP : MAX_PUSH)) return json({ error: 'too large' }, 413);
      body = JSON.parse(raw);
    } catch {
      return json({ error: 'bad JSON' }, 400);
    }

    if (kind === 'map') {
      const map = cleanMap(body);
      if (!map) return json({ error: 'bad map' }, 400);
      await this.ctx.storage.put(`map:${map.place}`, map);
      await this.ctx.storage.put(`mapmeta:${map.place}`, { version: map.version, at: this.now() });
      this.maps.set(map.place, { version: map.version });
      const message = JSON.stringify({ type: 'map', ...map });
      for (const { ws, server } of this.sockets()) if (this.game.servers.get(server)?.place === map.place) this.send(ws, message);
      return json({ ok: true });
    }

    this.sweep();
    let result;
    try {
      result = applyPush(this.game, body, this.now());
    } catch (error) {
      return json({ error: error.message }, 400);
    }
    this.broadcast(result.server.id, result.messages);
    this.announce();
    const watched = (this.watchers().get(result.server.id) || 0) > 0 && body.closing !== true;
    return json({ watch: watched, map: watched && (await this.needsMap(result.server)), every: EVERY, idle: IDLE });
  }

  async webSocketMessage(ws, raw) {
    let message;
    try {
      message = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }
    if (message?.type === 'ping') return this.send(ws, { type: 'pong', now: this.now() });
    if (message?.type !== 'watch') return;
    this.sweep();
    const id = typeof message.server === 'string' && /^[\w-]{1,64}$/.test(message.server) ? message.server : null;
    ws.serializeAttachment({ server: id });
    const server = id && this.game.servers.get(id);
    if (server) {
      this.send(ws, snapshot(server, this.now()));
      const map = server.place ? await this.ctx.storage.get(`map:${server.place}`) : null;
      if (map) this.send(ws, { type: 'map', ...map });
    } else if (id) {
      this.send(ws, { type: 'waiting', server: id });
    }
    this.announce(true);
  }

  async webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 ? 1000 : code);
    } catch {
      // already closed
    }
    this.announce(true);
  }

  async webSocketError() {
    this.announce(true);
  }
}

// A map from a game server: { place, version, bounds: [minX, minZ, maxX, maxZ], w, h, cells: hex string }, each
// cell 8 hex digits: colour as RGB565 (4) then height (4: 0..65535 across [low, high])
function cleanMap(body) {
  if (!body || typeof body !== 'object') return null;
  const place = Math.floor(Number(body.place));
  const version = Math.floor(Number(body.version));
  const w = Math.floor(Number(body.w));
  const h = Math.floor(Number(body.h));
  const bounds = Array.isArray(body.bounds) ? body.bounds.map(Number) : [];
  const height = Array.isArray(body.height) ? body.height.map(Number) : [0, 1];
  if (!(place > 0) || !(version >= 0) || !(w > 0 && w <= 512) || !(h > 0 && h <= 512)) return null;
  if (bounds.length !== 4 || !bounds.every(Number.isFinite) || height.length !== 2 || !height.every(Number.isFinite)) return null;
  if (typeof body.cells !== 'string' || body.cells.length !== w * h * 8 || !/^[0-9a-f]*$/.test(body.cells)) return null;
  return { place, version, bounds, height, w, h, cells: body.cells, at: Date.now() / 1000 };
}
