// What the games earn in real money (the top of the Money page): every day's sales since the first one, and what's
// likely next. This file counts Robux only; the page (site/assets/earnings.js) turns them into the person's currency with
// the rates below, today's exchange rates (fx.js) and their own settings, so changing one of those is instant.
//
// Rates, from Roblox's Creator Hub (docs/production/monetization: developer-exchange, 18-plus-devex-rate, wallet),
// checked on RATES.checked. An Earned Robux is what's left of a sale after Roblox's cut (S.DEVELOPER_SHARE). DevEx and
// Roblox Wallet pay the same for one; what differs is when it's paid and who can have it (the page says).
//
// The forecast, per game: it starts at the pace of the last few days (each day counts half as much as the one 2 days
// after it) and drifts to the last 4 weeks' over about a month, times how this weekday usually does. Up it only drifts a
// little: a game that died isn't expected back. Tried against our own history (December 2026) it was closer than the
// average of the last week, for every length: typically 1.7 times too much or too little over a week or two. How far off
// it's been before is measured the same way on every build (spreadOf), and is the "likely between" on the page.

import * as S from './stats.js';

export const RATES = { devex: 0.0038, adult: 0.0054, least: 30000, hold: 30, checked: '2026-12-30' }; // USD per Earned Robux
export const AHEAD = 366; // days of forecast, today first
const FAST = 2, SLOW = 28; // days: the half-life of the pace now, and of the pace it drifts to
const DRIFT = 30; // days
const RISE = 1.5; // times the pace now, at most
const WEEKDAY_DOUBT = 4; // a weekday counts as an ordinary one until there are several of them
const MIN_DAYS = 7; // whole days since the first sale before anything is said about the next ones

// Weights for the last n days, the newest last
const paceOf = (values, half) => {
  let sum = 0, weights = 0;
  values.forEach((value, index) => {
    const weight = 0.5 ** ((values.length - 1 - index) / half);
    sum += weight * value;
    weights += weight;
  });
  return weights > 0 ? sum / weights : 0;
};

// How each weekday (day number % 7) does against the 7 days around it: 1 is an ordinary day
export function weekdays(values, first) {
  const logs = Array.from({ length: 7 }, () => ({ sum: 0, n: 0 }));
  for (let index = 3; index < values.length - 3; index++) {
    const around = values.slice(index - 3, index + 4).reduce((a, b) => a + b, 0) / 7;
    if (around <= 0) continue;
    const entry = logs[(first + index) % 7];
    entry.sum += Math.log(Math.max(values[index], around / 20) / around);
    entry.n++;
  }
  const factors = logs.map(({ sum, n }) => Math.exp(sum / (n + WEEKDAY_DOUBT)));
  const mean = factors.reduce((a, b) => a + b, 0) / 7;
  return factors.map((factor) => factor / mean);
}

// values: whole days, oldest first, the first one being day `first`. -> the `count` days after them
export function forecastDays(values, first, count) {
  const factor = weekdays(values, first);
  const plain = values.map((value, index) => value / factor[(first + index) % 7]);
  const now = paceOf(plain, FAST), usual = Math.min(paceOf(plain, SLOW), now * RISE);
  return Array.from({ length: count }, (_, index) => (usual + (now - usual) * Math.exp(-(index + 1) / DRIFT)) * factor[(first + values.length + index) % 7]);
}

const sum = (values) => values.reduce((a, b) => a + b, 0);

// How far off it's been over 1, 7, ... days: the forecast from every past day against what came. `off` is a ratio's
// logarithm (0.7: about twice or half). `list`: [{ first, values }], the games. With little history the usual miss of
// a forecast like this counts too (USUAL: ours in December 2026, and a guess past a month, which nothing here had yet).
const USUAL = [[1, 0.6], [7, 0.6], [14, 0.7], [30, 0.9], [90, 1.1], [365, 1.3]];
const USUAL_COUNTS = 10; // as much as this many tries
const TRIES = 60; // the latest past days it's tried from
const NOISE = 50; // Robux: being 20 off on a day that sold 10 isn't a miss worth counting
export function spreadOf(list) {
  const end = Math.max(...list.map((game) => game.first + game.values.length));
  const start = Math.min(...list.map((game) => game.first)) + MIN_DAYS * 2;
  const squares = USUAL.map(() => ({ sum: 0, n: 0 }));
  for (let day = Math.max(start, end - TRIES); day < end; day++) {
    const then = list.filter((game) => game.first < day);
    const longest = USUAL.reduce((best, [days]) => (day + days <= end ? days : best), 0);
    if (!longest || !then.length) continue;
    const guess = then.map((game) => forecastDays(game.values.slice(0, day - game.first), game.first, longest));
    USUAL.forEach(([days], index) => {
      if (day + days > end) return;
      const said = sum(guess.map((values) => sum(values.slice(0, days))));
      const came = sum(then.map((game) => sum(game.values.slice(day - game.first, day - game.first + days))));
      squares[index].sum += Math.log((said + NOISE) / (came + NOISE)) ** 2;
      squares[index].n++;
    });
  }
  let least = 0;
  return USUAL.map(([days, usual], index) => {
    const off = Math.sqrt((squares[index].sum + USUAL_COUNTS * usual * usual) / (squares[index].n + USUAL_COUNTS));
    least = Math.max(least, days > 1 ? off : 0); // further ahead is never surer
    return { Days: days, Off: Number((days > 1 ? least : off).toFixed(3)), Tries: squares[index].n };
  });
}

// A game's Robux each day from its first sale to today, and how much of it players in the US paid (null: nothing sold yet)
export function moneyDays(game, db, at) {
  const today = S.dayOf(at), days = new Map();
  for (const key of db.dayKeys(game.id)) {
    const day = Number(/^D(\d+)_/.exec(key)?.[1]);
    if (!(day <= today)) continue;
    const { robux, us, known } = db.dayMoney(game.id, key);
    if (!robux) continue;
    const entry = days.get(day) || { robux: 0, us: 0, known: 0 };
    entry.robux += robux;
    entry.us += us;
    entry.known += known;
    days.set(day, entry);
  }
  if (!days.size) return null;
  const first = Math.min(...days.keys());
  const row = (field) => Array.from({ length: today - first + 1 }, (_, index) => days.get(first + index)?.[field] || 0);
  return { first, robux: row('robux'), us: row('us'), known: row('known') };
}

const last = (values, days) => sum(values.slice(-days));
const whole = (values) => values.map((value) => Number(value.toFixed(value < 10 ? 2 : 0)));

// games: those counted. `at` is in the body for the page's clock; nothing else in it changes by itself.
export function earningsView(games, db, at) {
  const today = S.dayOf(at);
  const list = games.filter((game) => game.universeId).map((game) => ({ game, money: moneyDays(game, db, at) })).filter((entry) => entry.money);
  const body = { at, today, rates: { ...RATES, share: S.DEVELOPER_SHARE }, fx: JSON.parse(db.setting('fx') || 'null') };
  if (!list.length) return { ...body, first: null, robux: [], us: [], usKnown: false, games: [], next: null };
  const first = Math.min(...list.map(({ money }) => money.first));
  const total = (field) => Array.from({ length: today - first + 1 }, (_, index) => sum(list.map(({ money }) => money[field][first + index - money.first] || 0)));
  const robux = total('robux'), us = total('us'), known = total('known');

  // Today isn't over, so the forecast is from the days before it, and begins with it
  const past = list.filter(({ money }) => money.first < today).map((entry) => ({ ...entry, first: entry.money.first, values: entry.money.robux.slice(0, -1) }));
  const ready = today - first >= MIN_DAYS && last(robux.slice(0, -1), SLOW) > 0;
  const ahead = new Map(ready ? past.map((entry) => [entry.game.id, forecastDays(entry.values, entry.first, AHEAD)]) : []);
  const usShare = (money) => { const paid = last(money.known, SLOW); return paid > 0 ? last(money.us, SLOW) / paid : 0; };
  return {
    ...body, first, robux, us,
    usKnown: last(known, SLOW) >= last(robux, SLOW) / 2 && last(known, SLOW) > 0,
    next: ready ? {
      robux: whole(Array.from({ length: AHEAD }, (_, index) => sum([...ahead.values()].map((values) => values[index])))),
      usShare: Number(usShare({ us, known }).toFixed(4)),
      spread: spreadOf(past),
    } : null,
    games: list.map(({ game, money }) => ({
      id: game.id, name: game.name, slot: game.slot || 1,
      week: [last(money.robux, 7), last(money.us, 7)], month: [last(money.robux, 30), last(money.us, 30)], all: [sum(money.robux), sum(money.us)],
      next: ahead.has(game.id) ? [Math.round(sum(ahead.get(game.id).slice(0, 30))), Math.round(sum(ahead.get(game.id).slice(0, 30)) * usShare(money))] : null,
    })).sort((a, b) => b.month[0] - a.month[0] || b.all[0] - a.all[0]),
  };
}

// --- Each person's own settings, the same on every device ---
// currency; share: % of the money that's theirs; adult: % of US sales paid at the 18+ rate; usTax: % the US withholds
// from US sales; homeTax: % put aside for tax at home; pay: how they're paid; goal: an amount in their currency
export const SETTINGS = { currency: 'USD', share: 100, adult: 0, usTax: 0, homeTax: 0, pay: 'devex', goal: null };
const percent = (most) => (value) => Number.isFinite(value) && value >= 0 && value <= most;
const VALID = {
  currency: (value) => typeof value === 'string' && /^[A-Z]{3}$/.test(value),
  share: percent(100), adult: percent(100), usTax: percent(30), homeTax: percent(100),
  pay: (value) => value === 'devex' || value === 'wallet',
  goal: (value) => value === null || (Number.isFinite(value) && value > 0 && value <= 1e12),
};
const keyOf = (id) => `earnings:${id}`;
export function settingsOf(db, id) {
  let kept = {};
  try { kept = JSON.parse(db.setting(keyOf(id)) || '{}'); } catch {}
  return Object.fromEntries(Object.entries(SETTINGS).map(([name, start]) => [name, VALID[name](kept[name]) ? kept[name] : start]));
}
// Changes what `change` has and keeps the rest; throws at anything it shouldn't have
export function saveSettings(db, id, change) {
  const entries = Object.entries(change && typeof change === 'object' ? change : {});
  for (const [name, value] of entries) if (!Object.hasOwn(VALID, name) || !VALID[name](value)) throw new Error(`That can't be the ${Object.hasOwn(VALID, name) ? name : 'setting'}.`);
  const settings = { ...settingsOf(db, id), ...Object.fromEntries(entries) };
  db.putSetting(keyOf(id), JSON.stringify(settings));
  return settings;
}
