// The stats collector: reads every game's Spotlight Admin stats from Roblox Open Cloud, keeps them in SQLite and
// serves the dashboard's API. Run: node src/main.js (launchd keeps it running on the Mac; see deploy/).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './db.js';
import { createClient } from './opencloud.js';
import { createPoller } from './poller.js';
import { createPeers } from './peers.js';
import { buildViews, buildCustomViews, friendRow, gameStatus, viewGate } from './views.js';
import { openMinutes, KEEP as MINUTES_KEEP } from './minutes.js';
import { createServer } from './server.js';
import { createAuth } from './auth.js';
import { trackMilestones } from './milestones.js';
import { isCached } from './cached.js';
import { createPushed } from './pushed.js';
import { createSetup } from './setup.js';
import { createRobloxGames } from './robloxgames.js';
import { createAnalytics, createAnalyticsClient } from './analytics.js';
import { createAudience, createAudienceClient } from './audience.js';
import { createAds } from './ads.js';
import { createHome } from './home.js';
import { createIdeal } from './ideal.js';
import { createPlayers } from './players.js';
import { publicJson } from './peers.js';
import { createLooks } from './looks.js';
import { createIcons, createCreatorClient } from './icons.js';
import * as S from './stats.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// KEY=VALUE lines from collector/.env (never committed); real environment variables win. A value may be quoted
// ('...' or "..."); an unquoted one may end in a " # comment" (a # with no space before it is part of the value).
// deploy/update-mac.sh reads PORT the same way.
export function parseEnvValue(raw) {
  const quoted = /^(['"])(.*)\1$/.exec(raw);
  return quoted ? quoted[2] : raw.replace(/\s+#.*$/, '');
}

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && process.env[match[1]] === undefined) process.env[match[1]] = parseEnvValue(match[2]);
  }
}

export function loadGames(file) {
  const games = JSON.parse(fs.readFileSync(file, 'utf8'));
  return games.map((game) => ({
    store: 'SpotlightAdminStats_v1',
    liveMap: 'SpotlightAdminStatsLive_v1',
    shards: 1,
    ...game,
  }));
}

// Whether collection works, for /health and the dead-man ping. A cached game may not be published or have stats yet:
// it's listed, but it never fails the check or sends an alert. (Friends' games aren't even listed: whether they send
// anything is up to them.)
export function healthOf(games, db, at, viewsBuiltAt = 0) {
  const sources = db.sources();
  const list = games.map((game) => ({ id: game.id, state: gameStatus(game, sources, (key) => db.entry(game.id, key)?.value, at).state, ...(isCached(game, db) ? { cached: true } : {}) }));
  const main = list.filter((game) => !game.cached);
  const watched = main.filter((game) => game.state !== 'unconfigured' && game.state !== 'empty');
  const failing = main.filter((game) => game.state === 'error' || game.state === 'stale');
  return { ok: watched.length > 0 && failing.length === 0, games: list, viewsBuiltAt };
}

const log = (message) => console.log(`${new Date().toISOString()} ${message}`);

export function main() {
  loadEnv(path.join(ROOT, '.env'));
  const required = ['ROBLOX_OPEN_CLOUD_API_KEY', 'DASHBOARD_SECRET', 'ALLOWED_ORIGINS'];
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length) {
    console.error(`Missing in collector/.env: ${missing.join(', ')}`);
    process.exit(1);
  }
  if (process.env.DASHBOARD_SECRET.length < 24) {
    console.error('DASHBOARD_SECRET must be at least 24 characters.');
    process.exit(1);
  }
  // collector/games.local.json (not committed) wins over games.json, so editing it on the Mac never blocks updates
  const localGames = path.join(ROOT, 'games.local.json');
  const games = loadGames(process.env.GAMES_FILE || (fs.existsSync(localGames) ? localGames : path.join(ROOT, 'games.json')));
  const dataDir = process.env.DATA_DIR || path.join(ROOT, 'data');
  const db = openDatabase(path.join(dataDir, 'stats.db'));
  // What changed each minute, for "Last ..." (its own file: short-lived, never backed up)
  let minutes = null;
  try {
    minutes = openMinutes(path.join(dataDir, 'minutes.db'));
  } catch (error) {
    console.error(`minute changes unavailable: ${error.message}`);
  }
  // For deploy/update-mac.sh: it stops this process after an update, and launchd starts the new code
  const pidFile = path.join(dataDir, 'collector.pid');
  fs.writeFileSync(pidFile, String(process.pid));
  const client = createClient(process.env.ROBLOX_OPEN_CLOUD_API_KEY);
  // Milestones reached since the last build are saved before the views are built, so they show at once.
  // Only games reading normally are checked: a game that's still loading would look like it had nothing yet.
  const checkMilestones = () => {
    try {
      const at = S.now();
      const sources = db.sources();
      const added = trackMilestones(games, db, at, (game) => gameStatus(game, sources, (key) => db.entry(game.id, key)?.value, at).state === 'ok');
      for (const item of added) if (!item.quiet) log(`milestone: ${item.game} reached ${item.kind} ${item.value}`);
    } catch (error) {
      log(`checking milestones failed: ${error.stack || error}`);
    }
  };

  // Friends' games: added on the "Add a game" page, they send their own stats (pushed.js). Never counted with ours.
  const pushed = createPushed({ db, minutes, log, onChange: (id) => touch(id), owns: (id) => Boolean(db.member(id)) });
  const every = () => [...games, ...pushed.games];
  // What the owner's list shows of them. One that can't be shown is left out: it never stops our own pages.
  const friendRows = () => pushed.games.flatMap((game) => {
    try {
      return [friendRow(game, db)];
    } catch (error) {
      log(`${game.id}: can't be listed: ${error.message}`);
      return [];
    }
  });

  let views = new Map(); // our games' pages, built after every read
  // Built when someone asks, for just the games they see (or one friend's game): "<game ids>" -> { at, views }. Kept
  // until one of those games changed, and for a few seconds at least.
  let scoped = new Map();
  const changed = new Map(); // game id -> when its stats last changed (ms); ours all change with a rebuild
  let ownChanged = 0;
  const touch = (id) => changed.set(id, Date.now());
  const SCOPED_LEAST = 5000, SCOPED_MOST = 60 * 1000;
  let lastBuild = 0;
  let buildQueued = false;
  const build = () => {
    views = buildViews(games, db, S.now(), friendRows());
    lastBuild = S.now();
    ownChanged = Date.now();
  };
  const rebuild = () => {
    if (buildQueued) return;
    buildQueued = true;
    setTimeout(() => {
      buildQueued = false;
      try {
        checkMilestones();
        build();
      } catch (error) {
        log(`building views failed: ${error.stack || error}`);
      }
    }, Math.max(0, 5000 - (Date.now() - lastBuild * 1000)));
  };

  // Each game's Roblox title, icon and thumbnails (the title becomes game.name before the first build)
  const looks = createLooks({ games, db, log, onChange: rebuild, fetchJson: publicJson });
  const pushedLooks = createLooks({ games: pushed.games, db, log, onChange: () => pushed.games.forEach((game) => touch(game.id)), fetchJson: publicJson });
  const poller = createPoller({ games, client, db, log, onChange: rebuild, minutes });
  // Other games in our games' Roblox genres, from Roblox's public data (the genre benchmark for playtime)
  const peers = createPeers({ games, db, log, onChange: rebuild });
  // Roblox's own analytics numbers (the benchmark cards' values, "High" engagement players), hourly
  // One analytics client for every reader: they share the key's query limit (it paces them)
  const analyticsClient = createAnalyticsClient(process.env.ROBLOX_OPEN_CLOUD_API_KEY);
  const analytics = createAnalytics({ games, db, log, onChange: rebuild, client: analyticsClient });
  // Ads Manager campaigns and their hourly numbers (every 5 min), and Home's hourly thumbnail numbers (every 30)
  const ads = createAds({ games, db, log, onChange: rebuild, client: analyticsClient, fetchJson: publicJson });
  const home = createHome({ games, db, log, onChange: rebuild, client: analyticsClient, fetchJson: publicJson });
  // Who's in each server: avatars, and each online player's save (players.js), for the Live page
  const players = createPlayers({ games, pushed: pushed.games, db, client, log, onChange: (game) => (game?.push ? touch(game.id) : rebuild()) });
  // The Audience page: each player's place in the rings (from their save and favorites), and Roblox's engagement
  // levels per source (ideal.js)
  const ideal = createIdeal({ games, db, log, onChange: rebuild, client: analyticsClient });
  // Highly engaged players, live from Creator Hub, when there's an account cookie (audience.js). Milestones are
  // checked by the rebuild.
  const cookie = (process.env.ROBLOX_CREATOR_COOKIE || '').replace(/^\.ROBLOSECURITY=/, '').trim();
  const audience = createAudience({ games, db, log, onChange: rebuild, client: cookie ? createAudienceClient(cookie) : null });
  if (!cookie) log('no ROBLOX_CREATOR_COOKIE: highly engaged players are copied in by hand');
  // Scheduled icons: put on before or during each Roblox event, the primary one back after (icons.js)
  const icons = createIcons({ games, db, log, onChange: rebuild, client: cookie ? createCreatorClient(cookie) : null, fetchJson: publicJson });

  const health = () => healthOf(games, db, S.now(), lastBuild);

  const auth = createAuth({
    db, games, pushed: pushed.games, log,
    secret: process.env.DASHBOARD_SECRET,
    oauth: {
      clientId: process.env.ROBLOX_OAUTH_CLIENT_ID,
      clientSecret: process.env.ROBLOX_OAUTH_CLIENT_SECRET,
      publicUrl: process.env.PUBLIC_URL,
      scopes: process.env.ROBLOX_OAUTH_SCOPES,
      base: process.env.ROBLOX_APIS_BASE,
    },
  });
  // Picked ranges (dates, "Last ..."): built when asked, for just the games asked about, kept a minute
  let custom = new Map(); // "<range key>|<game ids>" -> { at, views }
  const customViews = (range, allowed) => {
    const key = `${range.key}|${allowed ? [...allowed].sort().join(',') : '*'}`;
    const at = S.now();
    const saved = custom.get(key);
    if (saved && at - saved.at < 60) return saved.views;
    if (custom.size > 40) custom = new Map();
    const built = allowed ? buildCustomViews(every().filter((game) => allowed.includes(game.id)), db, range, at, minutes) : buildCustomViews(games, db, range, at, minutes, friendRows());
    custom.set(key, { at, views: built });
    return built;
  };
  const scopedViews = (allowed) => {
    const key = [...allowed].sort().join(',');
    const now = Date.now();
    const saved = scoped.get(key);
    if (saved) {
      const news = Math.max(...allowed.map((id) => (pushed.get(id) ? changed.get(id) || 0 : ownChanged)), 0);
      if (now - saved.at < SCOPED_LEAST || (news <= saved.at && now - saved.at < SCOPED_MOST)) return saved.views;
    }
    if (scoped.size > 50) scoped = new Map();
    const built = buildViews(every().filter((game) => allowed.includes(game.id)), db);
    scoped.set(key, { at: now, views: built });
    return built;
  };
  const getView = viewGate(() => views, scopedViews, customViews, (id) => Boolean(pushed.get(id)));
  // Owner actions need fresh views before the response, without the background rebuild delay.
  const rebuildNow = () => {
    build();
    scoped = new Map();
  };
  const saveBenchmarks = (gameId, value) => {
    db.putBenchmarks(gameId, value, S.now());
    rebuildNow();
  };
  const saveEngaged = (gameId, count) => {
    db.addEngaged(gameId, count, S.now());
    checkMilestones();
    rebuildNow();
  };
  const setCached = (gameId, cached) => {
    db.putCachedGame(gameId, cached, S.now());
    custom = new Map(); // picked ranges were built with the games as they were
    rebuildNow();
  };
  const setup = createSetup({
    db, pushed, roblox: createRobloxGames(), publicUrl: process.env.PUBLIC_URL || `http://127.0.0.1:${process.env.PORT || 8090}`, repo: process.env.GAME_STATS_REPO || undefined,
    onList: () => { pushedLooks.refresh(); rebuild(); },
  });
  const server = createServer({
    auth,
    pushed,
    setup,
    games,
    saveBenchmarks,
    saveEngaged,
    setCached,
    setAdStatus: (body, who) => ads.setStatus(body, who, rebuildNow),
    icons,
    allowedOrigins: process.env.ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean),
    siteDir: path.resolve(ROOT, '..', 'site'),
    getView,
    health,
    log,
  });
  const port = Number(process.env.PORT || 8090);
  server.listen(port, '127.0.0.1', () => log(`collector listening on 127.0.0.1:${port}, ${games.length} games`));

  poller.start();
  looks.start();
  pushedLooks.start();
  pushed.start();
  icons.start();
  peers.start();
  analytics.start();
  audience.start();
  ads.start();
  home.start();
  players.start();
  ideal.start();
  checkMilestones();
  build();

  // Housekeeping: the dead-man ping, online samples and the sales feed kept 35 days, the daily backup
  const timers = [];
  // (health is only "not ok" once a source has had no good read for minutes, so a blip sends no email)
  timers.push(setInterval(() => {
    const url = process.env.HEALTHCHECK_URL;
    if (url) fetch(health().ok ? url : `${url}/fail`, { signal: AbortSignal.timeout(10000) }).catch(() => {});
  }, 60 * 1000));
  timers.push(setInterval(() => {
    db.pruneCcu(S.now() - 35 * 86400);
    db.pruneSales(S.now() - 35 * 86400);
    // Saves only for 3 days (only online players' are shown), who played and whether they were back for 8 (the
    // 7-day favorites)
    db.prunePlayers(S.now() - 8 * 86400, S.now() - 3 * 86400);
    try {
      minutes?.prune(S.now() - MINUTES_KEEP);
    } catch (error) {
      log(`pruning minute changes failed: ${error.message}`);
    }
    try {
      db.backup(path.join(dataDir, 'backups'));
    } catch (error) {
      log(`backup failed: ${error.message}`);
    }
  }, 3600 * 1000));

  const shutdown = (signal) => {
    log(`${signal}: stopping`);
    poller.stop();
    looks.stop();
    pushedLooks.stop();
    pushed.stop();
    icons.stop();
    peers.stop();
    analytics.stop();
    audience.stop();
    ads.stop();
    home.stop();
    ideal.stop();
    players.stop();
    for (const timer of timers) clearInterval(timer);
    server.close(() => {
      db.close();
      minutes?.close();
      try {
        if (fs.readFileSync(pidFile, 'utf8') === String(process.pid)) fs.rmSync(pidFile);
      } catch {}
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
