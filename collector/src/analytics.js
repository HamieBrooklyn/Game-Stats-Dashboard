// Roblox's own analytics numbers, read hourly from the Open Cloud Analytics Query API (the same key as the
// DataStores; it needs universe.analytics:read): the values Roblox puts on its Benchmarks cards, so they don't
// have to be copied in, and the players Roblox ranks at its "High" engagement level.
//
// - Benchmark values: Roblox's daily values of the last complete UTC days, averaged the way Roblox does (the
//   mean of the days, a "7 day" and a "30 day average"). Retention is known a day (D1) or a week (D7) late, so
//   its windows are its last 7 / 30 days that have a value. Days with no value (no payers, say) are left out.
//   The daily window is Roblox's latest day that has a value (Roblox reports a day or two late).
// - Playtime comes in minutes and is kept in seconds, like the rest of the collector; rates are fractions; ARPPU
//   is Robux.
// - "High" engagement: unique daily players over the last 60 days with UserSegmentationEngagementLevel = High.
//   Whether that's the count of "highly engaged players" in Creator Hub → Audience Reach isn't documented.
// The API has no 50th/90th percentiles: those still come from benchmarks.js's sources.

import * as S from './stats.js';

const API = process.env.ANALYTICS_BASE || process.env.OPEN_CLOUD_BASE || 'https://apis.roblox.com';
const EVERY = 3600 * 1000; // Roblox updates these once a day; hourly picks a new day up soon enough
const FIRST_DELAY = 20 * 1000;
const LOOKBACK = 40; // days asked for, so a 30-day window of retention has its days
const ENGAGED_DAYS = 60;
const TIMEOUT_MS = 30000;
const POLLS = 15;
const QUERY_GAP_MS = 2100; // Roblox allows 30 query POSTs a minute per key: one every 2.1 s stays under it
const BENCH_LOOKBACK = 40; // days, so a 30-day window of retention (known a week late) has its days

export const ANALYTICS_METRICS = {
  playtime: { metric: 'AverageSessionLengthMinutes', scale: 60 },
  d1: { metric: 'ForwardD1Retention', cohort: true },
  d7: { metric: 'ForwardD7Retention', cohort: true },
  conversion: { metric: 'PayingUsersCVR' },
  arppu: { metric: 'AverageRevenuePerPayingUser' },
  ptr: { metric: 'RFYPlayThroughRate' },
};
export const WINDOWS = [1, 7, 30];

const iso = (day) => new Date(day * 86400 * 1000).toISOString().replace('.000Z', 'Z');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// points: [{ day, value }] (the API's daily values). The window's average and how many days it has, or null.
// Ordinary metrics: the days of the last `days` complete days. Retention, and any daily window (days = 1): its
// last `days` days with a value.
export function windowAverage(points, days, today, { cohort = false, scale = 1 } = {}) {
  const valid = points.filter((point) => Number.isFinite(point.value) && point.day < today).sort((a, b) => a.day - b.day);
  const inWindow = cohort || days === 1 ? valid.slice(-days) : valid.filter((point) => point.day >= today - days);
  if (!inWindow.length) return null;
  return { value: (inWindow.reduce((sum, point) => sum + point.value, 0) / inWindow.length) * scale, days: inWindow.length };
}

// The API's answer as [{ day, value }] (first series; no breakdown asked)
export function pointsOf(response) {
  const series = response?.values?.[0];
  return (series?.dataPoints || []).map((point) => ({ day: S.dayOf(Date.parse(point.time) / 1000), value: Number(point.value) }));
}

// Roblox's benchmark types, as the cards name them
export const BENCHMARK_TYPES = { BENCHMARK_TYPE_SIMILARITY: 'similar', BENCHMARK_TYPE_GENRE: 'genre', BENCHMARK_TYPE_TOP_EXPERIENCES: 'all' };
const dayOfTime = (time) => S.dayOf(Date.parse(time) / 1000);

// Roblox's benchmark percentiles per day: { type, genre, days: [{ day, p50, p90 }] }, from
// { result: { values: [{ breakdownValue: [{ dimension: 'Percentile', value: '50' }], dataPoints: [{ time, value, metadata: { benchmarkType, genre } }] }] } }
export function parseBenchmarks(body) {
  const byDay = new Map();
  let type = null, genre = null;
  for (const series of body?.result?.values || []) {
    const percentile = series.breakdownValue?.find((entry) => entry.dimension === 'Percentile')?.value;
    if (percentile !== '50' && percentile !== '90') continue;
    for (const point of series.dataPoints || []) {
      if (!Number.isFinite(point.value)) continue;
      const day = dayOfTime(point.time);
      const entry = byDay.get(day) || { day };
      entry[`p${percentile}`] = point.value;
      byDay.set(day, entry);
      type ??= BENCHMARK_TYPES[point.metadata?.benchmarkType] || null;
      genre ??= point.metadata?.genre || null;
    }
  }
  const days = [...byDay.values()].filter((entry) => entry.p50 > 0 && entry.p90 > entry.p50).sort((a, b) => a.day - b.day);
  return { type, genre, days };
}

// The query API's answer as series: [{ key: { Dimension: value } ({} with no breakdown), points: [{ t, value }] }]
export function seriesOf(response) {
  return (response?.values || []).map((series) => ({
    key: Object.fromEntries((series.breakdowns || series.breakdownValue || []).map((entry) => [entry.dimension, String(entry.value)])),
    points: (series.dataPoints || []).filter((point) => Number.isFinite(Number(point.value))).map((point) => ({ t: Math.floor(Date.parse(point.time) / 1000), value: Number(point.value) })),
  }));
}

// One client for every reader of Roblox's analytics (this file, ads.js, home.js): they share the key's query
// limit, so query POSTs are paced (gapMs) across all of them.
export function createAnalyticsClient(apiKey, { base = API, fetchImpl = fetch, pollMs = 2000, gapMs = QUERY_GAP_MS } = {}) {
  let nextQuery = 0;
  async function paced() {
    const wait = nextQuery - Date.now();
    nextQuery = Math.max(Date.now(), nextQuery) + gapMs;
    if (wait > 0) await sleep(wait);
  }
  async function call(method, url, body) {
    for (let attempt = 1; ; attempt++) {
      let response;
      try {
        response = await fetchImpl(url, {
          method, signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { 'x-api-key': apiKey, ...(body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (error) {
        if (method === 'PATCH' || attempt >= 3) throw new Error(`network: ${error.message}`);
        await sleep(2000 * attempt);
        continue;
      }
      const text = await response.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      if (method !== 'PATCH' && (response.status === 429 || response.status >= 500) && attempt < 3) {
        const retryAfter = Number(response.headers.get('retry-after'));
        await sleep(retryAfter > 0 ? retryAfter * 1000 : 3000 * attempt);
        continue;
      }
      if (!response.ok && response.status !== 202) {
        const error = new Error(`${response.status} ${String(json?.error?.message || json?.message || text).slice(0, 200)}`);
        error.status = response.status;
        throw error;
      }
      return json;
    }
  }

  // One metric query, waiting for it when Roblox answers "not done yet"
  async function query(universeId, body) {
    await paced();
    let result = await call('POST', `${base}/analytics-query-api/v1/universes/${universeId}/metrics`, body);
    for (let poll = 0; result && !result.done && result.path && poll < POLLS; poll++) {
      await sleep(pollMs);
      result = await call('GET', `${base}/analytics-query-api/${result.path}`);
    }
    if (!result?.done) throw new Error(`${body.metric}: Roblox didn't finish the query`);
    if (result.error) throw new Error(`${body.metric}: ${result.error.message || result.error.code}`);
    return result.response;
  }

  return {
    call,
    // Any metric: seriesOf's series, `from`/`to` in seconds (whole hours), granularity OneHour / OneDay / None
    async series(universeId, metric, granularity, from, to, breakdown = []) {
      const isoTime = (t) => new Date(t * 1000).toISOString().replace('.000Z', 'Z');
      return seriesOf(await query(universeId, { metric, granularity, startTime: isoTime(from), endTime: isoTime(to), ...(breakdown.length ? { breakdown } : {}) }));
    },
    // Roblox's benchmark 50th and 90th per day (parseBenchmarks), from its Open Cloud benchmark API. Roblox's own
    // peer group: "similar experiences" when Roblox has one for the game, else the genre (what Creator Hub shows).
    async benchmarks(universeId, metric, fromDay, toDay) {
      const ask = (type) => call('POST', `${base}/analytics-benchmark/v1/universes/${universeId}/benchmarks`, {
        metric, startTime: iso(fromDay), endTime: iso(toDay), percentiles: [50, 90], ...(type ? { benchmarkType: type } : {}),
      });
      let answer = await ask(null);
      if ((answer?.availableTypes || []).includes('BENCHMARK_TYPE_SIMILARITY') && parseBenchmarks(answer).type !== 'similar') {
        const similar = await ask('BENCHMARK_TYPE_SIMILARITY');
        if (parseBenchmarks(similar).days.length) answer = similar;
      }
      return parseBenchmarks(answer);
    },
    // { day, value } for each complete day from `fromDay` to before `toDay`
    async daily(universeId, metric, fromDay, toDay) {
      return pointsOf(await query(universeId, { metric, granularity: 'OneDay', startTime: iso(fromDay), endTime: iso(toDay) }));
    },
    // Unique players at Roblox's "High" engagement level from `fromDay` to before `toDay`
    async highlyEngaged(universeId, fromDay, toDay) {
      const response = await query(universeId, {
        metric: 'DailyActiveUsers', granularity: 'None', startTime: iso(fromDay), endTime: iso(toDay),
        filter: [{ dimension: 'UserSegmentationEngagementLevel', values: ['High'], operation: 'In' }],
      });
      const points = pointsOf(response);
      return points.length ? points[0].value : 0;
    },
  };
}

// Reads every game hourly and saves what it got (db: roblox_metrics). A metric that fails keeps its last value.
// With it, Roblox's benchmark 50th and 90th for each card (db: hub_benchmarks, averaged over the 7 / 30 days like
// the values); Roblox's own percentile for the game (the scorecard) comes from Creator Hub (audience.js).
export function createAnalytics({ games, db, log, onChange, client }) {
  let timer = null, running = false;

  async function readBenchmarks(game, today, at, errors) {
    const windows = Object.fromEntries(WINDOWS.map((days) => [days, {}]));
    let type = null, genre = null, read = 0;
    for (const [id, spec] of Object.entries(ANALYTICS_METRICS)) {
      try {
        const bench = await client.benchmarks(game.universeId, spec.metric, today - BENCH_LOOKBACK, today);
        read++;
        if (!bench.days.length) continue;
        type = bench.type || type;
        genre = bench.genre || genre;
        for (const days of WINDOWS) {
          const average = (field) => windowAverage(bench.days.map((entry) => ({ day: entry.day, value: entry[field] })), days, today, spec);
          const p50 = average('p50'), p90 = average('p90');
          if (p50 && p90 && p90.value > p50.value) windows[days][id] = { p50: p50.value, p90: p90.value };
        }
      } catch (error) {
        errors.push(error);
      }
    }
    if (!read) return;
    // Read again just before saving: the scorecards (audience.js) share the row
    const saved = db.hubBenchmarks(game.id) || {};
    const merged = Object.fromEntries(WINDOWS.map((days) => [days, { ...(saved.windows?.[days] || {}), ...windows[days] }]));
    db.putHubBenchmarks(game.id, { ...saved, type: type || saved.type || null, genre: genre || saved.genre || null, windows: merged, benchAt: at }, at);
  }

  async function readGame(game, at) {
    const today = S.dayOf(at);
    const saved = db.robloxMetrics(game.id) || {};
    const windows = { ...(saved.windows || {}) };
    for (const days of WINDOWS) windows[days] = { ...(windows[days] || {}) };
    const errors = [];
    for (const [id, spec] of Object.entries(ANALYTICS_METRICS)) {
      try {
        const points = await client.daily(game.universeId, spec.metric, today - LOOKBACK, today);
        for (const days of WINDOWS) {
          const average = windowAverage(points, days, today, spec);
          if (average) windows[days][id] = average.value;
          else delete windows[days][id];
        }
      } catch (error) {
        errors.push(error);
      }
    }
    let engagedHigh = saved.engagedHigh ?? null;
    try {
      engagedHigh = await client.highlyEngaged(game.universeId, today - ENGAGED_DAYS, today);
    } catch (error) {
      errors.push(error);
    }
    db.putRobloxMetrics(game.id, { windows, engagedHigh, through: today }, at);
    if (client.benchmarks && db.putHubBenchmarks) await readBenchmarks(game, today, at, errors);
    if (errors.length) {
      db.sourceFailed(game.id, 'analytics', errors[0].message, at);
      if (errors.some((error) => error.status === 401 || error.status === 403)) {
        log(`${game.id}: Roblox analytics refused the key: give it universe.analytics:read for this experience (${errors[0].message})`);
      } else log(`${game.id}: Roblox analytics: ${errors.length} reads failed (${errors[0].message})`);
    } else db.sourceOk(game.id, 'analytics', at);
  }

  async function refresh() {
    if (running) return;
    running = true;
    try {
      for (const game of games) {
        if (!game.universeId) continue;
        try {
          await readGame(game, S.now());
        } catch (error) {
          log(`${game.id}: Roblox analytics failed: ${error.message}`);
        }
      }
      onChange?.();
    } finally {
      running = false;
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
