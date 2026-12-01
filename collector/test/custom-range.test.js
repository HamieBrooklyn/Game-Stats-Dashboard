// Picked ranges: Dates (UTC days from-to) and "Last ..." (any number of seconds up to 48 hours) from the hour
// buckets and the minute changes (minutes.js), their pages (built on asking, only for who may see them) and the
// date picker's calendar.

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import * as S from '../src/stats.js';
import { parseCustom, lastRange, datesRange, durationText } from '../src/query.js';
import { windowBucket, counterDeltas, plainCounters, openMinutes } from '../src/minutes.js';
import { createPoller } from '../src/poller.js';

const HOUR = 498838; // 2026-11-27 22:00 UTC
const reader = (data) => (key) => data[key];
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message}: ${actual} vs ${expected}`);

test('picked ranges: only sensible ones', () => {
  const at = HOUR * 3600 + 1800;
  const of = (query) => parseCustom(new URLSearchParams(query), at);
  assert.deepEqual(of('range=dates&from=2026-11-20&to=2026-11-26'), { id: 'dates', from: 20777, to: 20783, key: 'dates:2026-11-20:2026-11-26' });
  assert.equal(of('range=dates&from=2026-11-20&to=2030-01-01').to, S.dayOf(at), 'no days after today');
  assert.equal(of('range=dates&from=2026-11-26&to=2026-11-20'), null, 'backwards');
  assert.equal(of('range=dates&from=2026-09-01&to=2026-11-20'), null, 'longer than 31 days');
  assert.equal(of('range=dates&from=junk&to=2026-11-20'), null);
  assert.deepEqual(of('range=last&seconds=2700'), { id: 'last', seconds: 2700, key: 'last:2700' });
  assert.equal(of('range=last&seconds=5'), null);
  assert.equal(of(`range=last&seconds=${49 * 3600}`), null);
  assert.equal(of('range=7d'), null);
  assert.equal(durationText(5430), '1 hour 30 minutes');
  assert.equal(durationText(45), '45 seconds');
});

test('a window: whole hours from the buckets, part hours from the minute changes, the rest spread', () => {
  const start = HOUR * 3600, at = start + 1800; // half way through the hour
  const game = { shards: 1 };
  const data = {
    [S.hourKey(HOUR - 1, 0)]: { c: { robux: 60, 'robux|PC': 60 }, m: {} },
    [S.hourKey(HOUR, 0)]: { c: { robux: 30 }, m: {} },
  };
  // This hour: 10 Robux in its first minute, 20 more at 22:20-22:21. Nothing saved for the hour before.
  const rows = { [S.hourKey(HOUR, 0)]: [{ from: start, to: start + 60, c: { robux: 10 } }, { from: start + 1200, to: start + 1260, c: { robux: 20 } }] };
  const rowsOf = (key) => rows[key] || [];
  const last10 = windowBucket(game, reader(data), rowsOf, at - 600, at, at);
  near(last10.c.robux, 20, 'the 22:20 change is in the last 10 minutes');
  assert.equal(last10.spread, 0);
  const firstMinute = windowBucket(game, reader(data), rowsOf, start, start + 60, at);
  near(firstMinute.c.robux, 10, 'the first minute');
  // From 21:30: half the hour before, spread evenly (no minute changes), and this hour so far
  const hourAndHalf = windowBucket(game, reader(data), rowsOf, start - 1800, at, at);
  near(hourAndHalf.c.robux, 30 + 30, 'half of the hour before, and all of this one');
  assert.equal(hourAndHalf.spread, 1800);
  assert.equal(hourAndHalf.c['robux|PC'], undefined, 'no dimension keys');
  // Whole hours come straight from the buckets
  near(windowBucket(game, reader(data), rowsOf, start - 3600, start, at).c.robux, 60, 'the whole hour before');
});

test('"Last ...": bins on the clock, the same length before, and the totals add up', () => {
  const start = HOUR * 3600, at = start + 1800;
  const data = { [S.hourKey(HOUR, 0)]: { c: { robux: 30, sessions: 6 }, m: {} } };
  const rows = { [S.hourKey(HOUR, 0)]: [{ from: start + 600, to: start + 660, c: { robux: 10, sessions: 2 } }, { from: start + 1500, to: start + 1560, c: { robux: 20, sessions: 4 } }] };
  const range = lastRange({ shards: 1 }, reader(data), (key) => rows[key] || [], { id: 'last', seconds: 900 }, at);
  assert.equal(range.size, 60, 'a minute a bin for 15 minutes');
  assert.equal(range.count, 15);
  near(range.index.robux[''], 20, 'only the 22:25 change in the last 15 minutes');
  near(range.prevIndex.robux[''], 10, 'and the 22:10 one in the 15 before');
  near(range.slots.reduce((sum, slot) => sum + (slot.c.sessions || 0), 0), 4, 'bins add up to the total');
  assert.equal(range.labels[0], '22:15');
  assert.equal(lastRange({ shards: 1 }, reader(data), () => [], { id: 'last', seconds: 30 * 3600 }, at).size, 1800, 'half hours for 30 hours');
  const long = lastRange({ shards: 1 }, reader(data), () => [], { id: 'last', seconds: 48 * 3600 }, at);
  assert.equal(long.size, 3600, 'hours for 48 hours');
  assert.ok(long.count <= 61);
});

test('dates: those days, and as many just before', () => {
  const data = { [S.dayKey(20780, 0)]: { c: { robux: 5 }, m: {} }, [S.dayKey(20777, 0)]: { c: { robux: 7 }, m: {} } };
  const range = datesRange({ shards: 1 }, reader(data), { from: 20779, to: 20781 });
  assert.equal(range.count, 3);
  assert.equal(range.index.robux[''], 5);
  assert.equal(range.prevIndex.robux[''], 7);
  assert.deepEqual(range.labels, ['Nov 22', 'Nov 23', 'Nov 24']);
});

test('the poller saves what each read of an hour added, every counter', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-minutes-'));
  const { openDatabase } = await import('../src/db.js');
  const db = openDatabase(path.join(dir, 'stats.db'));
  const minutes = openMinutes(path.join(dir, 'minutes.db'));
  const at = S.now();
  const key = S.hourKey(S.hourOf(at), 0);
  let value = { c: { robux: 5, sessions: 1, 'sessions|PC': 1 }, m: {} };
  const client = { getEntry: async (universe, store, entryKey) => (entryKey === key ? value : null), listKeys: async () => [], sortedMapItems: async () => [] };
  const game = { id: 'g', universeId: 1, store: 'S', liveMap: 'L', shards: 1 };
  const poller = createPoller({ games: [game], client, db, log: () => {}, minutes });
  await poller._internal.pollBuckets(game);
  value = { c: { robux: 12, sessions: 1, 'sessions|PC': 1 }, m: {} };
  await poller._internal.pollBuckets(game);
  const saved = minutes.rows('g', key);
  assert.equal(saved.length, 2);
  assert.deepEqual(saved[0].c, { robux: 5, sessions: 1 }, 'a bucket never read before: all of it, from the hour start');
  assert.deepEqual(saved[1].c, { robux: 7 }, 'then only what went up');
  assert.equal(saved[0].from, S.hourOf(at) * 3600);
  assert.deepEqual(counterDeltas({ a: 3 }, { a: 2, b: 1 }), { b: 1 }, 'a smaller count adds nothing');
  assert.deepEqual(plainCounters({ c: { a: 1, 'a|x': 1 } }), { a: 1 });
  minutes.prune(at + 1e6);
  assert.equal(minutes.rows('g', key).length, 0);
  minutes.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('views: picked ranges are built on asking, only for the games someone sees; the calendar', async () => {
  const { openDatabase } = await import('../src/db.js');
  const { buildViews, buildCustomViews, viewGate } = await import('../src/views.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-custom-'));
  const db = openDatabase(path.join(dir, 'stats.db'));
  const at = S.now(), today = S.dayOf(at);
  const games = [
    { id: 'a', name: 'A', universeId: 1, slot: 1, shards: 1 },
    { id: 'b', name: 'B', universeId: 2, slot: 2, shards: 1 },
  ];
  for (const game of games) {
    for (let day = today - 5; day <= today; day++) db.putEntry(game.id, S.dayKey(day, 0), { c: { dau: 10, robux: 2, new_users: day === today - 3 ? 12 : 1 }, m: {} }, at, false);
    db.putEntry(game.id, S.hourKey(S.hourOf(at), 0), { c: { sessions: 4, robux: 2 }, m: {} }, at, false);
    db.putEntry(game.id, S.DEFS_KEY, { Funnels: [] }, at, false);
    db.sourceOk(game.id, 'datastore', at);
    db.sourceOk(game.id, 'live', at);
  }
  db.putEntry('a', 'Markers', { Version: 3, List: [{ T: at - 86400, Kind: 'Update', Text: 'Version 3' }] }, at, false);
  db.addCcu('a', at - 100, 7, 1);

  const built = [];
  const custom = (range, allowed) => {
    built.push(allowed);
    return buildCustomViews(allowed ? games.filter((game) => allowed.includes(game.id)) : games, db, range, at, null);
  };
  const all = buildViews(games, db, at);
  const gate = viewGate(() => all, () => all, custom);
  const owner = { games: null }, member = { games: ['a'] };
  const dates = new URLSearchParams(`range=dates&from=${new Date((today - 2) * 86400000).toISOString().slice(0, 10)}&to=${new Date(today * 86400000).toISOString().slice(0, 10)}`);
  const page = JSON.parse(gate('/v1/games/a/overview', dates, owner).json);
  assert.match(page.widgets.find((widget) => widget.Type === 'Text').Text, /\(3 UTC days\)/);
  assert.equal(page.widgets.find((widget) => widget.Type === 'Tiles').Items.find((item) => item.Label === 'Robux spent').Value, 6);
  assert.deepEqual(built.at(-1), ['a'], 'one game page: only that game built');
  assert.equal(gate('/v1/games/b/overview', dates, member), null, 'not their game');
  const theirs = JSON.parse(gate('/v1/overview', dates, member).json);
  assert.deepEqual(theirs.games.map((game) => game.id), ['a'], 'totals only from their games');
  assert.equal(theirs.kpis.robux, 6);
  const last = JSON.parse(gate('/v1/games/a/overview', new URLSearchParams('range=last&seconds=600'), owner).json);
  const tiles = last.widgets.find((widget) => widget.Type === 'Tiles').Items;
  assert.ok(tiles.some((item) => item.Label === 'Joins') && !tiles.some((item) => item.Label === 'Players'), 'no players counted once over minutes');
  assert.equal(tiles.find((item) => item.Label === 'Peak online').Value, 7);
  const money = JSON.parse(gate('/v1/games/a/money', new URLSearchParams('range=last&seconds=600'), owner).json);
  assert.ok(!money.widgets.find((widget) => widget.Type === 'Tiles').Items.some((item) => item.Label === 'Conversion'));
  assert.equal(gate('/v1/games/a/live', new URLSearchParams('range=last&seconds=600'), owner), null, 'only the pages that have ranges');
  assert.equal(gate('/v1/overview', new URLSearchParams('range=last&seconds=1'), owner), null);

  const calendar = JSON.parse(all.get('/v1/calendar').json);
  assert.equal(calendar.today, today);
  assert.equal(calendar.first, today - 5);
  assert.equal(calendar.days.find((day) => day.Day === today).Players, 20, "both games' players");
  assert.deepEqual(calendar.updates.map((update) => [update.Game, update.Text, update.Day]), [['a', 'Version 3', S.dayOf(at - 86400)]]);
  assert.equal(calendar.releases.find((release) => release.Game === 'a').Released, today - 3, 'the first day with 10+ new players');
  assert.deepEqual(JSON.parse(all.get('/v1/games/b/calendar').json).updates, []);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a game\'s launch: created, released (first ads or first busy day, or set), ads started, days live', async () => {
  const { launchOf } = await import('../src/views.js');
  const at = HOUR * 3600, today = S.dayOf(at);
  const data = {};
  for (let day = today - 20; day <= today; day++) data[S.dayKey(day, 0)] = { c: { new_users: day >= today - 12 ? 40 : 2 }, m: {} };
  const promo = {};
  const db = {
    peer: () => ({ created: (today - 30) * 86400 + 5000 }),
    dayKeys: () => Object.keys(data),
    promo: (game, key) => promo[`${game}/${key}`] || null,
    firstAdHour: () => null,
  };
  const game = { id: 'g', universeId: 7, shards: 1 };
  let launch = launchOf(game, reader(data), db, at);
  assert.deepEqual([launch.Created, launch.Released, launch.ReleasedBy, launch.Ads, launch.Live], [today - 30, today - 12, 'players', null, 12]);
  promo['$ads/campaigns'] = { value: [{ universe: '7', start: (today - 15) * 86400 + 3600 }, { universe: '8', start: (today - 25) * 86400 }, { universe: '7', start: at + 86400 }] };
  launch = launchOf(game, reader(data), db, at);
  assert.deepEqual([launch.Released, launch.ReleasedBy, launch.Ads, launch.Live], [today - 15, 'ads', today - 15, 15], 'the first ad of this game, not a later one or another game\'s');
  db.firstAdHour = () => (today - 17) * 24 + 5;
  assert.equal(launchOf(game, reader(data), db, at).Ads, today - 17, 'an ad hour kept from before the campaigns listed');
  assert.equal(launchOf({ ...game, released: '2026-11-01' }, reader(data), db, at).Released, S.dayOf(Date.UTC(2026, 10, 1) / 1000), 'set in games.json wins');
  // Busy from the collector's first day and no ads: released before the stats began, not known
  for (let day = today - 20; day <= today; day++) data[S.dayKey(day, 0)].c.new_users = 40;
  const none = launchOf(game, reader(data), { ...db, promo: () => null, firstAdHour: () => null }, at);
  assert.deepEqual([none.Released, none.Live, none.FirstData], [null, null, today - 20]);
});
