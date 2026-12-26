// What's popular on Roblox and around it, and which way it's going (the Trends page). Runs in a thread of its own
// (trends-worker.js) with its own file, trends.db, and only reads stats.db.
//
// - Roblox: every hour, every chart on the Charts page (about 900 games) and the games seen there in the last month,
//   each one's players. The genre games peers.js measures every 10 minutes come along with their hours, which is why
//   there are weeks of history from the first day. Words, themes and title formulas come from the titles (words.js).
// - What players type: Roblox's own search suggestions for every letter, every 6 hours; new ones are searches that
//   just became common.
// - Google Trends: daily search interest over 90 days (all of Google, or YouTube), for a word somebody looks up, the
//   words people follow, and the page's biggest words. Google has no official API and answers 429 when asked too
//   much, so it's asked slowly, kept for a day, and left alone for hours after a no.
// - Wikipedia: how often the word's article is read each day. An official API with real counts.

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { DAYS, groupGames, hasAll, lineGrowth, queryStems, summary, together } from './words.js';

const SORTS_URL = 'https://apis.roblox.com/explore-api/v1/get-sorts';
const GAMES_URL = 'https://games.roblox.com/v1/games?universeIds=';
const ICONS_URL = 'https://thumbnails.roblox.com/v1/games/icons?size=150x150&format=Png&isCircular=false&universeIds=';
const SEARCH_URL = 'https://apis.roblox.com/search-api/omni-search';
const SUGGEST_URL = 'https://apis.roblox.com/games-autocomplete/v1/get-suggestion/';
const GOOGLE = 'https://trends.google.com';
const WIKI = 'https://en.wikipedia.org/w/api.php';
const VIEWS = 'https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user';
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IMAGE = /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//i;

const MOST_GAMES = 4000; // followed at once
const KEEP_HOURS = 40 * 24;
const KEEP_DAYS = 400;
const LOOKUP_KEPT = 20 * 3600; // a word's outside numbers (they're daily)
const LEAST_GAMES = 3, LEAST_PLAYERS = 200; // for a word to count as more than one game's name
const SHOWN = 160; // words sent to the page

export const hourOf = (at) => Math.floor(at / 3600);
const text = (value, most = 120) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, most);

export function openTrends(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS games (
      universe INTEGER PRIMARY KEY, name TEXT NOT NULL, place INTEGER, created INTEGER, genre1 TEXT, genre2 TEXT, visits INTEGER, favorites INTEGER,
      playing INTEGER, icon TEXT, icon_at INTEGER, found_at INTEGER NOT NULL, charted_at INTEGER, info_at INTEGER
    );
    -- Average players per game and UTC hour (from peers.js's samples, else the hourly look)
    CREATE TABLE IF NOT EXISTS hours (universe INTEGER NOT NULL, hour INTEGER NOT NULL, players REAL NOT NULL, PRIMARY KEY (universe, hour)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS hours_hour ON hours (hour);
    CREATE TABLE IF NOT EXISTS days (universe INTEGER NOT NULL, day INTEGER NOT NULL, players REAL NOT NULL, PRIMARY KEY (universe, day)) WITHOUT ROWID;
    -- What Roblox's search suggests: when it was first and last seen
    CREATE TABLE IF NOT EXISTS searches (query TEXT PRIMARY KEY, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, rank INTEGER NOT NULL);
    -- Outside numbers per word and source (web, youtube, wiki): JSON { line: [[day, value]], ... }
    CREATE TABLE IF NOT EXISTS outside (word TEXT NOT NULL, source TEXT NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (word, source));
    CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  return db;
}

// "<title>x</title>" pieces out of Google's feed (no XML parser needed for four plain tags)
const decode = (value) => value.replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1').replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" })[name]);
export function parseFeed(xml) {
  return [...String(xml).matchAll(/<item>(.*?)<\/item>/gs)].map(([, item]) => {
    const tag = (name) => { const found = new RegExp(`<${name}>(.*?)</${name}>`, 's').exec(item); return found ? text(decode(found[1]), 200) : ''; };
    return { title: tag('title'), traffic: tag('ht:approx_traffic'), at: Math.floor(Date.parse(tag('pubDate')) / 1000) || null, news: tag('ht:news_item_title') };
  }).filter((item) => item.title);
}

// Google puts ")]}'" before its JSON
const parseGoogle = (body) => JSON.parse(body.slice(body.indexOf('{')));

export function createTrends({ file, statsFile, log = () => {}, fetcher = fetch, now = () => Math.floor(Date.now() / 1000), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), gap = 6000 }) {
  const db = openTrends(file);
  const q = {
    game: db.prepare('SELECT * FROM games WHERE universe = ?'),
    putChart: db.prepare(`INSERT INTO games (universe, name, place, genre1, playing, found_at, charted_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (universe) DO UPDATE SET name = excluded.name, place = COALESCE(excluded.place, place), genre1 = COALESCE(genre1, excluded.genre1), playing = excluded.playing, charted_at = excluded.charted_at`),
    putPeer: db.prepare(`INSERT INTO games (universe, name, place, created, genre1, genre2, playing, found_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (universe) DO UPDATE SET name = excluded.name, genre1 = COALESCE(excluded.genre1, genre1), genre2 = COALESCE(excluded.genre2, genre2), created = COALESCE(created, excluded.created), playing = COALESCE(excluded.playing, playing)`),
    putInfo: db.prepare('UPDATE games SET name = ?, place = COALESCE(?, place), created = ?, genre1 = COALESCE(?, genre1), genre2 = COALESCE(?, genre2), visits = ?, favorites = ?, playing = ?, info_at = ? WHERE universe = ?'),
    noInfo: db.prepare('UPDATE games SET info_at = ? WHERE universe = ?'),
    putIcon: db.prepare('UPDATE games SET icon = COALESCE(?, icon), icon_at = ? WHERE universe = ?'),
    putHour: db.prepare('INSERT INTO hours (universe, hour, players) VALUES (?, ?, ?) ON CONFLICT (universe, hour) DO UPDATE SET players = excluded.players'),
    outside: db.prepare('SELECT value, at FROM outside WHERE word = ? AND source = ?'),
    putOutside: db.prepare('INSERT INTO outside (word, source, value, at) VALUES (?, ?, ?, ?) ON CONFLICT (word, source) DO UPDATE SET value = excluded.value, at = excluded.at'),
    state: db.prepare('SELECT value FROM state WHERE key = ?'),
    putState: db.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'),
    search: db.prepare('INSERT INTO searches (query, first_at, last_at, rank) VALUES (?, ?, ?, ?) ON CONFLICT (query) DO UPDATE SET last_at = excluded.last_at, rank = excluded.rank'),
  };
  const state = (key, fallback = null) => { const row = q.state.get(key); return row ? JSON.parse(row.value) : fallback; };
  const putState = (key, value) => q.putState.run(key, JSON.stringify(value));
  const all = (tasks) => { db.exec('BEGIN IMMEDIATE'); try { tasks(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } };

  async function ask(url, { as = 'json', headers = {}, tries = 2 } = {}) {
    for (let attempt = 1; ; attempt++) {
      const response = await fetcher(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(20000) });
      if (response.ok) return as === 'json' ? response.json() : as === 'text' ? response.text() : response;
      if (attempt >= tries || (response.status !== 429 && response.status < 500)) throw Object.assign(new Error(`${new URL(url).host} answered ${response.status}`), { status: response.status });
      await wait(60000);
    }
  }

  // --- Roblox ---
  async function readCharts() {
    const at = now(), session = crypto.randomUUID();
    const found = new Map();
    const charts = {};
    let token = '';
    for (let page = 0; page < 12; page++) {
      const answer = await ask(`${SORTS_URL}?sessionId=${session}${token ? `&sortsPageToken=${encodeURIComponent(token)}` : ''}`);
      for (const sort of answer?.sorts || []) {
        const list = (sort.games || []).filter((game) => Number.isSafeInteger(game?.universeId) && game.name && !game.isSponsored);
        if (list.length) charts[sort.sortId] = { name: text(sort.sortDisplayName, 60), games: list.map((game) => game.universeId) };
        for (const game of list) found.set(game.universeId, game);
      }
      token = answer?.nextSortsPageToken;
      if (!token) break;
      await wait(gap / 4);
    }
    if (!found.size) throw new Error('no charts');
    const hour = hourOf(at);
    all(() => {
      for (const game of found.values()) {
        q.putChart.run(game.universeId, text(game.name), game.rootPlaceId || null, game.genreL1 || null, game.playerCount || 0, at, at);
        q.putHour.run(game.universeId, hour, game.playerCount || 0);
      }
    });
    putState('charts', charts);
    return found;
  }

  // The genre games' hours (peers.js), as far as they're new here
  function copyPeers() {
    if (!statsFile || !fs.existsSync(statsFile)) return;
    const stats = new DatabaseSync(statsFile, { readOnly: true });
    try {
      const at = now(), since = Math.max(state('peerHour', 0), hourOf(at) - KEEP_HOURS);
      const peers = stats.prepare('SELECT universe, name, place, created, genre1, genre2, playing, own FROM peers WHERE name IS NOT NULL').all();
      const rows = stats.prepare('SELECT universe, hour, ps, cov FROM peer_hours WHERE hour >= ? AND cov >= 600').all(since);
      all(() => {
        for (const peer of peers) q.putPeer.run(peer.universe, text(peer.name), peer.place, peer.created, peer.genre1, peer.genre2, peer.playing, at);
        for (const row of rows) q.putHour.run(row.universe, row.hour, row.ps / row.cov);
      });
      putState('peerHour', hourOf(at) - 1); // the hour before may still get a sample
      putState('ours', peers.filter((peer) => peer.own).map((peer) => ({ universe: peer.universe, genre1: peer.genre1, genre2: peer.genre2 })));
    } finally {
      stats.close();
    }
  }

  function saveInfo(game, at) {
    q.putInfo.run(text(game.name), game.rootPlaceId || null, Math.floor(Date.parse(game.created) / 1000) || null, game.genre_l1 || null, game.genre_l2 || null, game.visits ?? null, game.favoritedCount ?? null, game.playing ?? null, at, game.id);
  }

  // Games that left the charts keep being counted for a month (or a dying game would just vanish, and nothing would
  // ever look like it's dying), and new ones get their creation day and genre
  async function readRest(charted) {
    const at = now(), hour = hourOf(at);
    const rows = db.prepare(`SELECT universe, info_at, created FROM games g WHERE charted_at >= ? OR EXISTS (SELECT 1 FROM hours h WHERE h.universe = g.universe AND h.hour >= ?)
      ORDER BY COALESCE(playing, 0) DESC LIMIT ?`).all(at - DAYS * 86400, hour - DAYS * 24, MOST_GAMES);
    const counted = new Set(db.prepare('SELECT universe FROM hours WHERE hour >= ?').all(hour - 1).map((row) => row.universe));
    const due = rows.filter((row) => !charted.has(row.universe) && !counted.has(row.universe));
    const unknown = rows.filter((row) => !row.info_at && !due.includes(row));
    const ids = [...unknown, ...due].map((row) => row.universe);
    for (let index = 0; index < ids.length; index += 50) {
      const batch = ids.slice(index, index + 50);
      const answer = await ask(GAMES_URL + batch.join(','));
      const known = new Map((answer?.data || []).filter((game) => Number.isSafeInteger(game?.id)).map((game) => [game.id, game]));
      all(() => {
        for (const universe of batch) {
          const game = known.get(universe);
          if (game) saveInfo(game, at);
          else q.noInfo.run(at, universe);
          // (a game Roblox no longer lists has nobody in it)
          if (!charted.has(universe) && !counted.has(universe)) q.putHour.run(universe, hour, game?.playing || 0);
        }
      });
      await wait(gap);
    }
  }

  async function readIcons(ids) {
    const at = now();
    const due = [...new Set(ids)].filter((universe) => { const game = q.game.get(universe); return game && (!game.icon_at || game.icon_at < at - 86400); }).slice(0, 200);
    for (let index = 0; index < due.length; index += 50) {
      const batch = due.slice(index, index + 50);
      const answer = await ask(ICONS_URL + batch.join(','));
      const icons = new Map((answer?.data || []).map((icon) => [icon?.targetId, icon?.imageUrl]));
      for (const universe of batch) q.putIcon.run(IMAGE.test(icons.get(universe) || '') ? icons.get(universe) : null, at, universe);
      await wait(gap / 4);
    }
  }

  function tidy() {
    const at = now(), hour = hourOf(at), day = Math.floor(at / 86400);
    db.prepare(`INSERT INTO days (universe, day, players) SELECT universe, hour / 24, AVG(players) FROM hours WHERE hour >= ? AND hour < ? GROUP BY 1, 2
      ON CONFLICT (universe, day) DO UPDATE SET players = excluded.players`).run((day - 2) * 24, day * 24);
    db.prepare('DELETE FROM hours WHERE hour < ?').run(hour - KEEP_HOURS);
    db.prepare('DELETE FROM days WHERE day < ?').run(day - KEEP_DAYS);
    db.prepare('DELETE FROM outside WHERE at < ?').run(at - 60 * 86400);
    db.prepare('DELETE FROM searches WHERE last_at < ?').run(at - 60 * 86400);
  }

  // Every followed game with its average players in each of the last 31 stretches of 24 hours. A stretch needs a third
  // of its hours, so half a day of data isn't compared with a whole one.
  function matrix() {
    const at = now(), hour = hourOf(at);
    const last = db.prepare('SELECT MAX(hour) AS hour FROM hours').get().hour ?? hour;
    const games = new Map();
    for (const row of db.prepare('SELECT universe, (CAST(? AS INTEGER) - hour) / 24 AS k, AVG(players) AS players, COUNT(*) AS n FROM hours WHERE hour > ? AND hour <= ? GROUP BY 1, 2').all(last, last - (DAYS + 1) * 24, last)) {
      if (!games.has(row.universe)) games.set(row.universe, new Array(DAYS + 1).fill(null));
      if (row.n >= 8) games.get(row.universe)[row.k] = row.players;
    }
    return db.prepare('SELECT * FROM games').all().filter((game) => games.has(game.universe)).map((game) => ({
      universe: game.universe, name: game.name, place: game.place, icon: game.icon, genre1: game.genre1, genre2: game.genre2, visits: game.visits, favorites: game.favorites,
      createdAt: game.created, created: game.created ? (at - game.created) / 86400 : null, now: game.playing, avg: games.get(game.universe),
    }));
  }
  let games = []; // the last matrix

  // --- The page ---
  const gameRow = (game) => {
    const one = summary([game]);
    return { universe: game.universe, name: game.name, place: game.place, icon: game.icon, genre: game.genre2 || game.genre1, created: game.createdAt, players: one.players, now: one.now, day: one.day, week: one.week, month: one.month, line: one.line };
  };
  const pctOf = (entry) => (entry.week?.fresh ? Infinity : entry.week?.pct ?? null);

  function page(list) {
    const groups = groupGames(list);
    const rows = (map, label = (key) => key) => [...map].map(([key, group]) => ({ key, label: label(key), ...summary(group) }));
    const words = rows(groups.words, groups.label).filter((row) => row.games >= LEAST_GAMES && Math.max(row.players, ...row.line.filter(Number.isFinite)) >= LEAST_PLAYERS);
    words.sort((a, b) => b.players - a.players);
    // The biggest, and whichever move the most
    const moving = words.filter((row) => pctOf(row) !== null).sort((a, b) => Math.abs(Math.min(pctOf(b), 9)) - Math.abs(Math.min(pctOf(a), 9))).slice(0, SHOWN / 2);
    const kept = [...new Set([...words.slice(0, SHOWN / 2), ...moving])];
    for (const row of kept) {
      const saved = q.outside.get(`roblox ${row.label}`, 'youtube');
      if (saved) row.youtube = lineGrowth(JSON.parse(saved.value).line.map(([, value]) => value), 7);
    }
    const fresh = list.filter((game) => game.created !== null && game.created <= 45).map(gameRow).filter((row) => row.players >= 50).sort((a, b) => b.players - a.players).slice(0, 30);
    const climbing = list.filter((game) => game.created === null || game.created > 45).map(gameRow).filter((row) => row.players >= 1000 && row.week?.pct > 0.25).sort((a, b) => b.week.pct - a.week.pct).slice(0, 20);
    const everyone = summary(list);
    return {
      market: { players: everyone.players, games: list.length, day: everyone.day, week: everyone.week, month: everyone.month },
      words: kept,
      themes: rows(groups.themes).filter((row) => row.games >= LEAST_GAMES).sort((a, b) => b.players - a.players),
      formulas: rows(groups.formulas).filter((row) => row.games >= LEAST_GAMES).sort((a, b) => b.players - a.players).slice(0, 40),
      fresh, climbing,
    };
  }

  function searchesView() {
    const at = now(), first = state('searchesFrom', at);
    const recent = db.prepare('SELECT query, first_at, rank FROM searches WHERE last_at >= ? ORDER BY first_at DESC, rank LIMIT 60').all(at - 86400);
    // (everything was new on the first day)
    return { since: first, fresh: recent.filter((row) => row.first_at > first + 3600 && row.first_at > at - 7 * 86400).map((row) => ({ query: row.query, at: row.first_at })) };
  }

  // { all: page, "<genre2>": page for each genre our games are in }
  function build() {
    games = matrix();
    const at = now();
    const scopes = [...new Set((state('ours', []) || []).map((game) => game.genre2).filter(Boolean))];
    const shared = { at, searches: searchesView(), web: state('web', []), scopes, since: state('since', at) };
    const pages = { all: { ...shared, ...page(games) } };
    for (const scope of scopes) pages[scope] = { ...shared, ...page(games.filter((game) => game.genre2 === scope)) };
    return pages;
  }

  // --- What players type in Roblox's search ---
  async function readSearches() {
    const at = now();
    if (!state('searchesFrom')) putState('searchesFrom', at);
    for (const letter of 'abcdefghijklmnopqrstuvwxyz') {
      const answer = await ask(SUGGEST_URL + letter);
      (answer?.entries || []).forEach((entry, rank) => { if (entry?.searchQuery) q.search.run(text(entry.searchQuery, 80).toLowerCase(), at, at, rank); });
      await wait(gap / 4);
    }
    putState('searchesAt', at);
  }

  async function readWeb() {
    const lists = [];
    for (const geo of ['US', 'GB']) lists.push(...parseFeed(await ask(`${GOOGLE}/trending/rss?geo=${geo}`, { as: 'text', headers: { 'User-Agent': BROWSER } })).map((item) => ({ ...item, geo })));
    const amount = (item) => Number(item.traffic.replace(/\D/g, '')) || 0;
    const best = new Map();
    for (const item of lists) if (!best.has(item.title.toLowerCase()) || amount(best.get(item.title.toLowerCase())) < amount(item)) best.set(item.title.toLowerCase(), item);
    putState('web', [...best.values()].sort((a, b) => amount(b) - amount(a)).slice(0, 24));
  }

  // --- Google Trends and Wikipedia ---
  let cookie = '', busyUntil = 0, refused = 0, line = Promise.resolve();
  // One question at a time, a little apart
  const inLine = (task) => { const turn = line.then(task); line = turn.catch(() => {}).then(() => wait(gap / 4)); return turn; };

  async function google(word, source) {
    if (now() < busyUntil) throw Object.assign(new Error("Google isn't answering right now"), { status: 429 });
    const headers = () => ({ 'User-Agent': BROWSER, ...(cookie ? { Cookie: cookie } : {}) });
    try {
      if (!cookie) {
        const home = await ask(`${GOOGLE}/trends/?geo=US`, { as: 'response', headers: headers(), tries: 1 });
        await home.body?.cancel?.();
        cookie = (home.headers.getSetCookie?.() || []).map((entry) => entry.split(';')[0]).join('; ');
      }
      const request = { comparisonItem: [{ keyword: word, geo: '', time: 'today 3-m' }], category: 0, property: source === 'youtube' ? 'youtube' : '' };
      const widgets = parseGoogle(await ask(`${GOOGLE}/trends/api/explore?${new URLSearchParams({ hl: 'en-US', tz: '0', req: JSON.stringify(request) })}`, { as: 'text', headers: headers(), tries: 1 })).widgets;
      const widget = widgets.find((entry) => entry.id === 'TIMESERIES');
      await wait(gap / 8);
      const answer = parseGoogle(await ask(`${GOOGLE}/trends/api/widgetdata/multiline?${new URLSearchParams({ hl: 'en-US', tz: '0', req: JSON.stringify(widget.request), token: widget.token })}`, { as: 'text', headers: headers(), tries: 1 }));
      refused = 0;
      // (today isn't over: a partial day would read as a drop)
      const points = (answer?.default?.timelineData || []).filter((point) => !point.isPartial).map((point) => [Math.floor(Number(point.time) / 86400), point.value?.[0] ?? 0]);
      return { line: points.some(([, value]) => value > 0) ? points : [] };
    } catch (error) {
      if (error.status === 429 || error.status === 403) {
        cookie = '';
        busyUntil = now() + Math.min(6, 2 ** refused++) * 3600;
        log(`trends: Google said ${error.status}; leaving it alone for ${Math.round((busyUntil - now()) / 3600)} h`);
      }
      throw error;
    }
  }

  const wikiHeaders = { 'User-Agent': 'game-stats-dashboard/1.0' };
  async function wikipedia(word) {
    const found = await ask(`${WIKI}?${new URLSearchParams({ action: 'query', list: 'search', srsearch: word, srlimit: '1', format: 'json' })}`, { headers: wikiHeaders, tries: 1 });
    const title = found?.query?.search?.[0]?.title;
    // Only an article about the word itself: its best guess for a rare word is about something else
    if (!title || !hasAll(title, queryStems(word))) return { line: [], title: null };
    const day = (at) => new Date(at * 1000).toISOString().slice(0, 10).replace(/-/g, '');
    const answer = await ask(`${VIEWS}/${encodeURIComponent(title.replace(/ /g, '_'))}/daily/${day(now() - 91 * 86400)}/${day(now() - 86400)}`, { headers: wikiHeaders, tries: 1 });
    return { title, line: (answer?.items || []).map((item) => [Math.floor(Date.UTC(item.timestamp.slice(0, 4), item.timestamp.slice(4, 6) - 1, item.timestamp.slice(6, 8)) / 86400000), item.views]) };
  }

  // A word's numbers from one source, kept most of a day; an old answer is better than none
  async function outside(word, source) {
    const saved = q.outside.get(word, source);
    if (saved && now() - saved.at < LOOKUP_KEPT) return { ...JSON.parse(saved.value), at: saved.at };
    try {
      const value = source === 'wiki' ? await wikipedia(word) : await inLine(() => google(word, source));
      q.putOutside.run(word, source, JSON.stringify(value), now());
      return { ...value, at: now() };
    } catch (error) {
      if (saved) return { ...JSON.parse(saved.value), at: saved.at };
      return { line: [], error: error.status === 429 ? "Google isn't answering right now. Try again in an hour." : "It didn't answer. Try again in a minute." };
    }
  }

  // Games with the word, straight from Roblox's search (the charts only have the biggest)
  async function searchGames(word) {
    const answer = await ask(`${SEARCH_URL}?searchQuery=${encodeURIComponent(word)}&sessionId=${crypto.randomUUID()}&pageType=all`, { tries: 1 });
    return (answer?.searchResults || []).flatMap((group) => group.contents || []).filter((game) => Number.isSafeInteger(game?.universeId) && game.name)
      .map((game) => ({ universe: game.universeId, name: text(game.name), place: game.rootPlaceId || null, now: game.playerCount || 0 }));
  }

  const SOURCES = ['web', 'youtube', 'wiki'];
  // Everything about one word. quick: only what's here already (a card on a board).
  async function lookup(input, { quick = false } = {}) {
    const word = text(input, 60).toLowerCase();
    const stems = queryStems(word);
    if (!stems.length) throw new Error('Type a word to look up.');
    if (!games.length) games = matrix();
    const titled = games.filter((game) => hasAll(game.name, stems));
    const roblox = titled.length ? summary(titled) : null;
    const saved = (source) => { const row = q.outside.get(word, source); return row ? { ...JSON.parse(row.value), at: row.at } : null; };
    const [found, ...rest] = quick ? [[], ...SOURCES.map(saved)] : await Promise.all([searchGames(word).catch(() => []), ...SOURCES.map((source) => outside(word, source))]);
    const sources = Object.fromEntries(SOURCES.map((source, index) => {
      const entry = rest[index];
      const values = (entry?.line || []).map(([, value]) => value);
      return [source, entry ? { ...entry, week: lineGrowth(values, 7), month: lineGrowth(values, 30) } : null];
    }));
    const byId = new Map(titled.map((game) => [game.universe, gameRow(game)]));
    for (const game of found) {
      if (byId.has(game.universe)) byId.get(game.universe).now = game.now;
      else if (hasAll(game.name, stems)) byId.set(game.universe, { ...game, icon: q.game.get(game.universe)?.icon || null, players: game.now });
    }
    const list = [...byId.values()].sort((a, b) => b.now - a.now);
    // How it ranks among every word in titles
    let rank = null;
    if (roblox && stems.length === 1) {
      const totals = [...groupGames(games).words.values()].filter((group) => group.length >= LEAST_GAMES).map((group) => group.reduce((sum, game) => sum + (game.avg[0] ?? game.now ?? 0), 0));
      rank = { above: totals.filter((total) => total > roblox.players).length + 1, of: totals.length };
    }
    return {
      word, at: now(), roblox, rank, now: list.reduce((sum, game) => sum + (game.now || 0), 0), games: list.slice(0, 12), count: list.length, sources,
      week: together([roblox?.week, ...SOURCES.map((source) => sources[source]?.week)]),
      month: together([roblox?.month, ...SOURCES.map((source) => sources[source]?.month)]),
    };
  }

  // A few games by universe id, for cards on boards: public numbers, a few minutes old at most
  const infoKept = new Map();
  async function gameInfo(ids) {
    const at = now(), wanted = [...new Set(ids)].filter(Number.isSafeInteger).slice(0, 50);
    const due = wanted.filter((id) => !infoKept.has(id) || at - infoKept.get(id).at > 180);
    if (due.length) {
      const answer = await ask(GAMES_URL + due.join(','), { tries: 1 });
      const icons = await ask(ICONS_URL + due.join(','), { tries: 1 }).catch(() => null);
      const iconOf = new Map((icons?.data || []).map((icon) => [icon?.targetId, icon?.imageUrl]));
      if (infoKept.size > 2000) infoKept.clear();
      for (const game of answer?.data || []) {
        infoKept.set(game.id, { at, value: { universe: game.id, name: text(game.name), place: game.rootPlaceId || null, playing: game.playing || 0, visits: game.visits || 0, favorites: game.favoritedCount || 0, genre: game.genre_l2 || game.genre_l1 || null, created: Math.floor(Date.parse(game.created) / 1000) || null, icon: IMAGE.test(iconOf.get(game.id) || '') ? iconOf.get(game.id) : null } });
      }
    }
    return wanted.map((id) => infoKept.get(id)?.value).filter(Boolean);
  }

  // --- The jobs ---
  async function hourly() {
    if (!state('since')) putState('since', now());
    copyPeers();
    const charted = await readCharts();
    await readRest(charted);
    putState('readAt', now());
    tidy();
  }
  // One word a time from Google, in the background: followed words, then the page's biggest without a fresh answer
  async function nextWord(followed, page) {
    if (now() < busyUntil) return false;
    const due = (word, source) => { const row = q.outside.get(word, source); return !row || now() - row.at > LOOKUP_KEPT; };
    for (const word of followed) for (const source of SOURCES) if (due(word, source)) { await outside(word, source); return true; }
    for (const row of (page?.words || []).slice(0, 40)) if (due(`roblox ${row.label}`, 'youtube')) { await outside(`roblox ${row.label}`, 'youtube'); return true; }
    return false;
  }

  return { db, state, putState, copyPeers, readCharts, readRest, readIcons, readSearches, readWeb, hourly, nextWord, build, lookup, gameInfo, tidy, matrix, close: () => db.close() };
}
