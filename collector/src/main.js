// The stats collector: reads every game's Spotlight Admin stats from Roblox Open Cloud, keeps them in SQLite and
// serves the dashboard's API. Run: node src/main.js (launchd keeps it running on the Mac; see deploy/).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './db.js';
import { createClient } from './opencloud.js';
import { createPoller } from './poller.js';
import { createPeers } from './peers.js';
import { gameStatus, viewGate } from './views.js';
import { createBuilder, createWorker } from './builder.js';
import { openMinutes, KEEP as MINUTES_KEEP } from './minutes.js';
import { createServer } from './server.js';
import { createAuth } from './auth.js';
import { checkDevPlaces, isCached, isDevPlace } from './cached.js';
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
import { createNextEvents } from './nextevent.js';
import { createTrendsThread } from './trends.js';
import { openPlan } from './plandb.js';
import { createPlan } from './plan.js';
import { createFiles } from './planfiles.js';
import { createAi } from './planai.js';
import { createPlanHttp } from './planhttp.js';
import { createPanel, createPanelClient, openLevels } from './panel.js';
import { createMcp, mcpToken } from './mcp.js';
import { createPlanRoblox, createGameFacts, createGameStats } from './planroblox.js';
import { createFx } from './fx.js';
import { settingsOf, saveSettings } from './earnings.js';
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

export function loadGames(file, say = log) {
  const games = checkDevPlaces(JSON.parse(fs.readFileSync(file, 'utf8')), say);
  return games.map((game) => ({
    store: 'SpotlightAdminStats_v1',
    liveMap: 'SpotlightAdminStatsLive_v1',
    shards: 1,
    ...game,
  }));
}

// Whether collection works, for /health and the dead-man ping. A cached game may not be published or have stats yet:
// it's listed, but it never fails the check or sends an alert. (Dev places and friends' games aren't even listed: a dev
// place may be off for weeks, and whether friends' games send anything is up to them.)
export function healthOf(games, db, at, viewsBuiltAt = 0) {
  const sources = db.sources();
  const list = games.filter((game) => !isDevPlace(game)).map((game) => ({ id: game.id, state: gameStatus(game, sources, (key) => db.entry(game.id, key)?.value, at).state, ...(isCached(game, db) ? { cached: true } : {}) }));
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
  // Friends' games: added on the "Add a game" page, they send their own stats (pushed.js). Never counted with ours.
  const pushed = createPushed({ db, minutes, log, onChange: (id) => builder.touch(id), owns: (id) => Boolean(db.member(id)) });
  // Every page is built in a thread of its own, after every read and when somebody asks (builder.js)
  const worker = createWorker({ file: path.join(dataDir, 'stats.db'), minutesFile: minutes ? path.join(dataDir, 'minutes.db') : null, db, log });
  const builder = createBuilder({ worker, games, friends: pushed.games, log });
  const { rebuild, touch, rebuildNow } = builder;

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

  // Each game's next event, and whether its update is published and on every server (nextevent.js)
  const nextEvents = createNextEvents({ games, pushed: pushed.games, db, client, fetchJson: publicJson, cookie: Boolean(cookie), log, onChange: () => { pushed.games.forEach((game) => touch(game.id)); rebuild(); } });

  // Dollars into everyone's own currency, for the Money page (fx.js)
  const fx = createFx({ db, log, onChange: () => { pushed.games.forEach((game) => touch(game.id)); rebuild(); } });

  const health = () => healthOf(games, db, S.now(), builder.builtAt());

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
  const getView = viewGate(builder.allViews, builder.someViews, builder.customViews, (id) => Boolean(pushed.get(id)));
  // (An owner's change is answered once the pages have it)
  const saveBenchmarks = (gameId, value) => {
    db.putBenchmarks(gameId, value, S.now());
    return rebuildNow();
  };
  const saveEngaged = (gameId, count) => {
    db.addEngaged(gameId, count, S.now());
    return rebuildNow();
  };
  const setCached = (gameId, cached) => {
    db.putCachedGame(gameId, cached, S.now());
    return rebuildNow();
  };
  const setup = createSetup({
    db, pushed, roblox: createRobloxGames(), publicUrl: process.env.PUBLIC_URL || `http://127.0.0.1:${process.env.PORT || 8090}`, repo: process.env.GAME_STATS_REPO || undefined,
    onList: () => { pushedLooks.refresh(); rebuild(); },
  });
  // Planning (boards, the team chat, the AI on a board) and the Trends page: their own files, plan.db and trends.db, and
  // a thread for the trends. Neither ever stops the stats.
  const trends = createTrendsThread({ file: path.join(dataDir, 'trends.db'), statsFile: path.join(dataDir, 'stats.db'), log });
  const planStore = openPlan(path.join(dataDir, 'plan.db'));
  const planFiles = createFiles({ dir: path.join(dataDir, 'plan-files'), store: planStore });
  const planRoblox = createPlanRoblox({ cookie });
  const ai = createAi({ dir: dataDir, log });
  // The AI in the games' admin panels, and our own MCP (panel.js, mcp.js). On the owner's own subscriptions, so for one
  // person: PANEL_OWNER_ID, or the only owner there is.
  const panelOwner = () => {
    const owners = db.members().filter((member) => member.role === 'owner');
    const member = process.env.PANEL_OWNER_ID ? owners.find((entry) => String(entry.id) === process.env.PANEL_OWNER_ID) : owners.length === 1 ? owners[0] : null;
    return member ? { id: member.id, username: member.username, name: member.displayName || member.username } : null;
  };
  const panelStats = createGameStats({ getView, gameById: (id) => games.find((game) => game.id === id) });
  const panelLevels = openLevels(path.join(dataDir, 'panel-levels.json'));
  const panel = createPanel({ games, reader: client, client: createPanelClient(process.env.ROBLOX_OPEN_CLOUD_API_KEY), ai, live: (id) => db.entry(id, '$live')?.value, owner: panelOwner, levelOf: panelLevels.of, facts: panelStats, log });
  const mcp = createMcp({ panel, token: mcpToken(path.join(dataDir, 'mcp-token')), log });
  if (!panelOwner()) log('panel: no single owner signed in with Roblox (set PANEL_OWNER_ID), so nobody can ask the AI in a game');
  const plan = createPlan({
    store: planStore, files: planFiles, trends, log, publicUrl: process.env.PUBLIC_URL || '',
    ai,
    people: { member: (id) => db.member(id), members: () => db.members(), games: (id) => auth.gamesFor(id) },
    gameFacts: createGameFacts({ getView, gameById: (id) => games.find((game) => game.id === id) || pushed.get(id) }),
    ...planRoblox,
  });
  const server = createServer({
    auth,
    plan,
    panel,
    panelLevels,
    mcp,
    planHttp: createPlanHttp({ plan, files: planFiles, trends, auth, universeOf: planRoblox.universeOf }),
    pushed,
    setup,
    games,
    saveBenchmarks,
    saveEngaged,
    setCached,
    async setAdStatus(body, who) {
      let saved = false;
      try {
        return await ads.setStatus(body, who, () => { saved = true; });
      } finally {
        if (saved) await rebuildNow();
      }
    },
    icons,
    earnings: { get: (id) => settingsOf(db, id), save: (id, change) => saveSettings(db, id, change) },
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
  nextEvents.start();
  fx.start();
  peers.start();
  analytics.start();
  audience.start();
  ads.start();
  home.start();
  players.start();
  ideal.start();
  builder.start();
  if (process.env.TRENDS !== 'off') trends.start();
  plan.start();
  panel.start();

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
      planStore.backup(path.join(dataDir, 'backups'));
    } catch (error) {
      log(`backing up the plans failed: ${error.message}`);
    }
    builder.backup(path.join(dataDir, 'backups')).catch((error) => log(`backup failed: ${error.message}`));
  }, 3600 * 1000));

  const shutdown = (signal) => {
    log(`${signal}: stopping`);
    poller.stop();
    looks.stop();
    pushedLooks.stop();
    pushed.stop();
    icons.stop();
    nextEvents.stop();
    fx.stop();
    peers.stop();
    analytics.stop();
    audience.stop();
    ads.stop();
    home.stop();
    ideal.stop();
    players.stop();
    for (const timer of timers) clearInterval(timer);
    worker.stop();
    trends.stop();
    plan.stop();
    panel.stop();
    server.closeSockets();
    server.close(() => {
      planStore.close();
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
