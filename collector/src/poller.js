// What the collector reads from each game, and when. Everything is read-only.
// - Live servers (MemoryStore): every 15 s; each read is also saved as an online-player sample.
// - Hour and day buckets: the current ones every minute; any the views need that aren't final yet, a few a
//   minute (BACKFILL_PER_MINUTE). A bucket is final once it was read FINAL_DELAY after its slot ended (the
//   game still merges late flushes for a while); the last two days are re-read every hour anyway.
// - Cohorts (31 days), the journey log, funnel definitions and chart notes: every 10 minutes (cohorts keep
//   changing for good, as funnel steps reach old cohorts).
// - Feedback (when the game has an adapter): the count and newest page every 2 minutes, every page hourly
//   (statuses change on old pages). A game that keeps one entry per player instead (feedback.playerKey): the
//   players not read yet every 2 minutes, everyone hourly (that's when a player's second message shows up).
// - Shards: once a day, from the keys of today's day bucket (a wrong count would under-count everything).
// - Minute changes (minutes.js, when given `minutes`): the same, for every counter of an hour bucket, for the
//   "Last ..." range.
// - Sales feed: whenever an hour bucket is read, what its items' purchases and Robux went up by since the read
//   before is saved as a sale (db.addSale), with the time window it happened in. Servers merge every 60 s and the
//   current hour is read every minute, so a sale shows up about 1-2 minutes after it happened.

import { createHash } from 'node:crypto';
import * as S from './stats.js';
import { createRecorder, isFinal, slotEnd } from './record.js';

export { isFinal, slotEnd, saleDeltas } from './record.js';

const BACKFILL_PER_MINUTE = 20;
const HOURS_NEEDED = 98; // "Last 48 hours" and the 48 before it (24h and "since update" need 50)
const DAYS_NEEDED = 60; // the 30d range and the 30 days before it
const COHORT_DAYS = 31;

// Some games write feedback in camelCase ({ id, at, text, player: { coins } }) instead of the panel's
// PascalCase ({ Id, At, Text, Player: { Coins } }); both mean the same, so it's stored as PascalCase
export function pascalKeys(value) {
  if (Array.isArray(value)) return value.map(pascalKeys);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, inner] of Object.entries(value)) out[key.charAt(0).toUpperCase() + key.slice(1)] = pascalKeys(inner);
  return out;
}

// Feedback kept per player ({ name, list: [{ t, text, lvl, v }] } at e.g. "User_123") as the panel's entries.
// They have no number of their own, so one is made from whose it is, when and what: the same on every read.
export function playerFeedback(key, value) {
  const list = Array.isArray(value?.list) ? value.list : Object.values(value?.list || {});
  return list.filter((item) => item && typeof item === 'object' && typeof item.t === 'number' && item.text).map((item) => ({
    Id: Number.parseInt(createHash('sha256').update(`${key}|${item.t}|${item.text}`).digest('hex').slice(0, 12), 16),
    At: item.t,
    Text: String(item.text),
    Name: value.name || key,
    Tags: [item.lvl === undefined ? null : `lvl ${item.lvl}`, item.v === undefined ? null : `v${item.v}`].filter(Boolean),
  }));
}
const MAX_FEEDBACK_ID = 2 ** 48;

// The bucket keys the views read, newest first
export function neededKeys(game, at) {
  const keys = [];
  const hour = S.hourOf(at), day = S.dayOf(at);
  for (let offset = 0; offset < Math.max(HOURS_NEEDED, DAYS_NEEDED); offset++) {
    for (let shard = 0; shard < game.shards; shard++) {
      if (offset < HOURS_NEEDED) keys.push(S.hourKey(hour - offset, shard));
      if (offset < DAYS_NEEDED) keys.push(S.dayKey(day - offset, shard));
    }
  }
  return keys;
}

export function createPoller({ games, client, db, log, onChange, minutes = null }) {
  const timers = [];
  const state = new Map(); // per game: last runs
  const record = createRecorder({ db, minutes, log });

  async function read(game, key, at = S.now()) {
    try {
      const value = await client.getEntry(game.universeId, game.store, key);
      record.save(game, key, value, at);
      db.sourceOk(game.id, 'datastore', at);
      return true;
    } catch (error) {
      db.sourceFailed(game.id, 'datastore', error.message, at);
      log(`${game.id}: reading ${key} failed: ${error.message}`);
      return false;
    }
  }

  async function pollLive(game) {
    const at = S.now();
    try {
      const items = await client.sortedMapItems(game.universeId, game.liveMap);
      const servers = items.filter((item) => typeof item.id === 'string' && item.id.startsWith('s:') && item.value && typeof item.value === 'object').map((item) => item.value);
      // A heartbeat older than the game's expiry is a server that just closed
      const fresh = servers.filter((server) => !server.At || at - server.At <= 120);
      db.putEntry(game.id, '$live', fresh, at, false);
      db.addCcu(game.id, at, fresh.reduce((sum, server) => sum + (server.Players || 0), 0), fresh.length);
      db.sourceOk(game.id, 'live', at);
    } catch (error) {
      db.sourceFailed(game.id, 'live', error.message, at);
      log(`${game.id}: reading live servers failed: ${error.message}`);
    }
  }

  async function pollBuckets(game) {
    const at = S.now();
    const keys = neededKeys(game, at);
    const current = new Set();
    for (let shard = 0; shard < game.shards; shard++) {
      current.add(S.hourKey(S.hourOf(at), shard));
      current.add(S.dayKey(S.dayOf(at), shard));
    }
    let budget = BACKFILL_PER_MINUTE;
    for (const key of keys) {
      const cached = db.entryInfo(game.id, key);
      if (current.has(key)) {
        await read(game, key, at);
      } else if ((!cached || !cached.final) && budget > 0) {
        budget--;
        await read(game, key, at);
      }
    }
  }

  async function reconcile(game) {
    const at = S.now();
    for (const key of neededKeys(game, at)) {
      if (slotEnd(key) > at - 2 * 86400) await read(game, key, at);
    }
  }

  async function pollSlow(game) {
    const at = S.now();
    const today = S.dayOf(at);
    for (let day = today - COHORT_DAYS + 1; day <= today; day++) await read(game, S.cohortKey(day), at);
    for (const key of [S.JOURNEYS_KEY, S.DEFS_KEY, 'Markers']) await read(game, key, at);
    record.prune(at);
  }

  async function detectShards(game) {
    const at = S.now();
    try {
      const keys = await client.listKeys(game.universeId, game.store, `D${S.dayOf(at)}_`);
      const shards = keys.map((key) => Number(key.split('_')[1])).filter(Number.isFinite);
      const seen = shards.length ? Math.max(...shards) + 1 : 0;
      if (seen > game.shards) {
        log(`${game.id}: the store has ${seen} shards but games.json says ${game.shards}; using ${seen}`);
        game.shards = seen;
      }
    } catch (error) {
      log(`${game.id}: listing shards failed: ${error.message}`);
    }
  }

  const feedbackRead = new Map(); // game id -> the per-player feedback keys already read
  async function readPlayerFeedback(game, all) {
    const { store, playerKey } = game.feedback;
    const keys = await client.listKeys(game.universeId, store, playerKey.split('{id}')[0]);
    const known = feedbackRead.get(game.id) || new Set();
    const wanted = all ? keys : keys.filter((key) => !known.has(key));
    const entries = [];
    await Promise.all(wanted.map(async (key) => entries.push(...playerFeedback(key, await client.getEntry(game.universeId, store, key)))));
    if (all) db.replaceFeedbackPage(game.id, 0, MAX_FEEDBACK_ID, entries); // what's gone from the game goes here too
    else for (const entry of entries) db.putFeedback(game.id, entry);
    // After a full read, only its own keys count as read: one that came in meanwhile is read again next time
    feedbackRead.set(game.id, new Set(all ? keys : [...known, ...wanted]));
  }

  async function pollFeedback(game, all) {
    const adapter = game.feedback;
    if (!adapter) return;
    const at = S.now();
    try {
      if (adapter.playerKey) {
        await readPlayerFeedback(game, all);
        db.sourceOk(game.id, 'feedback', at);
        return;
      }
      const meta = await client.getEntry(game.universeId, adapter.store, 'Meta');
      const count = meta?.Count || meta?.count || 0;
      const pages = Math.ceil(count / (adapter.pageSize || 50));
      const from = all ? 1 : Math.max(pages - 1, 1);
      const size = adapter.pageSize || 50;
      for (let page = pages; page >= from; page--) {
        const raw = await client.getEntry(game.universeId, adapter.store, `Page_${page}`);
        const entries = (Array.isArray(raw) ? raw : Object.values(raw || {})).map(pascalKeys).filter((entry) => entry && typeof entry === 'object' && typeof entry.Id === 'number');
        db.replaceFeedbackPage(game.id, (page - 1) * size + 1, page * size, entries);
      }
      db.sourceOk(game.id, 'feedback', at);
    } catch (error) {
      db.sourceFailed(game.id, 'feedback', error.message, at);
      log(`${game.id}: reading feedback failed: ${error.message}`);
    }
  }

  // Runs `task` now and then every `seconds`, never overlapping itself
  function every(seconds, task, jitter = 0) {
    let running = false;
    const run = async () => {
      if (running) return;
      running = true;
      try {
        await task();
        onChange?.();
      } catch (error) {
        log(`task failed: ${error.stack || error}`);
      } finally {
        running = false;
      }
    };
    setTimeout(run, jitter);
    timers.push(setInterval(run, seconds * 1000));
  }

  return {
    start() {
      games.forEach((game, index) => {
        if (!game.universeId) return;
        state.set(game.id, {});
        const offset = index * 2000; // spread games out
        every(15, () => pollLive(game), offset);
        every(60, () => pollBuckets(game), offset + 500);
        every(600, () => pollSlow(game), offset + 1000);
        every(3600, () => reconcile(game), offset + 30 * 60 * 1000);
        every(86400, () => detectShards(game), offset);
        if (game.feedback) {
          every(120, () => pollFeedback(game, false), offset + 1500);
          every(3600, () => pollFeedback(game, true), offset + 5 * 60 * 1000);
        }
      });
    },
    stop() {
      for (const timer of timers) clearInterval(timer);
    },
    // For tests
    _internal: { pollLive, pollBuckets, pollSlow, pollFeedback, detectShards, reconcile },
  };
}
