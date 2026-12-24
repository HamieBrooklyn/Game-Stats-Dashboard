// The next event and whether its update is on every server (src/nextevent.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import * as S from '../src/stats.js';
import { openDatabase } from '../src/db.js';
import { pickEvents, rollout, parsePublicEvents, gameEvents, createNextEvents, EVENTS, PUBLISHED } from '../src/nextevent.js';
import { parseEvents } from '../src/icons.js';
import { createClient } from '../src/opencloud.js';
import { buildViews } from '../src/views.js';

const tempDb = () => openDatabase(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stats-events-')), 'stats.db'));
const event = { id: 'e', title: 'Christmas', start: 10000, end: 12000 };
const has = { Id: 'e', Start: 10000 };
const server = (Version, Events, extra = {}) => ({ Version, ...(Events ? { Events } : {}), Place: 5, ...extra });
const state = (servers, { version = 7, code = null } = {}) => rollout({ event, servers, place: 5, published: version ? { version, at: 1 } : null, code });

test('the next event is the soonest one still to start; one that is on is kept apart', () => {
  const long = { id: 'l', start: 100, end: 900 }, soon = { id: 's', start: 500, end: 600 }, later = { id: 'z', start: 700, end: 800 };
  assert.deepEqual(pickEvents([later, soon, long], 200), { next: soon, now: long });
  assert.deepEqual(pickEvents([later, soon, long], 500), { next: later, now: soon }, 'at its start it moves on to the next one');
  assert.deepEqual(pickEvents([later, soon, long], 900), { next: null, now: null });
});

test('ready only when every server says it has the event', () => {
  assert.deepEqual(state([server(7, [has]), server(7, [has])]), { state: 'ready', servers: 2, have: 2, newest: 2, version: 7, publishedAt: 1 });
  const some = state([server(7, [has]), server(6, [])]);
  assert.deepEqual([some.state, some.have, some.servers, some.newest], ['some', 1, 2, 1]);
  assert.equal(state([server(7, [has]), server(6)]).state, 'some', 'an old server from before auto events');
  assert.equal(state([server(7, { 1: has })]).state, 'ready', 'Luau may send a list as an object');
});

test('not published: the newest version runs without it, whatever older ones say', () => {
  assert.equal(state([server(7, []), server(6, [])]).state, 'missing');
  assert.equal(state([server(7, {})]).state, 'missing', 'an empty Luau list');
  assert.equal(state([server(7, []), server(6, [has])]).state, 'missing');
  assert.equal(state([server(6, [])], { version: null }).state, 'missing', 'published version unknown: the newest running one');
});

test('a version nobody has run yet is never called ready or missing', () => {
  assert.equal(state([server(6, []), server(6, [])]).state, 'waiting');
  assert.equal(state([], { code: { version: 6, events: { e: 10000 } } }).state, 'waiting');
});

test('with no server running, what the published version was seen to have counts', () => {
  assert.equal(state([], { code: { version: 7, events: { e: 10000 } } }).state, 'ready');
  assert.equal(state([], { code: { version: 7, events: {} } }).state, 'missing');
  assert.equal(state([server(6, [])], { code: { version: 7, events: { e: 10000 } } }).state, 'some');
  assert.equal(state([]).state, 'untracked');
});

test('a game that does not send its events is never judged by its version', () => {
  const all = state([server(7), server(7), server(6)]);
  assert.deepEqual([all.state, all.newest, all.servers], ['untracked', 2, 3]);
  assert.equal(state(null).state, 'unknown');
  assert.equal(state([server(7), server(900, null, { Place: 6 })]).newest, 1, "another place's versions are its own");
});

test('a start time that differs from Roblox by more than two minutes is said', () => {
  assert.equal(state([server(7, [{ Id: 'e', Start: 9970 }])]).state, 'ready');
  const wrong = state([server(7, [{ Id: 'e', Start: 6400 }])]);
  assert.deepEqual([wrong.state, wrong.gameStart], ['time', 6400]);
  assert.equal(state([], { code: { version: 7, events: { e: 6400 } } }).state, 'time');
});

test('Roblox answers: both event lists give the same shape', () => {
  const same = { id: '12', title: ' Xmas ', subtitle: 'Snow', description: '', thumbnails: [{ mediaId: 2, rank: 1 }, { mediaId: 1, rank: 0 }] };
  const start = '2026-12-26T17:00:31.766+00:00', end = '2026-12-26T17:30:31.766+00:00';
  const ours = parseEvents({ gameEvents: [{ ...same, startTime: start, endTime: end, visibility: 'public' }] });
  assert.deepEqual(parsePublicEvents({ data: [{ ...same, eventTime: { startUtc: start, endUtc: end }, eventVisibility: 'public', eventStatus: 'active' }, { ...same, eventStatus: 'cancelled' }] }), ours);
  assert.deepEqual(ours, [{ id: '12', title: 'Xmas', start: 1798304431, end: 1798306231, visibility: 'public', subtitle: 'Snow', picture: '1' }]);
});

test('the published version is found past the saves made since, and no further back than the known one', async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const asked = [];
  let pages = [[9, 8], [7, 6]];
  globalThis.fetch = async (url) => {
    const page = Number(new URL(url).searchParams.get('pageToken') || 0);
    asked.push(page);
    return new Response(JSON.stringify({ assetVersions: pages[page].map((version) => ({ path: `assets/5/versions/${version}`, createTime: '2026-12-23T14:11:06.330Z', ...(version === 7 ? { published: true } : {}) })), nextPageToken: pages[page + 1] ? String(page + 1) : '' }));
  };
  const client = createClient('key');
  assert.deepEqual(await client.publishedVersion(5), { version: 7, at: 1798035066 });
  assert.deepEqual(asked, [0, 1]);
  pages = [[9, 8]];
  assert.equal(await client.publishedVersion(5, 8), null, 'nothing new: the known one stays');
});

test('the collector keeps it up to date, and it reaches the list, the pages and nobody else', async () => {
  const db = tempDb(), at = S.now(), logs = [];
  const game = { id: 'g', name: 'G', universeId: 1, placeId: 5, slot: 1, shards: 1 };
  const friend = { id: 'f', name: 'F', universeId: 2, placeId: 6, slot: 2, shards: 1, push: true };
  const iso = (seconds) => new Date(seconds * 1000).toISOString();
  db.putPromo('g', EVENTS, { list: [{ id: '77', title: 'Boss', start: at + 3600, end: at + 7200, picture: '3', visibility: 'public' }], at, error: null }, at);
  db.putEntry('g', '$live', [server(7, [{ Id: '77', Start: at + 3600 }], { Players: 1, Names: [] })], at, false);
  let changed = 0, version = 7;
  const next = createNextEvents({
    games: [game], pushed: [friend], db, cookie: true, log: (text) => logs.push(text), onChange: () => { changed++; },
    client: { publishedVersion: async () => ({ version, at: 1 }) },
    fetchJson: async (url) => {
      if (url.includes('/rsvps/')) return { counters: { going: 39 } };
      if (url.includes('thumbnails')) return { data: [{ targetId: 3, imageUrl: 'https://tr.rbxcdn.com/a' }] };
      assert.ok(url.includes('/universes/2/'), "our own games' events come from icons.js");
      return { data: [{ id: '88', title: 'Friend', eventStatus: 'active', eventVisibility: 'public', eventTime: { startUtc: iso(at + 60), endUtc: iso(at + 120) } }] };
    },
  });
  await next._internal.tick();
  assert.deepEqual([logs, changed], [[], 1]);
  const shown = JSON.parse(buildViews([game], db, at).get('/v1/overview?range=7d').json).games[0].events;
  assert.deepEqual([shown.next.title, shown.next.image, shown.next.going, shown.next.update.state], ['Boss', 'https://tr.rbxcdn.com/a', 39, 'ready']);
  assert.equal(JSON.parse(buildViews([game], db, at).get('/v1/games/g/live').json).game.events.next.id, '77');
  assert.equal(gameEvents(friend, db, [server(3)], at).next.update.state, 'untracked');
  await next._internal.tick();
  assert.equal(changed, 1, 'nothing new, nothing rebuilt');
  // A new event's picture is there within a minute, not at the next round of ten
  db.putPromo('g', EVENTS, { list: [{ id: '77', title: 'Boss', start: at + 3600, end: at + 7200, picture: '3' }, { id: '78', title: 'Sooner', start: at + 1800, end: at + 1900, picture: '4' }], at, error: null }, at);
  await next._internal.tick();
  assert.ok(gameEvents(game, db, [], at).next.image === null, 'Roblox had no picture for it');
  db.putPromo('g', EVENTS, { list: [{ id: '77', title: 'Boss', start: at + 3600, end: at + 7200, picture: '3' }], at, error: null }, at);
  await next._internal.tick();
  assert.equal(gameEvents(game, db, [], at).next.image, 'https://tr.rbxcdn.com/a');
  // The last server closes: known from what was seen. Then a new version comes out
  db.putEntry('g', '$live', [], at, false);
  await next._internal.tick();
  assert.equal(gameEvents(game, db, [], at).next.update.state, 'ready');
  version = 8;
  await next._internal.tick();
  assert.equal(db.promo('g', PUBLISHED).value.version, 8);
  assert.equal(gameEvents(game, db, [], at).next.update.state, 'waiting');
});
