// Who's playing right now, for the Live page: every player in every server with their Roblox avatar, and what
// their game's save says about them. Read-only, like everything else.
// - Names: the servers' heartbeats (MemoryStore, poller.js) list each server's players by name. A name becomes a
//   user id from the journey log (it has both) or Roblox's public users API, and a user id gets its avatar
//   headshot from Roblox's public thumbnails API (once a day). Both are kept in SQLite (roblox_users).
// - Saves: each online player's save is read with the Open Cloud key (games.json "playerSave": the DataStore and
//   its key, "{id}" for the user id; by default Spotlight Admin's own player store) when they're first seen and
//   every PLAYER_REFRESH while they stay. Spotlight Admin keeps its stats block in it (first join, sessions, days
//   played, playtime, Robux, funnel steps; found wherever it is in the save), and the save's other plain values
//   are shown as they are. Only that summary is kept (players), never the whole save.
// - Presence: when the collector first saw each player in this visit (seen_from), so a save written before they
//   joined isn't taken for this visit: their visit now is then the save's sessions + 1.

import * as S from './stats.js';

export const DEFAULT_SAVE = { store: 'SpotlightAdminStatsPlayers_v1', key: 'u{id}' };
export const PLAYER_REFRESH = 300; // seconds between reads of an online player's save
const TICK = 15; // seconds, like the live servers
const READS_PER_TICK = 6; // saves per game per tick (24 a minute at most; the key's DataStore limit is shared)
const NAMES_PER_CALL = 100;
const HEADSHOTS_PER_CALL = 100;
const HEADSHOT_TTL = 86400;
const NAME_MISS_TTL = 3600; // a name Roblox didn't know isn't asked about again for this long
const PRESENCE_GAP = 180; // gone this long = left; seen again after = a new visit
const MAX_EXTRA = 80; // plain values of the save shown
const BLOCK_FIELDS = ['FirstJoinAt', 'FirstDay', 'Legacy', 'LastDay', 'LastJoinAt', 'Days', 'Sessions', 'Playtime', 'Spent', 'Purchases', 'FirstPurchaseAt', 'LastPayDay', 'Platform', 'Country'];
const CDN = /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isBlock = (value) => isObject(value) && typeof value.FirstJoinAt === 'number' && typeof value.Sessions === 'number';

// Spotlight Admin's stats block in a save, wherever the game keeps it (the save itself, Data.Stats in a
// ProfileService profile, PanelStats...): { block, container, key } or null
export function findBlock(save) {
  if (isBlock(save)) return { block: save, container: null, key: null };
  let level = [save];
  for (let depth = 0; depth < 4 && level.length; depth++) {
    const next = [];
    for (const node of level) {
      if (!isObject(node)) continue;
      for (const [key, value] of Object.entries(node)) {
        if (isBlock(value)) return { block: value, container: node, key };
        if (isObject(value)) next.push(value);
      }
    }
    level = next;
  }
  return null;
}

// What's kept of a save: the stats block's fields and funnel steps, and the plain values next to it
// (numbers, text, true/false; lists and tables as their size)
export function summarizeSave(save) {
  if (save === null || save === undefined) return { found: false, block: null, extra: [] };
  const found = findBlock(save);
  const block = found ? Object.fromEntries(BLOCK_FIELDS.filter((field) => found.block[field] !== undefined).map((field) => [field, found.block[field]])) : null;
  if (block && isObject(found.block.Funnels)) {
    block.Funnels = {};
    for (const [funnel, steps] of Object.entries(found.block.Funnels)) {
      if (!isObject(steps)) continue;
      block.Funnels[funnel] = Object.fromEntries(Object.entries(steps).filter(([, at]) => typeof at === 'number'));
    }
  }
  // The values beside the block (the game's own data); a ProfileService profile keeps them in Data
  const container = found?.container ?? (isObject(save?.Data) ? save.Data : isObject(save) ? save : null);
  const extra = [];
  for (const [key, value] of Object.entries(container || {})) {
    if (key === found?.key || extra.length >= MAX_EXTRA) continue;
    if (typeof value === 'number' && Number.isFinite(value)) extra.push([key, value]);
    else if (typeof value === 'boolean') extra.push([key, value]);
    else if (typeof value === 'string') extra.push([key, value.length > 80 ? `${value.slice(0, 79)}…` : value]);
    else if (Array.isArray(value)) extra.push([key, { list: value.length }]);
    else if (isObject(value)) extra.push([key, { table: Object.keys(value).length }]);
  }
  return { found: true, block, extra };
}

async function webJson(url, body) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return response.json();
}

// web(url, body?): JSON from Roblox's public APIs (GET, or POST with a body); tests pass a fake
export function createPlayers({ games, db, client, log, onChange, web = webJson }) {
  const timers = [];
  const presence = new Map(); // game id -> Map(lower name -> { from, observed, at })
  const misses = new Map(); // lower name -> when Roblox last didn't know it
  const seeded = new Map(); // game id -> fetchedAt of the journey log last taken names from
  const failing = new Map(); // "<game>|<what>" -> when it was last logged
  const started = S.now();

  const warn = (game, what, error) => {
    const id = `${game.id}|${what}`;
    if ((failing.get(id) || 0) > S.now() - 3600) return;
    failing.set(id, S.now());
    log(`${game.id}: ${what} failed: ${error.message}`);
  };

  // The journey log has each recent player's name and user id: free lookups
  function seedNames(game) {
    const journeys = db.entry(game.id, S.JOURNEYS_KEY);
    if (!journeys || seeded.get(game.id) === journeys.fetchedAt || !Array.isArray(journeys.value)) return;
    seeded.set(game.id, journeys.fetchedAt);
    db.transaction(() => {
      for (const journey of journeys.value) {
        if (Number.isSafeInteger(journey?.U) && journey.U > 0 && typeof journey.N === 'string' && journey.N) db.putUserName(journey.U, journey.N, null, journeys.fetchedAt);
      }
    });
  }

  async function resolveNames(game, names, at) {
    const unknown = names.filter((name) => !db.userByName(name) && !((misses.get(name.toLowerCase()) || 0) > at - NAME_MISS_TTL));
    if (!unknown.length) return false;
    try {
      const answer = await web('https://users.roblox.com/v1/usernames/users', { usernames: unknown.slice(0, NAMES_PER_CALL), excludeBannedUsers: false });
      const found = new Set();
      db.transaction(() => {
        for (const user of answer?.data || []) {
          if (!Number.isSafeInteger(user?.id) || typeof user.name !== 'string') continue;
          db.putUserName(user.id, user.name, typeof user.displayName === 'string' ? user.displayName : null, at);
          found.add(String(user.requestedUsername || user.name).toLowerCase());
        }
      });
      for (const name of unknown.slice(0, NAMES_PER_CALL)) if (!found.has(name.toLowerCase())) misses.set(name.toLowerCase(), at);
      return found.size > 0;
    } catch (error) {
      warn(game, 'looking up player names', error);
      return false;
    }
  }

  async function fetchHeadshots(game, ids, at) {
    const due = ids.filter((id) => !(db.user(id)?.headshot_at > at - HEADSHOT_TTL)).slice(0, HEADSHOTS_PER_CALL);
    if (!due.length) return false;
    try {
      const answer = await web(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${due.join(',')}&size=150x150&format=Png&isCircular=false`);
      let changed = false;
      db.transaction(() => {
        for (const item of answer?.data || []) {
          // A picture that's still being made comes next time
          if (item?.state === 'Completed' && CDN.test(item.imageUrl || '')) {
            db.putHeadshot(Number(item.targetId), item.imageUrl, at);
            changed = true;
          }
        }
      });
      return changed;
    } catch (error) {
      warn(game, 'reading avatars', error);
      return false;
    }
  }

  async function readSaves(game, ids, at) {
    const save = game.playerSave || DEFAULT_SAVE;
    const due = ids
      .map((id) => ({ id, row: db.player(game.id, id) }))
      .filter(({ row }) => !row?.read_at || row.read_at <= at - PLAYER_REFRESH)
      .sort((a, b) => (a.row?.read_at || 0) - (b.row?.read_at || 0))
      .slice(0, READS_PER_TICK);
    let changed = false;
    for (const { id } of due) {
      try {
        const value = await client.getEntry(game.universeId, save.store, save.key.replace('{id}', String(id)));
        db.putPlayerSave(game.id, id, summarizeSave(value), S.now());
        changed = true;
      } catch (error) {
        warn(game, 'reading player saves', error);
        db.putPlayerSave(game.id, id, null, S.now()); // tried: next try after PLAYER_REFRESH, with what was kept
      }
    }
    return changed;
  }

  async function tick(game) {
    const at = S.now();
    const live = db.entry(game.id, '$live');
    if (!live || live.fetchedAt < at - 60 || !Array.isArray(live.value)) return;
    seedNames(game);
    // Who's here, and since when this visit (players there at the collector's start: since unknown)
    const here = presence.get(game.id) || new Map();
    presence.set(game.id, here);
    const names = [];
    for (const server of live.value) {
      for (const name of Array.isArray(server.Names) ? server.Names : []) {
        if (typeof name !== 'string' || !name) continue;
        names.push(name);
        const key = name.toLowerCase();
        const seen = here.get(key);
        if (seen && seen.at >= at - PRESENCE_GAP) seen.at = at;
        else here.set(key, { from: at, observed: at - started > TICK * 2, at });
      }
    }
    for (const [key, seen] of here) if (seen.at < at - PRESENCE_GAP) here.delete(key);
    let changed = await resolveNames(game, names, at);
    const ids = [];
    db.transaction(() => {
      for (const name of names) {
        const user = db.userByName(name);
        if (!user) continue;
        ids.push(user.user_id);
        const seen = here.get(name.toLowerCase());
        db.touchPlayer(game.id, user.user_id, seen.from, seen.observed, at);
      }
    });
    if (await fetchHeadshots(game, ids, at)) changed = true;
    if (await readSaves(game, ids, at)) changed = true;
    if (changed) onChange?.();
  }

  function every(seconds, task, delay) {
    let running = false;
    const run = async () => {
      if (running) return;
      running = true;
      try {
        await task();
      } catch (error) {
        log(`players: ${error.stack || error}`);
      } finally {
        running = false;
      }
    };
    timers.push(setTimeout(() => {
      run();
      timers.push(setInterval(run, seconds * 1000));
    }, delay));
  }

  return {
    start() {
      games.forEach((game, index) => {
        if (game.universeId) every(TICK, () => tick(game), 5000 + index * 2000); // after the first live read
      });
    },
    stop() {
      for (const timer of timers) {
        clearTimeout(timer);
        clearInterval(timer);
      }
    },
    _internal: { tick },
  };
}

// --- What the views show (views.js / query.js) ---

// One player in a server, from what's kept: their avatar, and whether they're new or back. This visit is the
// save's sessions + 1 when the save was written before they joined (its last join is older than the server, or
// than when the collector saw them arrive).
export function personOf(name, server, db, game, at) {
  const user = db.userByName ? db.userByName(name) : null;
  const person = { Name: name, DisplayName: user?.display_name || null, UserId: user?.user_id ?? null, Headshot: user?.headshot || null, Kind: 'unknown' };
  if (!user) return person;
  const row = db.player(game.id, user.user_id);
  if (!row?.read_at || !row.save) return person; // not read yet
  const { found, block } = row.save;
  if (!found) return { ...person, Kind: 'new', Session: 1, Note: 'No save yet: a first visit' };
  if (!block) return { ...person, Kind: 'unknown', Note: "The save has no Spotlight Admin stats" };
  const serverStart = Number.isFinite(server?.At) && Number.isFinite(server?.Uptime) ? server.At - server.Uptime : 0;
  const joinedAfter = Math.max(serverStart, row.observed && row.seen_from ? row.seen_from : 0);
  const unsaved = !(block.LastJoinAt >= joinedAfter - 90); // the save is from before this visit
  const session = (block.Sessions || 0) + (unsaved ? 1 : 0);
  const today = S.dayOf(at);
  return {
    ...person,
    Kind: block.Legacy || session >= 2 ? 'returning' : 'new',
    Session: Math.max(session, 1),
    Days: (block.Days || 0) + (unsaved && block.LastDay < today ? 1 : 0),
    Playtime: block.Playtime || 0,
    Spent: block.Spent || 0,
    Purchases: block.Purchases || 0,
    FirstJoinAt: block.FirstJoinAt || null,
    LastVisitAt: unsaved && block.LastJoinAt ? block.LastJoinAt : null,
    Platform: block.Platform || null,
    Country: block.Country || null,
    Legacy: Boolean(block.Legacy),
  };
}

// A player's details (the Live page's dialog): who they are, the stats block, how far they got in each funnel,
// their recent sessions from the journey log, and the save's other values
export function playerDetail(game, person, server, db, read, at) {
  const row = db.player(game.id, person.UserId);
  const block = row?.save?.block || null;
  const defs = read(S.DEFS_KEY);
  const funnels = [];
  if (block?.Funnels) {
    const list = Array.isArray(defs?.Funnels) ? defs.Funnels : [];
    const known = new Set(list.map((funnel) => funnel.Id));
    for (const funnel of [...list, ...Object.keys(block.Funnels).filter((id) => !known.has(id)).map((id) => ({ Id: id }))]) {
      const reached = block.Funnels[funnel.Id];
      if (!reached || !Object.keys(reached).length) continue;
      const steps = Array.isArray(funnel.Steps) ? funnel.Steps.map((step) => (typeof step === 'string' ? { Id: step } : step)) : Object.keys(reached).map((id) => ({ Id: id }));
      const done = steps.filter((step) => reached[step.Id] !== undefined);
      const last = [...done].sort((a, b) => reached[b.Id] - reached[a.Id])[0];
      funnels.push({
        Id: funnel.Id, Title: funnel.Title || S.labelOf(funnel.Id),
        Reached: done.length, Steps: steps.length,
        Last: last ? (last.Label || S.labelOf(last.Id)) : null, LastAt: last ? reached[last.Id] : null,
        // Each step in order, and when it was first reached
        List: steps.map((step) => ({ Label: step.Label || S.labelOf(step.Id), At: reached[step.Id] ?? null })),
      });
    }
  }
  const journeys = read(S.JOURNEYS_KEY);
  const sessions = (Array.isArray(journeys) ? journeys : [])
    .filter((journey) => journey?.U === person.UserId)
    .sort((a, b) => (b.T || 0) - (a.T || 0))
    .slice(0, 20)
    .map((journey) => ({ At: journey.T, Length: journey.L, Session: journey.S, Furthest: journey.F ? S.labelOf(journey.F) : null, Finished: Boolean(journey.D), Robux: journey.R || 0, Platform: journey.P || null, Steps: Array.isArray(journey.E) ? journey.E.length : 0 }));
  return {
    at, utc: true,
    game: { id: game.id, name: game.name, slot: game.slot },
    player: { ...person, Server: server ? String(server.Id).slice(0, 8) : null, ServerPrivate: Boolean(server?.Private), SeenFrom: row?.observed ? row.seen_from : null },
    stats: block ? { ...block, Funnels: undefined } : null,
    funnels,
    sessions,
    saved: row?.save?.extra || [],
    readAt: row?.read_at || null,
    found: row?.save ? row.save.found : null,
  };
}
