// Trends: titles into words, themes and formulas, growth that isn't fooled by games found later, and the reading of it all
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formulasOf, groupGames, growth, hasAll, lineGrowth, plainTitle, queryStems, series, summary, themesOf, together, wordsOf } from '../src/words.js';
import { createTrends, parseFeed } from '../src/trendcore.js';

const DAY = 86400;
const line = (...values) => [...values, ...Array(31 - values.length).fill(null)];
const game = (name, avg, { created = 500, now = avg[0], universe = 1 } = {}) => ({ universe, name, created, now, avg });

test('titles', () => {
  assert.equal(plainTitle('[🎄UPD] Grow a Garden 🌶️ (BETA)'), 'Grow a Garden 🌶️');
  assert.equal(plainTitle('[NEW]'), '[NEW]');
  assert.deepEqual([...wordsOf("[UPD] Break Ice For Animals 🦣").keys()], ['break', 'ice', 'animal']);
  assert.deepEqual([...wordsOf('Bakeries & Boxes: Glass Bus 99').keys()], ['bakery', 'box', 'glass', 'bus']);
  assert.deepEqual(formulasOf('Steal a Brainrot'), ['Steal a …']);
  assert.deepEqual(formulasOf('[🎄] Break Ice for Animals'), ['… for Animals']);
  assert.deepEqual(formulasOf('+1 Speed Every Second'), ['+1 …']);
  assert.deepEqual(formulasOf('Pizza Tycoon 🍕'), ['… Tycoon']);
  assert.ok(themesOf('Hatch Eggs').includes('Eggs and hatching'));
  assert.ok(hasAll('[X] Capybaras VS Plants', queryStems('Capybara')));
  assert.ok(!hasAll('Carpet Tycoon', queryStems('car')));
});

test('growth counts only games measured at both ends, and new games from nothing', () => {
  const old = game('Egg A', line(200, 0, 0, 0, 0, 0, 0, 100));
  const foundToday = game('Egg B', line(900)); // was there before, but nobody was counting
  assert.equal(growth([old, foundToday], 7), null); // most of today's players can't be compared
  const small = game('Egg B', line(50));
  assert.equal(growth([old, small], 7).pct, 1);
  const madeThisWeek = game('Egg C', line(300), { created: 3 });
  assert.equal(growth([old, madeThisWeek], 7).pct, 4);
  assert.deepEqual(growth([madeThisWeek], 7), { pct: null, fresh: true });
  assert.equal(growth([], 7), null);
  const lined = series([old, small], 250);
  assert.equal(lined.length, 31);
  assert.deepEqual([lined.at(-1), lined.at(-8)], [250, 125]); // the line and the percentage agree
  const one = summary([old, small]);
  assert.deepEqual([one.players, one.games, one.top.share], [250, 2, 0.8]);
});

test('daily lines and several sources together', () => {
  assert.equal(lineGrowth([...Array(7).fill(10), ...Array(7).fill(15)], 7).pct, 0.5);
  assert.equal(lineGrowth([1, 2, 3], 7), null);
  assert.equal(lineGrowth([...Array(7).fill(0), ...Array(7).fill(15)], 7).fresh, true);
  assert.ok(Math.abs(together([{ pct: 1 }, { pct: -0.5 }, null]).pct) < 1e-9);
  assert.equal(together([null]), null);
  assert.equal(groupGames([game('Eggs', line(5)), game('Egg', line(50))]).label('egg'), 'egg');
});

test("Google's feed", () => {
  const items = parseFeed('<rss><item><title>a &amp; b</title><ht:approx_traffic>200+</ht:approx_traffic><pubDate>Sat, 26 Dec 2026 06:50:00 -0800</pubDate><ht:news_item><ht:news_item_title><![CDATA[News]]></ht:news_item_title></ht:news_item></item></rss>');
  assert.deepEqual(items, [{ title: 'a & b', traffic: '200+', at: 1798296600, news: 'News' }]);
});

test('reading, building, looking up; and leaving Google alone after a no', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trends-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let at = 1798300800, factor = 1, google = 200, googleAsked = 0;
  const titles = { 11: 'Hatch an Egg', 12: 'Egg Tycoon', 13: 'Eggs for Dragons', 14: 'Old Obby' };
  const answers = {
    '/explore-api/v1/get-sorts': () => ({ sorts: [{ sortId: 'top', sortDisplayName: 'Top', games: [11, 12, 13].map((id) => ({ universeId: id, name: titles[id], playerCount: 1000 * factor, rootPlaceId: id })) }] }),
    '/v1/games': (url) => ({ data: url.searchParams.get('universeIds').split(',').map((id) => ({ id: Number(id), name: titles[id], created: '2020-01-01T00:00:00Z', playing: 7, visits: 9, genre_l1: 'Simulation', genre_l2: 'Tycoon' })) }),
    '/v1/games/icons': () => ({ data: [] }),
    '/search-api/omni-search': () => ({ searchResults: [{ contents: [{ universeId: 20, name: 'Egg Hunt', playerCount: 5 }, { universeId: 21, name: 'Unrelated', playerCount: 50 }] }] }),
    '/w/api.php': () => ({ query: { search: [{ title: 'Egg' }] } }),
    '/trends/': () => ({}), '/trends/api/explore': () => { googleAsked++; return ")]}'\n" + JSON.stringify({ widgets: [{ id: 'TIMESERIES', token: 't', request: {} }] }); },
    '/trends/api/widgetdata/multiline': () => ")]}',\n" + JSON.stringify({ default: { timelineData: Array.from({ length: 60 }, (_, index) => ({ time: String(at - (60 - index) * DAY), value: [index < 53 ? 10 : 20], ...(index === 59 ? { isPartial: true } : {}) })) } }),
  };
  const fetcher = async (input) => {
    const url = new URL(input);
    const make = answers[url.pathname] || (url.pathname.startsWith('/api/rest_v1') ? () => ({ items: [] }) : null);
    const status = url.host === 'trends.google.com' ? google : make ? 200 : 404;
    const body = status === 200 && make ? make(url) : '';
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  const trends = createTrends({ file: path.join(dir, 'trends.db'), fetcher, now: () => at, wait: async () => {} });
  t.after(() => trends.close());
  for (let hour = 0; hour < 9 * 24; hour++) { factor = hour < 8 * 24 ? 1 : 2; await trends.hourly(); at += 3600; } // eight days level, then double
  const page = trends.build().all;
  const egg = page.words.find((row) => row.key === 'egg');
  assert.deepEqual([egg.games, egg.players, egg.week.pct, egg.month], [3, 6000, 1, null]);
  assert.equal(page.words.some((row) => row.key === 'dragon'), false); // one game's name isn't a trend
  const word = await trends.lookup('Eggs');
  assert.deepEqual([word.roblox.games, word.games.length, word.sources.youtube.week.pct > 0.5], [3, 4, true]);
  assert.ok(word.games.every((row) => /egg/i.test(row.name)));
  google = 429;
  assert.match((await trends.lookup('dragon')).sources.web.error, /isn't answering/);
  const before = googleAsked;
  await trends.lookup('obby');
  assert.equal(googleAsked, before); // it said no: not asked again for an hour
  assert.equal((await trends.lookup('eggs')).sources.youtube.line.length, 59); // and what's known is still shown
  await assert.rejects(trends.lookup('   '), /Type a word/);
  assert.equal((await trends.gameInfo([11]))[0].playing, 7);
});
