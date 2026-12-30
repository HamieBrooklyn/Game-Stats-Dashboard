// Dev places (src/cached.js): connected to their main game with "devOf", never counted, only seen by who has access to
// them, a wrong devOf never stops the collector or makes one count, and their AI levels are their own.

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import * as S from '../src/stats.js';
import { openDatabase } from '../src/db.js';
import { checkDevPlaces, cleanCached, isCached, mainGames } from '../src/cached.js';
import { buildViews, buildCustomViews, viewGate } from '../src/views.js';
import { parseCustom } from '../src/query.js';
import { trackMilestones } from '../src/milestones.js';
import { healthOf, loadGames } from '../src/main.js';
import { createAuth } from '../src/auth.js';
import { createServer } from '../src/server.js';
import { createPanel, openLevels } from '../src/panel.js';
import { createMcp } from '../src/mcp.js';
import { createGameStats } from '../src/planroblox.js';

const temp = (name) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stats-dev-')), name);
const GAMES = () => [
  { id: 'main', name: 'Main', universeId: 1, slot: 1, shards: 1, feedback: { store: 'F' } },
  { id: 'main-dev', name: 'Tryout', universeId: 2, slot: 1, shards: 1, devOf: 'main', feedback: { store: 'F' } },
  { id: 'other', name: 'Other', universeId: 3, slot: 2, shards: 1 },
];

function fill(db, at) {
  const day = S.dayOf(at), hour = S.hourOf(at);
  for (const [id, players, robux] of [['main', 10, 100], ['main-dev', 7, 50], ['other', 5, 20]]) {
    const bucket = { c: { dau: players, hau: players, new_users: players, sessions: players, robux, purchases: 1, [`robux#${id}-item`]: robux, [`purchases#${id}-item`]: 1 }, m: { ccu: players } };
    db.putEntry(id, S.dayKey(day, 0), bucket, at, false);
    db.putEntry(id, S.hourKey(hour, 0), bucket, at, false);
    db.putEntry(id, '$live', [{ Id: `${id}-1`, Players: players, Names: [], Version: 1, Uptime: 60, Fps: 60, Private: false }], at, false);
    db.sourceOk(id, 'datastore', at);
    db.sourceOk(id, 'live', at);
    db.addCcu(id, at - 60, players, 1);
    db.addSale(id, at - 60, at - 30, `${id}-item`, 1, robux);
    db.replaceFeedbackPage(id, 1, 50, [{ Id: 1, At: at - 5, Text: `from ${id}`, Name: 'p' }]);
  }
}
const world = () => {
  const db = openDatabase(temp('stats.db')), at = S.now(), games = GAMES();
  fill(db, at);
  return { db, at, games };
};
const read = (views, key) => JSON.parse(views.get(key).json);
const DEV = /main-dev|Tryout/;

test('dev place: in no total, comparison, ranking or sales feed, and all its own pages work', () => {
  const { db, at, games } = world();
  const views = buildViews(games, db, at);
  for (const range of ['24h', '7d', '30d', 'update']) {
    const { dev, ...rest } = read(views, `/v1/overview?range=${range}`);
    assert.deepEqual(dev.map((game) => [game.id, game.dev, game.devOf, game.online, game.robux]), [['main-dev', true, 'main', 7, 50]]);
    assert.deepEqual([rest.kpis.online, rest.kpis.robux, rest.kpis.newPlayers, rest.coverage.total, rest.cached.length], [15, 120, 15, 2, 0]);
    assert.doesNotMatch(JSON.stringify(rest), DEV);
    assert.doesNotMatch(views.get(`/v1/money?range=${range}`).json, DEV);
    for (const page of ['overview', 'funnels', 'money']) assert.ok(views.get(`/v1/games/main-dev/${page}?range=${range}`), page);
    assert.doesNotMatch(views.get(`/v1/games/main/overview?range=${range}`).json, DEV);
  }
  for (const page of ['/v1/home', '/v1/ads', '/v1/audience', '/v1/calendar', '/v1/milestones']) assert.doesNotMatch(views.get(page).json, DEV, page);
  for (const page of ['live', 'feedback', 'calendar', 'home', 'ads', 'audience']) assert.ok(views.get(`/v1/games/main-dev/${page}`), page);
  assert.match(views.get('/v1/games/main-dev/money?range=24h').json, /main-dev-item/, 'its own sales are on its own page');
  assert.deepEqual(read(views, '/v1/feedback').items.filter((item) => !item.cached).map((item) => item.game).sort(), ['main', 'other']);
  const custom = parseCustom(new URLSearchParams({ range: 'last', seconds: '3600' }));
  const { dev, ...picked } = read(buildCustomViews(games, db, custom, at), `/v1/overview?range=${custom.key}`);
  assert.equal(dev.length, 1);
  assert.doesNotMatch(JSON.stringify(picked), DEV);
  db.close();
});

test('dev place: no milestones, no alerts, not in /health', () => {
  const { db, at, games } = world();
  assert.ok(trackMilestones(games, db, at).every((item) => item.game !== 'main-dev'));
  assert.ok(trackMilestones(games.map((game) => ({ ...game })), db, at + 1).length === 0);
  assert.deepEqual(db.milestones('main-dev'), []);
  assert.ok(!read(buildViews(games, db, at), '/v1/games/main-dev/overview?range=7d').widgets.some((widget) => widget.Type === 'Milestones'));
  for (const source of ['datastore', 'live']) db.sourceOk('main-dev', source, at - 9999);
  const health = healthOf(games, db, at);
  assert.equal(health.ok, true);
  assert.deepEqual(health.games.map((game) => game.id), ['main', 'other']);
  db.close();
});

test('dev place: never counted whatever was chosen before, and the cache buttons are not for it', () => {
  const { db, games } = world();
  db.putCachedGame('main-dev', false, 1); // brought out while it was only a cached game
  assert.equal(isCached({ ...games[1], cached: false }, db), true);
  assert.deepEqual(mainGames(games, db).map((game) => game.id), ['main', 'other']);
  for (const cached of [true, false]) assert.throws(() => cleanCached({ game: 'main-dev', cached }, games), /dev place/);
  db.putCachedGame('main', true, 2);
  const overview = read(buildViews(games, db, S.now()), '/v1/overview?range=24h');
  assert.deepEqual([overview.games, overview.cached, overview.dev].map((list) => list.map((game) => game.id)), [['other'], ['main'], ['main-dev']], 'its main game being cached changes nothing for it');
  assert.equal(overview.dev[0].devOf, 'main');
  db.close();
});

test('dev place: only who has access to it sees it, and a dev place alone does not say whose it is', async () => {
  const { db, at, games } = world();
  const secret = 'a-long-enough-secret-for-tests-123';
  const auth = createAuth({ db, games, secret });
  const seen = {};
  for (const [id, granted] of [['5', ['main']], ['6', ['main-dev']], ['7', ['main', 'main-dev']]]) {
    db.putMember({ id, username: `u${id}`, displayName: `U${id}`, role: 'member' }, at);
    db.grantGames(id, granted);
    seen[id] = auth.gamesFor(id);
    assert.deepEqual(seen[id], granted, 'access to one never brings the other');
  }
  const gate = viewGate(() => buildViews(games, db, at), (ids) => buildViews(games.filter((game) => ids.includes(game.id)), db, at));
  const get = (page, params, id) => gate(page, new URLSearchParams(params), { games: seen[id] });
  const overview = (id) => JSON.parse(get('/v1/overview', 'range=7d', id).json);
  assert.doesNotMatch(get('/v1/overview', 'range=7d', '5').json, DEV);
  assert.doesNotMatch(get('/v1/feedback', '', '5').json, DEV);
  for (const page of ['overview', 'money', 'funnels']) assert.equal(get(`/v1/games/main-dev/${page}`, 'range=7d', '5'), null);
  assert.equal(get('/v1/games/main-dev/live', '', '5'), null);
  assert.deepEqual([overview('6').games, overview('6').dev.map((game) => [game.id, game.dev, game.devOf])], [[], [['main-dev', true, undefined]]]);
  assert.equal(get('/v1/games/main/live', '', '6'), null);
  assert.equal(overview('7').dev[0].devOf, 'main');
  // The owner can tell the two apart when giving access, also when Roblox has them under the same name
  games[1].name = 'Main';
  assert.deepEqual(auth.people().allGames.map((game) => game.name), ['Main', 'Main [DEV]', 'Other']);
  db.close();
});

test('dev place: a wrong devOf is logged, never stops the collector and never counts', () => {
  const file = temp('games.json');
  const bad = { typo: 'mian', self: 'self', chain: 'fine', loop1: 'loop2', loop2: 'loop1', number: 5, nothing: null, empty: '' };
  fs.writeFileSync(file, JSON.stringify([{ id: 'main', name: 'Main', universeId: 1 }, { id: 'fine', name: 'Fine', universeId: 2, devOf: 'main' },
    ...Object.entries(bad).map(([id, devOf], index) => ({ id, name: `Bad ${id}`, universeId: 10 + index, devOf }))]));
  const lines = [];
  const games = loadGames(file, (line) => lines.push(line));
  assert.equal(games.length, 10);
  assert.deepEqual(lines.map((line) => /"(\w+)" has devOf/.exec(line)[1]), Object.keys(bad));
  assert.match(lines[0], /"mian", which isn't on the list/);
  assert.match(lines[2], /"fine", which is a dev place itself/);
  assert.equal(games.find((game) => game.id === 'fine').devOf, 'main');
  const db = openDatabase(temp('stats.db'));
  assert.deepEqual(mainGames(games, db).map((game) => game.id), ['main']);
  const overview = read(buildViews(games, db, S.now()), '/v1/overview?range=24h');
  assert.deepEqual(overview.dev.map((game) => [game.id, game.devOf]), [['fine', 'main'], ...Object.keys(bad).map((id) => [id, undefined])]);
  db.close();
});

test('dev place: the games list in this repo is right', () => {
  const lines = [];
  const list = JSON.parse(fs.readFileSync(new URL('../games.json', import.meta.url), 'utf8'));
  const games = checkDevPlaces(list, (line) => lines.push(line));
  assert.deepEqual(lines, []);
  assert.equal(games.find((game) => game.id === 'odd-game-about-sausage-dev').devOf, 'odd-game-about-sausage');
});

test('dev place: its AI levels and its main game\'s are apart, and the panel works in both', async () => {
  const contract = { version: '2.3.0', commands: [{ name: 'luck-set', title: 'Set luck', kind: 'effect', args: [] }] };
  const file = temp('levels.json');
  const levels = openLevels(file);
  const games = [...GAMES(), { id: 'lost', name: 'Lost', universeId: 4, devOf: null }], map = new Map(), sent = [];
  const panel = createPanel({
    games, reader: { getEntry: async (universe) => (universe < 3 ? contract : null), sortedMapItems: async () => [] },
    client: {
      get: async (universe, _, id) => map.get(`${universe} ${id}`) ?? null, set: async (universe, _, id, value) => { map.set(`${universe} ${id}`, value); }, remove: async () => {},
      publish: async (universe, message) => { sent.push(universe); map.set(`${universe} r:${message.card}`, [{ title: 'Set luck', lines: ['done'] }]); },
    },
    ai: { options: () => [] }, live: (id) => [{ Id: `${id}-1`, Players: 1, Names: [] }], owner: () => ({ id: '7', username: 'Owner', name: 'Owner' }), levelOf: levels.of, pause: async () => {},
  });
  const auth = { principal: () => ({ id: '7', name: 'Owner', role: 'owner', games: null }) };
  const server = createServer({ auth, games, panel, panelLevels: levels, allowedOrigins: [], getView: () => null, health: () => ({ ok: true }), log: () => {} });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/v1/admin/panel/level`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const run = async (game) => (await panel.propose(game, { say: '', runs: [{ command: 'luck-set', scope: 'Global' }] })).state;

  assert.equal((await post({ level: 'custom' })).status, 200);
  assert.equal((await post({ game: 'main-dev', command: 'luck-set', level: 'free' })).status, 200);
  assert.deepEqual([levels.of('main-dev', 'luck-set'), levels.of('main', 'luck-set')], ['free', 'ask'], 'the dev place\'s never opens the main game');
  assert.deepEqual([await run('main-dev'), await run('main')], ['done', 'waiting']);
  assert.deepEqual(sent, [2], 'and only the dev place got it');
  assert.equal((await post({ game: 'main', command: 'luck-set', level: 'important' })).status, 200);
  assert.deepEqual(openLevels(file).get().custom, { 'main-dev': { 'luck-set': 'free' }, main: { 'luck-set': 'important' } });
  server.close();

  const mcp = createMcp({ panel, token: 't'.repeat(43) });
  const answer = await mcp.handle({ id: 1, method: 'tools/call', params: { name: 'panel_games', arguments: {} } });
  const listed = JSON.parse(answer.result.content[0].text);
  assert.deepEqual(listed.map((game) => [game.id, game.panel, game.devOf]), [['main', '2.3.0', undefined], ['main-dev', '2.3.0', 'main'], ['other', null, undefined], ['lost', null, null]]);
});

test('dev place: the AI in its panel still knows its numbers', async () => {
  const { db, at, games } = world();
  const views = buildViews(games, db, at);
  const text = await createGameStats({ getView: viewGate(() => views), gameById: (id) => games.find((game) => game.id === id) })('main-dev');
  assert.match(text, /playing now 7, .*new players 7, .*Robux 50/);
  assert.doesNotMatch(text, /from main/);
  db.close();
});
