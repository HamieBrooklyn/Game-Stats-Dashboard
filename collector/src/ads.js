// Ads Manager, live: every campaign of the account (Open Cloud's Ads API, the same key: it needs ad.campaign:read)
// and Roblox's hourly sponsored-ad numbers per ad (the Analytics Query API: SponsoredAdsImpressions,
// SponsoredAdsClicks, SponsoredAdsSpendUsd at OneHour, by AdId), every 5 minutes. Roblox fills the current hour
// as it goes (about 5 minutes behind), so the last hours are read again each time.
//
// Plays from ads come only once a day and about 2 days late (SponsoredAdPlays, by universe, with Roblox's
// estimated return on ad spend, AdsRoasEstimateByUniverse), so today's plays are an estimate: today's clicks ×
// the plays per click of Roblox's last 7 days that have plays.
//
// What's kept (db): promo('$ads', 'campaigns') every campaign and its ads; ad_hours per ad and hour (kept, so
// history outlives Roblox's); promo(game, 'adDays') Roblox's daily plays and return; promo('$images', ...)
// where each ad image is (thumbnails.roblox.com, public).

import * as S from './stats.js';
import { wilson } from './money.js';

const ADS_API = '/ads-management/v1';
const EVERY = 5 * 60 * 1000;
const FIRST_DELAY = 30 * 1000;
const REREAD_HOURS = 6; // hours read again every time (Roblox can still add to them)
const BACKFILL_DAYS = 7; // read once per game, in BACKFILL_CHUNK-hour pieces (Roblox limits a query's data points)
const BACKFILL_CHUNK = 48;
const DAYS_EVERY = 3600; // Roblox's daily plays: hourly is plenty
const DAYS_BACK = 30;
const RECENT = 7 * 86400; // a paused campaign still counts while it was updated this recently
const RATIO_DAYS = 7;
const IMAGE_MAX_AGE = 86400; // image addresses expire: asked again daily
const METRICS = { impressions: 'SponsoredAdsImpressions', clicks: 'SponsoredAdsClicks', spend: 'SponsoredAdsSpendUsd' };

const micros = (value) => (Number.isFinite(Number(value)) ? Number(value) / 1e6 : null);

// A campaign as the dashboard keeps it
export function campaignOf(raw, ads = []) {
  return {
    id: String(raw.id), name: String(raw.name || 'Campaign'), universe: String(raw.targetUniverseId || ''),
    status: raw.status || null, delivery: raw.deliveryStatus || null, reasons: raw.deliveryStatusReasons || [],
    objective: raw.objective || null,
    budget: raw.budget ? { type: raw.budget.type || null, usd: micros(raw.budget.amountMicros) } : null,
    start: raw.schedule?.startTime ? Math.floor(Date.parse(raw.schedule.startTime) / 1000) || null : null,
    end: raw.schedule?.endTime ? Math.floor(Date.parse(raw.schedule.endTime) / 1000) || null : null,
    created: raw.createTime ? Math.floor(Date.parse(raw.createTime) / 1000) || null : null,
    updated: raw.updateTime ? Math.floor(Date.parse(raw.updateTime) / 1000) || null : null,
    updateTime: raw.updateTime || null,
    ads: ads.map((ad) => ({ id: String(ad.id), asset: ad.creativeAssetId ? String(ad.creativeAssetId) : null, status: ad.status || null, review: ad.reviewStatus || null, delivery: ad.deliveryStatus || null })),
  };
}

// The three hourly series (seriesOf, by AdId) as ad_hours rows
export function hourRows(byMetric) {
  const rows = new Map();
  for (const [field, series] of Object.entries(byMetric)) {
    for (const entry of series) {
      const ad = entry.key.AdId;
      if (!ad) continue;
      for (const point of entry.points) {
        const hour = S.hourOf(point.t);
        const key = `${ad}\u0000${hour}`;
        const row = rows.get(key) || { ad, hour, impressions: 0, clicks: 0, spend: 0 };
        row[field] = point.value;
        rows.set(key, row);
      }
    }
  }
  return [...rows.values()];
}

// Image addresses for asset ids (ad images, Home thumbnails), kept in promo('$images', 'images'): { [id]: { url, at } }
export async function refreshImages(db, ids, fetchJson, at) {
  const saved = db.promo('$images', 'images')?.value || {};
  const wanted = [...new Set(ids.filter(Boolean).map(String))].filter((id) => !saved[id] || at - saved[id].at > IMAGE_MAX_AGE);
  for (let index = 0; index < wanted.length; index += 100) {
    const batch = wanted.slice(index, index + 100);
    const answer = await fetchJson(`https://thumbnails.roblox.com/v1/assets?assetIds=${batch.join(',')}&size=768x432&format=Png`);
    for (const item of answer?.data || []) {
      if (item.state === 'Completed' && /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//.test(item.imageUrl || '')) saved[String(item.targetId)] = { url: item.imageUrl, at };
    }
  }
  if (wanted.length) db.putPromo('$images', 'images', saved, at);
  return saved;
}

// client: createAnalyticsClient (series, call). fetchJson: public Roblox JSON (images).
export function createAds({ games, db, log, onChange, client, fetchJson, base = 'https://apis.roblox.com' }) {
  let timer = null, running = false, daysAt = 0, refused = false;
  const byUniverse = () => new Map(games.filter((game) => game.universeId).map((game) => [String(game.universeId), game]));

  async function listCampaigns() {
    const list = [];
    let token = '';
    for (let page = 0; page < 20; page++) {
      const answer = await client.call('GET', `${base}${ADS_API}/campaigns?maxPageSize=100${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
      list.push(...(answer?.campaigns || []));
      token = answer?.nextPageToken;
      if (!token) break;
    }
    return list;
  }

  // Every campaign with its ads (a campaign's ads are asked again only when it changed)
  async function readCampaigns(at) {
    const saved = new Map((db.promo('$ads', 'campaigns')?.value || []).map((campaign) => [campaign.id, campaign]));
    const campaigns = [];
    for (const raw of await listCampaigns()) {
      const old = saved.get(String(raw.id));
      if (old?.adsRead && old.updateTime === raw.updateTime) {
        campaigns.push({ ...campaignOf(raw), ads: old.ads, adsRead: true });
        continue;
      }
      try {
        const ads = (await client.call('GET', `${base}${ADS_API}/campaigns/${encodeURIComponent(raw.id)}/ads?maxPageSize=100`))?.ads || [];
        campaigns.push({ ...campaignOf(raw, ads), adsRead: true });
      } catch (error) {
        log(`ads: reading campaign ${raw.id}'s ads failed: ${error.message}`);
        campaigns.push({ ...campaignOf(raw), ads: old?.ads || [] }); // asked again next time
      }
    }
    db.putPromo('$ads', 'campaigns', campaigns, at);
    return campaigns;
  }

  async function readHours(game, from, to) {
    const byMetric = {};
    for (const [field, metric] of Object.entries(METRICS)) byMetric[field] = await client.series(game.universeId, metric, 'OneHour', from, to, ['AdId']);
    db.putAdHours(game.id, hourRows(byMetric));
  }

  // Roblox's daily plays from ads and its estimated return: { [day]: { plays, roas } }
  async function readDays(game, at) {
    const today = S.dayOf(at);
    const days = {};
    const add = (series, field) => {
      for (const point of series[0]?.points || []) {
        const day = S.dayOf(point.t);
        days[day] = { ...(days[day] || {}), [field]: point.value };
      }
    };
    add(await client.series(game.universeId, 'SponsoredAdPlays', 'OneDay', (today - DAYS_BACK) * 86400, today * 86400), 'plays');
    try {
      add(await client.series(game.universeId, 'AdsRoasEstimateByUniverse', 'OneDay', (today - DAYS_BACK) * 86400, today * 86400), 'roas');
    } catch (error) {
      log(`${game.id}: Roblox's ad return estimate: ${error.message}`); // optional: plays still count
    }
    db.putPromo(game.id, 'adDays', days, at);
  }

  async function refresh() {
    if (running) return;
    running = true;
    let changed = false;
    try {
      const at = S.now();
      let campaigns;
      try {
        campaigns = await readCampaigns(at);
        refused = false;
        db.sourceOk('$ads', 'campaigns', at);
      } catch (error) {
        db.sourceFailed('$ads', 'campaigns', error.message, at);
        if (error.status === 401 || error.status === 403) {
          if (!refused) log(`ads: Roblox refused the key for Ads Manager: give it ad.campaign:read (${error.message})`);
          refused = true;
        } else log(`ads: reading campaigns failed: ${error.message}`);
        return;
      }
      changed = true;
      const ours = byUniverse();
      const hour = S.hourOf(at);
      const readDaysNow = at - daysAt >= DAYS_EVERY;
      // Games with a campaign running, or one changed lately (a pause still has hours to finish)
      const wanted = new Map();
      for (const campaign of campaigns) {
        const game = ours.get(campaign.universe);
        if (!game) continue;
        const live = campaign.status === 'ACTIVE' || at - (campaign.updated || 0) < RECENT;
        const entry = wanted.get(game.id) || { game, live: false };
        entry.live ||= live;
        wanted.set(game.id, entry);
      }
      for (const { game, live } of wanted.values()) {
        try {
          const filled = db.promo(game.id, 'adBackfill');
          if (!filled) {
            for (let from = hour - BACKFILL_DAYS * 24; from <= hour; from += BACKFILL_CHUNK) await readHours(game, from * 3600, Math.min(from + BACKFILL_CHUNK, hour + 1) * 3600);
            db.putPromo(game.id, 'adBackfill', { at }, at);
          } else if (live) {
            await readHours(game, (hour - REREAD_HOURS) * 3600, (hour + 1) * 3600);
          }
          if (readDaysNow) await readDays(game, at);
          db.sourceOk(game.id, 'ads', at);
        } catch (error) {
          db.sourceFailed(game.id, 'ads', error.message, at);
          log(`${game.id}: reading ad numbers failed: ${error.message}`);
        }
      }
      if (readDaysNow) daysAt = at;
      try {
        await refreshImages(db, campaigns.filter((campaign) => ours.has(campaign.universe)).flatMap((campaign) => campaign.ads.map((ad) => ad.asset)), fetchJson, at);
      } catch (error) {
        log(`ads: ad images: ${error.message}`);
      }
    } finally {
      running = false;
      if (changed) onChange?.();
    }
  }

  return {
    refresh,
    start() {
      const loop = async () => {
        await refresh();
        timer = setTimeout(loop, EVERY);
      };
      timer = setTimeout(loop, FIRST_DELAY);
    },
    stop() {
      clearTimeout(timer);
    },
  };
}

// --- The Ads page ---

const sumOf = (rows, field) => rows.reduce((total, row) => total + (row[field] || 0), 0);
const div = (a, b) => (b > 0 ? a / b : null);
const hourLabel = (hour) => `${String(new Date(hour * 3600 * 1000).getUTCHours()).padStart(2, '0')}:00`;

// Roblox's plays per click: its last RATIO_DAYS complete days with plays, against the clicks of those days
export function playsPerClick(days, rows, today) {
  const clicksByDay = new Map();
  for (const row of rows) {
    const day = Math.floor(row.hour / 24);
    clicksByDay.set(day, (clicksByDay.get(day) || 0) + row.clicks);
  }
  const known = Object.entries(days || {}).map(([day, entry]) => ({ day: Number(day), plays: entry.plays }))
    .filter((entry) => entry.day < today && Number.isFinite(entry.plays) && (clicksByDay.get(entry.day) || 0) > 0)
    .sort((a, b) => b.day - a.day).slice(0, RATIO_DAYS);
  const plays = known.reduce((total, entry) => total + entry.plays, 0);
  const clicks = known.reduce((total, entry) => total + clicksByDay.get(entry.day), 0);
  return known.length && clicks > 0 ? { ratio: plays / clicks, days: known.length } : null;
}

// Totals of rows between two moments: whole hours, and `fraction` of the hour `partialHour` (yesterday's "same
// time" has a whole hour where today's is still filling)
function windowSum(rows, fromHour, toHour, partialHour = null, fraction = 1) {
  const out = { impressions: 0, clicks: 0, spend: 0 };
  for (const row of rows) {
    if (row.hour < fromHour || row.hour > toHour) continue;
    const weight = row.hour === partialHour ? fraction : 1;
    out.impressions += row.impressions * weight;
    out.clicks += row.clicks * weight;
    out.spend += row.spend * weight;
  }
  return out;
}

// One game's (or every game's) ad numbers: { rows, campaigns, days, ratio }
export function adsData(game, db, at = S.now()) {
  const campaigns = (db.promo('$ads', 'campaigns')?.value || []).filter((campaign) => campaign.universe === String(game.universeId));
  const rows = db.adHours(game.id, S.hourOf(at) - 40 * 24);
  const days = db.promo(game.id, 'adDays')?.value || {};
  return { game, campaigns, rows, days };
}

// The Ads page's widgets for one game (list of one) or several (the all-games page): tiles for today so far,
// clicks and spend per hour, every campaign, each ad image (one game), and Roblox's days
export function adsWidgets(list, db, at, { perGame = false } = {}) {
  const hour = S.hourOf(at), today = S.dayOf(at);
  const fraction = (at - hour * 3600) / 3600;
  const all = list.flatMap((entry) => entry.rows.map((row) => ({ ...row, game: entry.game.id })));
  const campaigns = list.flatMap((entry) => entry.campaigns.map((campaign) => ({ ...campaign, game: entry.game })));
  if (!campaigns.length && !all.length) {
    return [{ Type: 'Text', Text: perGame ? 'No Ads Manager campaigns for these games yet.' : 'No Ads Manager campaign for this game yet, or the key lacks ad.campaign:read.' }];
  }
  const now = windowSum(all, today * 24, hour);
  const before = windowSum(all, today * 24 - 24, hour - 24, hour - 24, fraction);
  // Estimated plays: each game's clicks × its own plays per click
  // (cost per play: only the spend of the games whose plays are estimated)
  let plays = 0, playsBefore = 0, spend = 0, spendBefore = 0, estimated = false, ratioDays = 0;
  for (const entry of list) {
    const ratio = playsPerClick(entry.days, entry.rows, today);
    if (!ratio) continue;
    estimated = true;
    ratioDays = Math.max(ratioDays, ratio.days);
    const todays = windowSum(entry.rows, today * 24, hour), yesterday = windowSum(entry.rows, today * 24 - 24, hour - 24, hour - 24, fraction);
    plays += todays.clicks * ratio.ratio;
    playsBefore += yesterday.clicks * ratio.ratio;
    spend += todays.spend;
    spendBefore += yesterday.spend;
  }
  const tiles = {
    Type: 'Tiles',
    Items: [
      { Label: 'Spent today', Value: now.spend, Prev: before.spend, Format: 'usd', Good: 'none' },
      { Label: 'Impressions', Value: now.impressions, Prev: before.impressions, Format: 'int' },
      { Label: 'Clicks', Value: now.clicks, Prev: before.clicks, Format: 'int' },
      { Label: 'Click rate', Value: div(now.clicks, now.impressions), Prev: div(before.clicks, before.impressions), Format: 'pct' },
      { Label: 'Cost per click', Value: div(now.spend, now.clicks), Prev: div(before.spend, before.clicks), Format: 'usd', Good: 'down' },
      { Label: 'Plays (estimated)', Value: estimated ? plays : null, Prev: estimated ? playsBefore : null, Format: 'int' },
      { Label: 'Cost per play (est.)', Value: estimated ? div(spend, plays) : null, Prev: estimated ? div(spendBefore, playsBefore) : null, Format: 'usd', Good: 'down' },
    ],
  };
  const note = {
    Type: 'Text',
    Text: `Today so far (UTC), against yesterday up to the same time. Impressions, clicks and spend are Roblox's hourly numbers, read every 5 minutes (the current hour fills in as it goes). Roblox counts plays from ads once a day, about 2 days late, so today's are estimated: clicks × plays per click ${estimated ? `over Roblox's last ${ratioDays} day${ratioDays === 1 ? '' : 's'} with plays` : '(not known yet: Roblox has no days of plays for these ads yet)'}.`,
  };
  // Per hour: the last 24 against the 24 before
  const hours = Array.from({ length: 24 }, (_, index) => hour - 23 + index);
  const perHour = (field, shift = 0) => hours.map((h) => {
    const sum = all.filter((row) => row.hour === h - shift).reduce((total, row) => total + row[field], 0);
    return sum;
  });
  const line = (title, field, format) => ({
    Type: 'Line', Title: title, Format: format, Partial: true, Labels: hours.map(hourLabel),
    Series: [{ Name: 'Last 24 hours', Values: perHour(field) }, { Name: '24 hours before', Values: perHour(field, 24) }],
  });
  const widgets = [note, tiles, line('Ad clicks per hour', 'clicks', 'int'), line('Spend per hour (USD)', 'spend', 'usd')];
  widgets.push(campaignTable(campaigns, all, at, perGame));
  if (!perGame && list.length === 1) widgets.push(adImages(campaigns, list[0].rows, db, at));
  widgets.push(robloxDays(list, today));
  return widgets;
}

// Every campaign that ran in the last 7 days or is on, most spent first
function campaignTable(campaigns, rows, at, perGame) {
  const hour = S.hourOf(at), today = S.dayOf(at);
  const adCampaign = new Map(campaigns.flatMap((campaign) => campaign.ads.map((ad) => [ad.id, campaign.id])));
  const totals = new Map();
  for (const row of rows) {
    const id = adCampaign.get(String(row.ad));
    if (!id) continue;
    const entry = totals.get(id) || { day: { impressions: 0, clicks: 0, spend: 0 }, last24: { impressions: 0, clicks: 0, spend: 0 }, week: 0 };
    if (row.hour >= today * 24) entry.day.spend += row.spend;
    if (row.hour > hour - 24) for (const field of ['impressions', 'clicks', 'spend']) entry.last24[field] += row[field];
    if (row.hour > hour - 7 * 24) entry.week += row.spend;
    totals.set(id, entry);
  }
  const shown = campaigns.filter((campaign) => campaign.status === 'ACTIVE' || totals.get(campaign.id)?.week > 0)
    .sort((a, b) => (b.status === 'ACTIVE') - (a.status === 'ACTIVE') || (totals.get(b.id)?.week || 0) - (totals.get(a.id)?.week || 0));
  const statusText = (campaign) => {
    if (campaign.status !== 'ACTIVE') return campaign.status ? campaign.status[0] + campaign.status.slice(1).toLowerCase() : '—';
    const reasons = (campaign.reasons || []).filter((reason) => reason !== 'PAUSED').map((reason) => reason.toLowerCase().replace(/_/g, ' '));
    return `${campaign.delivery === 'SERVING' ? 'Serving' : (campaign.delivery || 'On').toLowerCase().replace(/_/g, ' ')}${reasons.length ? ` (${reasons.join(', ')})` : ''}`;
  };
  const columns = [
    { Name: 'Campaign', Format: 'text' }, ...(perGame ? [{ Name: 'Game', Format: 'text' }] : []), { Name: 'Status', Format: 'text' },
    { Name: 'Budget / day', Format: 'usd' }, { Name: 'Spent today', Format: 'usd' }, { Name: 'Impressions 24h', Format: 'int' },
    { Name: 'Clicks 24h', Format: 'int' }, { Name: 'Click rate 24h', Format: 'pct' }, { Name: 'Cost per click 24h', Format: 'usd' }, { Name: 'Spent 7d', Format: 'usd' },
  ];
  return {
    Type: 'Table', Title: 'Campaigns', Columns: columns,
    Rows: shown.map((campaign) => {
      const entry = totals.get(campaign.id) || { day: { spend: 0 }, last24: { impressions: 0, clicks: 0, spend: 0 }, week: 0 };
      return [campaign.name, ...(perGame ? [campaign.game.name] : []), statusText(campaign), campaign.budget?.type === 'DAILY' ? campaign.budget.usd : null,
        entry.day.spend, entry.last24.impressions, entry.last24.clicks, div(entry.last24.clicks, entry.last24.impressions), div(entry.last24.spend, entry.last24.clicks), entry.week];
    }),
  };
}

// Each ad image of the campaigns on now (or that ran in the last 24 hours): its click rate over the last 24 hours
// against its campaign's, "clearly" meaning beyond a 90% interval
export function adImages(campaigns, rows, db, at) {
  const hour = S.hourOf(at);
  const images = db.promo('$images', 'images')?.value || {};
  const recent = new Map();
  for (const row of rows) {
    if (row.hour <= hour - 24) continue;
    const entry = recent.get(String(row.ad)) || { impressions: 0, clicks: 0, spend: 0, last6: { impressions: 0, clicks: 0 } };
    entry.impressions += row.impressions;
    entry.clicks += row.clicks;
    entry.spend += row.spend;
    if (row.hour > hour - 6) {
      entry.last6.impressions += row.impressions;
      entry.last6.clicks += row.clicks;
    }
    recent.set(String(row.ad), entry);
  }
  const groups = [];
  for (const campaign of campaigns) {
    const ads = campaign.ads.map((ad) => ({ ad, numbers: recent.get(ad.id) })).filter(({ ad, numbers }) => numbers?.impressions > 0 || (campaign.status === 'ACTIVE' && ad.status === 'ACTIVE'));
    if (!ads.length) continue;
    const pooledImpressions = ads.reduce((total, { numbers }) => total + (numbers?.impressions || 0), 0);
    const pooledClicks = ads.reduce((total, { numbers }) => total + (numbers?.clicks || 0), 0);
    const pooled = div(pooledClicks, pooledImpressions);
    groups.push({
      Campaign: campaign.name, Status: campaign.status, ClickRate: pooled, Impressions: pooledImpressions,
      Ads: ads.map(({ ad, numbers }) => {
        const n = numbers || { impressions: 0, clicks: 0, spend: 0, last6: { impressions: 0, clicks: 0 } };
        let verdict = null;
        if (pooled !== null && n.impressions >= 200 && ads.length > 1) {
          const [low, high] = wilson(n.clicks, n.impressions);
          if (low > pooled) verdict = 'better';
          else if (high < pooled) verdict = 'worse';
        }
        return {
          Id: ad.id, Asset: ad.asset, Image: ad.asset ? images[ad.asset]?.url || null : null, Status: ad.status, Review: ad.review, Delivery: ad.delivery,
          Impressions: n.impressions, Clicks: n.clicks, Spend: n.spend, ClickRate: div(n.clicks, n.impressions), Share: div(n.impressions, pooledImpressions),
          Last6: div(n.last6.clicks, n.last6.impressions), CostPerClick: div(n.spend, n.clicks), Verdict: verdict,
        };
      }).sort((a, b) => (b.Impressions || 0) - (a.Impressions || 0)),
    });
  }
  return { Type: 'AdImages', Title: 'Ad images, last 24 hours', Groups: groups };
}

// Roblox's own days (about 2 days late): spend, clicks, plays, cost per play, estimated return
function robloxDays(list, today) {
  const byDay = new Map();
  for (const entry of list) {
    for (const row of entry.rows) {
      const day = Math.floor(row.hour / 24);
      if (day >= today || day < today - 14) continue;
      const item = byDay.get(day) || { spend: 0, clicks: 0, impressions: 0, plays: 0, playsKnown: false, roasSpend: 0, roasSum: 0 };
      item.spend += row.spend;
      item.clicks += row.clicks;
      item.impressions += row.impressions;
      byDay.set(day, item);
    }
  }
  for (const entry of list) {
    const spendOf = (day) => entry.rows.filter((row) => Math.floor(row.hour / 24) === day).reduce((total, row) => total + row.spend, 0);
    for (const [key, value] of Object.entries(entry.days)) {
      const item = byDay.get(Number(key));
      if (!item) continue;
      if (Number.isFinite(value.plays)) {
        item.plays += value.plays;
        item.playsKnown = true;
      }
      if (Number.isFinite(value.roas)) {
        const spend = spendOf(Number(key));
        item.roasSum += value.roas * spend; // weighted by spend across games
        item.roasSpend += spend;
      }
    }
  }
  const rows = [...byDay].sort((a, b) => b[0] - a[0]).map(([day, item]) => [
    new Date(day * 86400 * 1000).toISOString().slice(0, 10), item.spend, item.impressions, item.clicks,
    item.playsKnown ? item.plays : null, item.playsKnown ? div(item.spend, item.plays) : null, item.playsKnown ? div(item.plays, item.clicks) : null,
    item.roasSpend > 0 ? item.roasSum / item.roasSpend : null,
  ]);
  return {
    Type: 'Table', Title: "Roblox's days (plays come about 2 days late)",
    Columns: [{ Name: 'Day (UTC)', Format: 'text' }, { Name: 'Spent', Format: 'usd' }, { Name: 'Impressions', Format: 'int' }, { Name: 'Clicks', Format: 'int' },
      { Name: 'Plays', Format: 'int' }, { Name: 'Cost per play', Format: 'usd' }, { Name: 'Plays per click', Format: 'num' }, { Name: 'Est. return on spend', Format: 'pct' }],
    Rows: rows,
  };
}

export const _internal = { windowSum, campaignTable, robloxDays };
