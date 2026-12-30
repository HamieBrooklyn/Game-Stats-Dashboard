// What the games earn in real money: the days counted, the forecast, the exchange rates, each person's settings
// (earnings.js, fx.js), and the sums the page makes of them (site/assets/earncalc.js).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as S from '../src/stats.js';
import { openDatabase } from '../src/db.js';
import { buildViews } from '../src/views.js';
import { createServer } from '../src/server.js';
import { AHEAD, RATES, SETTINGS, earningsView, forecastDays, saveSettings, settingsOf, spreadOf } from '../src/earnings.js';
import { createFx, parseRates } from '../src/fx.js';
import { comingIn, columnsOf, doubt, moneyOf, perDollar, periodOf, periodSums, reaches, soldIn, steadiness, steadyWord, until } from '../../site/assets/earncalc.js';

const TODAY = 20800, AT = TODAY * 86400 + 43200; // noon
const sum = (values) => values.reduce((a, b) => a + b, 0);
const near = (value, wanted, by = 1e-6) => assert.ok(Math.abs(value - wanted) <= by, `${value} is near ${wanted}`);
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'earnings-'));
  const db = openDatabase(path.join(dir, 'stats.db'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}
const sold = (robux, us) => ({ c: { dau: 10, robux, 'robux#VIP': robux, ...(us === undefined ? {} : { 'robux|country=US': us, 'robux|country=SE': robux - us, 'robux|platform=PC': robux }) }, m: {} });
const game = (id, more = {}) => ({ id, name: id, slot: 1, shards: 1, universeId: 1, ...more });

test('every day since the first sale, with the part from the US, over every shard', (t) => {
  const db = temp(t);
  db.putEntry('a', S.dayKey(TODAY - 12, 0), sold(0), AT, true);
  for (let day = TODAY - 10; day <= TODAY; day++) db.putEntry('a', S.dayKey(day, 0), sold(100, 60), AT, true);
  db.putEntry('a', S.dayKey(TODAY, 1), sold(50, 10), AT, true);
  db.putEntry('b', S.dayKey(TODAY - 1, 0), sold(7), AT, true);
  const view = earningsView([game('a', { shards: 2 }), game('b'), game('none'), game('off', { universeId: null })], db, AT);
  assert.equal(view.first, TODAY - 10, 'days before anything was sold are left out');
  assert.equal(view.robux.length, 11);
  assert.deepEqual([view.robux[0], view.us[0]], [100, 60]);
  assert.deepEqual([view.robux[9], view.us[9]], [107, 60]);
  assert.deepEqual([view.robux[10], view.us[10]], [150, 70]);
  assert.deepEqual(view.games.map((entry) => [entry.id, entry.all]), [['a', [1150, 670]], ['b', [7, 0]]]);
  assert.equal(view.usKnown, true);
  // A bucket that changed is read again
  db.putEntry('a', S.dayKey(TODAY, 1), sold(80, 10), AT + 60, false);
  assert.equal(earningsView([game('a')], db, AT).robux[10], 180);
});

test('no prediction before a week of sales, nor from nothing', (t) => {
  const db = temp(t);
  assert.equal(earningsView([game('a')], db, AT).first, null);
  for (let day = TODAY - 6; day <= TODAY; day++) db.putEntry('a', S.dayKey(day, 0), sold(100), AT, true);
  const view = earningsView([game('a')], db, AT);
  assert.equal(view.next, null);
  assert.equal(view.usKnown, false, "a game that doesn't say where it sells");
  db.putEntry('a', S.dayKey(TODAY - 7, 0), sold(100), AT, true);
  assert.equal(earningsView([game('a')], db, AT).next.robux.length, AHEAD);
});

test('the forecast: steady stays, weekends show, a dead game stays dead, and the total is the games together', (t) => {
  near(sum(forecastDays(Array(60).fill(100), 0, 30)), 3000, 1e-6);
  const weekly = Array.from({ length: 70 }, (_, index) => (index % 7 < 2 ? 200 : 100));
  const next = forecastDays(weekly, 0, 14);
  assert.ok(next[0] > next[3] * 1.5 && next[7] > next[4] * 1.5, 'the two good weekdays come back');
  near(sum(next.slice(0, 7)), 900, 100);
  const dead = forecastDays([...Array(30).fill(1000), 90, 60, 20, 5, 5, 5, 5], 0, 30);
  assert.ok(sum(dead) < 5000, `not expected back: ${sum(dead)}`);
  assert.ok(forecastDays([...Array(30).fill(100), 1000, 1000, 1000], 0, 60)[59] < 600, 'a hit fades towards the weeks before it');

  const db = temp(t);
  for (let day = TODAY - 40; day <= TODAY; day++) { db.putEntry('a', S.dayKey(day, 0), sold(100 + (day % 7) * 20, 50), AT, true); db.putEntry('b', S.dayKey(day, 0), sold(30, 0), AT, true); }
  const view = earningsView([game('a'), game('b')], db, AT);
  near(view.next.robux.slice(0, 30).reduce((a, b) => a + b, 0), view.games[0].next[0] + view.games[1].next[0], 20);
});

test('how sure it is comes from its own past', () => {
  const steady = spreadOf([{ first: 0, values: Array(200).fill(100) }]);
  const wild = spreadOf([{ first: 0, values: Array.from({ length: 200 }, (_, index) => (Math.floor(index / 9) % 2 ? 2000 : 60)) }]);
  assert.ok(steady[1].Off < 0.35 && wild[1].Off > 0.9, `${steady[1].Off} and ${wild[1].Off}`);
  for (const list of [steady, wild]) for (let index = 2; index < list.length; index++) assert.ok(list[index].Off >= list[index - 1].Off, 'never surer further ahead');
  assert.equal(steady.at(-1).Tries, 0);
});

// A view as the collector sends it: 100 Robux a day for 40 days, 60 of them from the US
const view = {
  today: TODAY, first: TODAY - 40, robux: Array(41).fill(100), us: Array(41).fill(60), rates: { ...RATES, share: 0.7 },
  next: { robux: Array(AHEAD).fill(100), usShare: 0.6, spread: [[1, 0.5], [7, 0.5], [14, 0.6], [30, 0.8], [90, 1], [365, 1.2]].map(([Days, Off]) => ({ Days, Off, Tries: 9 })) },
};

test('Robux into money: the rates, the 18+ part, the share and both taxes', () => {
  const terms = { rates: view.rates, settings: { ...SETTINGS }, rate: 10 };
  const plain = moneyOf([100000, 60000], terms);
  assert.equal(plain.earned, 70000);
  near(plain.left, 70000 * 0.0038 * 10);
  near(moneyOf([RATES.least / 0.7, 0], { ...terms, rate: 1 }).left, 114, 1e-6); // Roblox's own example: 30,000 is $114
  const all = moneyOf([100000, 60000], { ...terms, settings: { ...SETTINGS, share: 50, adult: 50, usTax: 10, homeTax: 30 } });
  const us = 0.7 * (30000 * 0.0038 + 30000 * 0.0054) * 10, rest = 0.7 * 40000 * 0.0038 * 10;
  near(all.paid, us + rest);
  near(all.usTax, us * 0.5 * 0.1);
  near(all.homeTax, ((us + rest) * 0.5 - us * 0.05) * 0.3);
  near(all.left, ((us + rest) * 0.5 - us * 0.05) * 0.7);
  near(moneyOf([200, 120], { ...terms, settings: { ...SETTINGS, adult: 30 } }).left, 2 * moneyOf([100, 60], { ...terms, settings: { ...SETTINGS, adult: 30 } }).left);
});

test('periods: weeks from Monday, months and years, what was sold and what is still to come', () => {
  const dayOf = (text) => Date.parse(`${text}T00:00:00Z`) / 86400000;
  assert.deepEqual(periodOf('week', dayOf('2026-12-30')), [dayOf('2026-12-28'), dayOf('2027-01-04')]);
  assert.deepEqual(periodOf('week', dayOf('2026-12-28'))[0], dayOf('2026-12-28'));
  assert.deepEqual(periodOf('month', dayOf('2026-12-30')), [dayOf('2026-12-01'), dayOf('2027-01-01')]);
  assert.deepEqual(periodOf('year', dayOf('2026-12-30')), [dayOf('2026-01-01'), dayOf('2027-01-01')]);
  assert.deepEqual(soldIn(view, TODAY - 100, TODAY - 38), [200, 120]);
  assert.deepEqual(comingIn(view, TODAY, TODAY + 2, AT), [150, 90], 'half of today is over');
  assert.deepEqual(comingIn(view, TODAY - 5, TODAY, AT), [0, 0]);
  assert.deepEqual(comingIn(view, TODAY, TODAY + 3, AT + 86400), [150, 90], 'a page left open past midnight');
  const day = periodSums(view, 'day', TODAY, AT);
  assert.deepEqual([day.sold, day.coming], [[100, 60], [50, 30]]);
  assert.ok(day.low[0] > 100 && day.low[0] < 150 && day.high[0] > 150, "what's sold is sure, only the rest isn't");
  for (const unit of ['day', 'week', 'month']) {
    const columns = columnsOf(view, unit, AT);
    assert.equal(columns.filter((column) => column.now).length, 1);
    columns.forEach((column, index) => { if (index) assert.equal(column.from, columns[index - 1].to); });
    assert.ok(columns[0].to > view.first, 'nothing from before the first sale');
    assert.ok(columns.at(-1).ahead && columns.at(-1).sold[0] === 0);
  }
  assert.ok(columnsOf({ ...view, next: null }, 'week', AT).at(-1).now, 'nothing ahead without a forecast');
});

test('by a day, and by an amount', () => {
  const { sum: total, low, high } = until(view, TODAY + 29, AT);
  assert.equal(total[0], 2950);
  near(doubt(view, 30), Math.exp(1.28 * 0.8), 1e-9);
  near(low[0], 2950 / doubt(view, 30), 1e-6);
  near(high[0], 2950 * doubt(view, 30), 1e-6);
  assert.ok(doubt(view, 7) < doubt(view, 10) && doubt(view, 10) < doubt(view, 14));
  assert.equal(doubt(view, 1000), doubt(view, 365));
  const worth = ([robux]) => robux;
  const days = reaches(view, 950, worth, AT);
  assert.equal(days.likely, TODAY + 9);
  assert.ok(days.early < days.likely && days.late > days.likely);
  assert.deepEqual(reaches(view, 1e9, worth, AT), { likely: null, early: null, late: null });
});

test('how steady: the same every day is 100, a swing is seen at its own length, and too little history is a guess', () => {
  const of = (robux, off = 0) => steadiness({ ...view, first: TODAY - robux.length + 1, robux, us: robux.map(() => 0), next: { ...view.next, spread: view.next.spread.map((entry) => ({ ...entry, Off: off })) } });
  const same = of(Array(800).fill(1000));
  assert.deepEqual([same.score, same.week, same.rows.map((row) => row.score)], [100, 1, [100, 100, 100, 100]]);
  assert.deepEqual(same.rows.map((row) => [row.unit, row.usual[0], row.tries]), [['day', 1000, 30], ['week', 7000, 12], ['month', 30000, 11], ['year', 365000, 2]]);
  // Every other day nothing much: days swing, weeks and longer hardly do
  const daily = of(Array.from({ length: 400 }, (_, index) => (index % 2 ? 1900 : 100)));
  assert.ok(daily.rows[0].score < 40 && daily.rows[1].score > 85 && daily.rows[2].score > 95, JSON.stringify(daily.rows.map((row) => row.score)));
  // Months that double and halve: steady from day to day this month, not from month to month
  const monthly = of(Array.from({ length: 401 }, (_, index) => (Math.floor((400 - index - 1) / 30) % 2 ? 4000 : 1000)));
  assert.ok(monthly.rows[0].score === 100 && monthly.rows[2].score < 55, JSON.stringify(monthly.rows.map((row) => row.score)));
  // Today isn't over, so it doesn't count
  assert.equal(of([...Array(60).fill(1000), 3]).score, 100);
  const short = of(Array(31).fill(1000), 1);
  assert.deepEqual(short.rows.map((row) => row.tries), [30, 4, 0, 0]);
  near(short.rows[3].times, Math.exp(1.28), 1e-9);
  assert.ok(short.rows[0].score > short.rows[1].score && short.rows[1].score > short.rows[2].score, 'less to go by is less sure');
  assert.equal(steadiness({ ...view, next: null }), null);
  assert.equal(of(Array(14).fill(1000)), null);
  assert.equal(of([5000, ...Array(60).fill(0)]), null);
  assert.deepEqual([100, 80, 79, 65, 64, 45, 44, 0].map(steadyWord), ['Steady', 'Steady', 'Fairly steady', 'Fairly steady', 'Up and down', 'Up and down', 'Very uneven', 'Very uneven']);
});

const XML = `<Cube><Cube time='2026-12-30'><Cube currency='USD' rate='1.0597'/><Cube currency='SEK' rate='11.2325'/><Cube currency='DKK' rate='7.4758'/></Cube></Cube>`;
test("exchange rates: the central bank's, kept when it's away", async (t) => {
  const db = temp(t), fx = parseRates(XML);
  assert.deepEqual(fx, { date: '2026-12-30', perEuro: { EUR: 1, USD: 1.0597, SEK: 11.2325, DKK: 7.4758 } });
  assert.throws(() => parseRates('<html>closed</html>'));
  assert.equal(perDollar(fx, 'USD'), 1);
  near(perDollar(fx, 'EUR'), 1 / 1.0597);
  near(perDollar(fx, 'SEK'), 11.2325 / 1.0597);
  assert.equal(perDollar(fx, 'NOK'), null);
  assert.equal(perDollar(null, 'SEK'), null);
  let changes = 0, away = false;
  const said = [], rates = createFx({ db, log: (text) => said.push(text), onChange: () => changes++, read: async () => { if (away) throw new Error('away'); return fx; } });
  await rates._internal.refresh();
  rates.stop();
  await rates._internal.refresh();
  away = true;
  await rates._internal.refresh();
  assert.equal(changes, 1);
  assert.deepEqual(said, ['exchange rates: away']);
  assert.deepEqual(earningsView([], db, AT).fx, fx);
});

test('settings are each person’s own, and only what they can be', (t) => {
  const db = temp(t);
  assert.deepEqual(settingsOf(db, '7'), SETTINGS);
  saveSettings(db, '7', { currency: 'SEK', homeTax: 30 });
  assert.deepEqual(saveSettings(db, '7', { goal: 5000 }), { ...SETTINGS, currency: 'SEK', homeTax: 30, goal: 5000 });
  assert.deepEqual(settingsOf(db, '8'), SETTINGS);
  for (const wrong of [{ currency: '<b>' }, { usTax: 31 }, { share: -1 }, { homeTax: '30' }, { pay: 'cash' }, { goal: 0 }, { other: 1 }, { __proto__: null, constructor: 1 }]) assert.throws(() => saveSettings(db, '7', wrong));
  assert.equal(settingsOf(db, '7').currency, 'SEK');
  db.putSetting('earnings:7', 'broken');
  assert.deepEqual(settingsOf(db, '7'), SETTINGS);
});

test('the pages: only counted games in the total, and settings over the API', async (t) => {
  const db = temp(t);
  for (const id of ['a', 'b', 'a-dev']) for (let day = TODAY - 10; day <= TODAY; day++) db.putEntry(id, S.dayKey(day, 0), sold(100, 60), AT, true);
  const views = buildViews([game('a'), game('b', { cached: true }), game('a-dev', { devOf: 'a' })], db, AT);
  assert.equal(JSON.parse(views.get('/v1/earnings').json).robux[0], 100);
  assert.equal(JSON.parse(views.get('/v1/games/b/earnings').json).robux[0], 100);
  assert.equal(views.get('/v1/earnings').etag, buildViews([game('a'), game('b', { cached: true })], db, AT + 60).get('/v1/earnings').etag, 'the same until something sells');

  const secret = 'a-long-enough-secret-for-tests-123';
  const server = createServer({ secret, allowedOrigins: [], getView: () => null, health: () => ({ ok: true }), log: () => {}, earnings: { get: (id) => settingsOf(db, id), save: (id, change) => saveSettings(db, id, change) } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/v1/`;
  assert.equal((await fetch(`${url}earnings/settings`)).status, 401);
  const post = (route, body, headers = {}) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const { token } = await (await post('session', { secret })).json(), signed = { Authorization: `Bearer ${token}` };
  assert.equal((await (await post('earnings/settings', { currency: 'DKK' }, signed)).json()).currency, 'DKK');
  assert.equal((await post('earnings/settings', { currency: 5 }, signed)).status, 400);
  const kept = await fetch(`${url}earnings/settings`, { headers: signed }), same = { ...signed, 'If-None-Match': kept.headers.get('etag') };
  assert.equal((await kept.json()).currency, 'DKK');
  assert.equal((await fetch(`${url}earnings/settings`, { headers: same })).status, 304, 'the apps keep it, so the page is there at once');
  await post('earnings/settings', { currency: 'SEK' }, signed);
  assert.equal((await fetch(`${url}earnings/settings`, { headers: same })).status, 200);
});
