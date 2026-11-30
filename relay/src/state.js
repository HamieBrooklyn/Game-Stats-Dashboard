// The relay's picture of one game's live servers, built from what each game server pushes (Spotlight Admin's
// Observe module). Pure and synchronous, so it's tested with Node (test/state.test.js); the Durable Object
// (index.js) keeps one per game and does the sockets.
//
// A push from a game server (JSON, all but `server` optional):
//   server   its job id                         place, version, private, studio: what it runs
//   players  everyone in it now: { u: user id, n: name, d: display name, j: joined (unix s), v: visit number,
//            nw: first visit, f: furthest step, s: status text, tool, p: [x, y, z, yaw], st: state, hp: health % }
//   events   [{ u, t: time (unix s), k: kind, x: text, a: amount, p: [x, y, z], len: seconds }]
//            kinds: join, leave, step, repeat, count, prompt, buy, cur, tool, status, died
//   frames   samples while someone watches: [[t, [u, x, y, z, yaw, st, hp], ...], ...]
//   closing  true when the server shuts down
// Times are the game's workspace:GetServerTimeNow() (unix seconds with a fraction).

export const LIMITS = {
  servers: 300, // per game
  players: 200, // per server
  trailKeep: 30 * 60, // seconds of each player's path kept
  trailPoints: 1500,
  trailStep: 2, // studs moved before a new trail point
  trailEvery: 4, // or seconds
  events: 80, // kept per player
  eventsPerPush: 300,
  framesPerPush: 60,
  left: 40, // players who left, kept per server
  leftKeep: 30 * 60,
  leftTrail: 400, // trail points kept with a player who left
  serverGone: 75, // seconds without a push before a server is dropped
  text: 80, // characters
};

export const STATES = ['idle', 'run', 'jump', 'fall', 'climb', 'swim', 'sit', 'dead', 'ragdoll', 'fly'];

const num = (value, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const round = (value, step = 10) => Math.round(num(value) * step) / step;
const text = (value, max = LIMITS.text) => (typeof value === 'string' ? value.slice(0, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const userId = (value) => (Number.isSafeInteger(value) && value !== 0 ? value : typeof value === 'string' && /^-?\d{1,19}$/.test(value) ? Number(value) : null);

function position(value) {
  if (!Array.isArray(value) || value.length < 3) return null;
  const [x, y, z, yaw] = value;
  if (![x, y, z].every((part) => typeof part === 'number' && Number.isFinite(part) && Math.abs(part) < 1e6)) return null;
  return [round(x), round(y), round(z), Math.round(num(yaw)) % 360];
}

export function createGame() {
  return { servers: new Map() };
}

function newServer(id, now) {
  return { id, place: 0, version: 0, private: false, studio: false, startedAt: now, at: now, players: new Map(), left: [] };
}

function newPlayer(u, now) {
  return { u, n: '', d: '', j: now, v: 0, nw: false, f: '', s: '', tool: '', p: null, st: 0, hp: 100, trail: [], ev: [] };
}

// What viewers get about a player (trail and events only in snapshots)
export function playerInfo(player, full = false) {
  const info = { u: player.u, n: player.n, d: player.d, j: player.j, v: player.v, nw: player.nw, f: player.f, s: player.s, tool: player.tool, p: player.p, st: player.st, hp: player.hp };
  if (full) {
    info.trail = player.trail;
    info.ev = player.ev;
  }
  return info;
}

function addTrail(player, t, p) {
  const last = player.trail[player.trail.length - 1];
  if (last && Math.hypot(p[0] - last[1], p[2] - last[2]) < LIMITS.trailStep && t - last[0] < LIMITS.trailEvery) return;
  player.trail.push([Math.round(t * 10) / 10, p[0], p[2]]);
  const cutoff = t - LIMITS.trailKeep;
  let drop = 0;
  while (drop < player.trail.length && (player.trail[drop][0] < cutoff || player.trail.length - drop > LIMITS.trailPoints)) drop++;
  if (drop) player.trail.splice(0, drop);
}

function applyInfo(player, raw) {
  if (typeof raw.n === 'string') player.n = text(raw.n, 40);
  if (typeof raw.d === 'string') player.d = text(raw.d, 40);
  if (raw.j !== undefined) player.j = num(raw.j, player.j);
  if (raw.v !== undefined) player.v = Math.max(0, Math.floor(num(raw.v)));
  if (raw.nw !== undefined) player.nw = raw.nw === true;
  if (raw.f !== undefined) player.f = text(raw.f);
  if (raw.s !== undefined) player.s = text(raw.s);
  if (raw.tool !== undefined) player.tool = text(raw.tool, 40);
  if (raw.st !== undefined) player.st = Math.max(0, Math.min(STATES.length - 1, Math.floor(num(raw.st))));
  if (raw.hp !== undefined) player.hp = Math.max(0, Math.min(100, Math.round(num(raw.hp, 100))));
}

function leave(server, player, t, event = {}) {
  server.players.delete(player.u);
  const p = position(event.p) || player.p;
  const gone = {
    ...playerInfo(player),
    p,
    t,
    len: event.len !== undefined ? Math.max(0, Math.round(num(event.len))) : Math.max(0, Math.round(t - player.j)),
    f: event.x !== undefined ? text(event.x) : player.f,
    trail: player.trail.slice(-LIMITS.leftTrail),
    ev: player.ev.slice(-20),
  };
  if (p) addTrail(gone, t, p);
  server.left = server.left.filter((other) => other.u !== player.u);
  server.left.push(gone);
  if (server.left.length > LIMITS.left) server.left.splice(0, server.left.length - LIMITS.left);
  return gone;
}

function cleanEvent(raw, now) {
  if (!raw || typeof raw !== 'object') return null;
  const u = userId(raw.u);
  const k = text(raw.k, 12);
  if (!u || !/^[a-z]+$/.test(k)) return null;
  const event = { u, t: num(raw.t, now), k };
  if (raw.x !== undefined) event.x = text(raw.x);
  if (raw.a !== undefined && Number.isFinite(raw.a)) event.a = Math.round(raw.a * 100) / 100;
  if (raw.len !== undefined) event.len = Math.max(0, Math.round(num(raw.len)));
  const p = position(raw.p);
  if (p) event.p = p;
  return event;
}

// Applies a push. Returns { server, messages } (messages: what this server's watchers get), or throws when the
// push isn't usable.
export function applyPush(game, body, now) {
  if (!body || typeof body !== 'object') throw new Error('not an object');
  const id = text(body.server, 64);
  if (!/^[\w-]{1,64}$/.test(id)) throw new Error('bad server id');
  let server = game.servers.get(id);
  if (!server) {
    if (game.servers.size >= LIMITS.servers) throw new Error('too many servers');
    server = newServer(id, now);
    game.servers.set(id, server);
  }
  server.at = now;
  if (body.place !== undefined) server.place = Math.floor(num(body.place));
  if (body.version !== undefined) server.version = Math.floor(num(body.version));
  if (body.private !== undefined) server.private = body.private === true;
  if (body.studio !== undefined) server.studio = body.studio === true;

  const messages = [];
  const leftNow = [];
  const changed = [];
  const known = (u) => {
    let player = server.players.get(u);
    if (!player && server.players.size < LIMITS.players) {
      player = newPlayer(u, now);
      server.players.set(u, player);
      server.left = server.left.filter((other) => other.u !== u); // back again
    }
    return player;
  };

  // Events first: a leave in this push comes before the player list that no longer has them
  const events = [];
  for (const raw of Array.isArray(body.events) ? body.events.slice(0, LIMITS.eventsPerPush) : []) {
    const event = cleanEvent(raw, now);
    if (!event) continue;
    if (event.k === 'leave') {
      const player = server.players.get(event.u);
      if (player) leftNow.push(leave(server, player, event.t, event));
      events.push(event);
      continue;
    }
    const player = known(event.u);
    if (!player) continue;
    if (event.k === 'join' && event.t) player.j = event.t;
    if (event.k === 'tool') player.tool = event.x || '';
    if (event.k === 'status') player.s = event.x || '';
    player.ev.push(event);
    if (player.ev.length > LIMITS.events) player.ev.splice(0, player.ev.length - LIMITS.events);
    events.push(event);
  }

  if (Array.isArray(body.players)) {
    const present = new Set();
    for (const raw of body.players.slice(0, LIMITS.players)) {
      const u = userId(raw?.u);
      if (!u) continue;
      present.add(u);
      const player = known(u);
      if (!player) continue;
      applyInfo(player, raw);
      const p = position(raw.p);
      if (p) {
        player.p = p;
        addTrail(player, now, p);
      }
      changed.push(playerInfo(player));
    }
    // Anyone missing from the full list has gone (their leave event was lost)
    for (const player of [...server.players.values()]) if (!present.has(player.u)) leftNow.push(leave(server, player, now));
  }

  const frames = [];
  for (const frame of Array.isArray(body.frames) ? body.frames.slice(0, LIMITS.framesPerPush) : []) {
    if (!Array.isArray(frame) || !Number.isFinite(frame[0])) continue;
    const t = frame[0];
    const rows = [];
    for (const row of frame.slice(1, LIMITS.players + 1)) {
      if (!Array.isArray(row)) continue;
      const player = server.players.get(userId(row[0]));
      const p = position(row.slice(1, 5));
      if (!player || !p) continue;
      player.p = p;
      if (row[5] !== undefined) player.st = Math.max(0, Math.min(STATES.length - 1, Math.floor(num(row[5]))));
      if (row[6] !== undefined) player.hp = Math.max(0, Math.min(100, Math.round(num(row[6], 100))));
      addTrail(player, t, p);
      rows.push([player.u, ...p, player.st, player.hp]);
    }
    frames.push([Math.round(t * 1000) / 1000, ...rows]);
  }

  if (changed.length) messages.push({ type: 'players', server: id, players: changed });
  if (events.length) messages.push({ type: 'events', server: id, events });
  for (const gone of leftNow) messages.push({ type: 'left', server: id, player: gone });
  if (frames.length) messages.push({ type: 'frames', server: id, frames });
  if (body.closing === true) {
    for (const player of [...server.players.values()]) messages.push({ type: 'left', server: id, player: leave(server, player, now) });
    messages.push({ type: 'closed', server: id });
    game.servers.delete(id);
  }
  return { server, messages };
}

export function serverInfo(server, watchers = 0) {
  return { id: server.id, place: server.place, version: server.version, private: server.private, studio: server.studio, at: server.at, startedAt: server.startedAt, players: server.players.size, watchers };
}

// Everything a new watcher of a server needs
export function snapshot(server, now) {
  return {
    type: 'snapshot',
    server: serverInfo(server),
    players: [...server.players.values()].map((player) => playerInfo(player, true)),
    left: server.left.filter((player) => now - player.t < LIMITS.leftKeep),
    now,
  };
}

// Drops servers that stopped pushing and old leavers; returns the ids of the servers dropped
export function prune(game, now) {
  const dropped = [];
  for (const [id, server] of game.servers) {
    if (now - server.at > LIMITS.serverGone) {
      game.servers.delete(id);
      dropped.push(id);
      continue;
    }
    server.left = server.left.filter((player) => now - player.t < LIMITS.leftKeep);
  }
  return dropped;
}
