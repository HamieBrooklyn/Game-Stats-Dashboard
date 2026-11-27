// "Since update": the range from a game's latest update marker to now, in hours under a day, else in days
// (at most 30), with the same length just before it to compare; and its pages on the dashboard.

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import * as S from '../src/stats.js';
import { lastUpdate, rangeSpec, loadRange, overviewTab, funnelsTab, sinceNote } from '../src/query.js';

const AT = 1795818601; // 2026-11-27 22:30 UTC
const reader = (data) => (key) => data[key];
const markers = (...list) => ({ Markers: { Version: 9, List: list } });

test('since update: the newest Update marker, never a note or a future time', () => {
  const read = reader(markers({ T: AT - 7200, Kind: 'Update', Text: 'Version 8' }, { T: AT - 60, Kind: 'Note', Text: 'Sale' }, { T: AT - 3600, Kind: 'Update', Text: 'Version 9' }));
  assert.deepEqual(lastUpdate(read, AT), { at: AT - 3600, text: 'Version 9' });
  assert.equal(lastUpdate(reader({}), AT), null);
  assert.equal(lastUpdate(reader({ Markers: 'junk' }), AT), null);
  assert.equal(lastUpdate(reader(markers({ T: AT + 500, Kind: 'Update', Text: 'Version 10' })), AT).at, AT, 'a clock ahead of ours is now');
});

test('since update: hours under a day, from the update hour; days after that; at most 30 days', () => {
  const hours = rangeSpec(S.SINCE_UPDATE, reader(markers({ T: AT - 2 * 3600, Kind: 'Update', Text: 'v' })), AT);
  assert.equal(hours.unit, 'Hour');
  assert.equal(hours.count, 3, 'the update hour, the one after and this one');
  const almostDay = rangeSpec(S.SINCE_UPDATE, reader(markers({ T: AT - 86399, Kind: 'Update', Text: 'v' })), AT);
  assert.ok(almostDay.count <= 25, 'the hour gaps count players once over at most 25 hours');
  const days = rangeSpec(S.SINCE_UPDATE, reader(markers({ T: AT - 3 * 86400, Kind: 'Update', Text: 'v' })), AT);
  assert.deepEqual([days.unit, days.count, days.capped], ['Day', 4, false]);
  const old = rangeSpec(S.SINCE_UPDATE, reader(markers({ T: AT - 90 * 86400, Kind: 'Update', Text: 'v' })), AT);
  assert.deepEqual([old.unit, old.count, old.capped], ['Day', 30, true]);
  const none = rangeSpec(S.SINCE_UPDATE, reader({}), AT);
  assert.deepEqual([none.unit, none.count, none.noUpdate], ['Day', 30, true]);
  assert.equal(rangeSpec('7d', reader(markers({ T: AT - 60, Kind: 'Update', Text: 'v' })), AT).count, 7, 'other ranges ignore updates');
});

test('since update: counts only from the update, against the same time before it', () => {
  const hour = S.hourOf(AT);
  const data = {
    ...markers({ T: (hour - 1) * 3600 + 600, Kind: 'Update', Text: 'Version 9' }),
    [S.hourKey(hour, 0)]: { c: { robux: 10, hau: 2, 'hau_gap#new': 2, new_users: 2 }, m: {} },
    [S.hourKey(hour - 1, 0)]: { c: { robux: 5, hau: 1, 'hau_gap#old': 1 }, m: {} },
    [S.hourKey(hour - 2, 0)]: { c: { robux: 100 }, m: {} }, // before the update: the period before
    [S.hourKey(hour - 5, 0)]: { c: { robux: 1000 }, m: {} }, // older than both
  };
  const game = { shards: 1 };
  const range = loadRange(game, reader(data), S.SINCE_UPDATE, '', AT);
  assert.equal(range.count, 2);
  assert.equal(range.index.robux[''], 15);
  assert.equal(range.prevIndex.robux[''], 100);
  const overview = overviewTab(game, reader(data), S.SINCE_UPDATE, AT, range);
  assert.equal(overview.totals.players, 3);
  const robux = overview.widgets[0].Items.find((item) => item.Label === 'Robux spent');
  assert.deepEqual([robux.Value, robux.Prev], [15, 100]);
  assert.deepEqual(overview.widgets[1].Markers.map((marker) => marker.Text), ['Version 9'], 'the update on the chart');
  assert.match(sinceNote(range).Text, /^Since Version 9 went live on Nov 27, 21:10 UTC\. Counted by the hour from 21:00 UTC/);
  assert.ok(funnelsTab(game, reader(data), S.SINCE_UPDATE, AT, range).widgets.length);
});

test('views: every page has "since update", saying which update', async () => {
  const { openDatabase } = await import('../src/db.js');
  const { buildViews } = await import('../src/views.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-since-'));
  const db = openDatabase(path.join(dir, 'stats.db'));
  const at = S.now();
  const games = [
    { id: 'a', name: 'A', universeId: 1, slot: 1, shards: 1 },
    { id: 'b', name: 'B', universeId: 2, slot: 2, shards: 1 },
  ];
  for (const game of games) {
    db.putEntry(game.id, S.dayKey(S.dayOf(at), 0), { c: { dau: 10, robux: 49, purchases: 1, 'purchases#Pack': 1, 'robux#Pack': 49 }, m: {} }, at, false);
    db.putEntry(game.id, S.hourKey(S.hourOf(at), 0), { c: { hau: 4, 'hau_gap#new': 4, robux: 20 }, m: {} }, at, false);
    db.putEntry(game.id, S.DEFS_KEY, { Funnels: [] }, at, false);
    db.sourceOk(game.id, 'datastore', at);
    db.sourceOk(game.id, 'live', at);
  }
  db.putEntry('a', 'Markers', { Version: 3, List: [{ T: at - 60, Kind: 'Update', Text: 'Version 3' }] }, at, false);
  const views = buildViews(games, db, at);
  for (const tab of ['overview', 'funnels', 'money']) {
    const page = JSON.parse(views.get(`/v1/games/a/${tab}?range=update`).json);
    assert.ok(page.widgets.some((widget) => widget.Type === 'Text' && widget.Text.startsWith('Since Version 3')), tab);
  }
  const noUpdate = JSON.parse(views.get('/v1/games/b/overview?range=update').json);
  assert.ok(noUpdate.widgets.some((widget) => widget.Type === 'Text' && /hasn't recorded an update/.test(widget.Text)));
  const all = JSON.parse(views.get('/v1/overview?range=update').json);
  assert.deepEqual(all.games.map((game) => game.since?.text ?? null), ['Version 3', null]);
  assert.equal(all.kpis.robux, 20 + 49, "each game's own period: A this hour, B the last 30 days");
  const money = JSON.parse(views.get('/v1/money?range=update').json);
  assert.ok(!money.widgets.some((widget) => widget.Type === 'Line'), 'no shared timeline across different periods');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
