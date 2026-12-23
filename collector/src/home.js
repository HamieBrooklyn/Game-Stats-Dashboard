// Home, hourly: how much Roblox's Home shows each game, per thumbnail and UTC hour (the Analytics Query API's
// ThumbnailImpressions and ThumbnailQualifiedPlays at OneHour, by ThumbnailAsset, with the same key), and the
// game's homepage thumbnails and its thumbnail test (Open Cloud's thumbnail personalization API: it needs
// universe.thumbnail:read). Read every 30 minutes.
//
// Roblox's hours come about 3–4 hours late, and Roblox keeps them 30 days; the collector keeps its own copy
// (home_hours, 35 days). Home's play-through rate by the day (RFYPlayThroughRate) is only daily: it's on the
// Benchmarks cards (analytics.js). Impressions are the hourly sign of how hard Roblox is pushing the game: more
// impressions than the same hours a day (or a week) before is Home giving it more.

import * as S from './stats.js';
import { wilson } from './money.js';
import { refreshImages } from './ads.js';

const EVERY = 30 * 60 * 1000;
const FIRST_DELAY = 45 * 1000;
const REREAD_HOURS = 30; // Roblox fills hours in late: the last day and a bit is read again each time
const BACKFILL_DAYS = 15; // once per game, in BACKFILL_CHUNK-hour pieces
const BACKFILL_CHUNK = 72;
const KEEP_HOURS = 35 * 24;
const PUSH_HOURS = 6; // "pushing now": Roblox's newest hours against the same hours a day and a week before
const API = '/thumbnail-personalization-api/v1/universes';

// The two hourly series (seriesOf, by ThumbnailAsset) as home_hours rows
export function homeRows(impressions, plays) {
  const rows = new Map();
  const add = (series, field) => {
    for (const entry of series) {
      const asset = entry.key.ThumbnailAsset;
      if (!asset) continue;
      for (const point of entry.points) {
        const hour = S.hourOf(point.t);
        const key = `${asset}\u0000${hour}`;
        const row = rows.get(key) || { asset, hour, impressions: 0, plays: 0 };
        row[field] = point.value;
        rows.set(key, row);
      }
    }
  };
  add(impressions, 'impressions');
  add(plays, 'plays');
  return [...rows.values()];
}

// The game's homepage thumbnails and its test, as kept: { thumbnails: [{ id, asset, moderation, status, inTest }], test: { id, since } | null }
export function thumbsOf(list, active) {
  const config = (active?.personalizedConfigs || []).find((entry) => entry.personalizedConfigStatus === 'Active') || null;
  const inTest = new Set((config?.thumbnails || []).filter((entry) => entry.personalizedThumbnailStatus === 'Active').map((entry) => String(entry.assetId)));
  return {
    thumbnails: (list?.homepageThumbnails || []).map((entry) => ({
      id: entry.homepageThumbnailId, asset: String(entry.assetId), moderation: entry.moderationStatus || null,
      status: entry.homepageThumbnailStatus || null, inTest: inTest.has(String(entry.assetId)),
    })),
    test: config ? { id: config.id, since: Math.floor(Date.parse(config.createdUtc) / 1000) || null, count: inTest.size } : null,
  };
}

export function createHome({ games, db, log, onChange, client, fetchJson, base = 'https://apis.roblox.com' }) {
  let timer = null, running = false;
  const refusedThumbs = new Set();

  async function readHours(game, from, to) {
    const impressions = await client.series(game.universeId, 'ThumbnailImpressions', 'OneHour', from, to, ['ThumbnailAsset']);
    const plays = await client.series(game.universeId, 'ThumbnailQualifiedPlays', 'OneHour', from, to, ['ThumbnailAsset']);
    db.putHomeHours(game.id, homeRows(impressions, plays));
  }

  async function readThumbs(game, at) {
    try {
      const list = await client.call('GET', `${base}${API}/${game.universeId}/thumbnails`, undefined, game.universeId);
      const active = await client.call('GET', `${base}${API}/${game.universeId}/personalization?status=Active`, undefined, game.universeId);
      db.putPromo(game.id, 'thumbs', thumbsOf(list, active), at);
      refusedThumbs.delete(game.id);
    } catch (error) {
      if ((error.status === 401 || error.status === 403) && !refusedThumbs.has(game.id)) log(`${game.id}: Roblox refused the key for thumbnails: give it universe.thumbnail:read (${error.message})`);
      else if (error.status !== 401 && error.status !== 403) log(`${game.id}: reading thumbnails failed: ${error.message}`);
      if (error.status === 401 || error.status === 403) refusedThumbs.add(game.id);
    }
  }

  async function refresh() {
    if (running) return;
    running = true;
    let changed = false;
    try {
      for (const game of games) {
        if (!game.universeId) continue;
        const at = S.now();
        const hour = S.hourOf(at);
        try {
          if (!db.promo(game.id, 'homeBackfill')) {
            for (let from = hour - BACKFILL_DAYS * 24; from <= hour; from += BACKFILL_CHUNK) await readHours(game, from * 3600, Math.min(from + BACKFILL_CHUNK, hour + 1) * 3600);
            db.putPromo(game.id, 'homeBackfill', { at }, at);
          } else {
            await readHours(game, (hour - REREAD_HOURS) * 3600, (hour + 1) * 3600);
          }
          db.sourceOk(game.id, 'home', at);
          changed = true;
        } catch (error) {
          db.sourceFailed(game.id, 'home', error.message, at);
          if (error.status === 401 || error.status === 403) log(`${game.id}: Roblox analytics refused the key for Home's numbers (${error.message})`);
          else log(`${game.id}: reading Home's numbers failed: ${error.message}`);
        }
        await readThumbs(game, at);
      }
      const assets = games.flatMap((game) => (db.promo(game.id, 'thumbs')?.value?.thumbnails || []).map((thumb) => thumb.asset));
      try {
        await refreshImages(db, assets, fetchJson, S.now());
      } catch (error) {
        log(`home: thumbnail images: ${error.message}`);
      }
      db.pruneHomeHours(S.hourOf(S.now()) - KEEP_HOURS);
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

// --- The Home page ---

const div = (a, b) => (b > 0 ? a / b : null);
const hourText = (hour) => {
  const date = new Date(hour * 3600 * 1000);
  return `${date.getUTCDate()} ${String(date.getUTCHours()).padStart(2, '0')}:00`;
};

// Per hour, every thumbnail added up: Map hour -> { impressions, plays }
function byHour(rows) {
  const hours = new Map();
  for (const row of rows) {
    const entry = hours.get(row.hour) || { impressions: 0, plays: 0 };
    entry.impressions += row.impressions;
    entry.plays += row.plays;
    hours.set(row.hour, entry);
  }
  return hours;
}

// Roblox's newest hour with any impressions (its numbers come hours late), or null
export function newestHour(rows) {
  let newest = null;
  for (const row of rows) if (row.impressions > 0 && (newest === null || row.hour > newest)) newest = row.hour;
  return newest;
}

const sumHours = (hours, from, to) => {
  const out = { impressions: 0, plays: 0 };
  for (let hour = from; hour <= to; hour++) {
    const entry = hours.get(hour);
    if (!entry) continue;
    out.impressions += entry.impressions;
    out.plays += entry.plays;
  }
  return out;
};

// How hard Home pushes the game: Roblox's newest PUSH_HOURS against the same hours a day and a week before
export function pushOf(rows) {
  const newest = newestHour(rows);
  if (newest === null) return null;
  const hours = byHour(rows);
  const from = newest - PUSH_HOURS + 1;
  return {
    newest,
    now: sumHours(hours, from, newest),
    day: sumHours(hours, from - 24, newest - 24),
    week: sumHours(hours, from - 168, newest - 168),
    last24: sumHours(hours, newest - 23, newest),
    before24: sumHours(hours, newest - 47, newest - 24),
  };
}

export function homeData(game, db, at = S.now()) {
  return { game, rows: db.homeHours(game.id, S.hourOf(at) - KEEP_HOURS), thumbs: db.promo(game.id, 'thumbs')?.value || null };
}

// The Home page for one game (list of one) or every game (perGame: a row per game)
export function homeWidgets(list, db, at, { perGame = false } = {}) {
  const all = list.flatMap((entry) => entry.rows);
  const push = pushOf(all);
  if (!push) return [{ Type: 'Text', Text: perGame ? 'No Home numbers from Roblox yet.' : 'No Home numbers from Roblox for this game yet (it needs universe.analytics:read on the key, and some impressions).' }];
  const hours = byHour(all);
  const lag = at - (push.newest + 1) * 3600;
  const lagText = lag < 3600 ? `${Math.max(1, Math.round(lag / 60))} min` : `${Math.floor(lag / 3600)} h ${Math.round((lag % 3600) / 60)} min`;
  const note = {
    Type: 'Text',
    Text: `Roblox's newest hour: ${hourText(push.newest)} UTC, which ended ${lagText} ago (Roblox's Home numbers come 3–4 hours late, read every 30 minutes). Impressions: how often Home showed the game's thumbnail. Qualified plays: plays that came from them.`,
  };
  const tiles = {
    Type: 'Tiles',
    Items: [
      { Label: `Impressions, newest ${PUSH_HOURS} h`, Value: push.now.impressions, Prev: push.day.impressions, Format: 'int' },
      { Label: `vs a week before`, Value: push.now.impressions, Prev: push.week.impressions || null, Format: 'int' },
      { Label: 'Impressions, 24 h', Value: push.last24.impressions, Prev: push.before24.impressions, Format: 'int' },
      { Label: 'Qualified plays, 24 h', Value: push.last24.plays, Prev: push.before24.plays, Format: 'int' },
      { Label: 'Play-through, 24 h', Value: div(push.last24.plays, push.last24.impressions), Prev: div(push.before24.plays, push.before24.impressions), Format: 'pct' },
    ],
  };
  const shown = Array.from({ length: 72 }, (_, index) => push.newest - 71 + index);
  const impressions = {
    Type: 'Line', Title: 'Home impressions per hour', Format: 'int', Labels: shown.map(hourText),
    Series: [
      { Name: 'Impressions', Values: shown.map((hour) => hours.get(hour)?.impressions ?? null) },
      { Name: 'The same hour, a day before', Values: shown.map((hour) => hours.get(hour - 24)?.impressions ?? null) },
    ],
  };
  // Play-through over the 6 hours up to each hour, so a quiet hour doesn't swing it
  const rolling = (hour) => {
    const sum = sumHours(hours, hour - 5, hour);
    return sum.impressions >= 20 ? sum.plays / sum.impressions : null;
  };
  const ptr = {
    Type: 'Line', Title: 'Home play-through rate (6 hours up to each hour)', Format: 'pct', Labels: shown.map(hourText),
    Series: [{ Name: 'Play-through', Values: shown.map(rolling) }, { Name: 'A day before', Values: shown.map((hour) => rolling(hour - 24)) }],
  };
  const widgets = [note, tiles, impressions, ptr];
  if (perGame) widgets.push(gamesTable(list));
  else widgets.push(thumbnailsWidget(list[0], db, push.newest));
  return widgets;
}

// The all-games page: a row per game
function gamesTable(list) {
  return {
    Type: 'Table', Title: 'Games',
    Columns: [{ Name: 'Game', Format: 'text' }, { Name: `Impressions, newest ${PUSH_HOURS} h`, Format: 'int' }, { Name: 'vs a day before', Format: 'signedpct' },
      { Name: 'vs a week before', Format: 'signedpct' }, { Name: 'Impressions 24h', Format: 'int' }, { Name: 'Qualified plays 24h', Format: 'int' }, { Name: 'Play-through 24h', Format: 'pct' }],
    Rows: list.map((entry) => {
      const push = pushOf(entry.rows);
      if (!push) return [entry.game.name, null, null, null, null, null, null];
      const change = (now, before) => (before > 0 ? now / before - 1 : null);
      return [entry.game.name, push.now.impressions, change(push.now.impressions, push.day.impressions), change(push.now.impressions, push.week.impressions),
        push.last24.impressions, push.last24.plays, div(push.last24.plays, push.last24.impressions)];
    }),
  };
}

// Each thumbnail Home showed in the last 7 days, or that's in the game's thumbnails: its share of impressions and
// its play-through against the game's, "clearly" meaning beyond a 90% interval. Roblox's test picks a winner per
// kind of player, so one that's lower overall can still win some players.
export function thumbnailsWidget(entry, db, newest) {
  const images = db.promo('$images', 'images')?.value || {};
  const kept = entry.thumbs?.thumbnails || [];
  const stats = new Map();
  for (const row of entry.rows) {
    const item = stats.get(row.asset) || { day: { impressions: 0, plays: 0 }, week: { impressions: 0, plays: 0 } };
    if (row.hour > newest - 24 && row.hour <= newest) { item.day.impressions += row.impressions; item.day.plays += row.plays; }
    if (row.hour > newest - 168 && row.hour <= newest) { item.week.impressions += row.impressions; item.week.plays += row.plays; }
    stats.set(row.asset, item);
  }
  const assets = new Set([...kept.map((thumb) => thumb.asset), ...[...stats].filter(([, item]) => item.week.impressions > 0).map(([asset]) => asset)]);
  const total = { day: 0, week: { impressions: 0, plays: 0 } };
  for (const asset of assets) {
    const item = stats.get(asset);
    if (!item) continue;
    total.day += item.day.impressions;
    total.week.impressions += item.week.impressions;
    total.week.plays += item.week.plays;
  }
  const pooled = div(total.week.plays, total.week.impressions);
  const items = [...assets].map((asset) => {
    const thumb = kept.find((entryThumb) => entryThumb.asset === asset) || null;
    const item = stats.get(asset) || { day: { impressions: 0, plays: 0 }, week: { impressions: 0, plays: 0 } };
    let verdict = null;
    if (pooled !== null && item.week.impressions >= 300 && assets.size > 1) {
      const [low, high] = wilson(item.week.plays, item.week.impressions);
      if (low > pooled) verdict = 'better';
      else if (high < pooled) verdict = 'worse';
    }
    return {
      Asset: asset, Image: images[asset]?.url || null, InTest: thumb?.inTest || false, Status: thumb?.status || (thumb ? null : 'Removed'), Moderation: thumb?.moderation || null,
      Impressions24: item.day.impressions, Share24: div(item.day.impressions, total.day), Impressions7: item.week.impressions, Plays7: item.week.plays,
      Rate7: div(item.week.plays, item.week.impressions), Verdict: verdict,
    };
  }).sort((a, b) => (b.Impressions7 || 0) - (a.Impressions7 || 0));
  return { Type: 'HomeThumbs', Title: 'Thumbnails on Home', Test: entry.thumbs?.test || null, Rate7: pooled, Items: items };
}
