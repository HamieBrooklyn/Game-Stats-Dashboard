// Ads Manager and Home (ads.js, home.js): read from a fake Roblox, kept per hour, and the pages' numbers.

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { openDatabase } from '../src/db.js';
import { createAds, adsData, adsWidgets, hourRows, playsPerClick, campaignOf } from '../src/ads.js';
import { createHome, homeData, homeWidgets, pushOf, thumbsOf } from '../src/home.js';
import { seriesOf } from '../src/analytics.js';
import { buildViews } from '../src/views.js';

const GAME = { id: 'g1', name: 'Game One', universeId: 42, slot: 1, shards: 1 };
const HOUR = 500000; // a UTC hour (day 20833)
const AT = HOUR * 3600 + 1800; // half way through it

function tempDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-'));
  const db = openDatabase(path.join(dir, 'stats.db'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}

function withNow(at, fn) {
  const realNow = Date.now;
  Date.now = () => at * 1000;
  return Promise.resolve(fn()).finally(() => { Date.now = realNow; });
}

const CAMPAIGN = {
  id: 'c1', name: 'Game One_Toon', status: 'ACTIVE', deliveryStatus: 'SERVING', deliveryStatusReasons: ['LEARNING'], targetUniverseId: '42',
  budget: { type: 'DAILY', amountMicros: '16000000' }, updateTime: '2026-11-27T10:00:00Z', objective: 'PLAYS',
};
const ADS = [
  { id: 'a1', creativeAssetId: '111', status: 'ACTIVE', reviewStatus: 'APPROVED', deliveryStatus: 'SERVING' },
  { id: 'a2', creativeAssetId: '222', status: 'ACTIVE', reviewStatus: 'APPROVED', deliveryStatus: 'SERVING' },
];

test('ads: the query API\'s hourly series become rows per ad and hour', () => {
  const series = (ad, values) => ({ key: { AdId: ad }, points: values.map((value, index) => ({ t: (HOUR - 1 + index) * 3600, value })) });
  const rows = hourRows({ impressions: [series('a1', [100, 50])], clicks: [series('a1', [3, 1])], spend: [series('a1', [0.4, 0.2])] });
  assert.deepEqual(rows, [{ ad: 'a1', hour: HOUR - 1, impressions: 100, clicks: 3, spend: 0.4 }, { ad: 'a1', hour: HOUR, impressions: 50, clicks: 1, spend: 0.2 }]);
  assert.deepEqual(seriesOf({ values: [{ breakdowns: [{ dimension: 'AdId', value: 'x' }], dataPoints: [{ time: '1970-01-01T01:00:00+00:00', value: 2 }] }] }), [{ key: { AdId: 'x' }, points: [{ t: 3600, value: 2 }] }]);
  const campaign = campaignOf(CAMPAIGN, ADS);
  assert.equal(campaign.budget.usd, 16);
  assert.deepEqual(campaign.ads.map((ad) => ad.asset), ['111', '222']);
});

test('ads: plays per click from Roblox\'s days with plays, and today\'s estimate', () => {
  const day = Math.floor(HOUR / 24);
  const rows = [{ hour: (day - 2) * 24 + 5, clicks: 100 }, { hour: (day - 1) * 24 + 5, clicks: 50 }, { hour: day * 24, clicks: 10 }];
  assert.deepEqual(playsPerClick({ [day - 2]: { plays: 80 }, [day - 1]: {} }, rows, day), { ratio: 0.8, days: 1 }, 'only days with plays count');
  assert.equal(playsPerClick({}, rows, day), null);
});

test('ads: campaigns, hourly numbers and Roblox\'s days are read and shown', async (t) => {
  const db = tempDb(t);
  const calls = [];
  const point = (hour, value) => ({ t: hour * 3600, value });
  const client = {
    async call(method, url) {
      calls.push(url);
      if (/\/campaigns\?/.test(url)) return { campaigns: [CAMPAIGN, { ...CAMPAIGN, id: 'other', targetUniverseId: '999' }] };
      if (/\/campaigns\/c1\/ads/.test(url)) return { ads: ADS };
      if (/\/campaigns\/other\/ads/.test(url)) return { ads: [] };
      throw new Error(`unexpected ${url}`);
    },
    async series(universe, metric, granularity, from, to) {
      calls.push(`${metric}:${granularity}`);
      if (granularity === 'OneDay') return metric === 'SponsoredAdPlays' ? [{ key: {}, points: [point((Math.floor(HOUR / 24) - 1) * 24, 300)] }] : [{ key: {}, points: [point((Math.floor(HOUR / 24) - 1) * 24, 0.1)] }];
      const values = { SponsoredAdsImpressions: [10000, 800], SponsoredAdsClicks: [200, 20], SponsoredAdsSpendUsd: [2, 0.25] }[metric];
      const out = [];
      for (const [ad, scale] of [['a1', 0.75], ['a2', 0.25]]) {
        const points = [];
        // yesterday's hours (hour - 24 is "the same time" yesterday) and today's
        for (const h of [HOUR - 24, HOUR - 25, HOUR - 2, HOUR]) if (h * 3600 >= from && h * 3600 < to) points.push(point(h, (h === HOUR ? values[1] : values[0]) * scale));
        out.push({ key: { AdId: ad }, points });
      }
      return out;
    },
  };
  const images = { data: [{ targetId: 111, state: 'Completed', imageUrl: 'https://tr.rbxcdn.com/abc/768/432/Image/Png' }, { targetId: 222, state: 'Completed', imageUrl: 'https://evil.example/x.png' }] };
  const ads = createAds({ games: [GAME], db, log: () => {}, client, fetchJson: async () => images });
  await withNow(AT, () => ads.refresh());
  assert.ok(calls.some((call) => call === 'SponsoredAdPlays:OneDay'));
  assert.equal(db.promo('$ads', 'campaigns').value.length, 2);
  assert.ok(db.promo('g1', 'adBackfill'), 'the week was read once');
  const images2 = db.promo('$images', 'images').value;
  assert.equal(images2['111'].url, 'https://tr.rbxcdn.com/abc/768/432/Image/Png');
  assert.equal(images2['222'], undefined, 'only Roblox\'s image addresses are kept');
  // Again: the campaign didn't change, so its ads aren't asked again; only the last hours are read
  calls.length = 0;
  await withNow(AT + 300, () => ads.refresh());
  assert.ok(!calls.some((call) => /\/ads\?/.test(call)));

  const widgets = adsWidgets([adsData(GAME, db, AT)], db, AT);
  const tiles = widgets.find((widget) => widget.Type === 'Tiles').Items;
  const get = (label) => tiles.find((item) => item.Label === label);
  assert.equal(get('Clicks').Value, 20 + 200, 'today: the hour before and this one');
  assert.equal(get('Clicks').Prev, 200 + 200 * 0.5, 'yesterday up to the same time: the hour before and half of that hour');
  assert.ok(Math.abs(get('Spent today').Value - 2.25) < 1e-9);
  const ratio = 300 / (200 * 2); // Roblox's plays of yesterday ÷ its clicks (two hours of 200)
  assert.ok(Math.abs(get('Plays (estimated)').Value - 220 * ratio) < 1e-9);
  const table = widgets.find((widget) => widget.Title === 'Campaigns');
  assert.equal(table.Rows.length, 1, 'only our games\' campaigns');
  assert.equal(table.Rows[0][2], 16, 'budget per day');
  const imagesWidget = widgets.find((widget) => widget.Type === 'AdImages');
  assert.equal(imagesWidget.Groups[0].Ads.length, 2);
  assert.equal(imagesWidget.Groups[0].Ads[0].Image, 'https://tr.rbxcdn.com/abc/768/432/Image/Png');
  const days = widgets.find((widget) => widget.Title?.startsWith("Roblox's days"));
  assert.equal(days.Rows.find((row) => row[4] !== null)[4], 300);

  // The views: a page per game and one for every game
  const views = buildViews([GAME], db, AT);
  assert.ok(views.get('/v1/games/g1/ads'));
  assert.ok(JSON.parse(views.get('/v1/ads').json).widgets.some((widget) => widget.Title === 'Campaigns'));
});

test('ads: a key without ad.campaign:read is said once', async (t) => {
  const db = tempDb(t);
  const logs = [];
  const client = { async call() { throw Object.assign(new Error('403 Forbidden'), { status: 403 }); } };
  const ads = createAds({ games: [GAME], db, log: (line) => logs.push(line), client, fetchJson: async () => ({}) });
  await ads.refresh();
  await ads.refresh();
  assert.equal(logs.filter((line) => line.includes('ad.campaign:read')).length, 1);
  assert.equal(adsWidgets([adsData(GAME, db, AT)], db, AT)[0].Type, 'Text');
});

test('home: thumbnails, the test, hourly impressions and how hard Home pushes', async (t) => {
  const db = tempDb(t);
  const newest = HOUR - 4; // Roblox's hours come late
  const client = {
    async call(method, url) {
      if (url.endsWith('/thumbnails')) return { homepageThumbnails: [{ homepageThumbnailId: 't1', assetId: 111, moderationStatus: 'Approved', homepageThumbnailStatus: 'Active' }, { homepageThumbnailId: 't2', assetId: 222, moderationStatus: 'Approved', homepageThumbnailStatus: 'Active' }] };
      if (url.includes('personalization')) return { personalizedConfigs: [{ id: 'p1', personalizedConfigStatus: 'Active', createdUtc: '2026-10-23T16:32:53Z', thumbnails: [{ assetId: 111, personalizedThumbnailStatus: 'Active' }, { assetId: 222, personalizedThumbnailStatus: 'Active' }] }] };
      throw new Error(url);
    },
    async series(universe, metric, granularity, from, to) {
      const out = [];
      for (const [asset, rate] of [['111', 0.1], ['222', 0.01]]) {
        const points = [];
        for (let hour = Math.max(from / 3600, newest - 200); hour <= Math.min(to / 3600 - 1, newest); hour++) {
          const impressions = hour > newest - 6 ? 1000 : 500; // pushed harder in the newest hours
          points.push({ t: hour * 3600, value: metric === 'ThumbnailImpressions' ? impressions : impressions * rate });
        }
        out.push({ key: { ThumbnailAsset: asset }, points });
      }
      return out;
    },
  };
  await withNow(AT, () => createHome({ games: [GAME], db, log: () => {}, client, fetchJson: async () => ({ data: [] }) }).refresh());
  const thumbs = db.promo('g1', 'thumbs').value;
  assert.equal(thumbs.test.count, 2);
  assert.ok(thumbs.thumbnails.every((thumb) => thumb.inTest));
  const push = pushOf(homeData(GAME, db, AT).rows);
  assert.equal(push.newest, newest);
  assert.equal(push.now.impressions, 2 * 6 * 1000);
  assert.equal(push.day.impressions, 2 * 6 * 500);
  const widgets = homeWidgets([homeData(GAME, db, AT)], db, AT);
  assert.match(widgets[0].Text, /3 h 30 min ago/);
  const cards = widgets.find((widget) => widget.Type === 'HomeThumbs');
  assert.deepEqual(cards.Items.map((item) => [item.Asset, item.Verdict]), [['111', 'better'], ['222', 'worse']]);
  const all = homeWidgets([homeData(GAME, db, AT)], db, AT, { perGame: true });
  const row = all.find((widget) => widget.Title === 'Games').Rows[0];
  assert.equal(row[2], 1, 'twice the impressions of a day before: +100%');
  assert.deepEqual(thumbsOf({}, null), { thumbnails: [], test: null });
});
