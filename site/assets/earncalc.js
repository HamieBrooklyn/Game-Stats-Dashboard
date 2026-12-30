// The sums behind "What you earn" (earnings.js), with nothing of the page in them. `view` is the collector's
// (collector/src/earnings.js): Robux players spent each UTC day, the part from the US, and the same ahead.

const DAY = 86400;
const LIKELY = 1.28; // 8 times out of 10, in standard deviations
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dateOf = (day) => new Date(day * DAY * 1000);
const dayFrom = (year, month, date = 1) => Math.floor(Date.UTC(year, month, date) / (DAY * 1000));

export const dayLabel = (day, year = false) => `${MONTHS[dateOf(day).getUTCMonth()]} ${dateOf(day).getUTCDate()}${year ? `, ${dateOf(day).getUTCFullYear()}` : ''}`;
export const isoDay = (day) => dateOf(day).toISOString().slice(0, 10);
export const dayOfIso = (text) => (/^\d{4}-\d{2}-\d{2}$/.test(text) ? Math.floor(Date.parse(`${text}T00:00:00Z`) / (DAY * 1000)) : null);

// How many of a currency one dollar is, or null when it isn't known (fx: the central bank's, per euro)
export function perDollar(fx, currency) {
  if (currency === 'USD') return 1;
  const rate = fx?.perEuro?.[currency];
  return rate > 0 && fx.perEuro.USD > 0 ? rate / fx.perEuro.USD : null;
}

// Robux players spent -> what's left of it for this person, step by step, in their currency. `us`: the part of it players
// in the US spent: only that can be paid at the 18+ rate, and only that is taxed in the US.
export function moneyOf([robux, us], { rates, settings, rate }) {
  const adult = us * (settings.adult / 100);
  const pay = (ordinary, better) => rates.share * (ordinary * rates.devex + better * rates.adult) * rate;
  const paid = pay(robux - adult, adult), fromUs = pay(us - adult, adult);
  const mine = paid * (settings.share / 100);
  const usTax = fromUs * (settings.share / 100) * (settings.usTax / 100);
  const homeTax = (mine - usTax) * (settings.homeTax / 100);
  return { earned: robux * rates.share, paid, mine, usTax, homeTax, left: mine - usTax - homeTax };
}

// --- Stretches of UTC days, [from, to): what was sold in them, and what's still to come ---
const addUp = (values, from, to) => { let sum = 0; for (let index = Math.max(0, from); index < Math.min(values.length, to); index++) sum += values[index]; return sum; };
export const soldIn = (view, from, to) => (view.first === null ? [0, 0] : [addUp(view.robux, from - view.first, to - view.first), addUp(view.us, from - view.first, to - view.first)]);

// now: seconds. Of today only the rest is still to come.
export function comingIn(view, from, to, now) {
  if (!view.next) return null;
  const today = Math.floor(now / DAY), shift = today - view.today; // (a page left open past midnight)
  const start = Math.max(from, today);
  if (to <= start) return [0, 0];
  const whole = addUp(view.next.robux, start - today + shift, to - today + shift);
  const gone = start === today ? (view.next.robux[shift] || 0) * ((now % DAY) / DAY) : 0;
  const robux = Math.max(0, whole - gone);
  return [robux, robux * view.next.usShare];
}

// How many times too much or too little a forecast this many days ahead can well be (2: from half to twice)
export function doubt(view, days) {
  const spread = view.next.spread, ahead = Math.max(1, days);
  const after = spread.findIndex((entry) => entry.Days >= ahead);
  if (after === 0) return Math.exp(LIKELY * spread[0].Off);
  if (after < 0) return Math.exp(LIKELY * spread[spread.length - 1].Off);
  const [a, b] = [spread[after - 1], spread[after]];
  const part = Math.log(ahead / a.Days) / Math.log(b.Days / a.Days);
  return Math.exp(LIKELY * (a.Off + (b.Off - a.Off) * part));
}

// The day, week (from Monday), month or year `day` is in: [from, to)
export function periodOf(unit, day) {
  const date = dateOf(day);
  if (unit === 'week') { const from = day - ((day + 3) % 7); return [from, from + 7]; }
  if (unit === 'month') return [dayFrom(date.getUTCFullYear(), date.getUTCMonth()), dayFrom(date.getUTCFullYear(), date.getUTCMonth() + 1)];
  if (unit === 'year') return [dayFrom(date.getUTCFullYear(), 0), dayFrom(date.getUTCFullYear() + 1, 0)];
  return [day, day + 1];
}

// A period's numbers: { from, to, sold, coming (null: no forecast), low, high (the whole period's, as [robux, us]) }
export function periodSums(view, unit, day, now) {
  const [from, to] = periodOf(unit, day), today = Math.floor(now / DAY);
  const sold = soldIn(view, from, to);
  const coming = to > today ? comingIn(view, from, to, now) : [0, 0];
  if (!coming || to <= today) return { from, to, sold, coming, low: null, high: null };
  const times = doubt(view, to - today);
  return { from, to, sold, coming, low: sold.map((value, index) => value + coming[index] / times), high: sold.map((value, index) => value + coming[index] * times) };
}

// The chart's columns: periods up to now, then the ones ahead
const COLUMNS = { day: [27, 14], week: [12, 6], month: [11, 4] };
export function columnsOf(view, unit, now) {
  const today = Math.floor(now / DAY), [back, ahead] = COLUMNS[unit], list = [];
  let from = periodOf(unit, today)[0];
  for (let count = 0; count < back && from > view.first; count++) from = periodOf(unit, from - 1)[0];
  for (let count = 0; from <= today || count < (view.next ? ahead : 0); from = periodOf(unit, from)[1]) {
    if (from > today) count++;
    const label = unit === 'month' ? MONTHS[dateOf(from).getUTCMonth()] : dayLabel(from);
    const title = unit === 'month' ? `${label} ${dateOf(from).getUTCFullYear()}` : unit === 'week' ? `Week of ${label}` : label;
    list.push({ ...periodSums(view, unit, from, now), label, title, now: from <= today && periodOf(unit, from)[1] > today, ahead: from > today });
  }
  return list;
}

// From now to the end of `day`: { robux: [robux, us], low, high }, or null
export function until(view, day, now) {
  const coming = comingIn(view, Math.floor(now / DAY), day + 1, now);
  if (!coming) return null;
  const times = doubt(view, day + 1 - Math.floor(now / DAY));
  return { sum: coming, low: coming.map((value) => value / times), high: coming.map((value) => value * times) };
}

// The day `goal` more is reached, counted from now, as it looks and at the early and late ends (null: not in the days
// there's a forecast for). worth([robux, us]): what that's worth in the goal's currency.
export function reaches(view, goal, worth, now) {
  if (!view.next) return null;
  const today = Math.floor(now / DAY), days = { likely: null, early: null, late: null };
  for (let day = today; day < view.today + view.next.robux.length && days.late === null; day++) {
    const { sum, low, high } = until(view, day, now);
    if (days.early === null && worth(high) >= goal) days.early = day;
    if (days.likely === null && worth(sum) >= goal) days.likely = day;
    if (worth(low) >= goal) days.late = day;
  }
  return days;
}

// --- How steady it is ---
// The usual amount is the average of the last 30 whole days, for every length. Each whole day, week (7 days), month (30)
// and year (365) back from yesterday is held against it, and how far off they are, as a ratio's logarithm, is the swing.
// With few of them, how far off a forecast that long has been (view.next.spread) counts too: as much as DOUBT of them.
const LENGTHS = [['day', 1, 30], ['week', 7, 12], ['month', 30, 12], ['year', 365, 5]]; // unit, days, the most looked at
const DOUBT = 4;
const LEAST_DAYS = 14;
const SMALL = 50; // Robux: 20 more or less on a day that sold 10 isn't a swing worth counting
// 100: always the same. 50: typically half or twice the usual.
const scoreOf = (swing) => Math.round(100 * Math.exp(-0.8 * swing));
const WORDS = [[80, 'Steady'], [65, 'Fairly steady'], [45, 'Up and down'], [0, 'Very uneven']];
export const steadyWord = (score) => WORDS.find(([least]) => score >= least)[1];

// -> { score, week (the last 7 days, times the usual), rows: [{ unit, days, usual: [robux, us], past: [{ from, to, sold,
// times }] oldest first, tries, times (8 out of 10 are between usual / times and usual * times), score }] }, or null
export function steadiness(view) {
  if (!view.next || view.today - view.first < LEAST_DAYS) return null;
  const span = Math.min(30, view.today - view.first), recent = soldIn(view, view.today - span, view.today);
  if (!(recent[0] > 0)) return null;
  const rows = LENGTHS.map(([unit, days, most]) => {
    const usual = recent.map((value) => (value / span) * days), past = [];
    for (let to = view.today; to - days >= view.first && past.length < most; to -= days) {
      const sold = soldIn(view, to - days, to);
      past.unshift({ from: to - days, to, sold, times: (sold[0] + SMALL) / (usual[0] + SMALL) });
    }
    // (the last 30 days are the usual: they can't be off from it)
    const counted = past.filter((period) => !(period.to === view.today && days === span));
    const guess = view.next.spread.find((entry) => entry.Days >= days).Off;
    const swing = Math.sqrt((counted.reduce((sum, { times }) => sum + Math.log(times) ** 2, 0) + DOUBT * guess ** 2) / (counted.length + DOUBT));
    return { unit, days, usual, past, tries: counted.length, times: Math.exp(LIKELY * swing), score: scoreOf(swing) };
  });
  return { score: Math.round(rows.reduce((sum, row) => sum + row.score, 0) / rows.length), week: soldIn(view, view.today - 7, view.today)[0] / rows[1].usual[0], rows };
}
