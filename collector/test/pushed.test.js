// Friends' games (src/pushed.js, setup.js, robloxgames.js): added by whoever makes them, sending their own stats with
// a connection code, seen by them and the owner only, and never part of our games' numbers.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import * as S from '../src/stats.js';
import { openDatabase } from '../src/db.js';
import { openMinutes } from '../src/minutes.js';
import { createPushed, cleanEntry, cleanServer, cleanFeedback, MAX_PER_PERSON } from '../src/pushed.js';
import { createSetup } from '../src/setup.js';
import { createRobloxGames, placeOf } from '../src/robloxgames.js';
import { createAuth } from '../src/auth.js';
import { createServer } from '../src/server.js';
import { buildViews, buildCustomViews, friendRow, viewGate } from '../src/views.js';
import { parseCustom } from '../src/query.js';

const SECRET = 'a-long-enough-secret-for-tests-123';
const read = (view) => JSON.parse(view.json);

function rig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pushed-'));
  const db = openDatabase(path.join(dir, 'stats.db'));
  const minutes = openMinutes(path.join(dir, 'minutes.db'));
  t.after(() => { db.close(); minutes.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const clock = { at: 1_790_000_000 };
  const changed = [];
  const make = () => createPushed({ db, minutes, now: () => clock.at, onChange: (id) => changed.push(id), owns: (id) => Boolean(db.member(id)) });
  db.putMember({ id: '9', username: 'sam', displayName: 'Sam', role: 'member' }, clock.at);
  return { db, minutes, clock, changed, make, pushed: make() };
}
const TOWER = { universeId: 500, placeId: 501, name: "Sam's Tower" };
const bucket = (players, robux = 0) => ({ c: { dau: players, hau: players, 'dau_gap#new': players, 'hau_gap#new': players, new_users: players, sessions: players, ...(robux ? { robux, purchases: 1, 'robux#VIP': robux, 'purchases#VIP': 1, payers: 1 } : {}) }, m: { ccu: players } });
const server = (at, names = ['ann']) => ({ Id: 'job-1', Players: names.length, Names: names, Sources: { ann: 'Friends' }, Away: {}, Place: 501, Version: 3, Uptime: 600, Fps: 59, Private: false, At: at, People: { ann: { U: 77, F: at - 90000, J: at - 60, S: 4, D: 2, T: 3600, R: 50, B: 1, P: 'PC', C: 'SE' } } });

test('a game connects, says what it has, and is asked for the rest until it has caught up', (t) => {
  const { db, clock, changed, pushed } = rig(t);
  const game = pushed.add(TOWER, '9');
  const code = pushed.newCode(game.id);
  assert.ok(!JSON.stringify(db.pushedGames()).includes(code), 'only a hash of the code is kept');
  const today = S.dayKey(S.dayOf(clock.at), 0), hour = S.hourKey(S.hourOf(clock.at), 0);
  let answer = pushed.receive(code, { universe: 500, version: 3, shards: 2, live: [server(clock.at)] });
  assert.equal(answer.status, 200);
  assert.deepEqual([answer.body.game, answer.body.every, answer.body.feedback], ["Sam's Tower", 30, 'all']);
  assert.ok(answer.body.want.includes(today) && answer.body.want.includes(hour) && answer.body.want.includes('FunnelDefs'));
  assert.equal(pushed.get('g500').shards, 2);
  assert.deepEqual(changed, ['g500']);
  // It answers everything it's asked, however many rounds that takes
  const store = { [today]: bucket(5, 99), [hour]: bucket(5, 99), FunnelDefs: { Version: 3, At: clock.at, Since: {}, Funnels: [{ Id: 'Start', Title: 'Start', Kind: 'Once', Steps: [{ Id: 'Joined', Label: 'Joined' }] }] } };
  let rounds = 0;
  while (answer.body.want.length) {
    assert.ok(++rounds < 30, 'it ends');
    clock.at += 3;
    const entries = Object.fromEntries(answer.body.want.filter((key) => store[key]).map((key) => [key, store[key]]));
    answer = pushed.receive(code, { universe: 500, version: 3, shards: 2, entries, missing: answer.body.want.filter((key) => !store[key]) });
    assert.equal(answer.status, 200);
  }
  assert.equal(db.entry('g500', today).value.c.robux, 99);
  assert.deepEqual(db.salesSince(0).map((sale) => [sale.game, sale.item, sale.robux]), [['g500', 'VIP', 99]], 'one sale, counted once');
  // A minute later only this hour and day are wanted again
  clock.at += 60;
  answer = pushed.receive(code, { universe: 500, version: 3, shards: 2, live: [server(clock.at)] });
  assert.deepEqual([...answer.body.want].sort(), [0, 1].flatMap((shard) => [S.dayKey(S.dayOf(clock.at), shard), S.hourKey(S.hourOf(clock.at), shard)]).sort());
});

test('a code only opens its own game, several work at once, and stops when told to', (t) => {
  const { db, clock, pushed, make } = rig(t);
  const game = pushed.add(TOWER, '9');
  const codes = [1, 2, 3, 4].map(() => pushed.newCode(game.id));
  const status = (code, body = { universe: 500, live: [] }, from = pushed) => { clock.at += 5; return from.receive(code, body).status; };
  assert.deepEqual(codes.map((code) => status(code)), [401, 200, 200, 200], 'the newest three');
  assert.equal(status('gsc_made-up'), 401);
  assert.equal(status(codes[3], { universe: 111, live: [] }), 409, 'another game');
  assert.equal(status(codes[3], [1]), 400);
  assert.equal(status(codes[3], { universe: 500, live: [] }, make()), 200, 'still after a restart');
  assert.deepEqual(Array.from({ length: 25 }, () => pushed.receive(codes[3], { universe: 500 }).status).slice(-1), [429], 'not too often');
  clock.at += 600;
  pushed.cutOff(game.id);
  assert.equal(status(codes[3]), 401);
  const again = pushed.newCode(game.id);
  assert.equal(status(again), 200);
  db.removeMember('9');
  assert.equal(status(again), 403, 'whoever added it was removed');
});

test('what a game sends is cut down to what we keep', () => {
  const at = 1_790_000_000, day = S.dayOf(at);
  const raw = JSON.parse(`{"c":{"dau":3,"dau|platform=PC":3,"robux":"9","x":null,"__proto__":5,"constructor":7,"big":1e300,"ok#A":2},"m":{"ccu":4},"extra":{"a":1}}`);
  assert.deepEqual(cleanEntry(`D${day}_0`, raw, at), { c: { dau: 3, 'ok#A': 2 }, m: { ccu: 4 } });
  assert.deepEqual(cleanEntry(`D${day}_0`, [], at), { c: {}, m: {} }, "Luau's empty table");
  assert.equal(cleanEntry(`D${day}_0`, null, at), null);
  for (const key of ['$live', 'Flags', `D${day}`, `C${day}_0`, `D${day + 5}_0`, `D${day - 200}_0`, 'D1_0; DROP', '__proto__']) assert.equal(cleanEntry(key, {}, at), undefined, key);
  assert.deepEqual(cleanEntry('FunnelDefs', { Version: 1, Funnels: [{ Id: 'A', Kind: 'Repeat', Steps: [{ Id: 'x' }, 'y'] }, { Id: 'B', Steps: [] }] }, at).Funnels, [{ Id: 'A', Title: 'A', Kind: 'Repeat', Description: '', Steps: [{ Id: 'x', Label: 'x' }] }]);
  const { server: clean, people } = cleanServer({ Id: 'j', Players: 1e9, Names: ['ann', '<b>', 5], Sources: { ann: 'Ads', bob: 'Ads' }, Away: { ann: { Kind: 'Gone' } }, People: { ann: { U: 5, S: 2 }, bob: { U: 6 } }, At: at }, at);
  assert.deepEqual([clean.Players, clean.Names, clean.Sources, clean.Away, people.map((person) => person.id)], [700, ['ann'], { ann: 'Ads' }, {}, [5]]);
  assert.equal(cleanFeedback({ Id: 1, Text: '  ' }), null);
  assert.deepEqual(cleanFeedback({ Id: 2, At: 5, Name: 'ann', Text: 'hi', Sentiment: 'Rude', Tags: ['Bug', 3] }), { Id: 2, At: 5, Name: 'ann', DisplayName: '', Text: 'hi', Sentiment: null, Tags: ['Bug'], Status: null, Device: { Platform: null } });
});

test("its pages work for the person who added it and the owner, and it never touches the owner's games", (t) => {
  const { db, minutes, clock, pushed } = rig(t);
  const at = clock.at, mine = [{ id: 'mine', name: 'Mine', universeId: 1, slot: 1, shards: 1, feedback: { store: 'F' } }];
  db.putEntry('mine', S.dayKey(S.dayOf(at), 0), bucket(10, 100), at, false);
  db.putEntry('mine', '$live', [{ Id: 'm', Players: 10, Names: [] }], at, false);
  db.sourceOk('mine', 'datastore', at);
  db.sourceOk('mine', 'live', at);
  db.replaceFeedbackPage('mine', 1, 50, [{ Id: 1, At: at, Text: 'from mine', Name: 'p' }]);
  const game = pushed.add(TOWER, '9');
  const overviewOf = (views) => read(views.get('/v1/overview?range=7d'));
  assert.deepEqual([friendRow(game, db, at).status.state, friendRow(game, db, at).online], ['pending', null]);
  const code = pushed.newCode(game.id);
  pushed.receive(code, { universe: 500, live: [server(at)], entries: { [S.dayKey(S.dayOf(at), 0)]: bucket(7, 50), [S.hourKey(S.hourOf(at), 0)]: bucket(7, 50) }, feedback: { count: 1, pages: { p1: [{ Id: 1, At: at, Name: 'ann', Text: 'nice tower' }] } } });
  const row = friendRow(game, db, at);
  assert.deepEqual([row.status.state, row.online, row.servers, row.friend], ['ok', 1, 1, true]);
  const all = buildViews(mine, db, at, [row]);
  const overview = overviewOf(all);
  assert.deepEqual([overview.games.map((entry) => entry.id), overview.friends.map((entry) => entry.id), overview.kpis.online, overview.kpis.robux, overview.coverage.total], [['mine'], ['g500'], 10, 100, 1]);
  assert.ok(!all.get('/v1/money?range=7d').json.includes('Tower') && !all.get('/v1/feedback').json.includes('tower'));

  const every = [...mine, ...pushed.games];
  const built = (ids) => every.filter((entry) => ids.includes(entry.id));
  const gate = viewGate(() => all, (ids) => buildViews(built(ids), db, at), (range, ids) => buildCustomViews(ids ? built(ids) : mine, db, range, at, minutes), (id) => Boolean(pushed.get(id)));
  const get = (who, pathname, query = '') => gate(pathname, new URLSearchParams(query), who);
  const sam = { games: ['g500'] }, owner = { games: null }, kim = { games: [] };
  const his = read(get(sam, '/v1/overview', 'range=7d'));
  assert.deepEqual([his.games.map((entry) => [entry.id, entry.friend, entry.robux]), his.kpis.online, his.friends], [[['g500', true, 50]], 1, []]);
  for (const who of [sam, owner]) {
    for (const [page, query] of [['overview', 'range=7d'], ['overview', 'range=last&seconds=3600'], ['money', 'range=30d'], ['funnels', 'range=24h'], ['live'], ['calendar'], ['feedback']]) assert.ok(get(who, `/v1/games/g500/${page}`, query), `${page} ${query}`);
    assert.equal(get(who, '/v1/games/g500/ads'), null, 'no ads, Home or audience: only the key could read those');
  }
  assert.equal(get(kim, '/v1/games/g500/live'), null);
  assert.equal(get(sam, '/v1/games/mine/overview', 'range=7d'), null);
  assert.deepEqual(read(get(sam, '/v1/feedback')).items.map((item) => item.text), ['nice tower']);
  assert.ok(parseCustom(new URLSearchParams('range=last&seconds=3600')));

  // Nobody playing any more: 0 online, not an error and not unknown
  clock.at += 400;
  pushed.sweep();
  const quiet = friendRow(game, db, clock.at);
  assert.deepEqual([quiet.status.state, quiet.online, quiet.servers], ['idle', 0, 0]);
  const later = overviewOf(buildViews([game], db, clock.at));
  assert.deepEqual([later.games[0].status.state, later.kpis.online, later.kpis.robux, later.coverage], ['idle', 0, 50, { reporting: 1, total: 1 }]);

  assert.ok(pushed.remove('g500'));
  const left = db.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().filter(({ name }) => db.db.prepare(`PRAGMA table_info(${name})`).all().some((column) => column.name === 'game'))
    .filter(({ name }) => db.db.prepare(`SELECT count(*) AS n FROM ${name} WHERE game = 'g500'`).get().n);
  assert.deepEqual([left, minutes.first('g500'), db.entry('g500', '$live'), pushed.games.length], [[], null, undefined, 0], 'nothing is left of it');
  assert.equal(db.entry('mine', '$live').value.length, 1);
});

// Roblox's public answers for one person: a game of theirs, a group they run and one they only joined
function fakeWeb(url) {
  const { host, pathname, searchParams } = new URL(url);
  const game = (id, name) => ({ id, name, rootPlace: { id: id + 1 }, updated: '2026-12-01T00:00:00Z' });
  if (host === 'groups.roblox.com') return { data: [{ group: { id: 5, name: 'Studio' }, role: { rank: 255 } }, { group: { id: 6, name: 'Fans' }, role: { rank: 1 } }] };
  if (/^\/v2\/users\/(9|10)\/games$/.test(pathname)) return { data: [game(500, "Sam's Tower")] };
  if (pathname === '/v2/groups/5/games') return { data: [game(510, 'Studio Game')] };
  if (pathname === '/v2/groups/6/games') throw new Error('never asked: only joined');
  if (host === 'thumbnails.roblox.com') return { data: [{ targetId: 500, imageUrl: 'https://tr.rbxcdn.com/a' }, { targetId: 510, imageUrl: 'https://evil.example/a' }] };
  if (pathname.startsWith('/universes/v1/places/')) return { universeId: Number(pathname.split('/')[4]) - 1 };
  const creators = { 500: { id: 9, type: 'User', name: 'sam' }, 520: { id: 6, type: 'Group', name: 'Fans' }, 530: { id: 8, type: 'User', name: 'someone' } };
  const id = Number(searchParams.get('universeIds'));
  return { data: creators[id] ? [{ id, name: `Game ${id}`, rootPlaceId: id + 1, creator: creators[id] }] : [] };
}

test('which games someone may add: theirs, and those of groups they work in', async () => {
  const roblox = createRobloxGames({ web: async (url) => fakeWeb(url) });
  const { games, partial } = await roblox.of('9');
  assert.deepEqual([games.map((game) => [game.universeId, game.owner, game.icon]), partial], [[[500, 'You', 'https://tr.rbxcdn.com/a'], [510, 'Studio', null]], false]);
  assert.deepEqual(['https://www.roblox.com/games/501/Tower', 'roblox.com/games/501?x=1', '501', ' https://www.roblox.com/sv/games/501/ ', 'https://evil.example/games/501/', 'tower'].map(placeOf), [501, 501, 501, 501, null, null]);
  assert.equal((await roblox.byLink('9', 'https://www.roblox.com/games/501/')).universeId, 500);
  assert.equal((await roblox.byLink('9', '521')).universeId, 520, "a group they're in");
  await assert.rejects(roblox.byLink('9', '531'), /belongs to someone/);
  assert.equal((await roblox.byLink('1', '531', true)).universeId, 530, 'the owner may add any');
  await assert.rejects(roblox.byLink('9', '999'), /doesn't know that game/);
});

test('over HTTP: sign in, pick a game, and an AI with the setup code connects it', async (t) => {
  const { db, clock, pushed } = rig(t);
  const auth = createAuth({ db, games: [{ id: 'mine', name: 'Mine', universeId: 1 }], pushed: pushed.games, secret: SECRET });
  const setup = createSetup({ db, pushed, roblox: createRobloxGames({ web: async (url) => fakeWeb(url) }), publicUrl: 'https://stats.example', now: () => clock.at });
  db.putMember({ id: '10', username: 'kim', displayName: 'Kim', role: 'member' }, clock.at);
  const http = createServer({ auth, pushed, setup, allowedOrigins: [], getView: () => null, health: () => ({ ok: true }), log: () => {} });
  const base = await new Promise((resolve) => http.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${http.address().port}`)));
  t.after(() => http.close());
  const as = (token) => async (pathname, body) => {
    const response = await fetch(`${base}${pathname}`, { method: body ? 'POST' : 'GET', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return [response.status, await response.json()];
  };
  const sam = as(auth.issue('9', 1).token), kim = as(auth.issue('10', 1).token), secret = as(auth.ownerSession().token);

  assert.equal((await as(null)('/v1/setup'))[0], 401);
  assert.deepEqual((await sam('/v1/setup'))[1].games, []);
  assert.equal((await sam('/v1/setup/prompt', {}))[0], 400, 'pick a game first');
  assert.deepEqual((await sam('/v1/setup/choices'))[1].games.map((game) => [game.name, game.added]), [["Sam's Tower", false], ['Studio Game', false]]);
  assert.equal((await sam('/v1/setup/add', { universes: [1] }))[0], 400, "not one of theirs");
  assert.deepEqual((await sam('/v1/setup/add', { universes: [500] }))[1].added, ['g500']);
  assert.deepEqual((await sam('/v1/me'))[1].games, ['g500'], 'theirs at once');
  assert.match((await kim('/v1/setup/add', { universes: [500] }))[1].error, /already here/);
  assert.equal((await kim('/v1/setup/remove', { game: 'g500' }))[0], 400, "not somebody else's");
  assert.match((await secret('/v1/setup/choices'))[1].error, /Sign in with Roblox/);

  const { prompt } = (await sam('/v1/setup/prompt', {}))[1];
  const code = /gss_[\w-]+/.exec(prompt)[0];
  assert.match(prompt, /AGENTS\.md[\s\S]*https:\/\/stats\.example[\s\S]*Sam's Tower/);
  const ai = as(code);
  assert.equal((await ai('/v1/me'))[0], 401, 'a setup code is not a sign-in');
  assert.deepEqual((await ai('/v1/ai/games'))[1].games, [{ id: 'g500', name: "Sam's Tower", universeId: 500, placeId: 501, state: 'waiting', connected: false }]);
  assert.equal((await ai('/v1/ai/connect', { game: 'mine' }))[0], 400);
  const connect = (await ai('/v1/ai/connect', { game: 'g500' }))[1];
  assert.deepEqual([connect.url, connect.universeId], ['https://stats.example/v1/ingest', 500]);

  const post = async (body, headers = {}) => {
    const response = await fetch(`${base}/v1/ingest`, { method: 'POST', headers: { Authorization: `Bearer ${connect.code}`, 'Content-Type': 'application/json', ...headers }, body });
    return [response.status, await response.json()];
  };
  assert.deepEqual(await post(JSON.stringify({ universe: 500, test: true })), [200, { ok: true, game: "Sam's Tower", test: true }]);
  assert.equal((await ai('/v1/ai/games'))[1].games[0].state, 'tested');
  const [status, answer] = await post(zlib.gzipSync(JSON.stringify({ universe: 500, live: [server(clock.at)] })), { 'Content-Encoding': 'gzip' });
  assert.deepEqual([status, answer.ok], [200, true]);
  assert.equal((await post(zlib.gzipSync(Buffer.alloc(20 * 1024 * 1024)), { 'Content-Encoding': 'gzip' }))[0], 400, 'nothing that unpacks to a mountain');
  const view = (await sam('/v1/setup'))[1].games[0];
  assert.deepEqual([view.state, view.playing, view.connected], ['live', 1, true]);
  assert.ok(!JSON.stringify(view).includes(connect.code) && !JSON.stringify(view).includes('hash'));

  // A new message replaces the code before; it ends after two days, and with its person
  const second = /gss_[\w-]+/.exec((await sam('/v1/setup/prompt', {}))[1].prompt)[0];
  assert.deepEqual([(await ai('/v1/ai/games'))[0], (await as(second)('/v1/ai/games'))[0]], [401, 200]);
  clock.at += 49 * 3600;
  assert.equal((await as(second)('/v1/ai/games'))[0], 401);
  assert.equal((await sam('/v1/setup/cut-off', { game: 'g500' }))[0], 200);
  assert.equal((await post(JSON.stringify({ universe: 500 })))[0], 401);
  assert.equal((await sam('/v1/setup/remove', { game: 'g500' }))[1].ok, true);
  assert.deepEqual((await sam('/v1/me'))[1].games, []);
});

test('one person can only add so many games', (t) => {
  const { pushed } = rig(t);
  for (let i = 0; i < MAX_PER_PERSON; i++) pushed.add({ universeId: 600 + i, placeId: null, name: `G${i}` }, '9');
  assert.throws(() => pushed.add({ universeId: 700, placeId: null, name: 'One more' }, '9'), /at most/);
  assert.equal(pushed.add({ universeId: 600, placeId: null, name: 'G0' }, '9').id, 'g600', 'the same one again is fine');
});
