// What changed each minute, for the "Last ..." range (any number of seconds, minutes or hours). The games only
// save hour and day buckets, but the collector reads the current hour every minute: what a read added since the
// read before (every counter, without the dimension keys) is saved here with the time window it happened in, like
// the sales feed. A window's numbers are then the hour buckets for the hours wholly inside it, and these minute
// changes for the hours it only partly covers. Where there are none (before the collector kept them, or older than
// KEEP), that hour's numbers are spread evenly over it, and the page says so.
// Its own file (data/minutes.db), kept 2 days and never backed up: it's big, short-lived and only adds detail.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as S from './stats.js';

export const KEEP = 2 * 86400 + 3600; // a 24-hour window and the 24 hours before it, plus the edge hour

export function openMinutes(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS deltas (game TEXT NOT NULL, key TEXT NOT NULL, t_from INTEGER NOT NULL, t_to INTEGER NOT NULL, value TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS deltas_key ON deltas (game, key, t_to);
    CREATE INDEX IF NOT EXISTS deltas_to ON deltas (t_to);
  `);
  const add = db.prepare('INSERT INTO deltas (game, key, t_from, t_to, value) VALUES (?, ?, ?, ?, ?)');
  const rows = db.prepare('SELECT t_from, t_to, value FROM deltas WHERE game = ? AND key = ? ORDER BY t_to');
  const first = db.prepare('SELECT min(t_from) AS t FROM deltas WHERE game = ?');
  const remove = db.prepare('DELETE FROM deltas WHERE game = ?');
  const prune = db.prepare('DELETE FROM deltas WHERE t_to < ?');
  return {
    add(game, key, from, to, counters) {
      add.run(game, key, from, to, JSON.stringify(counters));
    },
    // Every saved change of one bucket key: [{ from, to, c }]
    rows(game, key) {
      return rows.all(game, key).map((row) => ({ from: row.t_from, to: row.t_to, c: JSON.parse(row.value) }));
    },
    // When this game's minute changes start (null: none yet)
    first(game) {
      return first.get(game)?.t ?? null;
    },
    remove(game) {
      remove.run(game);
    },
    prune(before) {
      prune.run(before);
    },
    close() {
      db.close();
    },
  };
}

// A bucket's counters without the dimension keys ("|..."): the dashboard never filters by dimension. Made once
// per bucket (a window's bins read the same hour again and again); never change what it returns.
const plainOf = new WeakMap();
export function plainCounters(bucket) {
  if (!bucket || typeof bucket !== 'object') return {};
  let out = plainOf.get(bucket);
  if (!out) {
    out = {};
    for (const [key, value] of Object.entries(bucket.c || {})) if (!key.includes('|') && typeof value === 'number') out[key] = value;
    plainOf.set(bucket, out);
  }
  return out;
}

// What each counter went up by from `before` to `after` (counters only grow; a smaller one adds nothing)
export function counterDeltas(before, after) {
  const out = {};
  let any = false;
  for (const [key, value] of Object.entries(after)) {
    const delta = value - (before[key] || 0);
    if (delta > 0) {
      out[key] = delta;
      any = true;
    }
  }
  return any ? out : null;
}

const overlap = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));

// The game's counters over [from, to): { c, m: {}, spread } where spread is how many seconds of the window came
// from spreading an hour evenly (no minute changes for that part of it). `rowsOf(key)` gives a key's minute
// changes (only asked for hours the window partly covers).
export function windowBucket(game, read, rowsOf, from, to, at) {
  const total = {};
  let spread = 0;
  for (let hour = S.hourOf(from); hour * 3600 < to; hour++) {
    const start = hour * 3600, end = Math.min(start + 3600, at);
    const a = Math.max(from, start), b = Math.min(to, end);
    if (b <= a) continue;
    const whole = a <= start && b >= end;
    let hourSpread = 0;
    for (let shard = 0; shard < game.shards; shard++) {
      const key = S.hourKey(hour, shard);
      const counters = plainCounters(read(key));
      if (whole) {
        for (const [name, value] of Object.entries(counters)) total[name] = (total[name] || 0) + value;
        continue;
      }
      // The minute changes inside this hour, each weighted by how much of it is in the window
      const covered = {};
      let first = end, last = start;
      for (const row of rowsOf(key)) {
        const f = Math.max(row.from, start), t = Math.min(row.to, end);
        if (t < f) continue;
        const weight = t > f ? overlap(a, b, f, t) / (t - f) : (f >= a && f < b ? 1 : 0);
        for (const [name, value] of Object.entries(row.c)) {
          covered[name] = (covered[name] || 0) + value;
          if (weight > 0) total[name] = (total[name] || 0) + value * weight;
        }
        first = Math.min(first, f);
        last = Math.max(last, t);
      }
      if (first > last) first = last = end; // no changes saved: the whole hour is spread
      // The rest of the hour's counts (before the first change saved, after the last) spread over that time
      const gap = (first - start) + (end - last);
      if (gap <= 0) continue;
      const head = overlap(a, b, start, first), tail = overlap(a, b, last, end);
      const inWindow = head + tail;
      if (inWindow <= 0) continue;
      let left = false;
      for (const [name, value] of Object.entries(counters)) {
        const rest = value - (covered[name] || 0);
        if (rest > 0) {
          total[name] = (total[name] || 0) + rest * (inWindow / gap);
          left = true;
        }
      }
      // Spread (when there was anything left to spread): the part before the first change saved, and a tail
      // longer than the minute since the last read
      if (left) hourSpread = Math.max(hourSpread, head + (end - last > 120 ? tail : 0));
    }
    spread += hourSpread;
  }
  return { c: total, m: {}, spread };
}
