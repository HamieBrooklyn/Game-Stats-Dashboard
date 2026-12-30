// Builds every view the dashboard asks for from the cache, after each poll, so requests only serve ready JSON
// (with an ETag). Per game: Overview (with Roblox's benchmark cards, benchmarks.js), Funnels, Money and Live
// (the panel's math, query.js / funnels.js, with money.js on top). All games:
// totals added up the right way (sums of counts, never averages of percentages), each game's status, and
// players online over 24 hours from the collector's own 15 s samples.

import crypto from 'node:crypto';
import * as S from './stats.js';
import { overviewTab, liveTab, funnelsTab, moneyTab, funnelDefsOf, ratio, rangeLabel, sinceNote, loadRange, datesRange, lastRange, lastOverview, lastNote, datesNote, parseCustom } from './query.js';
import { presentFunnels } from './present.js';
import { itemHistory, adviseItems, salesNow, presentMoney, moneyTotals, moneyAll } from './money.js';
import { benchmarksWidget, WINDOWS as BENCH_WINDOWS } from './benchmarks.js';
import { peerSessions } from './peers.js';
import { milestonesWidget, engagedWidget, engagedEntry, reachedOf } from './milestones.js';
import { adsData, adsWidgets } from './ads.js';
import { homeData, homeWidgets } from './home.js';
import { personOf, playerDetail, tasteWidget } from './players.js';
import { audienceData, audienceWidgets, fitReader } from './ideal.js';
import { isCached, isDevPlace, mainGames } from './cached.js';
import { gameEvents } from './nextevent.js';
import { earningsView } from './earnings.js';

const RANGE_IDS = [...Object.keys(S.RANGES), S.SINCE_UPDATE]; // the panel's ranges, then "since update"
const SAMPLE_BIN = 300; // the online line's bins: 5 minutes

// How long a source may go without a good read before the game counts as stale (live is read every 15 s,
// buckets every 60 s; one failed read is a blip, not an outage)
export const LIVE_STALE = 120;
export const STORE_STALE = 300;

const minutes = (seconds) => `${Math.max(1, Math.round(seconds / 60))} min`;

// What a game's data sources look like right now. Each source is judged on its own, so working live reads
// can't hide failing DataStore reads (or the other way round).
export function gameStatus(game, sources, read, at) {
  if (game.push) return pushedStatus(game, sources, at);
  if (!game.universeId) return { state: 'unconfigured', label: 'Not set up', detail: 'No universe id in games.json yet.' };
  const of = (source) => sources.find((row) => row.game === game.id && row.source === source) || {};
  const live = of('live'), store = of('datastore'), feedback = of('feedback');
  const failing = (source) => (source.error_at || 0) > (source.ok_at || 0);
  if (!store.ok_at) {
    return store.error_at
      ? { state: 'error', label: "Can't read stats", detail: store.error }
      : { state: 'pending', label: 'Starting', detail: 'First reads are on their way.' };
  }
  const storeAge = at - store.ok_at;
  if (failing(store) && storeAge > STORE_STALE) return { state: 'error', label: "Can't read stats", detail: `No good read for ${minutes(storeAge)}: ${store.error}` };
  const hasStats = Boolean(read(S.DEFS_KEY)) || Boolean(read(S.dayKey(S.dayOf(at), 0)));
  if (!hasStats) return { state: 'empty', label: 'No stats yet', detail: "This game's admin panel doesn't record stats yet (update its Spotlight Admin copy)." };
  if (storeAge > STORE_STALE) return { state: 'stale', label: 'Stale', detail: `Stats last read ${minutes(storeAge)} ago` };
  const liveAge = live.ok_at ? at - live.ok_at : Infinity;
  if (liveAge > LIVE_STALE) {
    return { state: 'stale', label: 'Stale', detail: live.ok_at ? `Live servers last read ${minutes(liveAge)} ago${live.error ? `: ${live.error}` : ''}` : `Can't read live servers${live.error ? `: ${live.error}` : ''}` };
  }
  if (game.feedback && failing(feedback)) return { state: 'ok', label: 'Live', detail: `Reading normally, but feedback fails: ${feedback.error}` };
  return { state: 'ok', label: 'Live', detail: 'Reading normally' };
}

// A game that sends its own stats (pushed.js): only its servers can say anything, so silence means none is running
// (or none can reach the dashboard), never an error.
function pushedStatus(game, sources, at) {
  const heard = sources.find((row) => row.game === game.id && row.source === 'live')?.ok_at;
  if (!heard) return { state: 'pending', label: 'Waiting for the game', detail: 'Its servers have sent nothing yet. See Add a game.' };
  if (at - heard > LIVE_STALE) return { state: 'idle', label: 'No servers', detail: 'Its servers send the stats, and none is running (or none can reach the dashboard).' };
  return { state: 'ok', label: 'Live', detail: 'Its servers are sending stats' };
}

// Players online summed over games, in 5-minute bins (each game's average in a bin). A bin where any game that
// reported in the last 24 hours (from its first sample on) has no sample is a gap, never a smaller total that
// would look like a drop.
export function onlineSeries(games, samples, at) {
  const start = Math.floor((at - 86400) / SAMPLE_BIN) * SAMPLE_BIN;
  const bins = Math.ceil((at - start) / SAMPLE_BIN);
  const perGame = new Map();
  for (const row of samples) {
    const index = Math.floor((row.t - start) / SAMPLE_BIN);
    if (index < 0 || index >= bins) continue;
    let list = perGame.get(row.game);
    if (!list) perGame.set(row.game, (list = Array.from({ length: bins }, () => ({ sum: 0, n: 0 }))));
    list[index].sum += row.players;
    list[index].n++;
  }
  const series = games.filter((game) => perGame.has(game.id)).map((game) => ({
    Name: game.name,
    Slot: game.slot,
    Values: perGame.get(game.id).map((bin) => (bin.n ? bin.sum / bin.n : null)),
  }));
  const firstBin = series.map((entry) => entry.Values.findIndex((value) => value !== null));
  const total = Array.from({ length: bins }, (_, index) => {
    const values = series.filter((_, i) => index >= firstBin[i]).map((entry) => entry.Values[index]);
    return values.length && values.every((value) => value !== null) ? values.reduce((a, b) => a + b, 0) : null;
  });
  const labels = Array.from({ length: bins }, (_, index) => {
    const date = new Date((start + index * SAMPLE_BIN) * 1000);
    return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
  });
  return { labels, total, series };
}

// Players online now across games, or null when a game that should report has no fresh count
export function playingNow(rows) {
  const expected = rows.filter((row) => row.status.state !== 'unconfigured' && row.status.state !== 'empty' && row.status.state !== 'pending');
  if (!expected.length || expected.some((row) => row.online === null || row.online === undefined)) return null;
  return expected.reduce((total, row) => total + row.online, 0);
}

// The ETag leaves out "at" (when the view was built), so an unchanged view really answers 304
function withEtag(body) {
  const json = JSON.stringify(body);
  const { at, ...content } = body;
  return { json, etag: `"${crypto.createHash('sha1').update(JSON.stringify(content)).digest('base64url').slice(0, 20)}"` };
}

// Everything about a game that's the same in every range: its status, live servers, item history and
// suggestions, sales right now, the benchmark cards, highly engaged players and milestones
function gameContext(game, games, db, sources, feed, at) {
  // Each entry decoded once per build: the same buckets are read by every range and tab
  const decoded = new Map();
  const read = (key) => {
    if (!decoded.has(key)) decoded.set(key, db.entry(game.id, key)?.value ?? undefined);
    return decoded.get(key);
  };
  const status = gameStatus(game, sources, read, at);
  // Live servers only while fresh: an old count is never shown as "playing now"
  const liveEntry = db.entry(game.id, '$live');
  const servers = liveEntry && liveEntry.fetchedAt >= at - (game.push ? LIVE_STALE : LIVE_STALE / 2) ? liveEntry.value : null;
  // Its next Roblox event and whether the update for it is on every server (nextevent.js)
  const events = gameEvents(game, db, servers, at);
  const base = { game: { id: game.id, name: game.name, slot: game.slot, icon: game.icon || null, thumbs: game.thumbs || [], events }, status, at, utc: true };
  const ctx = { game, read, status, base, servers, events };
  if (!game.universeId) return ctx;
  // Item history and suggestions use the 60 days of day buckets (the 30d range and the one before it), whatever
  // the range shown
  ctx.thirty = loadRange(game, read, '30d', '', at);
  ctx.history = itemHistory(game, read, at, ctx.thirty);
  ctx.advice = adviseItems(ctx.history);
  ctx.now = salesNow(game, read, at);
  ctx.feed = feed.filter((sale) => sale.game === game.id);
  // Roblox's benchmark cards, counted live (the same in every range: they have their own 7/30-day windows)
  ctx.benchmarks = benchmarksWidget(game, read, at, db.benchmarks ? db.benchmarks(game.id) : null, { ...benchmarkContext(game, games, db, at), roblox: db.robloxMetrics ? db.robloxMetrics(game.id) : null, hub: db.hubBenchmarks ? db.hubBenchmarks(game.id) : null });
  // Roblox's highly engaged players (the big counter; only for the owner's own games) first, the game's milestones last (milestones.js)
  ctx.engaged = db.engagedHistory && !game.push ? engagedWidget(game, db) : null;
  ctx.milestones = db.milestones && !isDevPlace(game) ? milestonesWidget(game, db) : null;
  // When it was made, released and first advertised, and how many days it's been live (the Overview's first card)
  ctx.launch = launchOf(game, read, db, at);
  // Join server: each server's own place (its heartbeat) or the game's start place (Roblox's games API, games.json
  // "placeId"), which is also where the top bar's Join game goes
  const place = Number(game.placeId) || (db.peer ? db.peer(Number(game.universeId))?.place : null) || null;
  ctx.place = place;
  // Each player online with how good they are for us (Fit: ideal.js), the size of their bubble
  const fit = db.player && db.promo && servers?.length ? fitReader(game, db) : () => null;
  const personFor = (name, server) => {
    const person = personOf(name, server, db, game, at);
    return { ...person, Fit: fit(person.UserId) };
  };
  ctx.live = liveTab(game, read, servers, at, db.player ? personFor : undefined, place);
  // What its players favorited on Roblox, after the servers (players.js)
  if (db.favorites && !game.push) {
    const after = ctx.live.widgets.findIndex((widget) => widget.Type === 'Servers');
    ctx.live.widgets.splice(after === -1 ? ctx.live.widgets.length : after + 1, 0, tasteWidget(game, games, db, ctx.live.people, at));
  }
  return ctx;
}

// Tiles that need each player once a day: not countable over a stretch of minutes
const DAILY_TILES = new Set(['Paying player-days', 'Conversion', 'Robux / player-day', 'Robux / payer-day']);

// One game's Overview, Funnels and Money for one range (a panel range, "since update", or picked days or
// seconds: `custom`), set into `views` under `key`. Returns what the all-games pages add up.
function gameRange(ctx, views, key, rangeId, custom, at, extra) {
  const { game, read, base, status } = ctx;
  let range, overview, funnelsAt = at, top = [];
  if (custom?.id === S.LAST) {
    range = lastRange(game, read, extra.rowsOf(game.id), custom, at);
    overview = lastOverview(read, range, extra.samples(game.id, range.from, range.to), extra.samples(game.id, range.from - range.seconds, range.from));
    range.cohortDays = S.dayOf(at) - S.dayOf(range.from) + 1;
    range.cohortLabel = range.cohortDays === 1 ? 'today' : `${range.cohortDays} days this touches`;
    top = [lastNote(range, extra.minutesFrom(game.id))];
  } else if (custom?.id === S.DATES) {
    range = datesRange(game, read, custom);
    // Retention and new-player funnels as of the last day picked
    funnelsAt = Math.min(at, (custom.to + 1) * 86400 - 1);
    overview = overviewTab(game, read, rangeId, funnelsAt, range);
    range.cohortDays = range.count;
    range.cohortLabel = 'days picked';
    top = [datesNote(custom, extra.firstDay(game.id))];
  } else {
    overview = overviewTab(game, read, rangeId, at, ctx.thirty && rangeId === '30d' ? ctx.thirty : undefined);
    range = overview.range;
    if (rangeId === S.SINCE_UPDATE) top = [sinceNote(range)];
  }
  // A past day picked isn't still in progress: its charts end solid
  const finished = custom?.id === S.DATES && custom.to < S.dayOf(at);
  const settle = (widgets) => (finished ? widgets.map((widget) => (widget?.Type === 'Line' ? { ...widget, Partial: false } : widget)) : widgets);
  const label = rangeLabel(rangeId, custom);
  const [overviewTiles, ...overviewRest] = overview.widgets;
  views.set(`/v1/games/${game.id}/overview?range=${key}`, withEtag({ ...base, range: key, widgets: settle([ctx.launch && { Type: 'Launch', ...ctx.launch }, ctx.engaged, ...top, overviewTiles, ctx.benchmarks, ...overviewRest, ctx.milestones].filter(Boolean)) }));
  const funnels = presentFunnels(funnelsTab(game, read, rangeId, funnelsAt, range).widgets, {
    funnels: funnelDefsOf(read(S.DEFS_KEY)),
    notes: game.funnelNotes || {},
    rangeLabel: rangeId === '24h' ? 'last day' : label,
  });
  views.set(`/v1/games/${game.id}/funnels?range=${key}`, withEtag({ ...base, range: key, widgets: [...top, ...funnels] }));
  const money = moneyTab(game, read, rangeId, at, range);
  if (custom?.id === S.LAST) money.widgets[0] = { ...money.widgets[0], Items: money.widgets[0].Items.filter((item) => !DAILY_TILES.has(item.Label)) };
  const moneyWidgets = presentMoney(money, { game, history: ctx.history, advice: ctx.advice, now: ctx.now, feed: ctx.feed, rangeLabel: label });
  views.set(`/v1/games/${game.id}/money?range=${key}`, withEtag({ ...base, range: key, widgets: settle([...top, ...moneyWidgets]) }));
  return {
    totals: { game, totals: overview.totals, status, since: range.update },
    money: ['ok', 'stale', 'idle'].includes(status.state) ? { game, history: ctx.history, advice: ctx.advice, now: ctx.now, ...moneyTotals(money, ctx.history, game) } : null,
  };
}

// The all-games Overview and Money for one range. games, gameRows, totals and money: the main games only;
// cachedRows and cachedTotals: the cached ones and the dev places, listed on their own (cached.js) and never added up.
function allRange(views, key, rangeId, custom, at, { games, gameRows, totals, money, shared, cachedRows = [], cachedTotals = [], friends = [] }) {
  const describe = (row) => {
    const entry = [...totals, ...cachedTotals].find((item) => item.game.id === row.game.id);
    const t = entry?.totals;
    return {
      id: row.game.id, name: row.game.name, slot: row.game.slot, universe: Number(row.game.universeId) || null, icon: row.game.icon || null, thumbs: row.game.thumbs || [], place: row.place, status: row.status,
      online: row.online, servers: row.servers, returning: row.returning ?? null, away: row.away ?? null,
      players: t ? t.players : null, newPlayers: t ? t.newUsers : null,
      avgSession: t ? ratio(t.sessionSum, t.sessionsEnded) : null, robux: t ? t.robux : null,
      d1: t && t.d1Size > 0 ? t.d1Back / t.d1Size : null,
      spark: t ? t.activeSeries : [], labels: t ? t.labels : [],
      since: entry?.since ? { at: entry.since.at, text: entry.since.text } : null,
      released: row.launch?.Released ?? null, daysLive: row.launch?.Live ?? null, events: row.events ?? null,
      ...(row.game.push ? { friend: true } : {}),
      // (its main game's id only for who sees that one too)
      ...(isDevPlace(row.game) ? { dev: true, ...(shared.ids.has(row.game.devOf) ? { devOf: row.game.devOf } : {}) } : {}),
    };
  };
  const sum = (field) => totals.reduce((total, entry) => total + (entry.totals[field] || 0), 0);
  const reporting = gameRows.filter((row) => ['ok', 'stale', 'idle'].includes(row.status.state));
  const d1Size = sum('d1Size'), d1Back = sum('d1Back');
  const minutes = custom?.id === S.LAST; // no players counted once, conversion or D1 over a stretch of minutes
  views.set(`/v1/overview?range=${key}`, withEtag({
    at,
    range: key,
    coverage: { reporting: reporting.length, total: games.length },
    kpis: {
      // Unknown while any game that should report has no fresh count: never a partial total
      online: playingNow(gameRows),
      playersSummed: minutes ? null : sum('players'),
      newPlayers: sum('newUsers'),
      avgSession: ratio(sum('sessionSum'), sum('sessionsEnded')),
      robux: sum('robux'),
      conversion: minutes ? null : ratio(sum('payers'), sum('playerDays')),
      d1: !minutes && d1Size > 0 ? d1Back / d1Size : null,
    },
    online: shared.online,
    engaged: shared.engaged,
    milestones: shared.reached.slice(0, 8),
    games: gameRows.map(describe),
    cached: cachedRows.filter((row) => !isDevPlace(row.game)).map(describe),
    dev: cachedRows.filter((row) => isDevPlace(row.game)).map(describe),
    friends,
  }));
  views.set(`/v1/money?range=${key}`, withEtag({
    at, range: key,
    coverage: { reporting: money.length, total: games.filter((game) => game.universeId).length },
    widgets: moneyAll(money, { feed: shared.feed, games, rangeLabel: rangeLabel(rangeId, custom), perGame: rangeId === S.SINCE_UPDATE }),
  }));
}

// What every range's pages share, and each game's context
function prepare(games, db, at) {
  const sources = db.sources();
  const ids = new Set(games.map((game) => game.id));
  const feed = db.salesSince(at - 86400).filter((sale) => ids.has(sale.game)); // the sales feed: the last 24 hours
  const contexts = games.map((game) => gameContext(game, games, db, sources, feed, at));
  // A game whose panel sends nothing yet has no count: an empty server list there isn't "0 playing"
  const reports = (ctx) => ctx.live && ctx.status.state !== 'empty';
  const rowOf = (ctx) => ({ game: ctx.game, status: ctx.status, online: reports(ctx) ? ctx.live.online : null, servers: reports(ctx) ? ctx.live.servers : null, returning: ctx.live ? ctx.live.returning : null, away: ctx.live ? ctx.live.away : null, launch: ctx.launch, events: ctx.events || null, place: ctx.place || null });
  const main = mainGames(games, db);
  const shown = new Set(main.map((game) => game.id));
  const gameRows = contexts.filter((ctx) => shown.has(ctx.game.id)).map(rowOf);
  const cachedRows = contexts.filter((ctx) => !shown.has(ctx.game.id)).map(rowOf);
  const configured = main.filter((game) => game.universeId);
  const shared = {
    ids,
    feed: feed.filter((sale) => shown.has(sale.game)),
    online: onlineSeries(main, db.ccuSince(at - 86400 - SAMPLE_BIN), at),
    engaged: db.engagedHistory ? configured.filter((game) => !game.push).map((game) => engagedEntry(game, db)) : [],
    reached: db.milestones ? reachedOf(main, db) : [],
  };
  return { contexts, main, shown, gameRows, cachedRows, shared };
}

// A friend's game (pushed.js) in the owner's list: what the list shows of it, without building its pages (they're
// built when someone opens them)
export function friendRow(game, db, at = S.now()) {
  const live = db.entry(game.id, '$live');
  const servers = live && live.fetchedAt >= at - LIVE_STALE && Array.isArray(live.value) ? live.value : null;
  return {
    id: game.id, name: game.name, slot: game.slot, universe: Number(game.universeId) || null, icon: game.icon || null, thumbs: game.thumbs || [], place: Number(game.placeId) || null,
    status: gameStatus(game, db.sources(), () => undefined, at),
    online: servers ? servers.reduce((sum, server) => sum + (server.Players || 0), 0) : null, servers: servers ? servers.length : null, events: gameEvents(game, db, servers, at), friend: true,
  };
}

// Every view of the panel's ranges and "since update" (built after each poll), plus Live, feedback, milestones
// and each game's calendar. friends: the friends' games to list next to them (friendRow), never counted.
export function buildViews(games, db, at = S.now(), friends = []) {
  const views = new Map();
  const { contexts, main, shown, gameRows, cachedRows, shared } = prepare(games, db, at);
  for (const rangeId of RANGE_IDS) {
    const totals = [], money = [], cachedTotals = [];
    for (const ctx of contexts) {
      if (!ctx.game.universeId) continue;
      const result = gameRange(ctx, views, rangeId, rangeId, null, at, {});
      if (!shown.has(ctx.game.id)) { cachedTotals.push(result.totals); continue; }
      totals.push(result.totals);
      if (result.money) money.push(result.money);
    }
    allRange(views, rangeId, rangeId, null, at, { games: main, gameRows, totals, money, shared, cachedRows, cachedTotals, friends });
  }
  for (const ctx of contexts) {
    if (!ctx.game.universeId) continue;
    views.set(`/v1/games/${ctx.game.id}/live`, withEtag({ ...ctx.base, widgets: ctx.live.widgets }));
    // Each online player's details (the Live page's dialog)
    if (db.player) {
      for (const { person, server } of ctx.live.people || []) {
        if (person.UserId !== null) views.set(`/v1/games/${ctx.game.id}/players/${person.UserId}`, withEtag(playerDetail(ctx.game, person, server, db, ctx.read, at, games)));
      }
    }
    views.set(`/v1/games/${ctx.game.id}/calendar`, withEtag(calendarView([ctx], db, at)));
  }
  views.set('/v1/calendar', withEtag(calendarView(contexts.filter((ctx) => ctx.game.universeId && shown.has(ctx.game.id)), db, at)));
  // The same sales as real money, day by day and ahead (earnings.js)
  if (db.dayMoney) {
    for (const game of games) if (game.universeId) views.set(`/v1/games/${game.id}/earnings`, withEtag(earningsView([game], db, at)));
    views.set('/v1/earnings', withEtag(earningsView(main, db, at)));
  }
  // Ads Manager and Home (ads.js, home.js): each game's page, and every game's together
  if (db.adHours && db.homeHours) {
    const configured = contexts.filter((ctx) => ctx.game.universeId && !ctx.game.push);
    const ads = configured.map((ctx) => adsData(ctx.game, db, at));
    const home = configured.map((ctx) => homeData(ctx.game, db, at));
    configured.forEach((ctx, index) => {
      views.set(`/v1/games/${ctx.game.id}/ads`, withEtag({ ...ctx.base, widgets: adsWidgets([ads[index]], db, at) }));
      views.set(`/v1/games/${ctx.game.id}/home`, withEtag({ ...ctx.base, widgets: homeWidgets([home[index]], db, at) }));
    });
    views.set('/v1/ads', withEtag({ at, widgets: adsWidgets(ads.filter((entry, index) => shown.has(configured[index].game.id) && (entry.campaigns.length || entry.rows.length)), db, at, { perGame: true }) }));
    views.set('/v1/home', withEtag({ at, widgets: homeWidgets(home.filter((_, index) => shown.has(configured[index].game.id)), db, at, { perGame: true }) }));
  }
  // The Audience page (ideal.js): how close the players are to the ideal player, and where the engaged ones come from
  if (db.promo) {
    const configured = contexts.filter((ctx) => ctx.game.universeId && !ctx.game.push);
    const audience = configured.map((ctx) => audienceData(ctx.game, db, at));
    configured.forEach((ctx, index) => {
      views.set(`/v1/games/${ctx.game.id}/audience`, withEtag({ ...ctx.base, widgets: audienceWidgets([audience[index]]) }));
    });
    views.set('/v1/audience', withEtag({ at, widgets: audienceWidgets(audience.filter((_, index) => shown.has(configured[index].game.id)), { perGame: true }) }));
  }
  views.set('/v1/feedback', withEtag(feedbackView(games, db)));
  for (const game of games) views.set(`/v1/games/${game.id}/feedback`, withEtag(feedbackView([game], db)));
  // What the site celebrates: every reached milestone of these games, newest first
  views.set('/v1/milestones', withEtag({ at, items: shared.reached.slice(0, 200) }));
  return views;
}

// The views of one picked range (parseCustom), built when someone asks for it. `minutes`: the minute changes
// (minutes.js), for "Last ...".
export function buildCustomViews(games, db, custom, at = S.now(), minutes = null, friends = []) {
  const views = new Map();
  const { contexts, main, shown, gameRows, cachedRows, shared } = prepare(games, db, at);
  const extra = {
    rowsOf: (gameId) => (key) => (minutes ? minutes.rows(gameId, key) : []),
    minutesFrom: (gameId) => (minutes ? minutes.first(gameId) : null),
    samples: (gameId, from, to) => (db.ccuBetween ? db.ccuBetween(gameId, from, to) : []),
    firstDay: (gameId) => firstDayOf(db, gameId),
  };
  const totals = [], money = [], cachedTotals = [];
  for (const ctx of contexts) {
    if (!ctx.game.universeId) continue;
    const result = gameRange(ctx, views, custom.key, custom.id, custom, at, extra);
    if (!shown.has(ctx.game.id)) { cachedTotals.push(result.totals); continue; }
    totals.push(result.totals);
    if (result.money) money.push(result.money);
  }
  allRange(views, custom.key, custom.id, custom, at, { games: main, gameRows, totals, money, shared, cachedRows, cachedTotals, friends });
  return views;
}

// The first UTC day the collector has a day bucket of this game for (null: none)
function firstDayOf(db, gameId) {
  if (!db.dayKeys) return null;
  let first = null;
  for (const key of db.dayKeys(gameId)) {
    const day = Number(/^D(\d+)_/.exec(key)?.[1]);
    if (Number.isFinite(day) && (first === null || day < first)) first = day;
  }
  return first;
}

const RELEASE_NEW_PLAYERS = 10; // the first day with this many new players counts as the release

// When a game came to life (UTC days): Created on Roblox; its first ad (Ads: the first campaign start, ad hour
// shown or Roblox's day with ad plays, whichever is first); Released: games.json's "released" ("YYYY-MM-DD")
// when set, otherwise the earlier of the first ad and the first day with RELEASE_NEW_PLAYERS new players (a busy
// day on the collector's first day doesn't count: the release may be older). Live: whole days since the release.
export function launchOf(game, read, db, at) {
  const today = S.dayOf(at);
  const peer = db.peer && game.universeId ? db.peer(Number(game.universeId)) : null;
  const created = peer?.created ? S.dayOf(peer.created) : null;
  const adStarts = [];
  if (db.promo && game.universeId) {
    for (const campaign of db.promo('$ads', 'campaigns')?.value || []) {
      if (campaign.universe === String(game.universeId) && Number.isFinite(campaign.start) && campaign.start <= at) adStarts.push(S.dayOf(campaign.start));
    }
    for (const [day, entry] of Object.entries(db.promo(game.id, 'adDays')?.value || {})) if (entry?.plays > 0) adStarts.push(Number(day));
  }
  const adHour = db.firstAdHour ? db.firstAdHour(game.id) : null;
  if (adHour !== null) adStarts.push(Math.floor(adHour / 24));
  const ads = adStarts.length ? Math.min(...adStarts) : null;
  const first = firstDayOf(db, game.id);
  let busy = null;
  for (let day = first ?? today + 1; day <= today; day++) {
    let fresh = 0;
    for (let shard = 0; shard < game.shards; shard++) fresh += read(S.dayKey(day, shard))?.c?.new_users || 0;
    if (fresh >= RELEASE_NEW_PLAYERS) { busy = day > first ? day : null; break; }
  }
  const set = /^\d{4}-\d{2}-\d{2}$/.test(game.released || '') ? S.dayOf(Date.parse(`${game.released}T00:00:00Z`) / 1000) : null;
  let released = null, by = null;
  if (Number.isFinite(set)) [released, by] = [set, 'set'];
  else if (ads !== null && (busy === null || ads <= busy)) [released, by] = [ads, 'ads'];
  else if (busy !== null) [released, by] = [busy, 'players'];
  return {
    Created: created, Released: released, ReleasedBy: by, Ads: ads, Today: today,
    Live: released !== null && released <= today ? today - released : null,
    // With no release known: the collector's first day (it was released before this, or not yet)
    FirstData: first,
  };
}

// What the date picker shows: each day's players and Robux (all the games' together), the updates, each game's
// release and the day it was created on Roblox (launchOf), and today. Days are UTC.
export function calendarView(contexts, db, at) {
  const today = S.dayOf(at);
  const days = new Map();
  const updates = [], releases = [];
  let first = null;
  for (const { game, read, launch } of contexts) {
    const firstDay = firstDayOf(db, game.id);
    if (firstDay === null) continue;
    first = first === null ? firstDay : Math.min(first, firstDay);
    for (let day = firstDay; day <= today; day++) {
      const bucket = S.emptyBucket();
      for (let shard = 0; shard < game.shards; shard++) S.addInto(bucket, read(S.dayKey(day, shard)));
      const players = bucket.c.dau || 0, robux = bucket.c.robux || 0;
      if (players || robux) {
        const entry = days.get(day) || { players: 0, robux: 0 };
        entry.players += players;
        entry.robux += robux;
        days.set(day, entry);
      }
    }
    const { Released, Created } = launch || launchOf(game, read, db, at);
    releases.push({ Game: game.id, GameName: game.name, Slot: game.slot, Released, Created });
    const saved = read('Markers');
    for (const marker of saved && Array.isArray(saved.List) ? saved.List : []) {
      if (marker?.Kind === 'Update' && Number.isFinite(marker.T)) updates.push({ Game: game.id, GameName: game.name, Slot: game.slot, At: marker.T, Day: S.dayOf(marker.T), Text: String(marker.Text || 'Update') });
    }
  }
  updates.sort((a, b) => a.At - b.At);
  return {
    at, today, first: first ?? today, maxDays: S.MAX_DATES_DAYS,
    days: [...days].sort((a, b) => a[0] - b[0]).map(([day, entry]) => ({ Day: day, Players: entry.players, Robux: entry.robux })),
    updates, releases,
  };
}

// What a game's benchmark cards compare against besides its own Roblox numbers: its Roblox genre, the other
// games of that genre measured live (peers.js), and Roblox's benchmarks copied in for our other games of the
// same genre (the same subgenre first)
function benchmarkContext(game, games, db, at) {
  if (!db.peer) return {};
  const genre = db.peer(Number(game.universeId));
  if (!genre?.l1 || !genre?.l2) return {};
  const peers = Object.fromEntries(BENCH_WINDOWS.map((days) => [days, peerSessions(db.peerHours(genre, S.hourOf(at) - days * 24), days)]));
  const others = games
    .filter((other) => other.id !== game.id && other.universeId && !isCached(other, db))
    .map((other) => ({ genre: db.peer(Number(other.universeId)), saved: db.benchmarks(other.id) }))
    .filter((other) => other.saved && other.genre?.l1 === genre.l1)
    .sort((a, b) => (b.genre.l2 === genre.l2) - (a.genre.l2 === genre.l2))
    .map((other) => other.saved);
  return { genre, peers, others };
}

// Feedback from every game, newest first: only what the page shows (no player snapshot). A cached game's is
// marked, so the all-games page leaves it out and the game's own page still has it.
export function feedbackView(games, db) {
  const names = Object.fromEntries(games.map((game) => [game.id, game.name]));
  const cached = new Set(games.filter((game) => isCached(game, db)).map((game) => game.id));
  const items = db.feedback(games.map((game) => game.id)).map(({ game, entry }) => ({
    game, gameName: names[game] || game, id: entry.Id, at: entry.At, name: entry.Name, displayName: entry.DisplayName,
    text: String(entry.Text ?? ''), sentiment: entry.Sentiment, tags: Array.isArray(entry.Tags) ? entry.Tags : [],
    status: entry.Status, resolvedBy: entry.ResolvedBy || null, platform: entry.Device?.Platform || null,
    ...(cached.has(game) ? { cached: true } : {}),
  }));
  return { items, games: games.filter((game) => game.feedback).map((game) => ({ id: game.id, name: game.name })) };
}

// What one person may see: a game's own pages only when it's one of theirs, and the all-games pages (totals,
// feedback) built from their games alone (scopedViews), so a total never includes a game they can't see.
// who.games null = every game.
// Picked ranges (dates, "Last ...") are built on asking by `customViews(range, gameIds)`: for one game's page
// just that game, for the all-games pages that person's games (null = every game).
// ownPages(id): true for a game whose pages aren't in allViews (friends' games): built for whoever opens them.
export function viewGate(allViews, scopedViews, customViews = null, ownPages = () => false) {
  return (pathname, params, who) => {
    const range = params.get('range');
    const game = /^\/v1\/games\/([^/]+)\//.exec(pathname);
    if (game && who.games && !who.games.includes(game[1])) return null;
    const pick = (views, key) => (typeof views?.then === 'function' ? views.then((built) => built.get(key) || null) : views.get(key) || null);
    if (range === S.DATES || range === S.LAST) {
      const custom = customViews && parseCustom(params);
      if (!custom || !/^\/v1\/(overview|money|games\/[^/]+\/(overview|funnels|money))$/.test(pathname)) return null;
      return pick(customViews(custom, game ? [decodeURIComponent(game[1])] : who.games), `${pathname}?range=${custom.key}`);
    }
    const key = range ? `${pathname}?range=${range}` : pathname;
    const views = game && ownPages(decodeURIComponent(game[1])) ? scopedViews([decodeURIComponent(game[1])]) : game || !who.games ? allViews() : scopedViews(who.games);
    return pick(views, key);
  };
}
