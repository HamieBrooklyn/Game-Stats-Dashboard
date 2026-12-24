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
//   joined isn't taken for this visit: their visit now is then the save's sessions + 1. Whether they're back
//   (returning) is kept with them (back), for "Your players also like" over 7 days.
// - Where they came from: how each player first found the game, as Roblox counts it (Spotlight Admin asks
//   AnalyticsService:GetPlayerSegmentsAsync when they join): the heartbeat's Sources, by name, else the stats
//   block's Source. Enum.UserAcquisitionSource names: HomeRecommendation, Ads, Friends, Search, PendingAttribution...
// - Favorites (the games each player favorited on Roblox, public): read for players who stay FAVORITE_AFTER, at
//   most FAVORITES_PER_MINUTE across every game, and kept FAVORITES_TTL (they change slowly). The favorited
//   games' genres and icons come in batches (games.roblox.com, thumbnails.roblox.com), refreshed weekly.
//   Players never see any of this: it's Roblox's website, never the game.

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
export const FAVORITE_AFTER = 180; // seconds in the game before their favorites are worth reading
export const FAVORITES_TTL = 7 * 86400;
const FAVORITES_PER_MINUTE = 10; // across every game (Roblox limits requests per address, shared with PokePon)
const FAVORITES_PER_TICK = 2; // per game per tick, so a big game leaves room for the others
const FAVORITES_PAUSE = 600; // after Roblox says "too many requests"
const GAME_INFO_TTL = 7 * 86400;
const GAME_INFO_PER_CALL = 50;
const ICONS_PER_CALL = 100;
const MAX_EXTRA = 80; // plain values of the save shown
const BLOCK_FIELDS = ['FirstJoinAt', 'FirstDay', 'Legacy', 'LastDay', 'LastJoinAt', 'Days', 'Sessions', 'Playtime', 'Spent', 'Purchases', 'FirstPurchaseAt', 'LastPayDay', 'Platform', 'Country', 'Source'];
const CDN = /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isBlock = (value) => isObject(value) && typeof value.FirstJoinAt === 'number' && typeof value.Sessions === 'number';

// Spotlight Admin's stats block in a save, wherever the game keeps it (the save itself, Data.Stats in a
// ProfileService profile, data.Stats in a { data, held, saved } save, PanelStats...): { block, container, key } or null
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
  // The values beside the block (the game's own data); a ProfileService profile keeps them in Data, some
  // games in data ({ data, held, saved })
  const inner = isObject(save?.Data) ? save.Data : isObject(save?.data) ? save.data : null;
  const container = found?.container ?? inner ?? (isObject(save) ? save : null);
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
  if (!response.ok) throw Object.assign(new Error(`${new URL(url).host} answered ${response.status}`), { status: response.status });
  return response.json();
}

// web(url, body?): JSON from Roblox's public APIs (GET, or POST with a body); tests pass a fake, and a clock
// pushed: friends' games, a list that can grow (pushed.js). Their servers say who's playing and what the stats know
// about them, so there's no save to read, and their players' favorites are left alone.
export function createPlayers({ games, pushed = [], db, client, log, onChange, web = webJson, clock = S.now }) {
  const timers = [];
  const presence = new Map(); // game id -> Map(lower name -> { from, observed, at })
  const misses = new Map(); // lower name -> when Roblox last didn't know it
  const seeded = new Map(); // game id -> fetchedAt of the journey log last taken names from
  const failing = new Map(); // "<game>|<what>" -> when it was last logged
  const started = clock();
  // The favorites' shared allowance: FAVORITES_PER_MINUTE, refilled continuously
  let tokens = FAVORITES_PER_MINUTE, filledAt = (clock() * 1000), pausedUntil = 0;
  const takeToken = () => {
    const now = (clock() * 1000);
    tokens = Math.min(FAVORITES_PER_MINUTE, tokens + ((now - filledAt) / 60000) * FAVORITES_PER_MINUTE);
    filledAt = now;
    if (now < pausedUntil || tokens < 1) return false;
    tokens--;
    return true;
  };

  const warn = (game, what, error) => {
    const id = `${game.id}|${what}`;
    if ((failing.get(id) || 0) > clock() - 3600) return;
    failing.set(id, clock());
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
        db.putPlayerSave(game.id, id, summarizeSave(value), clock());
        changed = true;
      } catch (error) {
        warn(game, 'reading player saves', error);
        db.putPlayerSave(game.id, id, null, clock()); // tried: next try after PLAYER_REFRESH, with what was kept
      }
    }
    return changed;
  }

  // Favorites of players who've stayed a while and weren't read in the last week, oldest first
  async function readFavorites(game, stayed, at) {
    const due = stayed
      .map((id) => ({ id, row: db.favorites(id) }))
      .filter(({ row }) => !row || row.read_at <= at - FAVORITES_TTL)
      .sort((a, b) => (a.row?.read_at || 0) - (b.row?.read_at || 0))
      .slice(0, FAVORITES_PER_TICK);
    let changed = false;
    for (const { id } of due) {
      if (!takeToken()) break;
      try {
        const answer = await web(`https://games.roblox.com/v2/users/${id}/favorite/games?limit=100&sortOrder=Desc`);
        const list = (Array.isArray(answer?.data) ? answer.data : []).filter((item) => Number.isSafeInteger(item?.id));
        db.transaction(() => {
          for (const item of list) db.putFavGame(item.id, typeof item.name === 'string' ? item.name : null, Number.isSafeInteger(item.rootPlace?.id) ? item.rootPlace.id : null, at);
          db.putFavorites(id, list.map((item) => item.id), at);
        });
        changed = true;
      } catch (error) {
        if (error.status === 429) {
          pausedUntil = (clock() * 1000) + FAVORITES_PAUSE * 1000;
          warn(game, 'reading favorites (Roblox asked to slow down: paused 10 minutes)', error);
          break;
        }
        // Hidden or gone: nothing to show, asked again in a week
        if (error.status >= 400 && error.status < 500) db.putFavorites(id, [], at);
        else warn(game, 'reading favorites', error);
      }
    }
    return changed;
  }

  // Genres and icons of favorited games that have none yet (or a week old): one batch of each a minute
  async function gameInfo() {
    const at = clock();
    let changed = false;
    const needInfo = db.favGamesDue('info', at - GAME_INFO_TTL, GAME_INFO_PER_CALL);
    if (needInfo.length && takeToken()) {
      try {
        const answer = await web(`https://games.roblox.com/v1/games?universeIds=${needInfo.join(',')}`);
        const seen = new Set();
        db.transaction(() => {
          for (const game of answer?.data || []) {
            if (!Number.isSafeInteger(game?.id)) continue;
            seen.add(game.id);
            db.putFavGameInfo(game.id, { name: game.name, place: game.rootPlaceId, l1: game.genre_l1 || null, l2: game.genre_l2 || null, playing: game.playing }, at);
          }
          for (const id of needInfo) if (!seen.has(id)) db.putFavGameInfo(id, {}, at); // private or deleted: not asked again for a week
        });
        changed = true;
      } catch (error) {
        if (error.status === 429) pausedUntil = (clock() * 1000) + FAVORITES_PAUSE * 1000;
        warn({ id: 'favorites' }, 'reading favorited games', error);
      }
    }
    const needIcon = db.favGamesDue('icon', at - GAME_INFO_TTL, ICONS_PER_CALL);
    if (needIcon.length && takeToken()) {
      try {
        const answer = await web(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${needIcon.join(',')}&size=150x150&format=Png&isCircular=false`);
        db.transaction(() => {
          const done = new Set();
          for (const item of answer?.data || []) {
            if (item?.state === 'Completed' && CDN.test(item.imageUrl || '')) {
              db.putFavGameIcon(Number(item.targetId), item.imageUrl, at);
              done.add(Number(item.targetId));
            }
          }
          // Blocked or still being made: tried again in an hour, not a week
          for (const id of needIcon) if (!done.has(id)) db.putFavGameIcon(id, null, at - GAME_INFO_TTL + 3600);
        });
        changed = true;
      } catch (error) {
        if (error.status === 429) pausedUntil = (clock() * 1000) + FAVORITES_PAUSE * 1000;
        warn({ id: 'favorites' }, 'reading game icons', error);
      }
    }
    if (changed) onChange?.();
  }

  async function tick(game) {
    const at = clock();
    const live = db.entry(game.id, '$live');
    if (!live || live.fetchedAt < at - 60 || !Array.isArray(live.value)) return;
    if (!game.push) seedNames(game);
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
    if (!game.push && await readSaves(game, ids, at)) changed = true;
    // Whether each one is back, as the Live page counts it, kept for the 7-day favorites
    const stayed = [];
    db.transaction(() => {
      for (const server of live.value) {
        for (const name of Array.isArray(server.Names) ? server.Names : []) {
          if (typeof name !== 'string' || !name) continue;
          const person = personOf(name, server, db, game, at);
          if (person.UserId === null) continue;
          if (person.Kind !== 'unknown') db.setPlayerBack(game.id, person.UserId, person.Kind === 'returning');
          const seen = here.get(name.toLowerCase());
          if (seen && at - seen.from >= FAVORITE_AFTER) stayed.push(person.UserId);
        }
      }
    });
    if (!game.push && await readFavorites(game, stayed, at)) changed = true;
    if (changed) onChange?.(game);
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
      every(TICK, async () => { for (const game of [...pushed]) await tick(game); }, 7000);
      every(60, gameInfo, 30000);
    },
    stop() {
      for (const timer of timers) {
        clearTimeout(timer);
        clearInterval(timer);
      }
    },
    _internal: { tick, gameInfo, pause: () => pausedUntil },
  };
}

// --- What the views show (views.js / query.js) ---

// A Roblox UserAcquisitionSource name as the game sent it, or null (nothing, Unknown, or not a name)
export function sourceName(value) {
  return typeof value === 'string' && /^[A-Za-z]{1,40}$/.test(value) && value !== 'Unknown' ? value : null;
}

// One player in a server, from what's kept: their avatar, and whether they're new or back. This visit is the
// save's sessions + 1 when the save was written before they joined (its last join is older than the server, or
// than when the collector saw them arrive).
export function personOf(name, server, db, game, at) {
  const user = db.userByName ? db.userByName(name) : null;
  const heard = isObject(server?.Sources) ? sourceName(server.Sources[name]) : null;
  const person = { Name: name, DisplayName: user?.display_name || null, UserId: user?.user_id ?? null, Headshot: user?.headshot || null, Kind: 'unknown', Source: heard };
  if (!user) return person;
  const row = db.player(game.id, user.user_id);
  if (!row?.read_at || !row.save) return person; // not read yet
  const { found, block } = row.save;
  person.Source = heard || sourceName(block?.Source);
  if (!found) return { ...person, Kind: 'new', Session: 1, Note: 'No save yet: a first visit' };
  if (!block) return { ...person, Kind: 'unknown', Note: "The save has no Spotlight Admin stats" };
  const serverStart = Number.isFinite(server?.At) && Number.isFinite(server?.Uptime) ? server.At - server.Uptime : 0;
  const joinedAfter = Math.max(serverStart, row.observed && row.seen_from ? row.seen_from : 0);
  const unsaved = !game.push && !(block.LastJoinAt >= joinedAfter - 90); // the save is from before this visit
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
export function playerDetail(game, person, server, db, read, at, games = [game]) {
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
    favorites: favoritesOf(db, person.UserId, games),
    readAt: row?.read_at || null,
    found: row?.save ? row.save.found : null,
  };
}

// --- Your players also like (favorites) ---

const TASTE_TOP = 15; // games shown per group (everyone, returning, new): their union is sent
const TASTE_WEEK = 7 * 86400;
export const TASTE_MAX_PLAYERS = 5000; // the 7 days: the latest this many players, so a build stays quick
const tasteMemo = new Map(); // "<game>|<window>" -> { bucket, value }

function gameRow(info, universe, ours) {
  return {
    Universe: universe, Name: info?.name || `Game ${universe}`, Place: info?.place || null,
    Genre: info?.genre1 && info.genre1 !== 'All' ? info.genre1 : null, Sub: info?.genre2 && info.genre2 !== 'All' ? info.genre2 : null,
    Icon: info?.icon || null, Ours: ours.has(universe),
  };
}

// What a group of players favorited: per game and per genre, how many of them (everyone, returning, new).
// entries: [{ back: true | false | null, games: [universe ids] }]. Our own game is left out.
export function tasteOf(entries, db, self, ours) {
  const infos = new Map();
  const infoOf = (id) => {
    if (!infos.has(id)) infos.set(id, db.favGame(id) || null);
    return infos.get(id);
  };
  const players = { all: 0, returning: 0, new: 0 };
  const games = new Map(), genres = new Map();
  const add = (map, key, group) => {
    let counts = map.get(key);
    if (!counts) map.set(key, (counts = { all: 0, returning: 0, new: 0 }));
    counts.all++;
    if (group) counts[group]++;
  };
  for (const entry of entries) {
    const group = entry.back === true ? 'returning' : entry.back === false ? 'new' : null;
    players.all++;
    if (group) players[group]++;
    const theirGenres = new Set();
    for (const id of new Set(entry.games)) {
      if (id === self) continue;
      add(games, id, group);
      const genre = infoOf(id)?.genre1;
      if (genre && genre !== 'All') theirGenres.add(genre);
    }
    for (const genre of theirGenres) add(genres, genre, group);
  }
  const top = (map, n) => {
    const keys = new Set();
    for (const group of ['all', 'returning', 'new']) {
      [...map].filter(([, counts]) => counts[group] > 0).sort((a, b) => b[1][group] - a[1][group]).slice(0, n).forEach(([key]) => keys.add(key));
    }
    return [...keys].map((key) => [key, map.get(key)]).sort((a, b) => b[1].all - a[1].all);
  };
  return {
    Players: players.all, Returning: players.returning, New: players.new,
    Games: top(games, TASTE_TOP).map(([id, counts]) => ({ ...gameRow(infoOf(id), id, ours), All: counts.all, ReturningCount: counts.returning, NewCount: counts.new })),
    Genres: top(genres, 12).map(([genre, counts]) => ({ Genre: genre, All: counts.all, ReturningCount: counts.returning, NewCount: counts.new })),
  };
}

function memo(key, bucket, build) {
  const saved = tasteMemo.get(key);
  if (saved && saved.bucket === bucket) return saved.value;
  const value = build();
  tasteMemo.set(key, { bucket, value });
  return value;
}

// The Live page's "Your players also like": the players online now (people: [{ person }] from liveTab), and the
// latest players of the last 7 days. Built at most once a minute (now) and every 10 minutes (7 days).
export function tasteWidget(game, games, db, people, at) {
  const self = Number(game.universeId);
  const ours = new Set(games.map((other) => Number(other.universeId)).filter(Boolean));
  const online = (people || []).map(({ person }) => person).filter((person) => person.UserId !== null);
  const now = memo(`${game.id}|now|${ours.size}`, `${Math.floor(at / 60)}|${online.length}`, () => {
    const entries = [];
    let pending = 0;
    for (const person of online) {
      const favorites = db.favorites(person.UserId);
      if (!favorites) pending++;
      else entries.push({ back: person.Kind === 'returning' ? true : person.Kind === 'new' ? false : null, games: favorites.games });
    }
    return { ...tasteOf(entries, db, self, ours), Pending: pending, Online: online.length };
  });
  const week = memo(`${game.id}|week|${ours.size}`, Math.floor(at / 600), () => {
    const rows = db.seenWithFavorites(game.id, at - TASTE_WEEK, TASTE_MAX_PLAYERS);
    const entries = rows.map((row) => {
      let list = [];
      try {
        list = JSON.parse(row.games);
      } catch {}
      return { back: row.back === 1 ? true : row.back === 0 ? false : null, games: Array.isArray(list) ? list : [] };
    });
    return { ...tasteOf(entries, db, self, ours), Capped: rows.length >= TASTE_MAX_PLAYERS };
  });
  return { Type: 'Taste', Title: 'Your players also like', Game: game.id, Now: now, Week: week };
}

// A player's favorited games for their details (newest first)
export function favoritesOf(db, userId, games, limit = 40) {
  const favorites = db.favorites ? db.favorites(userId) : undefined;
  if (!favorites) return null;
  const ours = new Set(games.map((other) => Number(other.universeId)).filter(Boolean));
  return {
    ReadAt: favorites.read_at,
    Count: favorites.games.length,
    Games: favorites.games.slice(0, limit).map((id) => gameRow(db.favGame(id), id, ours)),
  };
}
