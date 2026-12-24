// The Audience page (ideal.js): who plays games like ours, who does the most, the rings they land in, and Roblox's
// engagement levels per source.

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { openDatabase } from '../src/db.js';
import { matchOf, signsOf, ringOf, buildRings, sampleDots, sourceDays, sourceCounts, createIdeal, audienceData, audienceWidgets, stepsOf, quantile, fitOf, fitReader } from '../src/ideal.js';
import { buildViews } from '../src/views.js';
import * as S from '../src/stats.js';

const tempDb = () => openDatabase(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ideal-test-')), 'stats.db'));
const GENRE = { l1: 'Simulation', l2: 'Physics Sim' };
const INFOS = {
  1: { name: 'Ragdoll A', genre1: 'Simulation', genre2: 'Physics Sim' },
  2: { name: 'Ragdoll B', genre1: 'Simulation', genre2: 'Physics Sim' },
  3: { name: 'Tycoon C', genre1: 'Simulation', genre2: 'Tycoon' },
  99: { name: 'Ours', genre1: 'Simulation', genre2: 'Physics Sim' },
};
const infoOf = (id) => INFOS[id] || null;
const block = (extra = {}) => ({ FirstJoinAt: 1, Sessions: 1, Days: 1, Playtime: 60, Spent: 0, Purchases: 0, Funnels: { Onboarding: { Joined: 1 } }, ...extra });

test('plays games like ours: favorites in our subgenre, ours left out', () => {
  assert.deepEqual(matchOf([1, 2, 3], 99, GENRE, infoOf), { match: 'strong', similar: 2, names: ['Ragdoll A', 'Ragdoll B'] });
  assert.equal(matchOf([1, 3, 99], 99, GENRE, infoOf).match, 'some', 'our own game doesn\'t count');
  assert.equal(matchOf([3], 99, GENRE, infoOf).match, 'none', 'same genre, other subgenre');
  assert.equal(matchOf([1, 1], 99, GENRE, infoOf).similar, 1, 'a game once');
  assert.equal(matchOf(null, 99, GENRE, infoOf).match, 'unknown', 'favorites not read');
  assert.equal(matchOf([1, 2], 99, null, infoOf).match, 'unknown', 'our genre not known');
});

test('does the most: four signs, and the rings', () => {
  assert.deepEqual(signsOf(block(), 3), { back: false, long: false, far: false, spends: false });
  assert.deepEqual(signsOf(block({ Days: 2, Playtime: 1800, Spent: 10, Funnels: { A: { a: 1, b: 2 }, B: { c: 3 } } }), 3), { back: true, long: true, far: true, spends: true });
  assert.equal(signsOf(block({ Purchases: 1 }), 3).spends, true);
  assert.equal(signsOf(block({ Funnels: { A: { a: 1, b: 2, c: 3 } } }), null).far, false, 'no funnels to go far in');
  assert.equal(stepsOf(block({ Funnels: { A: { a: 1 }, B: { b: 1, c: 2 } } })), 3);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.75), 4);
  assert.equal(ringOf('strong', 2), 'ideal');
  assert.equal(ringOf('strong', 1), 'core');
  assert.equal(ringOf('strong', 0), 'casual', 'likes the genre but did nothing in ours yet');
  assert.equal(ringOf('none', 2), 'core');
  assert.equal(ringOf('unknown', 4), 'core', 'can\'t be ideal without knowing their taste');
  assert.equal(ringOf('some', 1), 'casual');
});

test('how good a player is for us: time, Robux and closeness to the ideal player', () => {
  const taste = (match) => ({ match });
  const best = fitOf(block({ Days: 2, Playtime: 3 * 3600, Spent: 200, Funnels: { A: { a: 1, b: 2 } } }), taste('strong'), 2);
  assert.deepEqual(best, { Score: 100, Audience: 1, Ring: 'ideal', Match: 'strong' });
  assert.equal(fitOf(block({ Days: 9, Playtime: 90 * 3600, Spent: 9000, Funnels: { A: { a: 1, b: 2 } } }), taste('strong'), 2).Score, 100, 'never over 100');
  assert.deepEqual(fitOf({}, taste('unknown'), 2), { Score: 0, Audience: 0, Ring: 'casual', Match: 'unknown' }, 'a first visit with no save');
  const score = (extra, match = 'none') => fitOf(block(extra), taste(match), 5).Score;
  assert.ok(score({ Playtime: 1200 }) > score({ Playtime: 300 }), 'more time, bigger');
  assert.ok(score({ Spent: 100 }) > score({ Spent: 10 }), 'more Robux, bigger');
  assert.ok(score({}, 'strong') > score({}, 'some') && score({}, 'some') > score({}), 'closer taste, bigger');
  assert.equal(fitOf(block({ Days: 2, Playtime: 1800, Spent: 5 }), null, null).Audience, 1, "a friend's game: the signs alone, without going far");
});

test('the fit of a player online: from their save and favorites, none while the save is unread', () => {
  const saves = { 1: { read_at: 5, save: { found: true, block: block({ Days: 3 }) } }, 2: { read_at: 5, save: null }, 3: { read_at: 5, save: { found: false, block: null } }, 4: { read_at: 5, save: { found: true, block: null } } };
  const db = {
    promo: () => ({ value: { farSteps: 4 } }), peer: () => GENRE, favGame: infoOf,
    player: (game, id) => saves[id], favorites: (id) => (id === 1 ? { games: [1, 2] } : undefined),
  };
  const fit = fitReader({ id: 'g', universeId: 99 }, db);
  assert.equal(fit(1).Match, 'strong');
  assert.equal(fit(1).Ring, 'core');
  assert.equal(fit(2), null);
  assert.equal(fit(3).Score, 0, 'a first visit');
  assert.equal(fit(4), null, 'a save without our stats');
  assert.equal(fit(null), null, 'not looked up yet');
});

const row = (id, extra = {}, games = null, back = 1) => ({ user_id: id, back, save: JSON.stringify({ found: true, block: block(extra) }), seen_at: 1000, games: games ? JSON.stringify(games) : null, name: `user${id}`, display_name: `User ${id}` });

test('a game\'s rings: counts, the signs, who goes far, and a dot per player', () => {
  const game = { id: 'g', universeId: 99 };
  const rows = [
    row(1, { Days: 3, Playtime: 4000, Funnels: { A: { a: 1, b: 2, c: 3 } } }, [1, 2]), // ideal: match + back + long + far
    row(2, { Days: 3 }, [1, 2]), // core: match + 1 sign
    row(3, { Days: 3, Spent: 5 }, [3]), // core: 2 signs, no match
    row(4, {}, [1, 2], 0), // casual: match, nothing done
    row(5, {}, null, null), // casual: unknown
    { ...row(6), save: '{"found":false,"block":null}' }, // no stats block: left out
  ];
  const rings = buildRings(game, rows, { genre: GENRE, infoOf, unread: 4 });
  assert.equal(rings.total, 5);
  assert.deepEqual(rings.counts, { ideal: 1, core: 2, casual: 2 });
  assert.deepEqual(rings.match, { strong: 3, some: 0, none: 1, unknown: 1 });
  assert.equal(rings.doingMost, 2);
  assert.equal(rings.signs.back, 3);
  assert.equal(rings.signsCommitted.spends, 1);
  assert.equal(rings.farSteps, 2, 'the top quarter reached one step like everyone: going far takes more than the middle player');
  assert.equal(rings.signs.far, 1);
  assert.equal(rings.unread, 4);
  const first = rings.dots.find((dot) => dot.Id === 1);
  assert.equal(first.Ring, 'ideal');
  assert.equal(first.Sign, 'far', 'the rarest sign it shows places it');
  assert.deepEqual(first.Likes, ['Ragdoll A', 'Ragdoll B']);
  assert.equal(rings.dots.find((dot) => dot.Id === 3).Sign, 'spends');
  assert.equal(rings.dots.find((dot) => dot.Id === 4).Back, false);
  assert.equal(rings.dots.find((dot) => dot.Id === 5).Back, null);
});

test('many players: the picture samples each ring in proportion, keeping a few of every ring', () => {
  const dots = [
    ...Array.from({ length: 900 }, (_, i) => ({ Id: i, Ring: 'casual' })),
    ...Array.from({ length: 95 }, (_, i) => ({ Id: 1000 + i, Ring: 'core' })),
    ...Array.from({ length: 5 }, (_, i) => ({ Id: 2000 + i, Ring: 'ideal' })),
  ];
  const { dots: shown, sampled } = sampleDots(dots, 100);
  assert.equal(sampled, true);
  const count = (ring) => shown.filter((dot) => dot.Ring === ring).length;
  assert.equal(count('casual'), 90);
  assert.equal(count('core'), 10);
  assert.equal(count('ideal'), 5, 'every ideal player while there are few');
  assert.equal(sampleDots(dots.slice(0, 10), 100).sampled, false);
});

const series = (source, level, points) => ({ key: { FirstPlayAcquisitionSource: source, UserSegmentationEngagementLevel: level }, points });

test('Roblox\'s sources: per day and per window, unknown levels left out, other sources as other', () => {
  const day = 20000;
  const list = [
    series('SponsoredAds', 'Low', [{ t: day * 86400, value: 90 }, { t: (day + 1) * 86400, value: 80 }]),
    series('SponsoredAds', 'Medium', [{ t: day * 86400, value: 10 }]),
    series('HomeRecommendation', 'High', [{ t: day * 86400, value: 1 }]),
    series('Others', 'Low', [{ t: day * 86400, value: 5 }]),
    series('Notifications', 'Low', [{ t: day * 86400, value: 2 }]),
    series('SponsoredAds', 'RAQI_RESERVED_DIMENSION_VALUES_UNKNOWN', [{ t: day * 86400, value: 4 }]),
  ];
  const rows = sourceDays(list);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows[0], { day, source: 'ads', level: 'Low', users: 90 });
  assert.equal(rows.filter((entry) => entry.source === 'other').length, 2);
  const counts = sourceCounts(list);
  assert.deepEqual(counts.ads, { Low: 170, Medium: 10, High: 0 });
  assert.deepEqual(counts.other, { Low: 7, Medium: 0, High: 0 });
});

test('the reader saves the rings each day and Roblox\'s sources, and the page shows them', async () => {
  const db = tempDb();
  const game = { id: 'g', name: 'Game', universeId: 99, slot: 1 };
  const at = S.now();
  db.putPeer({ universe: 99, name: 'Game', l1: 'Simulation', l2: 'Physics Sim', own: true, playing: 1 }, at);
  for (const [id, info] of Object.entries(INFOS)) {
    db.putFavGame(Number(id), info.name, null, at);
    db.putFavGameInfo(Number(id), { l1: info.genre1, l2: info.genre2 }, at);
  }
  db.putUserName(1, 'one', 'One', at);
  db.touchPlayer('g', 1, at - 600, true, at);
  db.putPlayerSave('g', 1, { found: true, block: block({ Days: 2, Playtime: 4000 }), extra: [] }, at);
  db.putFavorites(1, [1, 2], at);
  db.touchPlayer('g', 2, at - 600, true, at);
  db.putPlayerSave('g', 2, { found: true, block: block(), extra: [] }, at);
  db.touchPlayer('g', 3, at - 600, true, at); // seen, save not read

  const today = S.dayOf(at);
  const asked = [];
  const client = {
    async series(universe, metric, granularity, from, to, breakdown) {
      asked.push({ granularity, from: from / 86400, to: to / 86400, breakdown });
      if (granularity === 'OneDay') {
        return Array.from({ length: 10 }, (_, i) => today - 12 + i).flatMap((day) => [
          series('SponsoredAds', 'Low', [{ t: day * 86400, value: 90 }]),
          series('SponsoredAds', 'Medium', [{ t: day * 86400, value: 10 }]),
          series('HomeRecommendation', 'Low', [{ t: day * 86400, value: 15 }]),
          series('HomeRecommendation', 'Medium', [{ t: day * 86400, value: 5 }]),
        ]);
      }
      return [series('SponsoredAds', 'Low', [{ t: from, value: 400 }]), series('SponsoredAds', 'Medium', [{ t: from, value: 40 }]), series('SponsoredAds', 'High', [{ t: from, value: 2 }]), series('HomeRecommendation', 'Medium', [{ t: from, value: 30 }]), series('HomeRecommendation', 'Low', [{ t: from, value: 70 }])];
    },
  };
  const ideal = createIdeal({ games: [game], db, log: () => {}, client });
  ideal.refreshRings();
  await ideal.refreshSources();

  const rings = db.promo('g', 'rings').value;
  assert.deepEqual(rings.counts, { ideal: 1, core: 0, casual: 1 });
  assert.equal(rings.unread, 1, 'the player whose save isn\'t read yet');
  assert.deepEqual(db.promo('g', 'ringDays').value[today], { ideal: 1, core: 0, casual: 1, total: 2, strong: 1, doingMost: 1 });
  const sources = db.promo('g', 'sources').value;
  assert.equal(sources.through, today - 3, 'Roblox\'s latest day');
  assert.deepEqual(asked.filter((entry) => entry.granularity === 'None').map((entry) => [entry.from, entry.to]),
    [[today - 9, today - 2], [today - 16, today - 9], [today - 32, today - 2], [today - 62, today - 32]], 'windows end with Roblox\'s latest day');
  assert.deepEqual(asked[0].breakdown, ['FirstPlayAcquisitionSource', 'UserSegmentationEngagementLevel']);

  // Ad spend over Roblox's days, for the cost per engaged player
  db.putAdHours('g', [{ ad: 'a', hour: (today - 3) * 24 + 5, impressions: 1000, clicks: 10, spend: 21 }]);
  const widgets = audienceWidgets([audienceData(game, db, at)]);
  assert.deepEqual(widgets.map((widget) => widget.Type), ['Rings', 'RingTrend', 'Sources', 'SourceTrend']);
  const [ringsWidget, trend, sourcesWidget, sourceTrend] = widgets;
  assert.equal(ringsWidget.Total, 2);
  assert.deepEqual(ringsWidget.Genre, { l1: 'Simulation', l2: 'Physics Sim' });
  assert.equal(trend.Labels.length, 1);
  const ads = sourcesWidget.Windows[7].Rows.find((entry) => entry.Source === 'ads');
  assert.equal(ads.Players, 442);
  assert.equal(ads.Engaged, 42);
  assert.equal(ads.Spend, 21);
  assert.equal(ads.CostPerEngaged, 0.5);
  assert.equal(ads.Shown, 1000);
  assert.equal(sourcesWidget.Windows[7].Rows[0].Source, 'home', 'Home first');
  assert.equal(sourceTrend.Labels.length, 4, '10 days, a point once 7 are in');
  assert.equal(sourceTrend.Series.find((entry) => entry.Source === 'ads').Values[0], 0.1);

  // The views: each game's page and every game's
  const views = buildViews([game], db, at);
  assert.ok(views.get('/v1/games/g/audience').body || views.get('/v1/games/g/audience'));
  assert.ok(views.get('/v1/audience'));
});
