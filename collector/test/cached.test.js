// Cached games (src/cached.js): out of the main list and every total, with their own pages; the config only says how
// a game starts, and the owner's choice on the dashboard outlives restarts and config edits.

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import * as S from '../src/stats.js';
import { openDatabase } from '../src/db.js';
import { isCached, cleanCached } from '../src/cached.js';
import { buildViews, buildCustomViews, viewGate } from '../src/views.js';
import { parseCustom } from '../src/query.js';
import { healthOf } from '../src/main.js';
import { createServer } from '../src/server.js';
import { createGameStats } from '../src/planroblox.js';

const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stats-cached-')), 'stats.db');
const GAMES = () => [
  { id: 'main', name: 'Main', universeId: 1, slot: 1, shards: 1, feedback: { store: 'F' } },
  { id: 'new', name: 'New', universeId: 2, slot: 2, shards: 1, cached: true, feedback: { store: 'F' } },
];

function fill(db, at) {
  const day = S.dayOf(at), hour = S.hourOf(at);
  for (const [id, players, robux] of [['main', 10, 100], ['new', 7, 50]]) {
    const bucket = { c: { dau: players, hau: players, 'dau_gap#new': players, 'hau_gap#new': players, new_users: players, sessions: players, robux, purchases: 1, 'robux#VIP': robux, 'purchases#VIP': 1 }, m: { ccu: players } };
    db.putEntry(id, S.dayKey(day, 0), bucket, at, false);
    db.putEntry(id, S.hourKey(hour, 0), bucket, at, false);
    db.putEntry(id, '$live', [{ Id: `${id}-1`, Players: players, Names: [], Version: 1, Uptime: 60, Fps: 60, Private: false }], at, false);
    db.sourceOk(id, 'datastore', at);
    db.sourceOk(id, 'live', at);
    db.addCcu(id, at - 60, players, 1);
    db.replaceFeedbackPage(id, 1, 50, [{ Id: 1, At: at - 5, Text: `from ${id}`, Name: 'p' }]);
  }
}
const read = (views, key) => JSON.parse(views.get(key).json);

test('cached: left out of the main list, the totals, the online chart and the calendar, but listed on its own with its pages', () => {
  const db = openDatabase(tempFile());
  const at = S.now(), games = GAMES();
  fill(db, at);
  const views = buildViews(games, db, at);
  for (const range of ['24h', '7d', 'update']) {
    const overview = read(views, `/v1/overview?range=${range}`);
    assert.deepEqual(overview.games.map((game) => game.id), ['main']);
    assert.deepEqual(overview.cached.map((game) => [game.id, game.online, game.robux]), [['new', 7, 50]], 'with its own numbers');
    assert.deepEqual([overview.kpis.online, overview.kpis.robux, overview.coverage.total], [10, 100, 1]);
    assert.deepEqual(overview.online.series.map((entry) => entry.Name), ['Main']);
    assert.ok(!JSON.stringify(read(views, `/v1/money?range=${range}`)).includes('"New"'));
    for (const page of ['overview', 'funnels', 'money']) assert.ok(views.get(`/v1/games/new/${page}?range=${range}`), `its own ${page}`);
  }
  assert.deepEqual(read(views, '/v1/calendar').releases.map((release) => release.Game), ['main']);
  for (const page of ['/v1/home', '/v1/ads', '/v1/audience']) assert.ok(!views.get(page).json.includes('"New"'), page);
  for (const page of ['live', 'calendar', 'home', 'ads', 'audience']) assert.ok(views.get(`/v1/games/new/${page}`), page);
  assert.deepEqual(read(views, '/v1/feedback').items.map((item) => [item.game, item.cached === true]).sort(), [['main', false], ['new', true]]);
  const custom = parseCustom(new URLSearchParams({ range: 'last', seconds: '3600' }));
  const picked = read(buildCustomViews(games, db, custom, at), `/v1/overview?range=${custom.key}`);
  assert.deepEqual([picked.games.map((game) => game.id), picked.cached.map((game) => game.id)], [['main'], ['new']]);
  db.close();
});

test('cached: the config is only the start; the choice made on the dashboard survives restarts and config edits', () => {
  const file = tempFile();
  let db = openDatabase(file);
  const [main, fresh] = GAMES();
  assert.deepEqual([isCached(main, db), isCached(fresh, db)], [false, true]);
  db.putCachedGame('new', false, 1);
  assert.equal(isCached(fresh, db), false, 'brought out');
  db.close();
  db = openDatabase(file); // a restart, with the config still (or again) saying cached
  assert.equal(isCached({ ...fresh, cached: true }, db), false, 'stays out');
  const at = S.now();
  fill(db, at);
  const overview = read(buildViews(GAMES(), db, at), '/v1/overview?range=24h');
  assert.deepEqual([overview.games.length, overview.cached.length, overview.kpis.online], [2, 0, 17], 'back in the list and totals');
  db.putCachedGame('new', true, 2);
  assert.equal(isCached({ ...fresh, cached: false }, db), true, 'and put back, whatever the config says');
  db.close();
});

test('cached: never fails the health check', () => {
  const db = openDatabase(tempFile());
  const at = S.now(), games = GAMES();
  fill(db, at);
  db.sourceOk('new', 'datastore', at - 9999);
  db.sourceOk('new', 'live', at - 9999);
  const health = healthOf(games, db, at);
  assert.equal(health.ok, true);
  assert.deepEqual(health.games[1], { id: 'new', state: 'stale', cached: true });
  db.putCachedGame('new', false, at);
  assert.equal(healthOf(games, db, at).ok, false, 'in the main list it counts again');
  db.close();
});

test('cached: only the owner moves a game, and only a known one', async () => {
  assert.throws(() => cleanCached({ game: 'nope', cached: true }, GAMES()), /Unknown game/);
  assert.throws(() => cleanCached({ game: 'new' }, GAMES()), /true or false/);
  const moved = [];
  let role = 'member';
  const auth = { principal: () => ({ id: '1', name: 'Ann', role, games: null }) };
  const server = createServer({ auth, games: GAMES(), allowedOrigins: [], getView: viewGate(() => new Map()), health: () => ({ ok: true }), log: () => {}, setCached: (game, cached) => moved.push([game, cached]) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/v1/admin/games/cached`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ game: 'new', cached: false })).status, 403);
  role = 'owner';
  assert.equal((await post({ game: 'nope', cached: false })).status, 400);
  assert.deepEqual(await (await post({ game: 'new', cached: false })).json(), { ok: true, game: 'new', cached: false });
  assert.deepEqual(moved, [['new', false]]);
  server.close();
});

test('what the AI knows of a game: its tiles, what sold and its funnels, a cached one too, and never what players wrote', async () => {
  const db = openDatabase(tempFile());
  const at = S.now(), games = GAMES();
  fill(db, at);
  db.putEntry('new', S.DEFS_KEY, { Funnels: [{ Id: 'First', Title: 'First steps', Kind: 'Once', Steps: [{ Id: 'Joined', Label: 'Joined' }, { Id: 'BeatLevel1', Label: 'Beat level 1' }] }] }, at, false);
  db.putEntry('new', S.cohortKey(S.dayOf(at)), { size: 7, 'f#First:Joined': 7, 'f#First:BeatLevel1': 3 }, at, false);
  const views = buildViews(games, db, at);
  const stats = createGameStats({ getView: viewGate(() => views), gameById: (id) => games.find((game) => game.id === id) });
  const text = await stats('new');
  assert.match(text, /^"New", one of their own games/);
  assert.match(text, /The last 7 days: Players 7/);
  assert.match(text, /What sold.*VIP 50, 1, 0/);
  assert.match(text, /- First steps: Joined 7, Beat level 1 3/);
  assert.doesNotMatch(text, /from new/);
  assert.equal(await stats('nope'), '');
  db.close();
});
