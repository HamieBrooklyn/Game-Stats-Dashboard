// Friends' games: other people's games, added on the "Add a game" page, that send their own stats here. (Ours are read from
// Roblox with the collector's key, poller.js. A friend can't give us a key: Roblox says never to share one.) The
// game has the Game Stats package (its own repo), and one of its servers posts to /v1/ingest every 30 seconds with
// the game's connection code. The answer says what's missing (`want`), so a game catches up by itself after the
// collector was off: the game's own DataStore stays the real record, like for our games.
//
// What a game sends is somebody else's data: only the keys and shapes below are kept, everything else is dropped
// (cleanEntry, cleanServer, cleanFeedback). A code only ever writes to its own game.

import crypto from 'node:crypto';
import * as S from './stats.js';
import { neededKeys } from './poller.js';
import { createRecorder, slotEnd } from './record.js';
import { trackMilestones } from './milestones.js';
import { applyLook } from './looks.js';

export const MAX_PER_PERSON = 10;
export const MAX_GAMES = 50; // Roblox's lookups take 50 at a time
export const EVERY = 30; // seconds between a game's posts
const CODES = 3; // connection codes that work at once: servers of the version before keep sending during an update
const WANT = 40; // the most entries asked for in one answer
const SILENT = 120; // seconds without a word: no server is running
const PAGE = 50; // feedback entries on a page, as the package saves them
const MAX_NAMES = 4000; // counters in a bucket
const BIG = 1e15;

const sha256 = (text) => crypto.createHash('sha256').update(String(text)).digest('base64url');
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const number = (value, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= BIG ? value : fallback);
const whole = (value, max = BIG) => Math.min(Math.max(Math.trunc(number(value)), 0), max);
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const entriesOf = (value) => (isObject(value) ? Object.entries(value) : []);
// Luau sends an empty table as [] or {}, so a list may come as an object
const listOf = (value) => (Array.isArray(value) ? value : isObject(value) ? Object.values(value) : []);
const NAME = /^\w{1,32}$/;
const okUser = (name) => typeof name === 'string' && NAME.test(name);
const okName = (name) => name.length > 0 && name.length <= 160 && !(name in Object.prototype);

// A map of counters: finite numbers under plain names (never split by platform and so on: "|")
function counters(value) {
  const out = {};
  let count = 0;
  for (const [name, amount] of entriesOf(value)) {
    if (!okName(name) || name.includes('|') || typeof amount !== 'number' || !Number.isFinite(amount) || Math.abs(amount) > BIG) continue;
    if (++count > MAX_NAMES) break;
    out[name] = amount;
  }
  return out;
}

const steps = (value) => listOf(value).slice(0, 60).filter(isObject).map((step) => ({ Id: text(step.Id, 60), Label: text(step.Label, 80) || text(step.Id, 60) })).filter((step) => okName(step.Id));

// One entry of a game's store as we keep it, or undefined when it isn't one we take. null stays null (nothing there).
export function cleanEntry(key, value, at = S.now()) {
  const slot = /^([HDC])(\d{1,7})(?:_(\d{1,2}))?$/.exec(key);
  if (slot) {
    const [, kind, index, shard] = slot;
    if ((kind === 'C') !== (shard === undefined)) return undefined;
    const now = kind === 'H' ? S.hourOf(at) : S.dayOf(at);
    if (Number(index) > now + 1 || Number(index) < now - (kind === 'H' ? 24 * 6 : 65)) return undefined;
    if (value === null) return null;
    if (!isObject(value) && !Array.isArray(value)) return undefined;
    return kind === 'C' ? counters(value) : { c: counters(value.c), m: counters(value.m) };
  }
  if (![S.JOURNEYS_KEY, S.DEFS_KEY, 'Markers'].includes(key)) return undefined;
  if (value === null) return null;
  if (typeof value !== 'object') return undefined;
  if (key === S.JOURNEYS_KEY) {
    return listOf(value).slice(0, S.MAX_JOURNEYS).filter(isObject).map((row) => ({
      U: whole(row.U), N: okUser(row.N) ? row.N : '', T: whole(row.T), L: whole(row.L), P: text(row.P, 20), C: text(row.C, 8), S: whole(row.S), F: text(row.F, 60), D: row.D === true,
      E: listOf(row.E).slice(0, 30).filter((step) => typeof step === 'string').map((step) => step.slice(0, 122)), R: whole(row.R),
    })).filter((row) => row.U > 0);
  }
  if (key === S.DEFS_KEY) {
    const funnels = listOf(value.Funnels).slice(0, 40).filter(isObject)
      .map((funnel) => ({ Id: text(funnel.Id, 60), Title: text(funnel.Title, 80) || text(funnel.Id, 60), Kind: funnel.Kind === 'Repeat' ? 'Repeat' : 'Once', Description: text(funnel.Description, 300), Steps: steps(funnel.Steps) }))
      .filter((funnel) => okName(funnel.Id) && funnel.Steps.length);
    return { Version: whole(value.Version), At: whole(value.At), Since: counters(value.Since), Funnels: funnels };
  }
  return { Version: whole(value.Version), List: listOf(value.List).slice(0, 200).filter(isObject).map((marker) => ({ T: whole(marker.T), Kind: marker.Kind === 'Update' ? 'Update' : 'Note', Text: text(marker.Text, 120) })) };
}

// A running server, as the Live page reads it, and what it says about its players: { server, people: [{ id, block }] }
export function cleanServer(value, at = S.now()) {
  if (!isObject(value) || !text(value.Id, 64)) return null;
  const names = listOf(value.Names).filter(okUser).slice(0, 700);
  const here = new Set(names);
  const Sources = {}, Away = {}, people = [];
  for (const [name, source] of entriesOf(value.Sources)) if (here.has(name) && typeof source === 'string' && /^[A-Za-z]{1,40}$/.test(source)) Sources[name] = source;
  for (const [name, away] of entriesOf(value.Away)) if (here.has(name) && isObject(away) && ['Tabbed', 'Idle'].includes(away.Kind)) Away[name] = { Kind: away.Kind, Since: whole(away.Since, at) };
  for (const [name, row] of entriesOf(value.People)) {
    if (!here.has(name) || !isObject(row) || !Number.isSafeInteger(row.U) || row.U <= 0) continue;
    people.push({ id: row.U, block: {
      FirstJoinAt: whole(row.F, at), LastJoinAt: whole(row.J, at), LastDay: S.dayOf(at), Sessions: whole(row.S), Days: whole(row.D), Playtime: whole(row.T), Spent: whole(row.R), Purchases: whole(row.B),
      Platform: text(row.P, 20), Country: text(row.C, 8), Source: Sources[name] || '', Legacy: false,
    } });
  }
  const server = {
    Id: text(value.Id, 64), Players: Math.max(whole(value.Players, 700), 0), Names: names, Sources, Away, Place: whole(value.Place), Version: whole(value.Version),
    Uptime: whole(value.Uptime), Fps: whole(value.Fps, 1000), Private: value.Private === true, At: whole(value.At, at + 60),
  };
  return { server, people };
}

export function cleanFeedback(value) {
  if (!isObject(value) || !Number.isSafeInteger(value.Id) || value.Id < 1) return null;
  const words = text(value.Text, 1000).trim();
  if (!words) return null;
  return {
    Id: value.Id, At: whole(value.At), Name: okUser(value.Name) ? value.Name : 'unknown', DisplayName: text(value.DisplayName, 60), Text: words,
    Sentiment: ['Positive', 'Neutral', 'Negative'].includes(value.Sentiment) ? value.Sentiment : null,
    Tags: listOf(value.Tags).filter((tag) => typeof tag === 'string' && tag).slice(0, 8).map((tag) => tag.slice(0, 30)),
    Status: text(value.Status, 20) || null, Device: { Platform: text(value.Platform, 20) || null },
  };
}

// owns(id): whether the person who added a game is still let in. onChange(gameId): its pages are out of date.
export function createPushed({ db, minutes = null, log = () => {}, onChange = () => {}, now = S.now, owns = () => true }) {
  const games = []; // the friends' games, like games.json's: this list is changed in place, others hold on to it
  const byCode = new Map(); // code hash -> game
  const record = createRecorder({ db, minutes, log });
  const run = new Map(); // game id -> { tokens, at, feedbackAt, feedbackAllAt, milestonesAt }
  let timer = null;
  const started = now();

  function take(row) {
    const game = {
      id: row.id, name: row.name, universeId: row.universeId, placeId: row.placeId, slot: (row.universeId % 9) + 1,
      shards: row.state.shards || 1, push: true, addedBy: row.addedBy, addedAt: row.addedAt, codes: row.codes, state: row.state, feedback: { pageSize: PAGE },
    };
    applyLook(game, db.promo(game.id, 'looks')?.value);
    games.push(game);
    for (const code of game.codes) byCode.set(code.hash, game);
    return game;
  }
  for (const row of db.pushedGames()) take(row);

  const get = (id) => games.find((game) => game.id === id);
  const of = (userId) => games.filter((game) => game.addedBy === String(userId));
  const saveState = (game, change) => {
    Object.assign(game.state, change);
    db.putPushedState(game.id, game.state);
  };

  function add({ universeId, placeId, name }, userId) {
    const same = games.find((game) => game.universeId === universeId);
    if (same) {
      if (same.addedBy === String(userId)) return same;
      throw new Error(`${same.name} is already here: somebody else added it. Ask the dashboard's owner to let you see it.`);
    }
    if (games.length >= MAX_GAMES) throw new Error('The dashboard is full. Ask its owner.');
    if (of(userId).length >= MAX_PER_PERSON) throw new Error(`You can add ${MAX_PER_PERSON} games at most.`);
    const id = `g${universeId}`;
    db.addPushedGame({ id, universeId, placeId, name, addedBy: userId }, now());
    log(`${id} (${name}) added by ${userId}`);
    return take(db.pushedGames().find((row) => row.id === id));
  }

  function remove(id) {
    const game = get(id);
    if (!game) return false;
    games.splice(games.indexOf(game), 1);
    for (const code of game.codes) byCode.delete(code.hash);
    run.delete(id);
    db.deleteGame(id);
    record.forget(id);
    minutes?.remove(id);
    log(`${id} (${game.name}) removed, with its stats`);
    onChange(id);
    return true;
  }

  function saveCodes(game, codes) {
    for (const code of game.codes) byCode.delete(code.hash);
    game.codes = codes;
    for (const code of codes) byCode.set(code.hash, game);
    db.putPushedCodes(game.id, codes);
  }

  // A new connection code. The ones before keep working (up to CODES), so running servers aren't cut off.
  function newCode(id) {
    const game = get(id);
    const code = `gsc_${crypto.randomBytes(24).toString('base64url')}`;
    saveCodes(game, [...game.codes, { hash: sha256(code), at: now() }].slice(-CODES));
    return code;
  }

  // Every code of the game stops working
  const cutOff = (id) => saveCodes(get(id), []);

  // The entries to ask the game for: this hour and day every minute, then what the pages need and we don't have (or
  // not for good yet), and the slow ones every 10 minutes
  function wanted(game, at) {
    const age = (key) => {
      const entry = db.entryInfo(game.id, key);
      return entry ? (entry.final ? -1 : at - entry.fetchedAt) : Infinity;
    };
    const current = [], back = [];
    for (const key of neededKeys(game, at)) {
      if (slotEnd(key) > at) {
        if (age(key) >= 55) current.push(key);
      } else if (age(key) >= 300) back.push(key);
    }
    const slow = [S.DEFS_KEY, 'Markers', S.JOURNEYS_KEY];
    for (let day = S.dayOf(at), n = 0; n < 31; n++) slow.push(S.cohortKey(day - n));
    return [...current, ...slow.filter((key) => age(key) >= 600), ...back].slice(0, WANT);
  }

  function takeFeedback(game, value) {
    if (!isObject(value)) return;
    for (const [page, list] of entriesOf(value.pages)) {
      const index = Number(page.replace(/^p/, ''));
      if (!Number.isSafeInteger(index) || index < 1 || index > 100000) continue;
      const from = (index - 1) * PAGE + 1, to = index * PAGE;
      const seen = new Map();
      for (const entry of listOf(list).slice(0, PAGE).map(cleanFeedback)) if (entry && entry.Id >= from && entry.Id <= to) seen.set(entry.Id, entry);
      db.replaceFeedbackPage(game.id, from, to, [...seen.values()]);
    }
  }

  function takeLive(game, value, at) {
    const servers = new Map(), people = new Map();
    for (const row of listOf(value).slice(0, 300)) {
      const clean = cleanServer(row, at);
      if (!clean || at - clean.server.At > SILENT) continue;
      servers.set(clean.server.Id, clean.server);
      for (const person of clean.people) people.set(person.id, person);
    }
    const list = [...servers.values()];
    db.putEntry(game.id, '$live', list, at, false);
    // (Whose name is whose comes from Roblox, players.js: a game can't say that for the others)
    for (const { id, block } of people.values()) db.putPlayerSave(game.id, id, { found: true, block, extra: [] }, at);
    const last = run.get(game.id).ccuAt || 0;
    if (at - last >= 10) db.addCcu(game.id, at, list.reduce((sum, server) => sum + server.Players, 0), list.length);
    run.get(game.id).ccuAt = at;
    db.sourceOk(game.id, 'live', at);
  }

  // One post of a game: { status, body } to answer
  function receive(code, body) {
    const at = now();
    const game = byCode.get(sha256(code));
    if (!game) return { status: 401, body: { error: "This connection code doesn't work (any more). Get a new one on the Add a game page." } };
    if (!owns(game.addedBy)) return { status: 403, body: { error: 'Whoever added this game is no longer on the dashboard.' } };
    if (!run.has(game.id)) run.set(game.id, { tokens: 20, at, feedbackAt: 0, feedbackAllAt: 0, milestonesAt: 0 });
    const mine = run.get(game.id);
    mine.tokens = Math.min(20, mine.tokens + (at - mine.at) / 3);
    mine.at = at;
    if (mine.tokens < 1) return { status: 429, body: { error: 'Too many posts. Slow down.' } };
    mine.tokens--;
    if (!isObject(body)) return { status: 400, body: { error: 'Bad request.' } };
    if (String(body.universe) !== String(game.universeId)) {
      return { status: 409, body: { error: `This connection code is for ${game.name} (universe ${game.universeId}), not for universe ${String(body.universe).slice(0, 20)}.` } };
    }
    if (body.test === true) {
      saveState(game, { tested: at });
      return { status: 200, body: { ok: true, game: game.name, test: true } };
    }
    const shards = Math.min(Math.max(whole(body.shards), 1), 20);
    if (shards > game.shards) game.shards = shards; // never fewer: buckets already split that way would go missing
    if (!game.state.seen || game.state.version !== whole(body.version) || game.state.shards !== game.shards) saveState(game, { seen: game.state.seen || at, version: whole(body.version), shards: game.shards });
    db.transaction(() => {
      if (body.live !== undefined) takeLive(game, body.live, at);
      let kept = 0;
      const save = (key, value) => {
        const clean = kept < WANT * 2 ? cleanEntry(key, value, at) : undefined;
        if (clean === undefined) return;
        kept++;
        record.save(game, key, clean, at);
      };
      for (const [key, value] of entriesOf(body.entries)) save(key, value);
      for (const key of listOf(body.missing)) if (typeof key === 'string') save(key, null);
      if (kept) db.sourceOk(game.id, 'datastore', at);
      if (body.feedback !== undefined) takeFeedback(game, body.feedback);
    });
    if (at - mine.milestonesAt >= 60) {
      mine.milestonesAt = at;
      trackMilestones([game], db, at);
    }
    onChange(game.id);
    let feedback = null;
    if (at - mine.feedbackAllAt >= 3600) [feedback, mine.feedbackAllAt, mine.feedbackAt] = ['all', at, at];
    else if (at - mine.feedbackAt >= 120) [feedback, mine.feedbackAt] = ['new', at];
    return { status: 200, body: { ok: true, game: game.name, every: EVERY, want: wanted(game, at), feedback } };
  }

  // Every minute: a game that's gone quiet has nobody playing (once the servers had time to reach a collector that
  // just started)
  function sweep() {
    const at = now();
    record.prune(at);
    if (at - started < SILENT) return;
    const heard = new Map(db.sources().filter((row) => row.source === 'live').map((row) => [row.game, row.ok_at]));
    for (const game of games) {
      if (!heard.get(game.id) || at - heard.get(game.id) <= SILENT) continue;
      const had = db.entry(game.id, '$live')?.value?.length;
      db.putEntry(game.id, '$live', [], at, false);
      db.addCcu(game.id, at, 0, 0);
      if (had) onChange(game.id);
    }
  }

  return {
    games, get, of, add, remove, newCode, cutOff, receive, sweep, wanted,
    start() {
      timer = setInterval(() => {
        try {
          sweep();
        } catch (error) {
          log(`friends' games: ${error.stack || error}`);
        }
      }, 60 * 1000);
    },
    stop() {
      clearInterval(timer);
    },
  };
}
