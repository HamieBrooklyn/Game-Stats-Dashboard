// Who's playing (players.js): the stats block found in any save, new or returning from the save and when they
// joined, names to user ids (the journey log first, then Roblox), avatars, save reads, and the Live views.

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { openDatabase } from '../src/db.js';
import { createPlayers, findBlock, summarizeSave, personOf } from '../src/players.js';
import { buildViews } from '../src/views.js';
import * as S from '../src/stats.js';

const block = (extra = {}) => ({ FirstJoinAt: 1000, FirstDay: 0, Legacy: false, LastDay: 0, LastJoinAt: 1000, Days: 1, Sessions: 1, Playtime: 60, Spent: 0, Purchases: 0, FirstPurchaseAt: 0, LastPayDay: 0, Platform: 'PC', Country: 'SE', Funnels: { Onboarding: { Joined: 1000 } }, FunnelSeen: { 'x:y': true }, ...extra });
const tempDb = () => openDatabase(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'players-test-')), 'stats.db'));

test('the stats block is found wherever the game keeps it, with the save\'s plain values', () => {
  const profile = { Data: { Cash: 5, Cars: [1, 2], Stats: block(), Settings: { a: 1 }, Name: 'x'.repeat(100) }, MetaData: { LastUpdate: 1 } };
  assert.equal(findBlock(profile).key, 'Stats', 'ProfileService: Data.Stats');
  assert.equal(findBlock({ coins: 1, stats: block() }).key, 'stats');
  assert.equal(findBlock({ PanelStats: block(), Stats: { Kills: 1 } }).key, 'PanelStats', 'not just any "Stats"');
  assert.equal(findBlock({ a: 1 }), null);
  const summary = summarizeSave(profile);
  assert.equal(summary.found, true);
  assert.equal(summary.block.Sessions, 1);
  assert.deepEqual(summary.block.Funnels, { Onboarding: { Joined: 1000 } });
  assert.ok(!('FunnelSeen' in summary.block), 'only what the page shows');
  assert.deepEqual(summary.extra.slice(0, 2), [['Cash', 5], ['Cars', { list: 2 }]]);
  assert.ok(!summary.extra.some(([key]) => key === 'Stats'), 'the block isn\'t repeated');
  assert.equal(summary.extra.find(([key]) => key === 'Name')[1].length, 80, 'long text cut');
  assert.deepEqual(summarizeSave(null), { found: false, block: null, extra: [] });
  assert.deepEqual(summarizeSave({ Coins: 1 }).block, null, 'a save without stats');
});

test('new or returning: a save from before this visit counts this visit too', () => {
  const db = tempDb();
  const game = { id: 'g' };
  const at = 200000;
  const server = { Id: 'srv', At: at, Uptime: 3600 }; // started at 196400
  db.putUserName(1, 'Alpha', 'Al', at);
  db.putUserName(2, 'Beta', null, at);
  db.putUserName(3, 'Gamma', null, at);
  db.putUserName(4, 'Delta', null, at);
  db.putUserName(5, 'Eps', null, at);
  // 1: first visit, already saved during this visit
  db.putPlayerSave('g', 1, summarizeSave({ Stats: block({ LastJoinAt: 198000, FirstJoinAt: 198000 }) }), at);
  // 2: one visit saved yesterday, not yet saved this visit -> 2nd visit
  db.putPlayerSave('g', 2, summarizeSave({ Stats: block({ LastJoinAt: 100000, Sessions: 1, Days: 1, LastDay: 1 }) }), at);
  // 3: no save at all -> new
  db.putPlayerSave('g', 3, summarizeSave(null), at);
  // 4: saved this visit already as the 4th
  db.putPlayerSave('g', 4, summarizeSave({ Stats: block({ LastJoinAt: 199000, Sessions: 4 }) }), at);
  // 5: the collector saw them arrive at 199500, but the save's last join (198000) is an earlier visit to this server
  db.putPlayerSave('g', 5, summarizeSave({ Stats: block({ LastJoinAt: 198000, Sessions: 1 }) }), at);
  db.touchPlayer('g', 5, 199500, true, at);

  const one = personOf('alpha', server, db, game, at);
  assert.deepEqual([one.Kind, one.Session, one.UserId, one.DisplayName], ['new', 1, 1, 'Al'], 'names are matched without case');
  const two = personOf('Beta', server, db, game, at);
  assert.deepEqual([two.Kind, two.Session, two.Days, two.LastVisitAt], ['returning', 2, 2, 100000]);
  assert.deepEqual([personOf('Gamma', server, db, game, at).Kind, personOf('Gamma', server, db, game, at).Session], ['new', 1]);
  assert.deepEqual([personOf('Delta', server, db, game, at).Kind, personOf('Delta', server, db, game, at).Session], ['returning', 4]);
  assert.deepEqual([personOf('Eps', server, db, game, at).Kind, personOf('Eps', server, db, game, at).Session], ['returning', 2]);
  assert.equal(personOf('Nobody', server, db, game, at).Kind, 'unknown', 'no user id yet');
  db.putUserName(6, 'Zeta', null, at);
  assert.equal(personOf('Zeta', server, db, game, at).Kind, 'unknown', 'save not read yet');
});

test('a tick: names from the journey log and Roblox, avatars, saves; then the Live views', async () => {
  const db = tempDb();
  const at = S.now();
  const game = { id: 'g', name: 'Game', universeId: 7, store: 'Stats_v1', liveMap: 'Live', shards: 1, slot: 1, playerSave: { store: 'PlayerData', key: 'Player_{id}' } };
  db.putEntry('g', '$live', [
    { Id: 'server-one-xyz', Players: 2, Names: ['Alpha', 'Beta'], Version: 3, Uptime: 600, Fps: 60, Private: false, At: at },
    { Id: 'server-two-xyz', Players: 1, Names: ['Ghost'], Version: 2, Uptime: 60, Fps: 59, Private: true, At: at },
  ], at, false);
  db.putEntry('g', S.JOURNEYS_KEY, [{ U: 11, N: 'Alpha', T: at - 86400, L: 300, P: 'PC', C: 'SE', S: 1, F: 'Joined', D: false, E: ['Onboarding:Joined'], R: 0 }], at, false);
  db.putEntry('g', S.DEFS_KEY, { Funnels: [{ Id: 'Onboarding', Title: 'Onboarding', Kind: 'Once', Steps: [{ Id: 'Joined', Label: 'Joined' }, { Id: 'Tutorial', Label: 'Tutorial' }] }] }, at, false);
  const asked = [];
  const web = async (url, body) => {
    asked.push(body ? `POST ${url} ${body.usernames.join(',')}` : `GET ${url}`);
    if (body) return { data: body.usernames.filter((name) => name === 'Beta').map((name) => ({ requestedUsername: name, id: 22, name, displayName: 'Bee' })) };
    return { data: [{ targetId: 11, state: 'Completed', imageUrl: 'https://tr.rbxcdn.com/a.png' }, { targetId: 22, state: 'Pending', imageUrl: '' }] };
  };
  const reads = [];
  const client = {
    async getEntry(universe, store, key) {
      reads.push(`${store}/${key}`);
      if (key === 'Player_11') return { Data: { Cash: 9, Stats: block({ LastJoinAt: at - 86400, FirstJoinAt: at - 86400, Sessions: 1 }) } };
      return null; // Beta: no save yet
    },
  };
  let changes = 0;
  const players = createPlayers({ games: [game], db, client, log: () => {}, onChange: () => changes++, web });
  await players._internal.tick(game);
  assert.deepEqual(asked.filter((line) => line.startsWith('POST')), ['POST https://users.roblox.com/v1/usernames/users Beta,Ghost'], 'Alpha came from the journey log');
  assert.ok(asked.some((line) => line.includes('avatar-headshot?userIds=11,22')));
  assert.deepEqual(reads.sort(), ['PlayerData/Player_11', 'PlayerData/Player_22']);
  assert.equal(db.user(11).headshot, 'https://tr.rbxcdn.com/a.png');
  assert.equal(db.user(22).headshot, null, 'a picture still being made comes later');
  assert.ok(changes > 0);

  // Again right away: nothing new to ask (Ghost isn't asked about for an hour, saves are fresh), but Beta's avatar is
  asked.length = 0;
  reads.length = 0;
  await players._internal.tick(game);
  assert.deepEqual(asked, ['GET https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=22&size=150x150&format=Png&isCircular=false']);
  assert.deepEqual(reads, []);

  const views = buildViews([game], db, at);
  const live = JSON.parse(views.get('/v1/games/g/live').json);
  const servers = live.widgets.find((widget) => widget.Type === 'Servers');
  assert.equal(servers.Returning, 1);
  assert.equal(servers.New, 1);
  assert.equal(servers.Known, 2);
  const [first, second] = servers.Servers;
  assert.equal(first.Short, 'server-o');
  assert.deepEqual(first.People.map((person) => [person.Name, person.Kind, person.Session]), [['Alpha', 'returning', 2], ['Beta', 'new', 1]]);
  assert.equal(first.People[0].Headshot, 'https://tr.rbxcdn.com/a.png');
  assert.equal(second.Outdated, true);
  assert.deepEqual(second.People.map((person) => person.Kind), ['unknown']);
  const tiles = live.widgets.find((widget) => widget.Type === 'Tiles').Items;
  assert.equal(tiles.find((item) => item.Label === 'Returning players').Value, 1);
  const overview = JSON.parse(views.get('/v1/overview?range=24h').json);
  assert.equal(overview.games[0].returning, 1);

  const detail = JSON.parse(views.get('/v1/games/g/players/11').json);
  assert.equal(detail.player.Name, 'Alpha');
  assert.equal(detail.player.Server, 'server-o');
  assert.equal(detail.stats.Sessions, 1);
  assert.deepEqual(detail.funnels.map((funnel) => [funnel.Title, funnel.Reached, funnel.Steps, funnel.Last]), [['Onboarding', 1, 2, 'Joined']]);
  assert.equal(detail.sessions.length, 1);
  assert.deepEqual(detail.saved, [['Cash', 9]]);
  assert.equal(JSON.parse(views.get('/v1/games/g/players/22').json).found, false);
  assert.equal(views.get('/v1/games/g/players/99'), undefined, 'only players online');

  db.prunePlayers(at + 1);
  assert.equal(db.player('g', 11), undefined);
});
