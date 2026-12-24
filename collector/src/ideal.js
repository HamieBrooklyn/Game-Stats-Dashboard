// The Audience page: how close our players are to the ideal player, and where Roblox says the engaged ones come
// from (Home, ads, friends, search).
//
// The ideal player (the team's definition): plays games like ours, and is willing to do the most in ours.
// - Plays games like ours: the games they favorited on Roblox (players.js reads them) that Roblox files under our
//   game's genre and subgenre (Simulation → Physics Sim, say). 2+ of them is a match ("strong"), 1 is "some". While
//   their favorites aren't read it's unknown: they're read after 3 minutes in the game, so quick leavers have none.
// - Does the most: four signs from the stats block in their save (Spotlight Admin's), the ways a player gives the
//   game more: comes back (played on 2+ days), plays long (30+ minutes in all), goes far (reached as many funnel
//   steps as the game's top quarter of players in the window, and more than the middle one) and spends (any Robux).
// - The rings: IDEAL = a match and 2+ signs. CORE = 2+ signs, or a match and 1 sign. CASUAL = everyone else. The
//   window is the players seen in the last 3 days (saves are only kept 3 days). The ring outside them is who Roblox
//   showed the game to on Home and in ads (impressions, not people).
// - Each game's rings are worked out every 10 minutes and saved (promo 'rings'), and each UTC day's latest counts
//   are kept (promo 'ringDays') for the trend.
//
// Where players come from: Roblox doesn't say which player came from Home or from an ad, so per source the page
// uses Roblox's own engagement level instead (the Analytics Query API with the same key: DailyActiveUsers by
// FirstPlayAcquisitionSource and UserSegmentationEngagementLevel: Low, Medium, High), where each player first came
// from. Read every 3 hours (Roblox's days come 1–2 days late): per day for 35 days, and unique players over
// Roblox's latest 7 and 30 days and the 7 and 30 days before them.

import * as S from './stats.js';

export const RING_WINDOW = 3 * 86400;
export const SIMILAR_STRONG = 2; // favorited games in our subgenre for "plays games like ours"
export const BACK_DAYS = 2;
export const LONG_PLAY = 30 * 60;
export const FAR_QUANTILE = 0.75;
export const DOING_MOST = 2; // signs
const MAX_DOTS = 360;
const MIN_DOTS = 8; // per ring, when there are that many
const RINGS_EVERY = 10 * 60 * 1000;
const SOURCES_EVERY = 3 * 3600 * 1000;
const FIRST_DELAY = 50 * 1000;
const SOURCE_DAYS = 35;
const KEEP_DAYS = 400;
const ROLLING = 7; // days in each point of the sources' trend

// The four signs, in their places round the ring (top, right, bottom, left)
export const SIGNS = [
  { id: 'far', label: 'Goes far' },
  { id: 'spends', label: 'Spends' },
  { id: 'long', label: 'Plays long' },
  { id: 'back', label: 'Comes back' },
];
const SIGN_ORDER = ['spends', 'far', 'back', 'long']; // a dot sits by its rarest sign

export const SOURCES = { HomeRecommendation: 'home', SponsoredAds: 'ads', Friends: 'friends', Search: 'search' };
export const SOURCE_LABELS = { home: 'Home recommendations', ads: 'Ads (campaigns)', friends: 'Friends', search: 'Search', other: 'Other' };
const LEVELS = new Set(['Low', 'Medium', 'High']);
const sourceOf = (value) => SOURCES[value] || 'other';

// Funnel steps a player reached, across every funnel
export const stepsOf = (block) => Object.values(block?.Funnels || {}).reduce((sum, steps) => sum + Object.keys(steps || {}).length, 0);

export function quantile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
}

// How well a player's favorites match our genre: { match: 'strong' | 'some' | 'none' | 'unknown', similar, names }
export function matchOf(favorites, self, genre, infoOf) {
  if (!Array.isArray(favorites) || !genre?.l1 || !genre?.l2) return { match: 'unknown', similar: 0, names: [] };
  const names = [];
  let similar = 0;
  for (const id of new Set(favorites)) {
    if (id === self) continue;
    const info = infoOf(id);
    if (info?.genre1 === genre.l1 && info?.genre2 === genre.l2) {
      similar++;
      if (names.length < 3 && info.name) names.push(info.name);
    }
  }
  return { match: similar >= SIMILAR_STRONG ? 'strong' : similar >= 1 ? 'some' : 'none', similar, names };
}

// The signs a player shows: { back, long, far, spends }. farSteps null: the game has no funnels to go far in.
export function signsOf(block, farSteps) {
  return {
    back: (block?.Days || 0) >= BACK_DAYS,
    long: (block?.Playtime || 0) >= LONG_PLAY,
    far: farSteps !== null && stepsOf(block) >= farSteps,
    spends: (block?.Spent || 0) > 0 || (block?.Purchases || 0) > 0,
  };
}

export function ringOf(match, signCount) {
  if (match === 'strong' && signCount >= DOING_MOST) return 'ideal';
  if (signCount >= DOING_MOST || (match === 'strong' && signCount >= 1)) return 'core';
  return 'casual';
}

// --- How good each player online is for us: the size of their bubble on the Live page ---

// Out of 100: how long they've played, what they've spent, and how close they are to the ideal player (half their
// taste, half the signs they show). Time and Robux count less the more there is, up to where it's full.
export const FIT_WEIGHTS = { time: 30, robux: 30, audience: 40 };
const FULL_MINUTES = 180;
const FULL_ROBUX = 200;
const TASTE = { strong: 1, some: 0.5, none: 0, unknown: 0 };
const towards = (value, soft, full) => Math.min(1, Math.log1p(Math.max(0, value) / soft) / Math.log1p(full / soft));

// farSteps null: nobody can go far yet, so it's out of three signs. taste null: their favorites are never read (a
// friend's game), so closeness is their signs alone.
export function fitOf(block, taste, farSteps) {
  const shown = signsOf(block, farSteps);
  const signs = Object.keys(shown).filter((id) => shown[id]);
  const share = signs.length / (farSteps === null ? 3 : 4);
  const audience = taste ? (TASTE[taste.match] + share) / 2 : share;
  const score = FIT_WEIGHTS.time * towards((block.Playtime || 0) / 60, 10, FULL_MINUTES)
    + FIT_WEIGHTS.robux * towards(block.Spent || 0, 5, FULL_ROBUX)
    + FIT_WEIGHTS.audience * audience;
  const match = taste?.match || 'unknown';
  return { Score: Math.round(score), Audience: audience, Ring: ringOf(match, signs.length), Match: match };
}

// (user id) -> their fit in this game, or null while their save isn't read. For one build of the pages.
export function fitReader(game, db) {
  const farSteps = db.promo(game.id, 'rings')?.value?.farSteps ?? null;
  const self = Number(game.universeId);
  const peer = game.push || !game.universeId ? null : db.peer(self);
  const genre = peer ? { l1: peer.l1, l2: peer.l2 } : null;
  const infos = new Map();
  const infoOf = (id) => {
    if (!infos.has(id)) infos.set(id, db.favGame(id) || null);
    return infos.get(id);
  };
  return (userId) => {
    const row = userId === null || userId === undefined ? null : db.player(game.id, userId);
    if (!row?.save) return null;
    if (row.save.found && !row.save.block) return null; // a save without our stats says nothing
    const taste = game.push ? null : matchOf(db.favorites(userId)?.games, self, genre, infoOf);
    return fitOf(row.save.block || {}, taste, farSteps);
  };
}

// A few of each ring's players for the picture (the newest first), in proportion, every ring with some
export function sampleDots(dots, max = MAX_DOTS) {
  if (dots.length <= max) return { dots, sampled: false };
  const byRing = { ideal: [], core: [], casual: [] };
  for (const dot of dots) byRing[dot.Ring].push(dot);
  const out = [];
  for (const list of Object.values(byRing)) {
    const take = Math.min(list.length, Math.max(MIN_DOTS, Math.round((max * list.length) / dots.length)));
    out.push(...list.slice(0, take));
  }
  return { dots: out, sampled: true };
}

// One game's rings from its players (db.audiencePlayers rows). infoOf(universe): a favorited game (db.favGame).
export function buildRings(game, rows, { genre, infoOf, unread = 0 }) {
  const self = Number(game.universeId);
  const players = [];
  for (const row of rows) {
    let save = null, favorites = null;
    try {
      save = JSON.parse(row.save);
    } catch {}
    if (!save?.block) continue;
    try {
      favorites = row.games ? JSON.parse(row.games) : null;
    } catch {}
    players.push({ row, block: save.block, favorites });
  }
  const steps = players.map((player) => stepsOf(player.block)).filter((count) => count > 0);
  // The top quarter's steps, and always more than the middle player's (when everyone reached the same steps, nobody
  // went far)
  const farSteps = steps.length ? Math.max(1, quantile(steps, FAR_QUANTILE), quantile(steps, 0.5) + 1) : null;
  const counts = { ideal: 0, core: 0, casual: 0 };
  const match = { strong: 0, some: 0, none: 0, unknown: 0 };
  const signs = { back: 0, long: 0, far: 0, spends: 0 };
  const signsCommitted = { back: 0, long: 0, far: 0, spends: 0 }; // among core and ideal
  let doingMost = 0;
  const dots = [];
  for (const { row, block, favorites } of players) {
    const taste = matchOf(favorites, self, genre, infoOf);
    const shown = signsOf(block, farSteps);
    const list = Object.keys(shown).filter((id) => shown[id]);
    const ring = ringOf(taste.match, list.length);
    counts[ring]++;
    match[taste.match]++;
    if (list.length >= DOING_MOST) doingMost++;
    for (const id of list) {
      signs[id]++;
      if (ring !== 'casual') signsCommitted[id]++;
    }
    dots.push({
      Id: row.user_id, Name: row.display_name || row.name || null, User: row.name || null, Game: game.id,
      Ring: ring, Sign: SIGN_ORDER.find((id) => shown[id]) || null, Signs: list,
      Back: row.back === 1 ? true : row.back === 0 ? false : null,
      Match: taste.match, Similar: taste.similar, Likes: taste.names,
      Minutes: Math.round((block.Playtime || 0) / 60), Days: block.Days || 0, Robux: block.Spent || 0, Steps: stepsOf(block),
    });
  }
  return {
    genre: genre?.l1 && genre?.l2 ? genre : null,
    total: players.length, unread, counts, match, signs, signsCommitted, doingMost, farSteps, ...sampleDots(dots),
  };
}

export function computeRings(game, db, at) {
  const since = at - RING_WINDOW;
  const rows = db.audiencePlayers(game.id, since);
  const infos = new Map();
  const infoOf = (id) => {
    if (!infos.has(id)) infos.set(id, db.favGame(id) || null);
    return infos.get(id);
  };
  const peer = game.universeId ? db.peer(Number(game.universeId)) : null;
  const genre = peer ? { l1: peer.l1, l2: peer.l2 } : null;
  const seen = db.countSeen ? db.countSeen(game.id, since) : rows.length;
  return buildRings(game, rows, { genre, infoOf, unread: Math.max(0, seen - rows.length) });
}

// Roblox's per-day rows ({ day, source, level, users }) and window counts ({ source: { Low, Medium, High } })
export function sourceDays(series) {
  const rows = [];
  for (const entry of series) {
    const level = entry.key.UserSegmentationEngagementLevel;
    if (!LEVELS.has(level)) continue;
    const source = sourceOf(entry.key.FirstPlayAcquisitionSource);
    for (const point of entry.points) rows.push({ day: S.dayOf(point.t), source, level, users: point.value });
  }
  return rows;
}

export function sourceCounts(series) {
  const out = {};
  for (const entry of series) {
    const level = entry.key.UserSegmentationEngagementLevel;
    if (!LEVELS.has(level)) continue;
    const source = sourceOf(entry.key.FirstPlayAcquisitionSource);
    out[source] ??= { Low: 0, Medium: 0, High: 0 };
    out[source][level] += entry.points.reduce((sum, point) => sum + point.value, 0);
  }
  return out;
}

export function createIdeal({ games, db, log, onChange, client }) {
  let ringTimer = null, sourceTimer = null, sourcesRunning = false;
  const refused = new Set();

  function refreshRings() {
    const at = S.now();
    const day = S.dayOf(at);
    for (const game of games) {
      if (!game.universeId) continue;
      try {
        const rings = computeRings(game, db, at);
        db.putPromo(game.id, 'rings', rings, at);
        const days = db.promo(game.id, 'ringDays')?.value || {};
        days[day] = { ...rings.counts, total: rings.total, strong: rings.match.strong, doingMost: rings.doingMost };
        const keep = Object.keys(days).map(Number).sort((a, b) => a - b).slice(-KEEP_DAYS);
        db.putPromo(game.id, 'ringDays', Object.fromEntries(keep.map((key) => [key, days[key]])), at);
      } catch (error) {
        log(`${game.id}: audience rings failed: ${error.message}`);
      }
    }
    onChange?.();
  }

  async function readSources(game, at) {
    const today = S.dayOf(at);
    const breakdown = ['FirstPlayAcquisitionSource', 'UserSegmentationEngagementLevel'];
    const u = game.universeId;
    const days = sourceDays(await client.series(u, 'DailyActiveUsers', 'OneDay', (today - SOURCE_DAYS) * 86400, today * 86400, breakdown));
    const through = days.length ? Math.max(...days.map((row) => row.day)) : null;
    const windows = {};
    if (through !== null) {
      for (const length of [7, 30]) {
        const end = through + 1;
        const window = async (from, to) => sourceCounts(await client.series(u, 'DailyActiveUsers', 'None', from * 86400, to * 86400, breakdown));
        windows[length] = { cur: await window(end - length, end), prev: await window(end - 2 * length, end - length) };
      }
    }
    db.putPromo(game.id, 'sources', { through, days, windows }, at);
  }

  async function refreshSources() {
    if (sourcesRunning || !client) return;
    sourcesRunning = true;
    try {
      for (const game of games) {
        if (!game.universeId) continue;
        try {
          await readSources(game, S.now());
          refused.delete(game.id);
        } catch (error) {
          if (error.status === 401 || error.status === 403) {
            if (!refused.has(game.id)) log(`${game.id}: Roblox refused the key for players by source: give it universe.analytics:read (${error.message})`);
            refused.add(game.id);
          } else log(`${game.id}: players by source failed: ${error.message}`);
        }
      }
      onChange?.();
    } finally {
      sourcesRunning = false;
    }
  }

  return {
    refreshRings,
    refreshSources,
    start() {
      const rings = () => {
        refreshRings();
        ringTimer = setTimeout(rings, RINGS_EVERY);
      };
      const sources = async () => {
        await refreshSources();
        sourceTimer = setTimeout(sources, SOURCES_EVERY);
      };
      ringTimer = setTimeout(rings, FIRST_DELAY / 5);
      sourceTimer = setTimeout(sources, FIRST_DELAY);
    },
    stop() {
      clearTimeout(ringTimer);
      clearTimeout(sourceTimer);
    },
  };
}

// --- The page ---

const div = (top, bottom) => (bottom > 0 ? top / bottom : null);
const dayLabel = (day) => new Date(day * 86400 * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const sum = (list) => list.reduce((total, value) => total + value, 0);

// Impressions on Home and in ads from `fromHour` to before `toHour`, and ad spend
function reachOf(game, db, fromHour, toHour) {
  const inside = (row) => row.hour >= fromHour && row.hour < toHour;
  const home = db.homeHours ? sum(db.homeHours(game.id, fromHour).filter(inside).map((row) => row.impressions)) : 0;
  const ads = db.adHours ? db.adHours(game.id, fromHour).filter(inside) : [];
  return { home, ads: sum(ads.map((row) => row.impressions)), spend: sum(ads.map((row) => row.spend)) };
}

// What the page needs of one game: its rings, their days, Roblox's sources and the reach around them
export function audienceData(game, db, at) {
  const hour = S.hourOf(at);
  const sources = db.promo(game.id, 'sources')?.value || null;
  const spans = {};
  if (sources?.through !== null && sources?.through !== undefined) {
    const end = (sources.through + 1) * 24;
    for (const length of [7, 30]) spans[length] = reachOf(game, db, end - length * 24, end);
  }
  return {
    game,
    rings: db.promo(game.id, 'rings')?.value || null,
    ringDays: db.promo(game.id, 'ringDays')?.value || {},
    sources,
    reach: reachOf(game, db, hour - RING_WINDOW / 3600, hour + 1),
    spans,
  };
}

function ringsWidget(entries, perGame) {
  const withRings = entries.filter((entry) => entry.rings);
  const add = (field) => {
    const out = {};
    for (const entry of withRings) for (const [key, value] of Object.entries(entry.rings[field] || {})) out[key] = (out[key] || 0) + value;
    return out;
  };
  const one = !perGame && withRings.length === 1 ? withRings[0] : null;
  let dots = withRings.flatMap((entry) => entry.rings.dots.map((dot) => (perGame ? { ...dot, GameName: entry.game.name } : dot)));
  let sampled = withRings.some((entry) => entry.rings.sampled);
  if (perGame) {
    const result = sampleDots(dots);
    dots = result.dots;
    sampled ||= result.sampled;
  }
  // Yesterday's counts (the trend's day before), for the change
  const yesterday = {};
  for (const entry of withRings) {
    const keys = Object.keys(entry.ringDays).map(Number).sort((a, b) => a - b);
    const prev = keys.length > 1 ? entry.ringDays[keys[keys.length - 2]] : null;
    if (!prev) continue;
    for (const field of ['ideal', 'core', 'casual', 'total']) yesterday[field] = (yesterday[field] || 0) + (prev[field] || 0);
  }
  return {
    Type: 'Rings', Title: 'How close our players are to the ideal player',
    Window: RING_WINDOW, PerGame: perGame, Ready: withRings.length > 0,
    Genre: one?.rings.genre || null, FarSteps: one ? one.rings.farSteps : null,
    Total: sum(withRings.map((entry) => entry.rings.total)), Unread: sum(withRings.map((entry) => entry.rings.unread || 0)),
    Counts: add('counts'), Match: add('match'), Signs: add('signs'), SignsCommitted: add('signsCommitted'),
    DoingMost: sum(withRings.map((entry) => entry.rings.doingMost || 0)),
    Yesterday: Object.keys(yesterday).length ? yesterday : null,
    Reach: { Home: sum(entries.map((entry) => entry.reach.home)), Ads: sum(entries.map((entry) => entry.reach.ads)) },
    Dots: dots, Sampled: sampled, SignList: SIGNS,
    Rules: { SimilarStrong: SIMILAR_STRONG, BackDays: BACK_DAYS, LongPlay: LONG_PLAY, DoingMost: DOING_MOST, FarQuantile: FAR_QUANTILE },
  };
}

function ringTrendWidget(entries) {
  const byDay = new Map();
  for (const entry of entries) {
    for (const [day, counts] of Object.entries(entry.ringDays)) {
      const total = byDay.get(Number(day)) || { ideal: 0, core: 0, total: 0 };
      total.ideal += counts.ideal || 0;
      total.core += counts.core || 0;
      total.total += counts.total || 0;
      byDay.set(Number(day), total);
    }
  }
  const days = [...byDay.keys()].sort((a, b) => a - b).slice(-60);
  return {
    Type: 'RingTrend', Title: 'Getting closer? Each day\'s rings',
    Labels: days.map(dayLabel),
    Series: [
      { Name: 'Ideal', Key: 'ideal', Values: days.map((day) => div(byDay.get(day).ideal, byDay.get(day).total)) },
      { Name: 'Core or ideal', Key: 'core', Values: days.map((day) => div(byDay.get(day).ideal + byDay.get(day).core, byDay.get(day).total)) },
    ],
    Counts: days.map((day) => byDay.get(day)),
  };
}

const ORDER = ['home', 'ads', 'friends', 'search', 'other'];

function sourcesWidget(entries) {
  const withSources = entries.filter((entry) => entry.sources?.through !== null && entry.sources?.through !== undefined);
  const through = withSources.length ? Math.max(...withSources.map((entry) => entry.sources.through)) : null;
  const windows = {};
  for (const length of [7, 30]) {
    const rows = ORDER.map((source) => {
      const pick = (which) => {
        const out = { Low: 0, Medium: 0, High: 0 };
        for (const entry of withSources) {
          const counts = entry.sources.windows?.[length]?.[which]?.[source];
          if (counts) for (const level of LEVELS) out[level] += counts[level] || 0;
        }
        return out;
      };
      const cur = pick('cur'), prev = pick('prev');
      const total = cur.Low + cur.Medium + cur.High, prevTotal = prev.Low + prev.Medium + prev.High;
      const spend = source === 'ads' ? sum(withSources.map((entry) => entry.spans[length]?.spend || 0)) : null;
      const shown = source === 'home' ? sum(withSources.map((entry) => entry.spans[length]?.home || 0))
        : source === 'ads' ? sum(withSources.map((entry) => entry.spans[length]?.ads || 0)) : null;
      const engaged = cur.Medium + cur.High;
      return {
        Source: source, Label: SOURCE_LABELS[source], Players: total, Low: cur.Low, Medium: cur.Medium, High: cur.High,
        Engaged: engaged, Share: div(engaged, total), PrevShare: div(prev.Medium + prev.High, prevTotal), PrevPlayers: prevTotal,
        HighPer1000: total ? (cur.High / total) * 1000 : null, PrevHighPer1000: prevTotal ? (prev.High / prevTotal) * 1000 : null,
        Shown: shown, Spend: spend, CostPerEngaged: spend > 0 && engaged ? spend / engaged : null,
      };
    }).filter((row) => row.Players > 0 || row.PrevPlayers > 0);
    const all = rows.reduce((out, row) => ({ Players: out.Players + row.Players, Engaged: out.Engaged + row.Engaged, High: out.High + row.High }), { Players: 0, Engaged: 0, High: 0 });
    windows[length] = { Rows: rows, All: { ...all, Share: div(all.Engaged, all.Players) } };
  }
  return { Type: 'Sources', Title: 'Where the engaged players come from', Through: through, Ready: withSources.length > 0, Windows: windows };
}

function sourceTrendWidget(entries) {
  const byDay = new Map(); // day -> source -> { all, engaged }
  for (const entry of entries) {
    for (const row of entry.sources?.days || []) {
      const day = byDay.get(row.day) || new Map();
      const counts = day.get(row.source) || { all: 0, engaged: 0 };
      counts.all += row.users;
      if (row.level !== 'Low') counts.engaged += row.users;
      day.set(row.source, counts);
      byDay.set(row.day, day);
    }
  }
  const days = [...byDay.keys()].sort((a, b) => a - b);
  if (days.length < ROLLING) return null;
  const shown = days.slice(ROLLING - 1);
  const rolling = (source, index) => {
    let all = 0, engaged = 0;
    for (let back = 0; back < ROLLING; back++) {
      const counts = byDay.get(days[index - back])?.get(source);
      if (counts) {
        all += counts.all;
        engaged += counts.engaged;
      }
    }
    return all >= 20 ? engaged / all : null; // too few players a week to say
  };
  const series = [...ORDER, 'all'].map((source) => ({
    Source: source, Name: source === 'all' ? 'Every source' : SOURCE_LABELS[source],
    Values: shown.map((_, offset) => (source === 'all'
      ? (() => {
        let all = 0, engaged = 0;
        for (let back = 0; back < ROLLING; back++) for (const counts of byDay.get(days[offset + ROLLING - 1 - back])?.values() || []) {
          all += counts.all;
          engaged += counts.engaged;
        }
        return all >= 20 ? engaged / all : null;
      })()
      : rolling(source, offset + ROLLING - 1))),
  })).filter((entry) => entry.Values.some((value) => value !== null));
  return {
    Type: 'SourceTrend', Title: 'Engaged share by source, each day (the 7 days up to it)',
    Labels: shown.map(dayLabel), Series: series,
  };
}

// The Audience page's widgets: one game's, or every game's together (perGame)
export function audienceWidgets(entries, { perGame = false } = {}) {
  return [ringsWidget(entries, perGame), ringTrendWidget(entries), sourcesWidget(entries), sourceTrendWidget(entries)].filter(Boolean);
}
