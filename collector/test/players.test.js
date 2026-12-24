// Who's playing (players.js): the stats block found in any save, new or returning from the save and when they
// joined, names to user ids (the journey log first, then Roblox), avatars, save reads, and the Live views.

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { openDatabase } from '../src/db.js';
import { createPlayers, findBlock, summarizeSave, personOf, sourceName } from '../src/players.js';
import { awayOf, liveTab } from '../src/query.js';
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
  const nested = { data: { food: 3, Stats: block() }, server: 'abc', held: 1, saved: 2 };
  assert.equal(findBlock(nested).key, 'Stats', '{ data, held, saved }: data.Stats');
  assert.deepEqual(summarizeSave(nested).extra, [['food', 3]], 'the values beside data.Stats');
  assert.deepEqual(summarizeSave({ data: { food: 3 }, held: 1 }).extra, [['food', 3]], 'no block yet: the values in data');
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

test('where each player first came from: the heartbeat first, else their save; counted per server and in all', () => {
  const db = tempDb();
  const game = { id: 'g' };
  const at = 200000;
  db.putUserName(1, 'Alpha', null, at);
  db.putUserName(2, 'Beta', null, at);
  db.putUserName(3, 'Gamma', null, at);
  db.putPlayerSave('g', 1, summarizeSave({ Stats: block({ Source: 'HomeRecommendation' }) }), at);
  db.putPlayerSave('g', 2, summarizeSave({ Stats: block({ Source: 'Friends' }) }), at);
  db.putPlayerSave('g', 3, summarizeSave({ Stats: block() }), at); // a save from before the game sent sources
  const server = { Id: 'srv-1', Players: 4, Names: ['Alpha', 'Beta', 'Gamma', 'Nobody'], Version: 5, Uptime: 600, Fps: 60, Private: false, At: at,
    Sources: { Alpha: 'Ads', Gamma: 'PendingAttribution', Nobody: 'Search' } };
  assert.equal(personOf('Alpha', server, db, game, at).Source, 'Ads', 'the heartbeat is the newest word');
  assert.equal(personOf('Beta', server, db, game, at).Source, 'Friends', 'from the save');
  assert.equal(personOf('Gamma', server, db, game, at).Source, 'PendingAttribution');
  assert.equal(personOf('Nobody', server, db, game, at).Source, 'Search', 'before they are looked up');
  assert.equal(personOf('Beta', { ...server, Sources: undefined }, db, game, at).Source, 'Friends', 'a server from before sources');
  assert.equal(personOf('Gamma', { ...server, Sources: {} }, db, game, at).Source, null);
  assert.deepEqual([sourceName('Unknown'), sourceName(''), sourceName(5), sourceName('<b>'), sourceName('Ads')], [null, null, null, null, 'Ads']);

  const other = { ...server, Id: 'srv-2', Players: 1, Names: ['Beta'], Sources: { Beta: 'Ads' } };
  const live = liveTab(game, () => null, [server, other], at, (name, entry) => personOf(name, entry, db, game, at));
  const widget = live.widgets.find((entry) => entry.Type === 'Servers');
  assert.deepEqual(widget.Sources, { Ads: 2, Friends: 1, PendingAttribution: 1, Search: 1 });
  assert.deepEqual(widget.Servers.find((row) => row.Id === 'srv-2').Sources, { Ads: 1 });

});

test('AFK and tabbed out: from the heartbeat\'s Away, counted per server and in all; nothing for games that don\'t send it', () => {
  const at = 200000;
  const base = { Players: 3, Version: 1, Uptime: 60, Fps: 60, Private: false, At: at };
  const server = { ...base, Id: 'job-a', Names: ['Alpha', 'Beta', 'Gamma'],
    Away: { Alpha: { Kind: 'Idle', Since: at - 300 }, Beta: { Kind: 'Tabbed', Since: at + 20 }, Nobody: { Kind: 'Idle', Since: at } } };
  assert.deepEqual(awayOf(server, 'Alpha', at), { Kind: 'Idle', Since: at - 300 });
  assert.deepEqual(awayOf(server, 'Beta', at), { Kind: 'Tabbed', Since: at }, 'a game server clock ahead of ours');
  assert.equal(awayOf(server, 'Gamma', at), null, 'active');
  assert.equal(awayOf({ Away: { A: { Kind: 'Sleeping', Since: at } } }, 'A', at), null);
  assert.equal(awayOf({ Away: { A: { Kind: 'Idle' } } }, 'A', at), null);
  assert.equal(awayOf({ Away: [] }, 'A', at), null, 'an empty Away comes as an array');
  assert.equal(awayOf({}, 'A', at), null);

  const other = { ...base, Id: 'job-b', Players: 1, Names: ['Delta'], Away: [] };
  const live = liveTab({ id: 'g' }, () => null, [server, other], at);
  const widget = live.widgets.find((entry) => entry.Type === 'Servers');
  assert.deepEqual([widget.Presence, widget.Idle, widget.Tabbed, live.away], [true, 1, 1, 2]);
  assert.deepEqual(widget.Servers.map((row) => [row.Id, row.Idle, row.Tabbed]), [['job-a', 1, 1], ['job-b', 0, 0]]);
  assert.deepEqual(widget.Servers[0].People.map((person) => person.Away?.Kind ?? null), ['Idle', 'Tabbed', null]);
  assert.ok(live.widgets[0].Items.some((item) => item.Label.startsWith('Away') && item.Value === 2));

  const old = liveTab({ id: 'g' }, () => null, [{ ...base, Id: 'job-c', Names: ['Alpha'] }], at);
  const oldWidget = old.widgets.find((entry) => entry.Type === 'Servers');
  assert.deepEqual([oldWidget.Presence, old.away], [false, null]);
  assert.ok(!old.widgets[0].Items.some((item) => item.Label.startsWith('Away')), 'no Away tile');
});

test('join server: the place the server runs in, else the game\'s start place; none for private or Studio servers', () => {
  const at = 200000;
  const base = { Players: 0, Names: [], Version: 1, Uptime: 60, Fps: 60, At: at };
  const servers = [
    { ...base, Id: 'job-a', Private: false, Place: 555 },
    { ...base, Id: 'job-b', Private: false },
    { ...base, Id: 'job-c', Private: true, Place: 555 },
    { ...base, Id: 'studio-1234', Private: false },
  ];
  const places = (place) => Object.fromEntries(liveTab({ id: 'g' }, () => null, servers, at, undefined, place).widgets.find((entry) => entry.Type === 'Servers').Servers.map((row) => [row.Id, row.Place]));
  assert.deepEqual(places(111), { 'job-a': 555, 'job-b': 111, 'job-c': null, 'studio-1234': null });
  assert.equal(places(null)['job-b'], null, 'no start place known yet');
});

test('friends: the heartbeat\'s pairs, both ways, only between players who are there', () => {
  const at = 1_900_000_000;
  const server = { Id: 'job-a', Players: 4, Names: ['Alpha', 'Beta', 'Gamma', 'Delta'], Version: 1, Uptime: 10, Fps: 60, Private: false, At: at };
  const friendsIn = (Friends) => liveTab({ id: 'g' }, () => null, [{ ...server, Friends }], at).widgets.find((entry) => entry.Type === 'Servers').Servers[0].People.map((person) => person.Friends ?? null);
  assert.deepEqual(friendsIn([['Beta', 'Alpha'], ['Alpha', 'Beta'], ['Gamma', 'Beta'], ['Gamma', 'Gone'], ['Delta', 'Delta'], 'Alpha', null]), [['Beta'], ['Alpha', 'Gamma'], ['Beta'], null]);
  assert.deepEqual(friendsIn([]), [null, null, null, null]);
  assert.deepEqual(friendsIn(undefined), [null, null, null, null], 'a game that doesn\'t send it');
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

test('favorites: players who stayed 3 minutes, 10 a minute, kept a week; split by returning and new', async () => {
  const { tasteWidget, tasteOf, favoritesOf } = await import('../src/players.js');
  const db = tempDb();
  let at = 2_000_000_000;
  const game = { id: 'g', name: 'Game', universeId: 7, store: 'Stats_v1', liveMap: 'Live', shards: 1, slot: 1, playerSave: { store: 'P', key: '{id}' } };
  const names = Array.from({ length: 14 }, (_, index) => `P${index}`);
  const live = () => db.putEntry('g', '$live', [{ Id: 'srv', Players: names.length, Names: names, Version: 1, Uptime: 100000, Fps: 60, At: at }], at, false);
  names.forEach((name, index) => db.putUserName(100 + index, name, null, at));
  const asked = [];
  const web = async (url) => {
    asked.push(url);
    const user = /users\/(\d+)\/favorite/.exec(url);
    if (user) {
      const id = Number(user[1]);
      if (id === 113) throw Object.assign(new Error('hidden'), { status: 403 });
      // Everyone favorites game 50; returning players (even ids) also 60, new ones 70; and our own game 7
      return { data: [{ id: 7, name: 'Us', rootPlace: { id: 1 } }, { id: 50, name: 'Fifty', rootPlace: { id: 500 } }, id % 2 ? { id: 70, name: 'Seventy', rootPlace: { id: 700 } } : { id: 60, name: 'Sixty', rootPlace: { id: 600 } }] };
    }
    if (url.includes('/v1/games?')) return { data: [{ id: 50, name: 'Fifty!', rootPlaceId: 500, genre_l1: 'Obby & Platformer', genre_l2: 'Tower Obby', playing: 9 }, { id: 60, name: 'Sixty', rootPlaceId: 600, genre_l1: 'Roleplay & Avatar Sim', genre_l2: 'Life' }, { id: 70, name: 'Seventy', rootPlaceId: 700, genre_l1: 'Simulation', genre_l2: 'Tycoon' }] };
    if (url.includes('/games/icons')) return { data: [{ targetId: 50, state: 'Completed', imageUrl: 'https://tr.rbxcdn.com/50.png' }] };
    if (url.includes('avatar-headshot')) return { data: [] };
    return { data: [] };
  };
  // Even ids have played before (2 sessions saved, this visit already counted); odd ones are on their first
  const client = { async getEntry(universe, store, key) { const id = Number(key); return { Stats: block({ Sessions: id % 2 ? 1 : 2, LastJoinAt: at - 50, FirstJoinAt: at - 50 }) }; } };
  const players = createPlayers({ games: [game], db, client, log: () => {}, web, clock: () => at });
  const tick = players._internal.tick;
  const favoriteCalls = () => asked.filter((url) => url.includes('/favorite/games')).length;

  live();
  await tick(game);
  assert.equal(favoriteCalls(), 0, 'nobody has stayed 3 minutes yet');
  for (let step = 0; step < 12; step++) { // 3 minutes, a tick every 15 s
    at += 15;
    live();
    await tick(game);
  }
  assert.equal(favoriteCalls(), 2, 'at most 2 a tick for one game');
  for (let step = 0; step < 5; step++) await tick(game); // the same second, again and again
  assert.equal(favoriteCalls(), 10, '10 a minute across the games: the allowance is spent');
  at += 15;
  live();
  await tick(game);
  assert.equal(favoriteCalls(), 12, 'refilled at 10 a minute');
  at += 15;
  live();
  await tick(game);
  assert.equal(favoriteCalls(), 14, 'everyone read once');
  assert.deepEqual(db.favorites(113).games, [], 'hidden favorites: nothing, not asked again for a week');
  at += 120;
  live();
  await tick(game);
  assert.equal(favoriteCalls(), 14, 'kept (a week)');
  assert.equal(db.favGame(50).refs, 13);

  await players._internal.gameInfo();
  assert.equal(db.favGame(50).genre1, 'Obby & Platformer');
  assert.equal(db.favGame(50).name, 'Fifty!');
  assert.equal(db.favGame(50).icon, 'https://tr.rbxcdn.com/50.png');
  assert.equal(db.favGame(60).icon, null, 'no icon yet: asked again in an hour');

  const people = names.map((name) => ({ person: personOf(name, { At: at, Uptime: 100000 }, db, game, at) }));
  assert.equal(db.player('g', 100).back, 1);
  assert.equal(db.player('g', 101).back, 0);
  const widget = tasteWidget(game, [game, { id: 'h', universeId: 50 }], db, people, at);
  assert.equal(widget.Type, 'Taste');
  const now = widget.Now;
  assert.deepEqual([now.Players, now.Returning, now.New, now.Pending, now.Online], [14, 7, 7, 0, 14]);
  assert.ok(!now.Games.some((row) => row.Universe === 7), 'our own game is left out');
  const fifty = now.Games.find((row) => row.Universe === 50);
  assert.deepEqual([fifty.All, fifty.ReturningCount, fifty.NewCount, fifty.Ours, fifty.Genre, fifty.Sub], [13, 7, 6, true, 'Obby & Platformer', 'Tower Obby']);
  assert.deepEqual(now.Games.find((row) => row.Universe === 60).NewCount, 0);
  assert.deepEqual(now.Genres.find((row) => row.Genre === 'Simulation'), { Genre: 'Simulation', All: 6, ReturningCount: 0, NewCount: 6 });
  assert.equal(widget.Week.Players, 14, 'the 7 days: everyone seen with favorites read');
  assert.equal(widget.Week.Returning, 7);
  assert.deepEqual(tasteOf([], db, 7, new Set()), { Players: 0, Returning: 0, New: 0, Games: [], Genres: [] });

  const mine = favoritesOf(db, 100, [game]);
  assert.deepEqual(mine.Games.map((row) => row.Name), ['Us', 'Fifty!', 'Sixty']);
  assert.equal(mine.Count, 3);
  assert.equal(favoritesOf(db, 999, [game]), null);

  // Roblox says slow down: favorites wait 10 minutes
  db.putFavorites(100, [], at - 8 * 86400);
  const slow = createPlayers({ games: [game], db, client, log: () => {}, clock: () => at, web: async (url) => {
    if (url.includes('/favorite/')) throw Object.assign(new Error('429'), { status: 429 });
    return { data: [] };
  } });
  for (let step = 0; step <= 12; step++) {
    if (step) at += 15;
    live();
    await slow._internal.tick(game);
  }
  assert.ok(slow._internal.pause() >= (at + 590) * 1000, 'paused');

  // Pruning keeps who played (and whether they were back) for the 7 days, not their saves
  db.prunePlayers(at - 8 * 86400, at + 1);
  assert.equal(db.player('g', 100).save, null);
  assert.equal(db.player('g', 100).back, 1);
});
