// Each game's next Roblox event (Creator Hub's game events), and whether the update for it is out: published, and
// running on every server, so the event can start by itself with nobody restarting anything.
//
// Three things are put together here:
// - The event: our games' come from icons.js (the account cookie, private ones too). Friends' games', and ours when
//   there's no cookie, are read here from Roblox's public list (GET virtual-events/v1/universes/{u}/virtual-events).
// - The published version: the start place's newest published version, with the key, every minute (GET
//   assets/v1/assets/{place}/versions: saves that weren't published are in there too).
// - The servers: each heartbeat has the server's place version, and with Spotlight Admin's auto events
//   (AutoEvents.lua) `Events`: [{ Id, Start }], the events that server has code for and starts by itself.
//
// A version number says nothing about what's in it, so only a game's own `Events` ever makes an update "ready". A
// game that doesn't send them is "untracked": its versions are shown, and nothing is claimed about the event.
//
// Kept in the promo table: 'iconEvents' (the events), 'published' ({ version, at }), 'eventInfo' (pictures and how many
// are going) and 'eventCode' (what the newest version seen running has, for when no server is up).

import * as S from './stats.js';

export const EVENTS = 'iconEvents'; // { list, at, error }: icons.js writes it for our games
export const PUBLISHED = 'published';
const INFO = 'eventInfo';
const CODE = 'eventCode';
const TICK = 60;
const EVENTS_EVERY = 600;
const INFO_EVERY = 600;
const PICTURE_KEPT = 86400;
const LATE = 120; // seconds the game's own start time may differ from Roblox's (Roblox's have odd seconds)
const IMAGE = /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//i;

const time = (value) => Math.floor(Date.parse(value) / 1000);
const listOf = (value) => (Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : []); // (Luau sends an empty list as {})

// What the hover card shows besides the title and times (left out when there's none)
export function detailsOf(event) {
  const subtitle = String(event.subtitle || '').trim(), about = String(event.description || '').trim();
  const picture = [...(event.thumbnails || [])].sort((a, b) => (a.rank || 0) - (b.rank || 0))[0]?.mediaId;
  return {
    ...(subtitle ? { subtitle: subtitle.slice(0, 200) } : {}), ...(about ? { about: about.slice(0, 1200) } : {}),
    ...(Number.isSafeInteger(picture) ? { picture: String(picture) } : {}),
  };
}

// Roblox's public list -> the same shape as icons.js' parseEvents
export function parsePublicEvents(body) {
  return (body?.data || []).filter((event) => event.eventStatus === 'active').map((event) => ({
    id: String(event.id), title: String(event.title || event.displayTitle || 'Event').trim(), start: time(event.eventTime?.startUtc), end: time(event.eventTime?.endUtc),
    visibility: event.eventVisibility || null, ...detailsOf(event),
  })).filter((event) => Number.isFinite(event.start) && Number.isFinite(event.end) && event.end > event.start);
}

// { next, now }: the event that starts soonest from here on, and the one that's on (the latest to start), or null
export function pickEvents(list, at) {
  const events = (list || []).filter((event) => event.end > at).sort((a, b) => a.start - b.start);
  return { next: events.find((event) => event.start > at) || null, now: events.filter((event) => event.start <= at).pop() || null };
}

// A server's auto events, by event id -> its own start time; null when it doesn't send any
export function eventsOf(server) {
  if (!server || server.Events === undefined || server.Events === null) return null;
  return new Map(listOf(server.Events).filter((entry) => entry && entry.Id !== undefined).map((entry) => [String(entry.Id), Number(entry.Start) || null]));
}

// How far the update for `event` is. servers: the fresh heartbeats, or null when they couldn't be read. place: the
// start place (another place of the game has versions of its own). published: { version, at } or null. code: 'eventCode'.
// -> { state, servers, have, newest, version, publishedAt, gameStart? }. have: servers with the event's code. newest: servers on the
// published version. state:
//   'ready'     every server has it (or none runs, and the published version has it)
//   'some'      it's published, but some servers still run a version without it
//   'waiting'   a newer version is published that no server has run yet, so nobody knows what's in it
//   'missing'   the published version doesn't have it
//   'time'      the game starts it at another time than Roblox (gameStart)
//   'untracked' the game doesn't say which events it has
//   'unknown'   the servers couldn't be read
export function rollout({ event, servers, place, published, code }) {
  const version = published?.version ?? null;
  const base = { servers: servers ? servers.length : null, have: 0, newest: null, version, publishedAt: published?.at ?? null };
  if (!servers) return { state: 'unknown', ...base };
  const same = servers.filter((server) => !server.Place || !place || server.Place === place);
  const latest = version ?? Math.max(0, code?.version || 0, ...same.map((server) => server.Version || 0));
  const newest = same.filter((server) => (server.Version || 0) >= latest);
  const having = servers.filter((server) => eventsOf(server)?.has(event.id));
  const out = { ...base, have: having.length, newest: version === null ? null : newest.length };
  const kept = code && code.version >= latest ? code.events?.[event.id] : undefined; // what that version was seen to have
  const odd = [...having.map((server) => eventsOf(server).get(event.id)), ...(servers.length ? [] : [kept])].find((start) => start && Math.abs(start - event.start) > LATE);
  if (odd) return { state: 'time', ...out, gameStart: odd };
  if (servers.length && having.length === servers.length) return { state: 'ready', ...out };
  if (newest.some((server) => eventsOf(server) && !eventsOf(server).has(event.id))) return { state: 'missing', ...out };
  if (having.length || kept !== undefined) return { state: servers.length ? 'some' : 'ready', ...out };
  if (!code && !servers.some(eventsOf)) return { state: 'untracked', ...out };
  if (newest.length) return { state: 'untracked', ...out }; // the newest version stopped saying
  return { state: code && code.version >= latest ? 'missing' : 'waiting', ...out };
}

// What the site shows for a game: { next: event & { update }, now: event }, or null when its events were never read
export function gameEvents(game, db, servers, at) {
  if (!db.promo || !game.universeId) return null;
  const saved = db.promo(game.id, EVENTS)?.value;
  if (!saved?.at) return null;
  const info = db.promo(game.id, INFO)?.value || {};
  const { next, now } = pickEvents(saved.list, at);
  const show = (event) => {
    if (!event) return null;
    const { picture, ...rest } = event;
    return { ...rest, image: info.pictures?.[picture]?.url || null, going: info.going?.[event.id] ?? null };
  };
  const update = next && rollout({ event: next, servers, place: placeOf(game, db), published: db.promo(game.id, PUBLISHED)?.value || null, code: db.promo(game.id, CODE)?.value || null });
  return { next: next && { ...show(next), update }, now: show(now) };
}

const placeOf = (game, db) => Number(game.placeId) || (db.peer ? db.peer(Number(game.universeId))?.place : null) || null;

// games: ours. pushed: friends' (this list changes in place). client: opencloud.js. cookie: whether icons.js reads our events.
export function createNextEvents({ games, pushed = [], db, client, fetchJson, cookie, log, onChange, now = S.now }) {
  const timers = [];
  const failed = new Map(); // what failed last time -> its message, so a lasting failure is logged once
  const ours = () => games.filter((game) => game.universeId);
  const every = () => [...ours(), ...pushed];
  let infoAt = 0, busy = false;

  async function attempt(what, task) {
    try {
      const result = await task();
      failed.delete(what);
      return result;
    } catch (error) {
      if (failed.get(what) !== error.message) log(`${what} failed: ${error.message}`);
      failed.set(what, error.message);
      return undefined;
    }
  }
  // Saves a value only when it changed; true then
  function save(game, key, value) {
    if (JSON.stringify(db.promo(game.id, key)?.value ?? null) === JSON.stringify(value)) return false;
    db.putPromo(game.id, key, value, now());
    return true;
  }

  async function readPublished(game) {
    const place = placeOf(game, db);
    if (!place) return false;
    const kept = db.promo(game.id, PUBLISHED)?.value || null;
    const known = kept?.place === place ? kept : null;
    const found = await attempt(`${game.id}: reading its published version`, () => client.publishedVersion(place, known?.version));
    return found ? save(game, PUBLISHED, { ...found, place }) : false;
  }

  async function readEvents(game) {
    const saved = db.promo(game.id, EVENTS)?.value;
    if (saved?.at && now() - saved.at < EVENTS_EVERY) return false;
    const body = await attempt(`${game.id}: reading its public events`, () => fetchJson(`https://apis.roblox.com/virtual-events/v1/universes/${Number(game.universeId)}/virtual-events?limit=100&fromUtc=${new Date(now() * 1000).toISOString()}`));
    if (!body || !(db.promo && every().includes(game))) return false; // (removed meanwhile)
    const list = parsePublicEvents(body);
    db.putPromo(game.id, EVENTS, { list, at: now(), error: null }, now());
    return JSON.stringify(list) !== JSON.stringify(saved?.list);
  }

  // What the newest version seen running has, so it's still known when the last server closes
  function keepCode(game) {
    const live = db.entry(game.id, '$live')?.value;
    const place = placeOf(game, db);
    const kept = db.promo(game.id, CODE)?.value;
    let best = null;
    for (const server of Array.isArray(live) ? live : []) {
      if (place && server.Place && server.Place !== place) continue;
      if (eventsOf(server) && server.Version > 0 && server.Version > (best?.Version || 0)) best = server;
    }
    if (!best || (kept && kept.version > best.Version)) return false;
    return save(game, CODE, { version: best.Version, events: Object.fromEntries(eventsOf(best)) });
  }

  const lacksPicture = (game) => Object.values(pickEvents(db.promo(game.id, EVENTS)?.value?.list, now()))
    .some((event) => event?.picture && !db.promo(game.id, INFO)?.value?.pictures?.[event.picture]);

  // The shown events' pictures and how many are going
  async function readInfo() {
    const shown = every().map((game) => ({ game, events: Object.values(pickEvents(db.promo(game.id, EVENTS)?.value?.list, now())).filter(Boolean) })).filter((entry) => entry.events.length);
    const infoOf = (game) => db.promo(game.id, INFO)?.value || {};
    const wanted = new Set(shown.flatMap(({ game, events }) => events.map((event) => event.picture).filter((id) => id && !(now() - infoOf(game).pictures?.[id]?.at < PICTURE_KEPT))));
    const fresh = {};
    if (wanted.size) {
      const body = await attempt("reading the events' pictures", () => fetchJson(`https://thumbnails.roblox.com/v1/assets?assetIds=${[...wanted].slice(0, 100).join(',')}&size=768x432&format=Png&isCircular=false`));
      for (const picture of body?.data || []) if (IMAGE.test(picture?.imageUrl || '')) fresh[picture.targetId] = { url: picture.imageUrl, at: now() };
    }
    let changed = false;
    for (const { game, events } of shown) {
      const kept = infoOf(game);
      const pictures = {}, going = {};
      for (const event of events) {
        const picture = fresh[event.picture] || kept.pictures?.[event.picture];
        if (picture) pictures[event.picture] = picture;
        const count = event.visibility === 'private' ? undefined : (await attempt(`${game.id}: reading who's going`, () => fetchJson(`https://apis.roblox.com/virtual-events/v1/virtual-events/${event.id}/rsvps/counters`)))?.counters?.going;
        if (Number.isSafeInteger(count)) going[event.id] = count;
        else if (kept.going?.[event.id] !== undefined) going[event.id] = kept.going[event.id];
      }
      if (every().includes(game) && save(game, INFO, { pictures, going })) changed = true;
    }
    return changed;
  }

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const changed = await Promise.all([
        ...ours().map(readPublished),
        ...[...pushed, ...(cookie ? [] : ours())].map(readEvents),
      ]);
      changed.push(...every().map(keepCode));
      if (now() - infoAt >= INFO_EVERY || every().some(lacksPicture)) { // (a new event's picture doesn't wait)
        infoAt = now();
        changed.push(await readInfo());
      }
      if (changed.some(Boolean)) onChange?.();
    } catch (error) {
      log(`next events: ${error.stack || error}`);
    } finally {
      busy = false;
    }
  }

  return {
    start() {
      timers.push(setTimeout(tick, 25 * 1000)); // after icons.js has read the events
      timers.push(setInterval(tick, TICK * 1000));
    },
    stop() {
      for (const timer of timers) clearInterval(timer);
    },
    _internal: { tick },
  };
}
