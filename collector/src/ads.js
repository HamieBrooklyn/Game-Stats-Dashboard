// Ads Manager, live: campaigns across accounts for our games (Open Cloud's Ads API, the same key: ad.campaign:read, plus ad.campaign:write for owner actions)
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
const STALE = 3 * EVERY / 1000; // three missed polls, in seconds
const FIRST_DELAY = 30 * 1000;
const REREAD_HOURS = 24; // hours read again every time (Roblox can still add to them, sometimes hours late)
const BACKFILL_DAYS = 7; // read once per game, in BACKFILL_CHUNK-hour pieces (Roblox limits a query's data points)
const BACKFILL_CHUNK = 48;
const DAYS_EVERY = 3600; // Roblox's daily plays: hourly is plenty
const DAYS_BACK = 30;
const RECENT = 7 * 86400; // a paused campaign still counts while it was updated this recently
const RATIO_DAYS = 7;
const IMAGE_MAX_AGE = 86400; // image addresses expire: asked again daily
const METRICS = { impressions: 'SponsoredAdsImpressions', clicks: 'SponsoredAdsClicks', spend: 'SponsoredAdsSpendUsd' };

const micros = (value) => (value != null && Number.isFinite(Number(value)) ? Number(value) / 1e6 : null);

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

// ACTIVE can outlast the schedule. A cached ad can even say SERVING after the campaign ended.
function editable(campaign, at) {
  return ['ACTIVE', 'PAUSED'].includes(campaign.status) && (!campaign.end || campaign.end > at)
    && !campaign.reasons.some((reason) => ['COMPLETED', 'EXPIRED', 'CANCELLED', 'QPP_AUTO_PAUSED'].includes(reason));
}

function serving(campaign, at) {
  return editable(campaign, at) && campaign.status === 'ACTIVE' && campaign.delivery === 'SERVING'
    && (!campaign.start || campaign.start <= at);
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

  // A poll that started before a change must never overwrite its result.
  let pending = Promise.resolve();
  function serial(task) {
    const next = pending.then(task);
    pending = next.catch(() => {});
    return next;
  }

  const campaignUrl = (id) => `${base}${ADS_API}/campaigns/${encodeURIComponent(id)}`;
  async function list(url, field, filters = '') {
    const items = [];
    let token = '';
    do {
      const answer = await client.call('GET', `${url}?maxPageSize=100${filters}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
      items.push(...(answer[field] || []));
      token = answer.nextPageToken;
    } while (token);
    return items;
  }
  const listAds = (id) => list(`${campaignUrl(id)}/ads`, 'ads');

  // Delivery, review and individual ad status can change without a campaign edit.
  async function readCampaigns(at) {
    const saved = new Map((db.promo('$ads', 'campaigns')?.value || []).map((campaign) => [campaign.id, campaign]));
    const campaigns = [];
    const ours = byUniverse();
    // Without targetUniverseIds Roblox only lists the personal account, missing group campaigns.
    const ids = [...ours.keys()];
    const found = [];
    for (let i = 0; i < ids.length; i += 10) {
      const filters = ids.slice(i, i + 10).map((id) => '&targetUniverseIds=' + encodeURIComponent(id)).join('');
      found.push(...await list(`${base}${ADS_API}/campaigns`, 'campaigns', filters));
    }
    for (const raw of found) {
      const campaign = campaignOf(raw);
      const old = saved.get(campaign.id);
      const active = ours.has(campaign.universe) && campaign.status === 'ACTIVE' && editable(campaign, at);
      if (!active && old?.adsRead && old.updateTime === raw.updateTime) {
        campaigns.push({ ...campaign, ads: old.ads, adsRead: true });
        continue;
      }
      try {
        campaigns.push({ ...campaignOf(raw, await listAds(raw.id)), adsRead: true });
      } catch (error) {
        log(`ads: reading campaign ${raw.id}'s ads failed: ${error.message}`);
        campaigns.push({ ...campaign, ads: old?.ads || [], adsRead: false });
      }
    }
    db.putPromo('$ads', 'campaigns', campaigns, at);
    return campaigns;
  }

  // Only an explicit status change for a known campaign or one of its ads. Never forward a client body.
  async function setStatus(input, who, onSaved) {
    const { game, campaign, target, ad, status } = input || {};
    const single = target === 'ad';
    if (!['ACTIVE', 'PAUSED'].includes(status) || !['campaign', 'ad'].includes(target)
      || (single ? typeof ad !== 'string' || !ad : ad !== undefined)) throw new Error('Choose an ad or campaign to pause or resume.');
    const saved = db.promo('$ads', 'campaigns');
    const index = saved?.value.findIndex((item) => item.id === campaign);
    const old = saved?.value[index];
    if (!old || byUniverse().get(old.universe)?.id !== game || !game || (single && !old.ads.some((item) => item.id === ad))) {
      throw new Error('This ad or campaign is not in this game.');
    }
    const url = campaignUrl(old.id);
    const read = async () => {
      const raw = await client.call('GET', url);
      if (String(raw?.id) !== campaign || String(raw.targetUniverseId) !== old.universe) throw new Error('Campaign mismatch');
      return { ...campaignOf(raw, await listAds(campaign)), adsRead: true };
    };
    const save = (current) => {
      saved.value[index] = current;
      db.putPromo('$ads', 'campaigns', saved.value, saved.at); // other campaigns were not refreshed
      onSaved?.();
    };
    const select = (current) => single ? current.ads.find((item) => item.id === ad) : current;
    let current;
    try {
      current = await read();
    } catch {
      throw new Error('Could not verify this campaign with Roblox. Refresh and try again.');
    }
    const item = select(current);
    if (!editable(current, S.now()) || (single && current.status !== 'ACTIVE') || !item
      || item.status !== (status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE')
      || (status === 'ACTIVE' && (!Number.isFinite(current.budget?.usd) || current.budget.usd !== input.budget?.usd || current.budget.type !== input.budget?.type))) {
      save(current);
      throw new Error('The status or budget changed, or delivery ended. Review the latest campaign before trying again.');
    }
    log(`ads: ${who.id} requested ${status} for ${game}/${campaign}${single ? '/' + ad : ''}`);
    try {
      await client.call('PATCH', single ? `${url}/ads/${encodeURIComponent(item.id)}` : url, { status });
    } catch (error) {
      if ([401, 403].includes(error.status)) throw new Error('Roblox denied this change. Check the collector key’s ad.campaign:write permission and account access.');
      if ([400, 404, 409].includes(error.status)) throw new Error('Roblox declined the change. Check the campaign in Ads Manager.');
      // The request may have succeeded even if the connection failed. Read it back before reporting success.
    }
    let updated;
    try {
      updated = await read();
    } catch {
      save({ ...current, adsRead: false });
      throw new Error('Could not confirm the change. Check Ads Manager before trying again.');
    }
    save(updated);
    if (select(updated)?.status !== status) throw new Error('Roblox has not confirmed the change. Check Ads Manager before trying again.');
    log(`ads: confirmed ${status} for ${game}/${campaign}${single ? '/' + ad : ''}`);
    return { ok: true, status };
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
        campaigns = await serial(() => readCampaigns(at));
        refused = false;
        db.sourceOk('$ads', 'campaigns', at);
      } catch (error) {
        db.sourceFailed('$ads', 'campaigns', error.message, at);
        changed = true;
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
    setStatus: (input, who, onSaved = onChange) => serial(() => setStatus(input, who, onSaved)),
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

// One game's ad numbers and the time Ads Manager was last checked.
export function adsData(game, db, at = S.now()) {
  const snapshot = db.promo('$ads', 'campaigns');
  const campaigns = (snapshot?.value || []).filter((campaign) => campaign.universe === String(game.universeId));
  const rows = db.adHours(game.id, S.hourOf(at) - 40 * 24);
  const days = db.promo(game.id, 'adDays')?.value || {};
  return { game, campaigns, rows, days, checked: snapshot?.at };
}

// Roblox can be hours late with its hourly numbers, for every game at once: the last hours are there, with next to
// nothing in them. The first hour that looks like that (null: none), judged by ads that are running now.
export function lateSince(campaigns, rows, at) {
  const hour = S.hourOf(at);
  const running = new Set(campaigns.filter((campaign) => serving(campaign, at)).flatMap((campaign) => campaign.ads.map((ad) => ad.id)));
  const byHour = new Map();
  for (const row of rows) if (running.has(String(row.ad))) byHour.set(row.hour, (byHour.get(row.hour) || 0) + row.impressions);
  let since = null, most = 0;
  for (let from = hour - 1; from >= hour - 18; from--) {
    most = Math.max(most, byHour.get(from) || 0);
    const before = Array.from({ length: 6 }, (_, index) => byHour.get(from - 1 - index) || 0).sort((a, b) => a - b);
    const usual = (before[2] + before[3]) / 2;
    if (usual >= 200 && most < usual * 0.15) since = from;
  }
  return since;
}

// The Ads page's widgets for one game (list of one) or several (the all-games page): tiles for today so far,
// clicks and spend per hour, every campaign, live ads grouped by campaign, and Roblox's days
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
      { Label: 'Cost per 1K impressions', Value: div(now.spend * 1000, now.impressions), Prev: div(before.spend * 1000, before.impressions), Format: 'usd', Good: 'down' },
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
  const late = lateSince(campaigns, all, at);
  const lateNote = late !== null && {
    Type: 'Text',
    Text: `Roblox has reported almost nothing since ${hourLabel(late)} UTC. When ads are still running, that usually means its numbers are late: ${late < today * 24 + 1 ? 'today and the last hours read' : 'the last hours read'} too low for now. They're read again every 5 minutes, so they fill in here as soon as Roblox has them.`,
  };
  const line = (title, field, format) => ({
    Type: 'Line', Title: title, Format: format, Partial: true, Labels: hours.map(hourLabel),
    Series: [{ Name: 'Last 24 hours', Values: perHour(field) }, { Name: '24 hours before', Values: perHour(field, 24) }],
  });
  return [
    ...(lateNote ? [lateNote] : []), note, tiles, adImages(campaigns, all, db, at, list[0]?.checked),
    line('Ad clicks per hour', 'clicks', 'int'), line('Spend per hour (USD)', 'spend', 'usd'),
    campaignTable(campaigns, all, at, perGame), robloxDays(list, today),
  ];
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
  const shown = campaigns.filter((campaign) => (campaign.status === 'ACTIVE' && editable(campaign, at)) || totals.get(campaign.id)?.week > 0)
    .sort((a, b) => Number(serving(b, at)) - Number(serving(a, at)) || (totals.get(b.id)?.week || 0) - (totals.get(a.id)?.week || 0));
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

// A short projection at the campaign's recent pace. Ignore the partial launch and current hours,
// include quiet hours in the denominator, and stop at the scheduled end.
function forecast(campaign, rows, at) {
  const hour = S.hourOf(at);
  const from = Math.max(hour - 6, Math.ceil((campaign.start || 0) / 3600));
  const history = rows.filter((row) => row.hour >= from && row.hour < hour);
  const delivered = new Set(history.filter((row) => row.impressions > 0).map((row) => row.hour));
  if (delivered.size < 2 || sumOf(history, 'impressions') < 100) return null;
  const seconds = Math.min(6 * 3600, campaign.end ? campaign.end - at : Infinity);
  const scale = seconds / 3600 / (hour - from);
  return { Hours: hour - from, Seconds: seconds, Spend: sumOf(history, 'spend') * scale,
    Clicks: Math.round(sumOf(history, 'clicks') * scale), Impressions: Math.round(sumOf(history, 'impressions') * scale) };
}

// Keep the full campaign as the comparison baseline, including impressions from ads paused mid-day.
export function adImages(campaigns, rows, db, at, checked) {
  const hour = S.hourOf(at);
  const images = db.promo('$images', 'images')?.value || {};
  const sources = db.sources();
  const failed = sources.some((row) => row.game === '$ads' && row.source === 'campaigns' && row.error_at > checked);
  const stale = failed || !checked || at - checked > STALE;
  const recent = new Map();
  for (const row of rows) {
    if (row.hour <= hour - 24 || row.hour > hour) continue;
    const id = String(row.ad);
    if (!recent.has(id)) recent.set(id, []);
    recent.get(id).push(row);
  }
  const groups = [];
  for (const campaign of campaigns) {
    const canEdit = editable(campaign, at);
    const active = campaign.status === 'ACTIVE' && canEdit;
    const hours = campaign.ads.flatMap((ad) => recent.get(ad.id) || []);
    if (!canEdit && !hours.length) continue;
    const impressions = sumOf(hours, 'impressions'), clicks = sumOf(hours, 'clicks');
    const pooled = div(clicks, impressions);
    const unknown = stale || campaign.adsRead === false;
    const source = sources.find((row) => row.game === campaign.game.id && row.source === 'ads');
    const delayed = !source?.ok_at || at - source.ok_at > STALE || source.error_at > source.ok_at;
    const ads = campaign.ads.filter((ad) => active || recent.has(ad.id)).map((ad) => {
      const data = recent.get(ad.id) || [];
      const n = windowSum(data, hour - 23, hour);
      const last6 = windowSum(data, hour - 5, hour);
      const live = !unknown && serving(campaign, at) && ad.status === 'ACTIVE' && ad.delivery === 'SERVING'
        && (!ad.review || ad.review === 'APPROVED');
      let verdict = null;
      if (pooled !== null && n.impressions >= 200 && impressions > n.impressions) {
        const [low, high] = wilson(n.clicks, n.impressions);
        if (low > pooled) verdict = 'better';
        else if (high < pooled) verdict = 'worse';
      }
      return {
        Id: ad.id, Asset: ad.asset, Image: ad.asset ? images[ad.asset]?.url || null : null, Status: ad.status, Review: ad.review, Delivery: ad.delivery,
        Live: live, Reported: data.length > 0, Impressions: n.impressions, Clicks: n.clicks, Spend: n.spend,
        ClickRate: div(n.clicks, n.impressions), Share: div(n.impressions, impressions),
        Last6: div(last6.clicks, last6.impressions), CostPerClick: div(n.spend, n.clicks), Verdict: verdict,
      };
    }).sort((a, b) => Number(b.Live) - Number(a.Live) || b.Impressions - a.Impressions);
    const live = ads.filter((ad) => ad.Live).length;
    groups.push({
      Id: campaign.id, Campaign: campaign.name, Game: campaign.game.id, GameName: campaign.game.name,
      Status: campaign.status, Delivery: campaign.delivery, Reasons: campaign.reasons, Objective: campaign.objective,
      Budget: campaign.budget, Start: campaign.start, End: campaign.end, Editable: canEdit && !unknown,
      Unknown: unknown, Delayed: delayed, Live: live, Ads: ads, ClickRate: pooled, Impressions: impressions,
      Clicks: clicks, Spend: sumOf(hours, 'spend'), Forecast: live && !delayed ? forecast(campaign, hours, at) : null,
    });
  }
  groups.sort((a, b) => Number(!!b.Live) - Number(!!a.Live) || b.Spend - a.Spend);
  return { Type: 'AdImages', Title: 'Live ads', Checked: checked, Stale: stale, Groups: groups };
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
