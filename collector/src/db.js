// The collector's SQLite file (node:sqlite, WAL, one writer: this process). It mirrors the games' DataStore keys
// (which stay the real record) and keeps what can't be read back later: the online-player samples taken every
// 15 s, the sales feed (what each read of an hour bucket added, poller.js), and when each source last worked. Backed up daily (VACUUM INTO), 7 kept.

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// A bucket (hour, day) or cohort without its dimension keys ("robux#VIP|C=SE"). Nothing here reads those, and they're
// about 99% of a busy game's data, so only the file keeps them (entries). What's read back and kept in memory is this
// (the slim table has it ready, so it needn't be made from the whole bucket again).
const DIMENSIONED = /^(?:[HD]\d+_\d+|C\d+)$/;
const plainKeys = (counters) => Object.fromEntries(Object.entries(counters).filter(([name]) => !name.includes('|')));
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export function slimOf(key, value) {
  if (!DIMENSIONED.test(key) || !isObject(value)) return value;
  if (key[0] === 'C') return Object.keys(value).some((name) => name.includes('|')) ? plainKeys(value) : value;
  return isObject(value.c) && Object.keys(value.c).some((name) => name.includes('|')) ? { ...value, c: plainKeys(value.c) } : value;
}

// Opened twice: by the collector (main.js), which saves what it reads, and by the thread that builds the pages
// (build-worker.js). Each remembers what it parsed, so the first tells the second what changed (takeChanges, forget).
export function openDatabase(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS entries (
      game TEXT NOT NULL, key TEXT NOT NULL, value TEXT, fetched_at INTEGER NOT NULL, final INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (game, key)
    );
    CREATE TABLE IF NOT EXISTS ccu (game TEXT NOT NULL, t INTEGER NOT NULL, players INTEGER NOT NULL, servers INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS ccu_game_t ON ccu (game, t);
    CREATE INDEX IF NOT EXISTS ccu_t ON ccu (t);
    CREATE INDEX IF NOT EXISTS ccu_peak ON ccu (game, players);
    CREATE TABLE IF NOT EXISTS slim (game TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, fetched_at INTEGER NOT NULL, PRIMARY KEY (game, key));
    CREATE TABLE IF NOT EXISTS feedback (game TEXT NOT NULL, id INTEGER NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (game, id));
    CREATE INDEX IF NOT EXISTS feedback_at ON feedback (at);
    -- Sales seen between two reads of an hour bucket: count of item, for robux in all, bought between t_from and t_to
    CREATE TABLE IF NOT EXISTS sales (
      game TEXT NOT NULL, t_from INTEGER NOT NULL, t_to INTEGER NOT NULL, item TEXT NOT NULL, count INTEGER NOT NULL, robux INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sales_t ON sales (t_to);
    CREATE TABLE IF NOT EXISTS sources (
      game TEXT NOT NULL, source TEXT NOT NULL, ok_at INTEGER, error TEXT, error_at INTEGER,
      PRIMARY KEY (game, source)
    );
    -- People who can sign in with Roblox (auth.js). games: the game ids their Roblox account shared at their last
    -- sign-in (JSON); granted: the ones the owner gave them on the People page (JSON, kept across sign-ins);
    -- icons: 1 when the owner lets them change those games' Roblox icons.
    -- Invites are stored as hashes; a link works once.
    CREATE TABLE IF NOT EXISTS members (
      user_id TEXT PRIMARY KEY, username TEXT, display_name TEXT, role TEXT NOT NULL, games TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL, last_login INTEGER, granted TEXT NOT NULL DEFAULT '[]',
      icons INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS invites (
      id INTEGER PRIMARY KEY AUTOINCREMENT, code_hash TEXT NOT NULL UNIQUE, role TEXT NOT NULL, note TEXT,
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_by TEXT, used_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0
    );
    -- Games that send their own stats here (pushed.js): who added each, its connection codes (hashes) and what's
    -- known of its connection (JSON: seen, tested, version, shards). Setup codes let someone's AI connect their
    -- games for two days. Blocked: people the owner removed, who can't just sign in again.
    CREATE TABLE IF NOT EXISTS pushed_games (
      game TEXT PRIMARY KEY, universe INTEGER NOT NULL UNIQUE, place INTEGER, name TEXT NOT NULL, added_by TEXT NOT NULL,
      added_at INTEGER NOT NULL, codes TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS setup_codes (code_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS blocked (user_id TEXT PRIMARY KEY, name TEXT, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- Roblox's benchmarks (50th/90th percentiles and Roblox's own numbers) the owner copied in, per game (JSON;
    -- benchmarks.js). Only Roblox can count them, so they can't be read back from anywhere: backed up with the rest.
    CREATE TABLE IF NOT EXISTS benchmarks (game TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    -- Games moved in or out of the cache on the dashboard (cached.js): the owner's choice, which wins over the
    -- "cached" a game starts with in games.json. No row = never moved.
    CREATE TABLE IF NOT EXISTS cached_games (game TEXT PRIMARY KEY, cached INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    -- Other games in our games' Roblox genres (peers.js), and ours (own = 1): their genre and their last sample
    CREATE TABLE IF NOT EXISTS peers (
      universe INTEGER PRIMARY KEY, name TEXT, genre1 TEXT, genre2 TEXT, own INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1, playing INTEGER, found_at INTEGER, last_t INTEGER, last_playing INTEGER, last_visits INTEGER
    );
    -- Per game and hour: player-seconds, new visits and seconds covered by samples (average session = ps / dv)
    CREATE TABLE IF NOT EXISTS peer_hours (
      universe INTEGER NOT NULL, hour INTEGER NOT NULL, ps REAL NOT NULL, dv INTEGER NOT NULL, cov INTEGER NOT NULL,
      PRIMARY KEY (universe, hour)
    );
    -- Milestones reached (milestones.js), each saved once: quiet = 1 when it was already reached at the game's
    -- first check (history, not a celebration). Highly engaged players: Roblox's count, copied in by the owner.
    CREATE TABLE IF NOT EXISTS milestones (
      game TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, value REAL NOT NULL, at INTEGER NOT NULL, quiet INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (game, id)
    );
    CREATE TABLE IF NOT EXISTS engaged (game TEXT NOT NULL, t INTEGER NOT NULL, count INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS engaged_game_t ON engaged (game, t);
    -- Roblox's own analytics numbers per game, read hourly (analytics.js; JSON)
    CREATE TABLE IF NOT EXISTS roblox_metrics (game TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    -- Creator Hub's audience reach per game, live (audience.js; JSON): highly engaged players, goal, status
    CREATE TABLE IF NOT EXISTS audience_reach (game TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    -- Roblox's benchmark percentiles and its own percentile per game, live from Creator Hub (audience.js; JSON)
    CREATE TABLE IF NOT EXISTS hub_benchmarks (game TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    -- Ads Manager and Home (ads.js, home.js): what Roblox says, as JSON per game (or '$ads' for every campaign,
    -- '$images' for image addresses) and key: campaigns, adDays, thumbs, images
    CREATE TABLE IF NOT EXISTS promo (game TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (game, key));
    -- Sponsored ads per ad and UTC hour (Roblox's hourly numbers, re-read while the hour can still change)
    CREATE TABLE IF NOT EXISTS ad_hours (
      ad TEXT NOT NULL, hour INTEGER NOT NULL, game TEXT NOT NULL, impressions INTEGER NOT NULL, clicks INTEGER NOT NULL, spend REAL NOT NULL,
      PRIMARY KEY (ad, hour)
    );
    CREATE INDEX IF NOT EXISTS ad_hours_game ON ad_hours (game, hour);
    -- Home's thumbnails per thumbnail image and UTC hour: impressions and qualified plays (home.js)
    CREATE TABLE IF NOT EXISTS home_hours (
      game TEXT NOT NULL, asset TEXT NOT NULL, hour INTEGER NOT NULL, impressions INTEGER NOT NULL, plays INTEGER NOT NULL,
      PRIMARY KEY (game, asset, hour)
    );
    -- Roblox accounts seen in our games' servers (players.js): name, display name and avatar headshot address
    CREATE TABLE IF NOT EXISTS roblox_users (
      user_id INTEGER PRIMARY KEY, name TEXT NOT NULL, display_name TEXT, headshot TEXT, headshot_at INTEGER, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS roblox_users_name ON roblox_users (name COLLATE NOCASE);
    -- Each player seen online per game: a summary of their save (JSON: the stats block and plain values), when it
    -- was read, and when the collector saw them this visit (observed = 1 when it saw them arrive)
    CREATE TABLE IF NOT EXISTS players (
      game TEXT NOT NULL, user_id INTEGER NOT NULL, save TEXT, read_at INTEGER, seen_from INTEGER, observed INTEGER NOT NULL DEFAULT 0, seen_at INTEGER,
      back INTEGER,
      PRIMARY KEY (game, user_id)
    );
    CREATE INDEX IF NOT EXISTS players_seen ON players (game, seen_at);
    -- The games each player favorited on Roblox (JSON universe ids, newest first; players.js), read weekly
    CREATE TABLE IF NOT EXISTS favorites (user_id INTEGER PRIMARY KEY, games TEXT NOT NULL, read_at INTEGER NOT NULL);
    -- Favorited games: name and place (from the favorites), genre (info_at) and icon (icon_at), refs = how many
    -- favorites lists named it (the most named get their genre and icon first)
    CREATE TABLE IF NOT EXISTS fav_games (
      universe INTEGER PRIMARY KEY, name TEXT, place INTEGER, genre1 TEXT, genre2 TEXT, playing INTEGER, icon TEXT,
      refs INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, info_at INTEGER, icon_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS fav_games_refs ON fav_games (refs);
  `);
  // Older files: players without back
  if (!db.prepare('PRAGMA table_info(players)').all().some((column) => column.name === 'back')) {
    db.exec('ALTER TABLE players ADD COLUMN back INTEGER');
  }
  // Older files: members without granted
  if (!db.prepare('PRAGMA table_info(members)').all().some((column) => column.name === 'granted')) {
    db.exec("ALTER TABLE members ADD COLUMN granted TEXT NOT NULL DEFAULT '[]'");
  }
  // Older files: members without icons. Until then every member could change icons, so those who were in keep it.
  if (!db.prepare('PRAGMA table_info(members)').all().some((column) => column.name === 'icons')) {
    db.exec('ALTER TABLE members ADD COLUMN icons INTEGER NOT NULL DEFAULT 0; UPDATE members SET icons = 1');
  }
  // Older files: peers without when Roblox says the game was created, or its start place
  if (!db.prepare('PRAGMA table_info(peers)').all().some((column) => column.name === 'created')) {
    db.exec('ALTER TABLE peers ADD COLUMN created INTEGER');
  }
  if (!db.prepare('PRAGMA table_info(peers)').all().some((column) => column.name === 'place')) {
    db.exec('ALTER TABLE peers ADD COLUMN place INTEGER');
  }

  const statements = {
    userByName: db.prepare('SELECT * FROM roblox_users WHERE name = ? COLLATE NOCASE ORDER BY updated_at DESC LIMIT 1'),
    user: db.prepare('SELECT * FROM roblox_users WHERE user_id = ?'),
    putUserName: db.prepare(`INSERT INTO roblox_users (user_id, name, display_name, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET name = excluded.name, display_name = COALESCE(excluded.display_name, roblox_users.display_name),
        updated_at = MAX(excluded.updated_at, roblox_users.updated_at)`),
    putHeadshot: db.prepare('UPDATE roblox_users SET headshot = ?, headshot_at = ? WHERE user_id = ?'),
    player: db.prepare('SELECT * FROM players WHERE game = ? AND user_id = ?'),
    touchPlayer: db.prepare(`INSERT INTO players (game, user_id, seen_from, observed, seen_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (game, user_id) DO UPDATE SET seen_from = excluded.seen_from, observed = excluded.observed, seen_at = excluded.seen_at`),
    prunePlayers: db.prepare('DELETE FROM players WHERE COALESCE(seen_at, read_at, 0) < ?'),
    dropSaves: db.prepare('UPDATE players SET save = NULL WHERE save IS NOT NULL AND COALESCE(seen_at, read_at, 0) < ?'),
    pruneUsers: db.prepare('DELETE FROM roblox_users WHERE updated_at < ? AND user_id NOT IN (SELECT user_id FROM players)'),
    pruneFavorites: db.prepare('DELETE FROM favorites WHERE read_at < ? AND user_id NOT IN (SELECT user_id FROM players)'),
    pruneFavGames: db.prepare('DELETE FROM fav_games WHERE updated_at < ?'),
    setBack: db.prepare('UPDATE players SET back = ? WHERE game = ? AND user_id = ?'),
    favorites: db.prepare('SELECT games, read_at FROM favorites WHERE user_id = ?'),
    putFavorites: db.prepare(`INSERT INTO favorites (user_id, games, read_at) VALUES (?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET games = excluded.games, read_at = excluded.read_at`),
    putFavGame: db.prepare(`INSERT INTO fav_games (universe, name, place, refs, updated_at) VALUES (?, ?, ?, 1, ?)
      ON CONFLICT (universe) DO UPDATE SET name = COALESCE(excluded.name, fav_games.name), place = COALESCE(excluded.place, fav_games.place),
        refs = fav_games.refs + 1, updated_at = excluded.updated_at`),
    putFavGameInfo: db.prepare(`UPDATE fav_games SET name = COALESCE(?, name), place = COALESCE(?, place), genre1 = ?, genre2 = ?, playing = ?, info_at = ? WHERE universe = ?`),
    putFavGameIcon: db.prepare('UPDATE fav_games SET icon = COALESCE(?, icon), icon_at = ? WHERE universe = ?'),
    favInfoDue: db.prepare('SELECT universe FROM fav_games WHERE info_at IS NULL OR info_at < ? ORDER BY refs DESC LIMIT ?'),
    favIconDue: db.prepare('SELECT universe FROM fav_games WHERE icon_at IS NULL OR icon_at < ? ORDER BY refs DESC LIMIT ?'),
    favGame: db.prepare('SELECT * FROM fav_games WHERE universe = ?'),
    seenWithFavorites: db.prepare(`SELECT p.user_id, p.back, f.games FROM players p JOIN favorites f ON f.user_id = p.user_id
      WHERE p.game = ? AND p.seen_at >= ? ORDER BY p.seen_at DESC LIMIT ?`),
    audiencePlayers: db.prepare(`SELECT p.user_id, p.back, p.save, p.seen_at, f.games, u.name, u.display_name, u.headshot FROM players p
      LEFT JOIN favorites f ON f.user_id = p.user_id LEFT JOIN roblox_users u ON u.user_id = p.user_id
      WHERE p.game = ? AND p.seen_at >= ? AND p.save IS NOT NULL ORDER BY p.seen_at DESC LIMIT ?`),
    countSeen: db.prepare('SELECT COUNT(*) AS n FROM players WHERE game = ? AND seen_at >= ?'),
    putPlayerSave: db.prepare(`INSERT INTO players (game, user_id, save, read_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (game, user_id) DO UPDATE SET save = COALESCE(excluded.save, players.save), read_at = excluded.read_at`),
    getEntry: db.prepare('SELECT value, fetched_at, final FROM entries WHERE game = ? AND key = ?'),
    putEntry: db.prepare(`INSERT INTO entries (game, key, value, fetched_at, final) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (game, key) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at, final = excluded.final`),
    entryInfo: db.prepare('SELECT fetched_at, final FROM entries WHERE game = ? AND key = ?'),
    getSlim: db.prepare('SELECT s.value, e.fetched_at, e.final FROM slim s JOIN entries e ON e.game = s.game AND e.key = s.key AND e.fetched_at = s.fetched_at WHERE s.game = ? AND s.key = ?'),
    putSlim: db.prepare('INSERT OR REPLACE INTO slim (game, key, value, fetched_at) SELECT game, key, ?, fetched_at FROM entries WHERE game = ? AND key = ? AND fetched_at = ?'),
    dropSlim: db.prepare('DELETE FROM slim WHERE game = ? AND key = ?'),
    addCcu: db.prepare('INSERT INTO ccu (game, t, players, servers) VALUES (?, ?, ?, ?)'),
    ccuSince: db.prepare('SELECT game, t, players FROM ccu WHERE t >= ? ORDER BY t'),
    ccuBetween: db.prepare('SELECT t, players FROM ccu WHERE game = ? AND t >= ? AND t < ? ORDER BY t'),
    pruneCcu: db.prepare('DELETE FROM ccu WHERE t < ?'),
    addSale: db.prepare('INSERT INTO sales (game, t_from, t_to, item, count, robux) VALUES (?, ?, ?, ?, ?, ?)'),
    salesSince: db.prepare('SELECT game, t_from, t_to, item, count, robux FROM sales WHERE t_to >= ? ORDER BY t_to DESC, rowid DESC LIMIT ?'),
    pruneSales: db.prepare('DELETE FROM sales WHERE t_to < ?'),
    putFeedback: db.prepare(`INSERT INTO feedback (game, id, value, at) VALUES (?, ?, ?, ?)
      ON CONFLICT (game, id) DO UPDATE SET value = excluded.value, at = excluded.at`),
    feedback: db.prepare('SELECT game, value FROM feedback WHERE game = ? ORDER BY at DESC LIMIT ?'),
    feedbackIds: db.prepare('SELECT id FROM feedback WHERE game = ? AND id BETWEEN ? AND ?'),
    deleteFeedback: db.prepare('DELETE FROM feedback WHERE game = ? AND id = ?'),
    ok: db.prepare(`INSERT INTO sources (game, source, ok_at) VALUES (?, ?, ?)
      ON CONFLICT (game, source) DO UPDATE SET ok_at = excluded.ok_at`),
    fail: db.prepare(`INSERT INTO sources (game, source, error, error_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (game, source) DO UPDATE SET error = excluded.error, error_at = excluded.error_at`),
    sources: db.prepare('SELECT game, source, ok_at, error, error_at FROM sources'),
    pushedGames: db.prepare('SELECT * FROM pushed_games ORDER BY added_at, game'),
    addPushedGame: db.prepare('INSERT INTO pushed_games (game, universe, place, name, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)'),
    putPushedCodes: db.prepare('UPDATE pushed_games SET codes = ? WHERE game = ?'),
    putPushedState: db.prepare('UPDATE pushed_games SET state = ? WHERE game = ?'),
    addSetupCode: db.prepare('INSERT INTO setup_codes (code_hash, user_id, expires_at) VALUES (?, ?, ?)'),
    setupCode: db.prepare('SELECT user_id FROM setup_codes WHERE code_hash = ? AND expires_at > ?'),
    pruneSetupCodes: db.prepare('DELETE FROM setup_codes WHERE expires_at <= ? OR user_id = ?'),
    blocked: db.prepare('SELECT user_id, name, at FROM blocked WHERE user_id = ?'),
    allBlocked: db.prepare('SELECT user_id, name, at FROM blocked ORDER BY at DESC'),
    block: db.prepare('INSERT OR REPLACE INTO blocked (user_id, name, at) VALUES (?, ?, ?)'),
    unblock: db.prepare('DELETE FROM blocked WHERE user_id = ?'),
    setting: db.prepare('SELECT value FROM settings WHERE key = ?'),
    putSetting: db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)'),
    member: db.prepare('SELECT * FROM members WHERE user_id = ?'),
    members: db.prepare('SELECT * FROM members ORDER BY created_at'),
    putMember: db.prepare(`INSERT INTO members (user_id, username, display_name, role, games, created_at, last_login) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET username = excluded.username, display_name = excluded.display_name, games = excluded.games, last_login = excluded.last_login`),
    removeMember: db.prepare('DELETE FROM members WHERE user_id = ?'),
    grantGames: db.prepare('UPDATE members SET granted = ? WHERE user_id = ?'),
    allowIcons: db.prepare('UPDATE members SET icons = ? WHERE user_id = ?'),
    owners: db.prepare("SELECT COUNT(*) AS n FROM members WHERE role = 'owner'"),
    addInvite: db.prepare('INSERT INTO invites (code_hash, role, note, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'),
    inviteByHash: db.prepare('SELECT * FROM invites WHERE code_hash = ?'),
    useInvite: db.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE id = ? AND used_by IS NULL AND revoked = 0'),
    revokeInvite: db.prepare('UPDATE invites SET revoked = 1 WHERE id = ? AND used_by IS NULL'),
    invites: db.prepare('SELECT id, role, note, created_at, expires_at, used_by, used_at, revoked FROM invites ORDER BY id DESC LIMIT 200'),
    cachedGame: db.prepare('SELECT cached FROM cached_games WHERE game = ?'),
    putCachedGame: db.prepare(`INSERT INTO cached_games (game, cached, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (game) DO UPDATE SET cached = excluded.cached, updated_at = excluded.updated_at`),
    benchmarks: db.prepare('SELECT value, updated_at FROM benchmarks WHERE game = ?'),
    putBenchmarks: db.prepare(`INSERT INTO benchmarks (game, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (game) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
    putPeer: db.prepare(`INSERT INTO peers (universe, name, genre1, genre2, own, active, playing, found_at, created, place) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
      ON CONFLICT (universe) DO UPDATE SET name = excluded.name, genre1 = excluded.genre1, genre2 = excluded.genre2,
        own = max(own, excluded.own), active = 1, playing = excluded.playing, found_at = excluded.found_at, created = coalesce(excluded.created, created), place = coalesce(excluded.place, place)`),
    peer: db.prepare('SELECT name, genre1, genre2, own, last_t, last_playing, last_visits, created, place FROM peers WHERE universe = ?'),
    activePeers: db.prepare('SELECT universe FROM peers WHERE own = 0 AND active = 1'),
    trimPeers: db.prepare(`UPDATE peers SET active = 0 WHERE own = 0 AND genre1 = ? AND genre2 = ? AND universe NOT IN
      (SELECT universe FROM peers WHERE own = 0 AND genre1 = ? AND genre2 = ? AND active = 1 ORDER BY playing DESC LIMIT ?)`),
    peerLast: db.prepare('UPDATE peers SET last_t = ?, last_playing = ?, last_visits = ?, playing = ?, name = coalesce(?, name), genre1 = coalesce(?, genre1), genre2 = coalesce(?, genre2) WHERE universe = ?'),
    addPeerHour: db.prepare(`INSERT INTO peer_hours (universe, hour, ps, dv, cov) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (universe, hour) DO UPDATE SET ps = ps + excluded.ps, dv = dv + excluded.dv, cov = cov + excluded.cov`),
    peerHours: db.prepare(`SELECT h.universe, SUM(h.ps) AS ps, SUM(h.dv) AS dv, SUM(h.cov) AS cov FROM peer_hours h JOIN peers p ON p.universe = h.universe
      WHERE p.own = 0 AND p.genre1 = ? AND p.genre2 = ? AND h.hour >= ? GROUP BY h.universe`),
    prunePeerHours: db.prepare('DELETE FROM peer_hours WHERE hour < ?'),
    dayKeys: db.prepare("SELECT key FROM entries WHERE game = ? AND key GLOB 'D[0-9]*_[0-9]*'"),
    ccuPeak: db.prepare('SELECT max(players) AS n FROM ccu WHERE game = ?'),
    ccuFirstAtLeast: db.prepare('SELECT min(t) AS t FROM ccu WHERE game = ? AND players >= ?'),
    milestones: db.prepare('SELECT game, id, kind, value, at, quiet FROM milestones WHERE game = ? ORDER BY at'),
    addMilestone: db.prepare('INSERT OR IGNORE INTO milestones (game, id, kind, value, at, quiet) VALUES (?, ?, ?, ?, ?, ?)'),
    addEngaged: db.prepare('INSERT INTO engaged (game, t, count) VALUES (?, ?, ?)'),
    engagedHistory: db.prepare('SELECT t, count FROM engaged WHERE game = ? ORDER BY t, rowid'),
    robloxMetrics: db.prepare('SELECT value, updated_at FROM roblox_metrics WHERE game = ?'),
    putRobloxMetrics: db.prepare(`INSERT INTO roblox_metrics (game, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (game) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
    audienceReach: db.prepare('SELECT value, updated_at FROM audience_reach WHERE game = ?'),
    putAudienceReach: db.prepare(`INSERT INTO audience_reach (game, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (game) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
    hubBenchmarks: db.prepare('SELECT value, updated_at FROM hub_benchmarks WHERE game = ?'),
    putHubBenchmarks: db.prepare(`INSERT INTO hub_benchmarks (game, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (game) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
    lastDiscovery: db.prepare('SELECT max(found_at) AS at FROM peers WHERE own = 0'),
    promo: db.prepare('SELECT value, updated_at FROM promo WHERE game = ? AND key = ?'),
    putPromo: db.prepare(`INSERT INTO promo (game, key, value, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (game, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
    putAdHour: db.prepare(`INSERT INTO ad_hours (ad, hour, game, impressions, clicks, spend) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (ad, hour) DO UPDATE SET game = excluded.game, impressions = excluded.impressions, clicks = excluded.clicks, spend = excluded.spend`),
    adHours: db.prepare('SELECT ad, hour, impressions, clicks, spend FROM ad_hours WHERE game = ? AND hour >= ? ORDER BY hour'),
    firstAdHour: db.prepare('SELECT min(hour) AS hour FROM ad_hours WHERE game = ? AND (impressions > 0 OR spend > 0)'),
    putHomeHour: db.prepare(`INSERT INTO home_hours (game, asset, hour, impressions, plays) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (game, asset, hour) DO UPDATE SET impressions = excluded.impressions, plays = excluded.plays`),
    homeHours: db.prepare('SELECT asset, hour, impressions, plays FROM home_hours WHERE game = ? AND hour >= ? ORDER BY hour'),
    pruneHomeHours: db.prepare('DELETE FROM home_hours WHERE hour < ?'),
  };
  const memberOf = (row) => row && { id: row.user_id, username: row.username, displayName: row.display_name, role: row.role, games: JSON.parse(row.games), granted: JSON.parse(row.granted || '[]'), icons: row.icons === 1, createdAt: row.created_at, lastLogin: row.last_login };

  // In-memory copy of parsed entries, so views don't parse JSON on every build
  const parsed = new Map();
  let changes = new Set(); // what putEntry changed since takeChanges
  let unslimmed = []; // read whole because the slim table didn't have it (saved by before that table): saveSlim
  let peerVersion = 0;
  const peerCache = new Map();
  const dayMoneys = new Map();

  return {
    db,
    entry(game, key) {
      const cacheKey = `${game}\u0000${key}`;
      if (parsed.has(cacheKey)) return parsed.get(cacheKey);
      let row = DIMENSIONED.test(key) ? statements.getSlim.get(game, key) : undefined;
      let value;
      if (row) value = JSON.parse(row.value);
      else if ((row = statements.getEntry.get(game, key))) {
        const whole = row.value === null ? null : JSON.parse(row.value);
        value = slimOf(key, whole);
        if (value !== whole) unslimmed.push([JSON.stringify(value), game, key, row.fetched_at]);
      }
      const result = row ? { value, fetchedAt: row.fetched_at, final: row.final === 1 } : undefined;
      parsed.set(cacheKey, result);
      return result;
    },
    // A day's Robux, how much of it players in the US paid, and how much of it has a country at all (earnings.js). The
    // countries are only in the whole bucket, so each is read once for as long as it stays the same.
    dayMoney(game, key) {
      const id = `${game}\u0000${key}`, fetchedAt = this.entryInfo(game, key)?.fetchedAt;
      const saved = dayMoneys.get(id);
      if (saved && saved.fetchedAt === fetchedAt) return saved;
      const counters = JSON.parse(statements.getEntry.get(game, key)?.value || 'null')?.c || {};
      const made = { fetchedAt, robux: counters.robux || 0, us: counters['robux|country=US'] || 0, known: 0 };
      if (made.robux) for (const name in counters) if (name.startsWith('robux|country=')) made.known += counters[name];
      dayMoneys.set(id, made);
      return made;
    },
    // When an entry was read, without reading it: { fetchedAt, final } or undefined
    entryInfo(game, key) {
      const saved = parsed.get(`${game}\u0000${key}`);
      if (saved) return saved;
      const row = statements.entryInfo.get(game, key);
      return row && { fetchedAt: row.fetched_at, final: row.final === 1 };
    },
    putEntry(game, key, value, fetchedAt, final) {
      const slim = slimOf(key, value);
      statements.putEntry.run(game, key, value === null ? null : JSON.stringify(value), fetchedAt, final ? 1 : 0);
      if (slim !== value) statements.putSlim.run(JSON.stringify(slim), game, key, fetchedAt);
      else if (DIMENSIONED.test(key)) statements.dropSlim.run(game, key);
      parsed.set(`${game}\u0000${key}`, { value: slim, fetchedAt, final });
      changes.add(`${game}\u0000${key}`);
    },
    // What this connection changed since the last time, for the other one to forget
    takeChanges() {
      const taken = { keys: [...changes], peerVersion };
      changes = new Set();
      return taken;
    },
    forget({ keys, peerVersion: version }) {
      for (const key of keys) parsed.delete(key);
      peerVersion = version;
    },
    // Saves the slim copies that were missing (a write, so never inside a read's transaction)
    saveSlim() {
      const list = unslimmed;
      unslimmed = [];
      for (let index = 0; index < list.length; index += 50) this.transaction(() => list.slice(index, index + 50).forEach((row) => statements.putSlim.run(...row)));
    },
    addCcu(game, t, players, servers) {
      statements.addCcu.run(game, t, players, servers);
    },
    ccuSince(t) {
      return statements.ccuSince.all(t);
    },
    // One game's online samples in [from, to): [{ t, players }]
    ccuBetween(game, from, to) {
      return statements.ccuBetween.all(game, from, to);
    },
    pruneCcu(before) {
      statements.pruneCcu.run(before);
    },
    addSale(game, from, to, item, count, robux) {
      statements.addSale.run(game, from, to, item, count, robux);
    },
    // Newest first
    salesSince(t, limit = 2000) {
      return statements.salesSince.all(t, limit).map((row) => ({ game: row.game, from: row.t_from, to: row.t_to, item: row.item, count: row.count, robux: row.robux }));
    },
    pruneSales(before) {
      statements.pruneSales.run(before);
    },
    putFeedback(game, entry) {
      statements.putFeedback.run(game, entry.Id, JSON.stringify(entry), entry.At || 0);
    },
    // Keeps exactly the entries a page holds now (deleted ones go): ids from..to are that page's
    replaceFeedbackPage(game, from, to, entries) {
      const keep = new Set(entries.map((entry) => entry.Id));
      for (const row of statements.feedbackIds.all(game, from, to)) if (!keep.has(row.id)) statements.deleteFeedback.run(game, row.id);
      for (const entry of entries) statements.putFeedback.run(game, entry.Id, JSON.stringify(entry), entry.At || 0);
    },
    // The newest feedback of these games, newest first: { game, entry }. Each game has its own limit, so one with a
    // lot of it never pushes another's out.
    feedback(gameIds, limit = 1000) {
      return gameIds.flatMap((id) => statements.feedback.all(id, limit)).map((row) => ({ game: row.game, entry: JSON.parse(row.value) }))
        .sort((a, b) => (b.entry.At || 0) - (a.entry.At || 0));
    },
    // Games that send their own stats (pushed.js)
    pushedGames() {
      return statements.pushedGames.all().map((row) => ({ id: row.game, universeId: row.universe, placeId: row.place, name: row.name, addedBy: row.added_by, addedAt: row.added_at, codes: JSON.parse(row.codes), state: JSON.parse(row.state) }));
    },
    addPushedGame({ id, universeId, placeId, name, addedBy }, at) {
      statements.addPushedGame.run(id, universeId, placeId ?? null, name, String(addedBy), at);
    },
    putPushedCodes(id, codes) {
      statements.putPushedCodes.run(JSON.stringify(codes), id);
    },
    putPushedState(id, state) {
      statements.putPushedState.run(JSON.stringify(state), id);
    },
    addSetupCode(codeHash, userId, at, expiresAt) {
      statements.pruneSetupCodes.run(at, String(userId)); // one at a time each: a new one replaces theirs
      statements.addSetupCode.run(codeHash, String(userId), expiresAt);
    },
    // Whose setup code this is, or null
    setupCode(codeHash, at) {
      return statements.setupCode.get(codeHash, at)?.user_id ?? null;
    },
    blocked(userId) {
      return userId === undefined ? statements.allBlocked.all().map((row) => ({ id: row.user_id, name: row.name, at: row.at })) : Boolean(statements.blocked.get(String(userId)));
    },
    block(userId, name, at) {
      statements.block.run(String(userId), name || null, at);
    },
    unblock(userId) {
      return statements.unblock.run(String(userId)).changes > 0;
    },
    setting(key) {
      return statements.setting.get(key)?.value ?? null;
    },
    putSetting(key, value) {
      statements.putSetting.run(key, String(value));
    },
    // Everything kept about a game, gone (backups keep it until they roll over, a week)
    deleteGame(game) {
      this.transaction(() => {
        for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
          if (db.prepare(`PRAGMA table_info(${name})`).all().some((column) => column.name === 'game')) db.prepare(`DELETE FROM ${name} WHERE game = ?`).run(game);
        }
      });
      for (const key of [...parsed.keys()]) {
        if (!key.startsWith(`${game}\u0000`)) continue;
        parsed.delete(key);
        changes.add(key);
      }
    },
    sourceOk(game, source, t) {
      statements.ok.run(game, source, t);
    },
    sourceFailed(game, source, error, t) {
      statements.fail.run(game, source, String(error).slice(0, 300), t);
    },
    sources() {
      return statements.sources.all();
    },
    member(userId) {
      return memberOf(statements.member.get(String(userId)));
    },
    members() {
      return statements.members.all().map(memberOf);
    },
    putMember(member, at) {
      statements.putMember.run(String(member.id), member.username || null, member.displayName || null, member.role, JSON.stringify(member.games || []), at, at);
    },
    removeMember(userId) {
      return statements.removeMember.run(String(userId)).changes > 0;
    },
    // The games the owner gives this member, besides what Roblox shares
    grantGames(userId, gameIds) {
      return statements.grantGames.run(JSON.stringify(gameIds), String(userId)).changes > 0;
    },
    // Whether this member may change their games' Roblox icons
    allowIcons(userId, allowed) {
      return statements.allowIcons.run(allowed ? 1 : 0, String(userId)).changes > 0;
    },
    ownerCount() {
      return statements.owners.get().n;
    },
    addInvite(codeHash, role, note, at, expiresAt) {
      return Number(statements.addInvite.run(codeHash, role, note || null, at, expiresAt).lastInsertRowid);
    },
    inviteByHash(codeHash) {
      return statements.inviteByHash.get(codeHash);
    },
    // Marks it used by this person; false when someone used or revoked it first
    useInvite(id, userId, at) {
      return statements.useInvite.run(String(userId), at, id).changes > 0;
    },
    revokeInvite(id) {
      return statements.revokeInvite.run(id).changes > 0;
    },
    invites() {
      return statements.invites.all();
    },
    // true / false once the owner moved the game in or out of the cache, null while they haven't
    cachedGame(game) {
      const row = statements.cachedGame.get(game);
      return row ? row.cached === 1 : null;
    },
    putCachedGame(game, cached, at) {
      statements.putCachedGame.run(game, cached ? 1 : 0, at);
    },
    // { basis, metrics, at } or null
    benchmarks(game) {
      const row = statements.benchmarks.get(game);
      return row ? { ...JSON.parse(row.value), at: row.updated_at } : null;
    },
    putBenchmarks(game, value, at) {
      statements.putBenchmarks.run(game, JSON.stringify(value), at);
    },
    // Genre peers (peers.js)
    putPeer({ universe, name, l1, l2, own, playing, created, place }, at) {
      statements.putPeer.run(universe, name || null, l1 || null, l2 || null, own ? 1 : 0, playing || 0, at, Number.isFinite(created) ? created : null, Number.isSafeInteger(place) ? place : null);
    },
    // { name, l1, l2, own, created (when Roblox says the game was made, or null), place (its start place, or null) } or null
    peer(universe) {
      const row = statements.peer.get(universe);
      return row ? { name: row.name, l1: row.genre1, l2: row.genre2, own: row.own === 1, created: row.created ?? null, place: row.place ?? null } : null;
    },
    activePeers() {
      return statements.activePeers.all().map((row) => row.universe);
    },
    trimPeers(genre, max) {
      statements.trimPeers.run(genre.l1, genre.l2, genre.l1, genre.l2, max);
    },
    // The last sample of a game: { t, playing, visits } or null
    peerLast(universe) {
      const row = statements.peer.get(universe);
      return row && row.last_t ? { t: row.last_t, playing: row.last_playing, visits: row.last_visits } : null;
    },
    // A sample: it becomes the game's last one, and what it adds goes to its hour
    putPeerSample(universe, last, add, hour, genre = {}) {
      statements.peerLast.run(last.t, last.playing, last.visits, last.playing, null, genre.l1 || null, genre.l2 || null, universe);
      if (add) {
        statements.addPeerHour.run(universe, hour, add.ps, add.dv, add.cov);
        peerVersion++;
      }
    },
    // Per game of the genre since `fromHour`: { universe, ps, dv, cov } (cached until a sample lands)
    peerHours(genre, fromHour) {
      const key = `${genre.l1}\u0000${genre.l2}\u0000${fromHour}\u0000${peerVersion}`;
      if (!peerCache.has(key)) {
        if (peerCache.size > 50) peerCache.clear();
        peerCache.set(key, statements.peerHours.all(genre.l1, genre.l2, fromHour));
      }
      return peerCache.get(key);
    },
    // A game's day buckets' keys (D<day>_<shard>)
    dayKeys(game) {
      return statements.dayKeys.all(game).map((row) => row.key);
    },
    // The most players online the collector sampled (samples are kept 35 days)
    ccuPeak(game) {
      return statements.ccuPeak.get(game).n || 0;
    },
    // When a sample first had at least `players` online, or null
    ccuFirstAtLeast(game, players) {
      return statements.ccuFirstAtLeast.get(game, players).t ?? null;
    },
    milestones(game) {
      return statements.milestones.all(game).map((row) => ({ game: row.game, id: row.id, kind: row.kind, value: row.value, at: row.at, quiet: row.quiet === 1 }));
    },
    addMilestone(game, id, kind, value, at, quiet) {
      statements.addMilestone.run(game, id, kind, value, at, quiet ? 1 : 0);
    },
    // Roblox's highly engaged players for a game, every copy in order: [{ t, count }]
    engagedHistory(game) {
      return statements.engagedHistory.all(game).map((row) => ({ t: row.t, count: row.count }));
    },
    engaged(game) {
      const list = statements.engagedHistory.all(game);
      const last = list[list.length - 1];
      return last ? { t: last.t, count: last.count } : null;
    },
    addEngaged(game, count, t) {
      statements.addEngaged.run(game, t, count);
    },
    // Roblox's analytics numbers (analytics.js): { windows, engagedHigh, through, at } or null
    robloxMetrics(game) {
      const row = statements.robloxMetrics.get(game);
      return row ? { ...JSON.parse(row.value), at: row.updated_at } : null;
    },
    putRobloxMetrics(game, value, at) {
      statements.putRobloxMetrics.run(game, JSON.stringify(value), at);
    },
    // Creator Hub's audience reach (audience.js): { count, goal, keep, status, updatedAt, ..., at } or null
    audienceReach(game) {
      const row = statements.audienceReach.get(game);
      return row ? { ...JSON.parse(row.value), at: row.updated_at } : null;
    },
    putAudienceReach(game, value, at) {
      statements.putAudienceReach.run(game, JSON.stringify(value), at);
    },
    // Roblox's benchmarks from Creator Hub (audience.js): { type, genre, windows, scorecards, at } or null
    hubBenchmarks(game) {
      const row = statements.hubBenchmarks.get(game);
      return row ? { ...JSON.parse(row.value), at: row.updated_at } : null;
    },
    putHubBenchmarks(game, value, at) {
      statements.putHubBenchmarks.run(game, JSON.stringify(value), at);
    },
    // Ads Manager and Home (ads.js, home.js): a JSON value, with `at` when it was saved, or null
    promo(game, key) {
      const row = statements.promo.get(game, key);
      return row ? { value: JSON.parse(row.value), at: row.updated_at } : null;
    },
    putPromo(game, key, value, at) {
      statements.putPromo.run(game, key, JSON.stringify(value), at);
    },
    // rows: [{ ad, hour, impressions, clicks, spend }]
    putAdHours(game, rows) {
      for (const row of rows) statements.putAdHour.run(String(row.ad), row.hour, game, row.impressions || 0, row.clicks || 0, row.spend || 0);
    },
    adHours(game, fromHour) {
      return statements.adHours.all(game, fromHour);
    },
    // The first hour any of the game's ads was shown (null: none kept)
    firstAdHour(game) {
      return statements.firstAdHour.get(game)?.hour ?? null;
    },
    // rows: [{ asset, hour, impressions, plays }]
    putHomeHours(game, rows) {
      for (const row of rows) statements.putHomeHour.run(game, String(row.asset), row.hour, row.impressions || 0, row.plays || 0);
    },
    homeHours(game, fromHour) {
      return statements.homeHours.all(game, fromHour);
    },
    pruneHomeHours(beforeHour) {
      statements.pruneHomeHours.run(beforeHour);
    },
    // When genre games were last found (0 if never)
    lastDiscovery() {
      return statements.lastDiscovery.get().at || 0;
    },
    prunePeerHours(beforeHour) {
      statements.prunePeerHours.run(beforeHour);
      peerVersion++;
    },
    // Roblox accounts (players.js). A name can move to another account: the newest wins.
    userByName(name) {
      return statements.userByName.get(String(name));
    },
    user(userId) {
      return statements.user.get(userId);
    },
    putUserName(userId, name, displayName, at) {
      statements.putUserName.run(userId, String(name), displayName ?? null, at);
    },
    putHeadshot(userId, url, at) {
      statements.putHeadshot.run(url, at, userId);
    },
    // A player of a game: { save (parsed), read_at, seen_from, observed, seen_at } or undefined
    player(game, userId) {
      const row = statements.player.get(game, userId);
      if (!row) return undefined;
      let save = null;
      try {
        save = row.save ? JSON.parse(row.save) : null;
      } catch {}
      return { ...row, save, observed: Boolean(row.observed) };
    },
    touchPlayer(game, userId, seenFrom, observed, at) {
      statements.touchPlayer.run(game, userId, seenFrom, observed ? 1 : 0, at);
    },
    // save null: the read failed (the last summary is kept, read_at moves on)
    putPlayerSave(game, userId, save, at) {
      statements.putPlayerSave.run(game, userId, save ? JSON.stringify(save) : null, at);
    },
    // Players not seen since `before` (their saves already from `savesBefore`: only who they were and whether
    // they were back is kept that long, for the 7-day favorites), accounts and favorites no player needs, and
    // favorited games nobody named for 30 days
    prunePlayers(before, savesBefore = before) {
      statements.dropSaves.run(savesBefore);
      statements.prunePlayers.run(before);
      statements.pruneUsers.run(before);
      statements.pruneFavorites.run(before);
      statements.pruneFavGames.run(before - 22 * 86400);
    },
    setPlayerBack(game, userId, back) {
      statements.setBack.run(back ? 1 : 0, game, userId);
    },
    // A player's favorited games: { games: [universe ids], read_at } or undefined
    favorites(userId) {
      const row = statements.favorites.get(userId);
      if (!row) return undefined;
      let games = [];
      try {
        games = JSON.parse(row.games);
      } catch {}
      return { games: Array.isArray(games) ? games : [], read_at: row.read_at };
    },
    putFavorites(userId, universes, at) {
      statements.putFavorites.run(userId, JSON.stringify(universes), at);
    },
    putFavGame(universe, name, place, at) {
      statements.putFavGame.run(universe, name ?? null, place ?? null, at);
    },
    putFavGameInfo(universe, { name = null, place = null, l1 = null, l2 = null, playing = null }, at) {
      statements.putFavGameInfo.run(name, Number.isSafeInteger(place) ? place : null, l1, l2, Number.isFinite(playing) ? playing : null, at, universe);
    },
    putFavGameIcon(universe, url, at) {
      statements.putFavGameIcon.run(url, at, universe);
    },
    // Favorited games whose genre ('info') or icon ('icon') is missing or older than `before`, most named first
    favGamesDue(kind, before, limit) {
      return (kind === 'icon' ? statements.favIconDue : statements.favInfoDue).all(before, limit).map((row) => row.universe);
    },
    favGame(universe) {
      return statements.favGame.get(universe);
    },
    // Players of a game seen since `since` whose favorites were read, newest first (at most `limit`):
    // [{ user_id, back, games (JSON text) }]
    seenWithFavorites(game, since, limit = 5000) {
      return statements.seenWithFavorites.all(game, since, limit);
    },
    // The Audience page (ideal.js): players of a game seen since `since` with a save summary, newest first (at most
    // `limit`): [{ user_id, back, save (JSON text), seen_at, games (JSON text or null), name, display_name, headshot }]
    audiencePlayers(game, since, limit = 20000) {
      return statements.audiencePlayers.all(game, since, limit);
    },
    // How many players of a game were seen since `since` (with a save read or not)
    countSeen(game, since) {
      return statements.countSeen.get(game, since).n;
    },
    // Every read in `fn` sees the database as it was when it began, whatever is saved meanwhile
    snapshot(fn) {
      db.exec('BEGIN');
      try {
        return fn();
      } finally {
        db.exec('COMMIT');
      }
    },
    transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    backup(dir, keep = 7) {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `stats-${new Date().toISOString().slice(0, 10)}.db`);
      if (fs.existsSync(file)) return;
      const making = `${file}.making`; // a stop halfway never leaves half a backup under the real name
      fs.rmSync(making, { force: true });
      db.exec(`VACUUM INTO '${making.replace(/'/g, "''")}'`);
      fs.renameSync(making, file);
      const old = fs.readdirSync(dir).filter((name) => /^stats-\d{4}-\d{2}-\d{2}\.db$/.test(name)).sort();
      for (const name of old.slice(0, Math.max(old.length - keep, 0))) fs.rmSync(path.join(dir, name));
    },
    close() {
      db.close();
    },
  };
}
