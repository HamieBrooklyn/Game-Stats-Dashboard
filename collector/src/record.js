// Saves one read of a game's stats, however it came: read from Roblox by the poller (poller.js) or sent by the game
// itself (pushed.js). Along the way it notes what the read added since the one before: the sales feed, and every
// counter's changes by the minute (minutes.js).

import * as S from './stats.js';
import { plainCounters, counterDeltas } from './minutes.js';

const FINAL_DELAY = 15 * 60;

// What each item's purchases and Robux went up by from `before` to `after` (two reads of one bucket). Counters
// only grow; a counter that seems to shrink (an older read arriving late) adds nothing.
export function saleDeltas(before, after) {
  const was = before?.c || {}, now = after?.c || {};
  const sales = [];
  for (const [key, value] of Object.entries(now)) {
    if (!key.startsWith('purchases#') || key.includes('|')) continue;
    const item = key.slice('purchases#'.length);
    const count = value - (was[key] || 0);
    if (!(count > 0)) continue;
    sales.push({ item, count, robux: Math.max(0, (now[`robux#${item}`] || 0) - (was[`robux#${item}`] || 0)) });
  }
  return sales;
}

// The item counters a sale is measured from (the highest seen of each)
function saleCounters(bucket, into = {}) {
  for (const [key, value] of Object.entries(bucket?.c || {})) {
    if ((key.startsWith('purchases#') || key.startsWith('robux#')) && !key.includes('|') && !(into[key] >= value)) into[key] = value;
  }
  return into;
}

const FLUSH_INTERVAL = 60; // a game server merges its counts this often, so a sale can be up to this much older than its merge

export function slotEnd(key) {
  const match = /^([HD])(\d+)_/.exec(key);
  if (!match) return Infinity;
  const slot = Number(match[2]);
  return match[1] === 'H' ? (slot + 1) * 3600 : (slot + 1) * 86400;
}

export function isFinal(key, fetchedAt) {
  return fetchedAt >= slotEnd(key) + FINAL_DELAY;
}

export function createRecorder({ db, minutes = null, log = () => {} }) {
  const saleBaselines = new Map(); // "<game>\0<hour key>" -> { c: item counters already counted as sales, at }
  const minuteBaselines = new Map(); // the same, for every counter (minute changes)

  // Saves what this read of an hour bucket added, for every counter, with when it happened (as noteSales)
  function noteMinutes(game, key, value, at) {
    const match = minutes && /^H(\d+)_/.exec(key);
    if (!match) return;
    const id = `${game.id}\u0000${key}`;
    const start = Number(match[1]) * 3600, end = start + 3600;
    let baseline = minuteBaselines.get(id);
    if (!baseline) {
      const cached = db.entry(game.id, key);
      baseline = cached ? { c: { ...plainCounters(cached.value) }, at: cached.fetchedAt } : { c: {}, at: start };
      minuteBaselines.set(id, baseline);
    }
    const now = plainCounters(value);
    const changes = counterDeltas(baseline.c, now);
    const to = Math.min(at, end);
    if (changes) {
      const from = Math.min(Math.max(start, baseline.at - FLUSH_INTERVAL), Math.max(start, to - FLUSH_INTERVAL));
      try {
        minutes.add(game.id, key, from, to, changes);
      } catch (error) {
        log(`${game.id}: saving minute changes failed: ${error.message}`);
      }
    }
    for (const [name, count] of Object.entries(now)) if (!(baseline.c[name] >= count)) baseline.c[name] = count;
    baseline.at = Math.max(baseline.at, at);
  }

  // Saves what this read of an hour bucket added as sales. The baseline is the highest count seen so far (two
  // reads can overlap, and the older one may answer last), first taken from the cached copy. A bucket never
  // read before counts from its hour's start: a fresh install fills the feed with whole-hour windows.
  function noteSales(game, key, value, at) {
    const match = /^H(\d+)_/.exec(key);
    if (!match) return;
    const id = `${game.id}\u0000${key}`;
    const start = Number(match[1]) * 3600, end = start + 3600;
    let baseline = saleBaselines.get(id);
    if (!baseline) {
      const cached = db.entry(game.id, key);
      baseline = cached ? { c: saleCounters(cached.value), at: cached.fetchedAt } : { c: {}, at: start };
      saleBaselines.set(id, baseline);
    }
    const to = Math.min(at, end);
    const from = Math.min(Math.max(start, baseline.at - FLUSH_INTERVAL), to - FLUSH_INTERVAL);
    for (const sale of saleDeltas(baseline, value)) db.addSale(game.id, Math.max(start, from), to, sale.item, sale.count, sale.robux);
    saleCounters(value, baseline.c);
    baseline.at = Math.max(baseline.at, at);
  }

  function prune(at) {
    for (const baselines of [saleBaselines, minuteBaselines]) {
      for (const [id] of baselines) if (slotEnd(id.split('\u0000')[1]) < at - 3 * 86400) baselines.delete(id);
    }
  }

  return {
    // One entry of a game's store as it was at `at` (null: nothing there)
    save(game, key, value, at) {
      noteSales(game, key, value, at);
      noteMinutes(game, key, value, at);
      db.putEntry(game.id, key, value, at, isFinal(key, at));
    },
    prune,
    // A removed game's baselines, so nothing of it is left if it comes back
    forget(gameId) {
      for (const baselines of [saleBaselines, minuteBaselines]) for (const id of [...baselines.keys()]) if (id.startsWith(`${gameId}\u0000`)) baselines.delete(id);
    },
  };
}
