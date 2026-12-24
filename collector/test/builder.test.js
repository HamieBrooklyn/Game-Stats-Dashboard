// The pages are built in a thread of their own (src/builder.js, build-worker.js), from a slim copy of the data
// (db.js), and late ad numbers are called that (ads.js).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as S from '../src/stats.js';
import { openDatabase, slimOf } from '../src/db.js';
import { createBuilder, createWorker } from '../src/builder.js';
import { parseCustom } from '../src/query.js';
import { lateSince } from '../src/ads.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bucket = (players) => ({ c: { dau: players, hau: players, robux: players * 2, 'dau|C=SE': players, 'robux#VIP|P=PC': 10 }, m: { ccu: players } });
const read = (view) => JSON.parse(view.json);

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-'));
  const file = path.join(dir, 'stats.db');
  const db = openDatabase(file);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, file, db };
}

test('memory and pages only get the numbers they use; the file keeps everything', (t) => {
  const { file, db } = temp(t);
  const whole = bucket(5), key = 'D20000_0';
  assert.deepEqual(slimOf(key, whole), { c: { dau: 5, hau: 5, robux: 10 }, m: { ccu: 5 } });
  assert.deepEqual(slimOf('C20000', { size: 3, 'size|C=SE': 2 }), { size: 3 });
  for (const [other, value] of [['Journeys', [{ N: 'a|b' }]], [key, null], ['$live', [1]]]) assert.equal(slimOf(other, value), value);
  db.putEntry('a', key, whole, 100, true);
  assert.deepEqual(db.entry('a', key).value.c, { dau: 5, hau: 5, robux: 10 });
  assert.deepEqual(JSON.parse(db.db.prepare('SELECT value FROM entries').get().value), whole);

  // One saved before there was a slim copy, or by an older version since
  const other = openDatabase(file);
  db.db.exec("UPDATE entries SET fetched_at = 200, value = json_set(value, '$.c.dau', 6)");
  assert.deepEqual([other.entry('a', key).value.c, other.entry('a', key).fetchedAt], [{ dau: 6, hau: 5, robux: 10 }, 200]);
  other.saveSlim();
  assert.deepEqual({ ...db.db.prepare('SELECT value, fetched_at FROM slim').get() }, { value: '{"c":{"dau":6,"hau":5,"robux":10},"m":{"ccu":5}}', fetched_at: 200 });
  assert.deepEqual([other.entryInfo('a', key).final, openInfo(file, 'a', key), db.entryInfo('a', 'D1_0')], [true, { fetchedAt: 200, final: true }, undefined]);

  // The other connection forgets what this one changed
  db.takeChanges();
  db.putEntry('a', key, bucket(9), 300, true);
  assert.equal(other.entry('a', key).value.c.dau, 6);
  other.forget(db.takeChanges());
  assert.equal(other.entry('a', key).value.c.dau, 9);
  assert.deepEqual(db.takeChanges().keys, []);
  other.close();
});
function openInfo(file, game, key) {
  const db = openDatabase(file);
  const info = db.entryInfo(game, key);
  db.close();
  return info;
}

test('the thread builds what the database says now, and a problem in one job stops nothing', async (t) => {
  const { dir, file, db } = temp(t);
  const logs = [];
  const at = S.now(), day = S.dayKey(S.dayOf(at), 0);
  const games = [{ id: 'mine', name: 'Mine', universeId: 1, slot: 1, shards: 1 }];
  const friends = [{ id: 'g5', name: 'Tower', universeId: 5, slot: 2, shards: 1, push: true, codes: [{ hash: 'secret-hash' }] }];
  const save = (id, players) => { db.putEntry(id, day, bucket(players), S.now(), false); db.putEntry(id, '$live', [], S.now(), false); for (const source of ['datastore', 'live']) db.sourceOk(id, source, S.now()); };
  save('mine', 3);
  save('g5', 7);
  const worker = createWorker({ file, db, log: (line) => logs.push(line) });
  t.after(() => worker.stop());
  const builder = createBuilder({ worker, games, friends, log: (line) => logs.push(line), gap: 10 });
  builder.start();
  const first = (await builder.allViews()).get('/v1/overview?range=7d');
  assert.deepEqual([read(first).games.map((game) => game.id), read(first).friends.map((game) => game.id)], [['mine'], ['g5']]);
  assert.ok(builder.builtAt() >= at);
  save('mine', 40);
  await builder.rebuildNow();
  const second = builder.allViews().get('/v1/overview?range=7d');
  assert.deepEqual([read(first).kpis.robux, read(second).kpis.robux], [6, 80]);

  await assert.rejects(worker.run('nothing', () => ({})), /not a function/);
  const theirs = await builder.someViews(['g5']);
  assert.ok(theirs.get('/v1/games/g5/live') && !theirs.get('/v1/games/mine/live') && !JSON.stringify([...theirs]).includes('secret-hash'));
  assert.ok(![...(await builder.someViews(['g5', 'mine'])).keys()].some((key) => key.startsWith('/v1/games/')), "single games' pages come from elsewhere");
  const range = parseCustom(new URLSearchParams('range=last&seconds=3600'));
  assert.ok((await builder.customViews(range, ['mine'])).get(`/v1/games/mine/overview?range=${range.key}`));
  await builder.backup(path.join(dir, 'backups'));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'backups')).map((name) => /^stats-[\d-]+\.db$/.test(name)), [true]);
});

test('a slow build shows the pages from before, and people go before the regular rebuild', async () => {
  const ran = [];
  const waiting = [];
  const worker = { run: (job, data, urgent) => new Promise((resolve, reject) => { ran.push([job, urgent]); waiting.push({ resolve: (name) => resolve(new Map([['page', name]])), reject }); }) };
  const friends = [{ id: 'g5' }];
  const builder = createBuilder({ worker, games: [], friends, log: () => {} });
  const first = builder.someViews(['g5']);
  assert.equal(builder.someViews(['g5']), first, 'built once for everyone who asks');
  waiting[0].resolve('old');
  assert.equal((await first).get('page'), 'old');
  assert.equal(builder.someViews(['g5']).get('page'), 'old', 'kept a few seconds, whatever changed');
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 10000;
    builder.touch('g5');
    const started = performance.now();
    assert.equal((await builder.someViews(['g5'])).get('page'), 'old');
    assert.ok(performance.now() - started < 2500);
    waiting[1].resolve('new');
    await sleep(5);
    assert.equal(builder.someViews(['g5']).get('page'), 'new');
    Date.now = () => realNow() + 10 * 60 * 1000;
    const late = builder.someViews(['g5']);
    waiting[2].reject(new Error('no'));
    await assert.rejects(late, /no/, 'nothing very old is shown as if it were now');
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(ran, Array.from({ length: 3 }, () => ['some', true]));
});

test("Roblox's ad numbers are called late when running ads suddenly have next to none", () => {
  const at = 1_790_000_000, hour = S.hourOf(at);
  const campaign = { status: 'ACTIVE', delivery: 'SERVING', reasons: [], ads: [{ id: '1' }] };
  const rows = (last) => Array.from({ length: 30 }, (_, back) => ({ ad: '1', hour: hour - back, impressions: back === 0 ? 5 : back <= last ? 40 : 3000 }));
  assert.equal(lateSince([campaign], rows(2), at), hour - 2);
  assert.equal(lateSince([campaign], rows(0), at), null, 'the hour still filling in says nothing');
  assert.equal(lateSince([{ ...campaign, status: 'PAUSED' }], rows(2), at), null, 'paused: nothing is right');
  assert.equal(lateSince([campaign], rows(29), at), null, 'always small');
});
