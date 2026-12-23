// Friends' games: read with their own key (src/keys.js), never counted or compared with the owner's (src/cached.js),
// an ordinary game to the people who are given it, and icons only for members the owner lets (src/auth.js, server.js).

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import * as S from '../src/stats.js';
import { openDatabase } from '../src/db.js';
import { keyOf, perGameClient } from '../src/keys.js';
import { circleOf, cleanCached } from '../src/cached.js';
import { buildViews, buildCustomViews, viewGate } from '../src/views.js';
import { parseCustom } from '../src/query.js';
import { healthOf } from '../src/main.js';
import { createAds } from '../src/ads.js';
import { createAuth } from '../src/auth.js';
import { createServer } from '../src/server.js';

const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stats-friends-')), 'stats.db');
const GAMES = () => [
  { id: 'mine', name: 'Mine', universeId: 1, slot: 1, shards: 1, feedback: { store: 'F' } },
  { id: 'sams', name: 'Sams', universeId: 2, slot: 2, shards: 1, friend: true, key: 'ROBLOX_KEY_SAM', feedback: { store: 'F' } },
];
const read = (views, key) => JSON.parse(views.get(key).json);

function fill(db, at) {
  for (const [id, players, robux] of [['mine', 10, 100], ['sams', 7, 50]]) {
    const bucket = { c: { dau: players, hau: players, 'dau_gap#new': players, 'hau_gap#new': players, new_users: players, sessions: players, robux, purchases: 1, 'robux#VIP': robux, 'purchases#VIP': 1 }, m: { ccu: players } };
    db.putEntry(id, S.dayKey(S.dayOf(at), 0), bucket, at, false);
    db.putEntry(id, S.hourKey(S.hourOf(at), 0), bucket, at, false);
    db.putEntry(id, '$live', [{ Id: `${id}-1`, Players: players, Names: [], Version: 1, Uptime: 60, Fps: 60, Private: false }], at, false);
    db.sourceOk(id, 'datastore', at);
    db.sourceOk(id, 'live', at);
    db.addCcu(id, at - 60, players, 1);
    db.replaceFeedbackPage(id, 1, 50, [{ Id: 1, At: at - 5, Text: `from ${id}`, Name: 'p' }]);
  }
}

test('keys: each game is read with its own key, and one without its key is not read at all', async () => {
  const seen = [];
  const make = (key) => ({
    async getEntry(universe) { seen.push([key, universe]); return 'value'; },
    async call(method, url) { seen.push([key, url]); return url; },
  });
  const logs = [];
  const games = [...GAMES(), { id: 'lost', universeId: 3, key: 'ROBLOX_KEY_LOST' }, { id: 'pasted', universeId: 4, key: 'abc123+secret/value==' }];
  const client = perGameClient(games, make, { env: { ROBLOX_OPEN_CLOUD_API_KEY: 'main', ROBLOX_KEY_SAM: 'sam' }, log: (line) => logs.push(line) });
  await client.getEntry(1, 'store', 'key');
  await client.getEntry(2, 'store', 'key');
  await client.call('GET', '/a', undefined, '2');
  await client.call('GET', '/b');
  assert.deepEqual(seen, [['main', 1], ['sam', 2], ['sam', '/a'], ['main', '/b']]);
  await assert.rejects(client.getEntry(3, 'store', 'key'), /put ROBLOX_KEY_LOST in collector\/\.env/);
  await assert.rejects(client.call('GET', '/c', undefined, 4), /not the key itself/);
  assert.equal(seen.length, 4, 'never with the main key instead');
  assert.equal(logs.length, 2);
  assert.ok(!logs.join().includes('abc123'), 'a key pasted in the wrong place is never repeated');
  assert.equal(keyOf({ id: 'x' }, { ROBLOX_OPEN_CLOUD_API_KEY: 'main' }).key, 'main');
});

test("friends: out of the owner's list, totals, charts, money, feedback and calendar, but listed with all its pages", () => {
  const db = openDatabase(tempFile());
  const at = S.now(), games = GAMES();
  fill(db, at);
  const views = buildViews(games, db, at);
  const overview = read(views, '/v1/overview?range=7d');
  assert.deepEqual([overview.games.map((game) => game.id), overview.cached, overview.friends.map((game) => [game.id, game.online, game.robux, game.friend])], [['mine'], [], [['sams', 7, 50, true]]]);
  assert.deepEqual([overview.kpis.online, overview.kpis.robux, overview.coverage.total], [10, 100, 1]);
  assert.deepEqual(overview.online.series.map((entry) => entry.Name), ['Mine']);
  for (const page of ['/v1/money?range=7d', '/v1/home', '/v1/ads', '/v1/audience', '/v1/milestones', '/v1/calendar']) assert.ok(!/"Sams"|"sams"/.test(views.get(page).json), page);
  assert.deepEqual(read(views, '/v1/feedback').items.map((item) => [item.game, item.friend === true]).sort(), [['mine', false], ['sams', true]]);
  for (const page of ['overview?range=7d', 'money?range=7d', 'live', 'home', 'ads', 'audience', 'calendar']) assert.ok(views.get(`/v1/games/sams/${page}`), page);
  db.close();
});

test('friends: an ordinary game to someone who is given it, with nothing of the others', () => {
  const db = openDatabase(tempFile());
  const at = S.now(), games = GAMES();
  fill(db, at);
  const all = buildViews(games, db, at);
  const only = (ids) => games.filter((game) => ids.includes(game.id));
  const gate = viewGate(() => all, (ids) => buildViews(only(ids), db, at, true), (range, ids) => buildCustomViews(ids ? only(ids) : games, db, range, at, null, Boolean(ids)));
  const sam = { games: ['sams'] };
  const get = (pathname, query, who = sam) => gate(pathname, new URLSearchParams(query), who);
  for (const query of ['range=7d', 'range=last&seconds=3600']) {
    const overview = JSON.parse(get('/v1/overview', query).json);
    assert.deepEqual([overview.games.map((game) => game.id), overview.friends, overview.cached, overview.kpis.online], [['sams'], [], [], 7], query);
    assert.ok(!JSON.stringify(overview).includes('Mine'));
  }
  assert.deepEqual(JSON.parse(get('/v1/feedback', '').json).items.map((item) => [item.game, item.friend]), [['sams', undefined]]);
  assert.equal(get('/v1/games/mine/overview', 'range=7d'), null);
  assert.ok(get('/v1/games/sams/overview', 'range=7d'));
  const owner = JSON.parse(get('/v1/overview', 'range=last&seconds=3600', { games: null }).json);
  assert.deepEqual([owner.games.map((game) => game.id), owner.friends.map((game) => game.id)], [['mine'], ['sams']]);
  db.close();
});

test("friends: never compared with the owner's games, never cached, never fails the health check", () => {
  const games = GAMES();
  assert.deepEqual(games.map((game) => circleOf(game, games).map((other) => other.id)), [['mine'], ['sams']]);
  assert.throws(() => cleanCached({ game: 'sams', cached: true }, games), /friend's game/);
  const db = openDatabase(tempFile());
  const at = S.now();
  fill(db, at);
  db.sourceOk('sams', 'datastore', at - 9999);
  db.sourceFailed('sams', 'datastore', '403 key cancelled', at);
  const health = healthOf(games, db, at);
  assert.equal(health.ok, true);
  assert.deepEqual(health.games[1], { id: 'sams', state: 'error', friend: true });
  db.close();
});

test("friends: a key that can't read ads doesn't stop the owner's campaigns, and the owner can't change a friend's ads", async () => {
  const db = openDatabase(tempFile());
  const asked = [];
  const campaign = (id, universe) => ({ id, name: id, status: 'PAUSED', targetUniverseId: universe, budget: { type: 'DAILY', amountMicros: '1000000' }, updateTime: '2026-11-27T10:00:00Z' });
  let refuse = true;
  const client = {
    async call(method, url, body, universe) {
      if (!url.includes('/campaigns?')) return { ads: [] };
      asked.push([String(universe), new URL(url).searchParams.getAll('targetUniverseIds')]);
      if (String(universe) === '1') return { campaigns: [campaign('c1', '1')] };
      if (refuse) throw Object.assign(new Error('403 no'), { status: 403 });
      return { campaigns: [campaign('c2', '2'), campaign('odd', '1')] };
    },
    async series() { return []; },
  };
  const logs = [];
  const ads = createAds({ games: GAMES(), db, log: (line) => logs.push(line), client, fetchJson: async () => ({}) });
  const ids = () => db.promo('$ads', 'campaigns').value.map((item) => item.id).sort();
  await ads.refresh();
  await ads.refresh();
  assert.deepEqual(asked.slice(0, 2), [['1', ['1']], ['2', ['2']]], 'asked apart, each with its own key');
  assert.deepEqual(ids(), ['c1']);
  assert.equal(logs.filter((line) => line.startsWith('sams:')).length, 1, 'said once');
  refuse = false;
  await ads.refresh();
  assert.deepEqual(ids(), ['c1', 'c2'], "only its own game's campaigns are taken from a friend's key");
  refuse = true;
  await ads.refresh();
  assert.deepEqual(ids(), ['c1', 'c2'], 'kept while the key is refused');
  await assert.rejects(ads.setStatus({ game: 'sams', campaign: 'c2', target: 'campaign', status: 'ACTIVE' }, { id: '1' }), /only they can change/);
  db.close();
});

test('icons: members only look until the owner lets them; the owner turns it on and off', async () => {
  const db = openDatabase(tempFile());
  const auth = createAuth({ db, games: GAMES(), secret: 'a-long-enough-secret-for-tests-123' });
  db.putMember({ id: '7', username: 'sam', role: 'member' }, 1);
  db.grantGames('7', ['mine']);
  const done = [];
  const icons = { view: (id) => ({ id }) };
  for (const name of ['addIcon', 'editIcon', 'setPrimary', 'refresh']) icons[name] = async () => { done.push(name); return {}; };
  icons.removeIcon = () => { done.push('removeIcon'); return {}; };
  const server = createServer({ auth, games: GAMES(), allowedOrigins: [], getView: viewGate(() => new Map()), health: () => ({ ok: true }), log: () => {}, icons });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const ask = async (token, pathname, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${pathname}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return [response.status, await response.json()];
  };
  const sam = auth.issue('7', 1).token, owner = auth.ownerSession().token;
  const actions = ['add', 'edit', 'primary', 'delete', 'refresh'];
  assert.deepEqual(await ask(sam, '/v1/games/mine/icons'), [200, { id: 'mine', allowed: false }], 'may look');
  for (const action of actions) assert.equal((await ask(sam, `/v1/games/mine/icons/${action}`, {}))[0], 403, action);
  assert.deepEqual(done, []);
  assert.equal((await ask(sam, '/v1/admin/members/icons', { id: '7', allowed: true }))[0], 403, 'not by themselves');
  assert.equal((await ask(owner, '/v1/admin/members/icons', { id: '7', allowed: 'yes' }))[0], 400);
  assert.equal((await ask(owner, '/v1/admin/members/icons', { id: '99', allowed: true }))[0], 400);
  assert.equal((await ask(owner, '/v1/admin/members/icons', { id: '7', allowed: true }))[0], 200);
  db.putMember({ id: '7', username: 'sam', role: 'member' }, 2); // signs in again
  assert.equal((await ask(sam, '/v1/me'))[1].icons, true, 'kept across sign-ins');
  for (const action of actions) assert.equal((await ask(sam, `/v1/games/mine/icons/${action}`, {}))[0], 200, action);
  assert.equal((await ask(sam, '/v1/games/sams/icons/add', {}))[0], 404, 'still only their games');
  assert.equal((await ask(owner, '/v1/admin/members/icons', { id: '7', allowed: false }))[0], 200);
  assert.equal((await ask(sam, '/v1/games/mine/icons/add', {}))[0], 403, 'at once');
  assert.equal((await ask(owner, '/v1/games/mine/icons/add', {}))[0], 200);
  server.close();
  db.close();
});

test('icons: members from before the switch keep what they could do; new ones start without', () => {
  const file = tempFile();
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE members (user_id TEXT PRIMARY KEY, username TEXT, display_name TEXT, role TEXT NOT NULL, games TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL, last_login INTEGER, granted TEXT NOT NULL DEFAULT '[]');
    INSERT INTO members (user_id, role, created_at) VALUES ('5', 'member', 1)`);
  old.close();
  let db = openDatabase(file);
  db.putMember({ id: '6', role: 'member' }, 2);
  assert.deepEqual([db.member('5').icons, db.member('6').icons], [true, false]);
  db.close();
  db = openDatabase(file); // a restart doesn't give it out again
  assert.equal(db.member('6').icons, false);
  db.close();
});
