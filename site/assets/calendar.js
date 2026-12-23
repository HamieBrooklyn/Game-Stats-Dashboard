// The date picker (the "Dates" range): a month of UTC days to pick a range from, showing each day's players
// (shaded) and the day's details, every update (a dot in the game's colour), each game's release (a flag) and
// the day it was created on Roblox (an outlined flag), and today. Data: the collector's /calendar view.

import { format, h } from './format.js';
import { shortName } from './games.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MAX_DOTS = 3;
const MAX_LINES = 6; // update lines in the day's details

const dateOf = (day) => new Date(day * 86400000);
export const dayText = (day) => dateOf(day).toISOString().slice(0, 10);
export const dayOfText = (text) => Math.floor(Date.parse(`${text}T00:00:00Z`) / 86400000);
export const shortDay = (day) => `${SHORT[dateOf(day).getUTCMonth()]} ${dateOf(day).getUTCDate()}`;
export function rangeText(from, to) {
  if (from === to) return shortDay(from);
  const a = dateOf(from), b = dateOf(to);
  return a.getUTCMonth() === b.getUTCMonth() ? `${shortDay(from)} – ${b.getUTCDate()}` : `${shortDay(from)} – ${shortDay(to)}`;
}
const clock = (at) => {
  const date = new Date(at * 1000);
  return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
};
const gameColor = (slot) => `var(--game-${slot || 1})`;

const flag = (color, outline) => h('span', { class: `cal-flag${outline ? ' outline' : ''}`, style: `--flag:${color}`, 'aria-hidden': 'true' });

// Opens the picker in `dialog`. data: the /calendar view; from/to: the days picked now (or null); multi: several
// games (each update and release names its game). onApply(from, to) with UTC day numbers.
export function openCalendar(dialog, { data, from, to, multi, onApply }) {
  const today = data.today;
  const first = data.first;
  const players = new Map(data.days.map((entry) => [entry.Day, entry]));
  const most = Math.max(1, ...data.days.map((entry) => entry.Players));
  const updates = new Map();
  for (const update of data.updates) {
    if (!updates.has(update.Day)) updates.set(update.Day, []);
    updates.get(update.Day).push(update);
  }
  const released = new Map(), created = new Map();
  for (const release of data.releases) {
    if (release.Released !== null) (released.get(release.Released) || released.set(release.Released, []).get(release.Released)).push(release);
    if (release.Created !== null && release.Created !== release.Released) (created.get(release.Created) || created.set(release.Created, []).get(release.Created)).push(release);
  }

  let start = from ?? null, end = to ?? null, hover = null, focus = to ?? today;
  let month = (() => { const date = dateOf(end ?? today); return date.getUTCFullYear() * 12 + date.getUTCMonth(); })();
  const firstMonth = dateOf(first).getUTCFullYear() * 12 + dateOf(first).getUTCMonth();
  const lastMonth = dateOf(today).getUTCFullYear() * 12 + dateOf(today).getUTCMonth();

  const title = h('h2', {}, 'Pick dates');
  const sub = h('p', { class: 'note' }, `UTC days, up to ${data.maxDays}. Click the first day, then the last.`);
  const monthLabel = h('strong', { class: 'cal-month' });
  const prev = h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Month before', onclick: () => { month--; draw(); } }, '‹');
  const next = h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Month after', onclick: () => { month++; draw(); } }, '›');
  const grid = h('div', { class: 'cal-grid', role: 'grid' });
  const detail = h('div', { class: 'cal-detail', 'aria-live': 'polite' });
  const summary = h('span', { class: 'cal-summary' });
  const apply = h('button', { class: 'button primary', type: 'button' }, 'Show these days');
  const cancel = h('button', { class: 'button', type: 'button', onclick: () => dialog.close() }, 'Cancel');

  // Quick picks: from the newest update, from the release, the last 7 days
  const quick = h('div', { class: 'filters cal-quick' });
  const newest = data.updates.length ? data.updates[data.updates.length - 1] : null;
  const releaseDays = data.releases.map((release) => release.Released ?? release.Created).filter((day) => day !== null);
  const pick = (a, b) => {
    start = Math.max(first, a);
    end = Math.min(today, b, start + data.maxDays - 1);
    focus = end;
    month = dateOf(end).getUTCFullYear() * 12 + dateOf(end).getUTCMonth();
    draw();
  };
  if (newest) quick.append(h('button', { class: 'chip', type: 'button', onclick: () => pick(newest.Day, today) }, `From the latest update (${shortDay(newest.Day)})`));
  if (!multi && releaseDays.length) quick.append(h('button', { class: 'chip', type: 'button', onclick: () => pick(releaseDays[0], today) }, `From the release (${shortDay(releaseDays[0])})`));
  quick.append(h('button', { class: 'chip', type: 'button', onclick: () => pick(today - 6, today) }, 'Last 7 days'));

  const legend = h('div', { class: 'cal-legend' },
    h('span', {}, h('span', { class: 'cal-swatch' }), 'players that day'),
    h('span', {}, h('span', { class: 'cal-dot', style: 'background:var(--primary)' }), 'update'),
    h('span', {}, flag('var(--primary)'), 'released'),
    h('span', {}, flag('var(--primary)', true), 'created on Roblox'),
    h('span', {}, h('span', { class: 'cal-today-key' }), 'today'));

  const selected = () => {
    if (start === null) return null;
    const other = end ?? hover ?? start;
    return [Math.min(start, other), Math.max(start, other)];
  };

  function describe(day) {
    const entry = players.get(day);
    const lines = [h('strong', {}, `${WEEKDAYS[(dateOf(day).getUTCDay() + 6) % 7]} ${shortDay(day)}${day === today ? ', today' : ''}`)];
    lines.push(h('span', {}, entry ? `${format(entry.Players, 'int')} players, ${format(entry.Robux, 'robux')}` : day < first ? 'Before the collector has stats' : 'No players'));
    for (const release of released.get(day) || []) lines.push(h('span', {}, flag(gameColor(release.Slot)), `${multi ? `${release.GameName} ` : ''}released (first day with 10+ new players)`));
    for (const release of created.get(day) || []) lines.push(h('span', {}, flag(gameColor(release.Slot), true), `${multi ? `${release.GameName} ` : ''}created on Roblox`));
    // The day's newest updates first
    const list = [...(updates.get(day) || [])].reverse();
    for (const update of list.slice(0, MAX_LINES)) {
      lines.push(h('span', {}, h('span', { class: 'cal-dot', style: `background:${gameColor(update.Slot)}` }), `${update.Text} at ${clock(update.At)} UTC${multi ? ` in ${shortName(update.GameName)}` : ''}`));
    }
    if (list.length > MAX_LINES) lines.push(h('span', {}, `and ${list.length - MAX_LINES} earlier update${list.length - MAX_LINES === 1 ? '' : 's'} that day`));
    detail.replaceChildren(...lines);
  }

  function draw() {
    month = Math.min(lastMonth, Math.max(firstMonth, month));
    const year = Math.floor(month / 12), monthIndex = month % 12;
    monthLabel.textContent = `${MONTHS[monthIndex]} ${year}`;
    prev.disabled = month <= firstMonth;
    next.disabled = month >= lastMonth;
    const firstDay = Math.floor(Date.UTC(year, monthIndex, 1) / 86400000);
    const days = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    const lead = (dateOf(firstDay).getUTCDay() + 6) % 7; // Monday first
    const range = selected();
    const cells = WEEKDAYS.map((name) => h('span', { class: 'cal-weekday', 'aria-hidden': 'true' }, name.slice(0, 2)));
    for (let index = 0; index < lead; index++) cells.push(h('span', { class: 'cal-blank' }));
    for (let date = 1; date <= days; date++) {
      const day = firstDay + date - 1;
      const entry = players.get(day);
      const dayUpdates = updates.get(day) || [];
      const inRange = range && day >= range[0] && day <= range[1];
      const tooLong = range && range[1] - range[0] + 1 > data.maxDays;
      const classes = ['cal-day'];
      if (day === today) classes.push('today');
      if (inRange) classes.push(tooLong ? 'in-range too-long' : 'in-range');
      if (range && (day === range[0] || day === range[1])) classes.push('edge');
      const heat = entry ? Math.round(8 + 42 * Math.sqrt(entry.Players / most)) : 0;
      const marks = [];
      for (const release of released.get(day) || []) marks.push(flag(gameColor(release.Slot)));
      for (const release of created.get(day) || []) marks.push(flag(gameColor(release.Slot), true));
      const dots = dayUpdates.slice(0, MAX_DOTS).map((update) => h('span', { class: 'cal-dot', style: `background:${gameColor(update.Slot)}` }));
      if (dayUpdates.length > MAX_DOTS) dots.push(h('span', { class: 'cal-more' }, `+${dayUpdates.length - MAX_DOTS}`));
      // Phones: one dot and how many
      const count = dayUpdates.length ? h('span', { class: 'cal-count' }, h('span', { class: 'cal-dot', style: `background:${gameColor(dayUpdates[0].Slot)}` }), dayUpdates.length > 1 ? String(dayUpdates.length) : null) : null;
      const label = `${shortDay(day)}${entry ? `, ${entry.Players} players` : ''}${dayUpdates.length ? `, ${dayUpdates.length} update${dayUpdates.length === 1 ? '' : 's'}` : ''}${released.has(day) ? ', released' : ''}${day === today ? ', today' : ''}`;
      cells.push(h('button', {
        class: classes.join(' '), type: 'button', role: 'gridcell',
        style: heat ? `--heat:${heat}%` : null,
        disabled: day > today || day < first ? true : null,
        'aria-label': label, 'aria-selected': inRange ? 'true' : 'false',
        onmouseenter: () => {
          if (hover === day) return; // a redraw puts a new cell under the pointer
          hover = day;
          describe(day);
          if (start !== null && end === null) draw();
        },
        onfocus: () => describe(day),
        onclick: () => {
          if (start === null || end !== null) { start = day; end = null; }
          else end = day;
          if (end !== null && end < start) [start, end] = [end, start];
          focus = day;
          describe(day);
          draw();
        },
      }, h('span', { class: 'cal-num' }, String(date)), marks.length ? h('span', { class: 'cal-marks' }, marks) : null, dots.length ? h('span', { class: 'cal-dots' }, dots) : null, count));
    }
    grid.replaceChildren(...cells);
    const picked = selected();
    const count = picked ? picked[1] - picked[0] + 1 : 0;
    summary.textContent = !picked ? 'Nothing picked yet'
      : end === null ? `From ${shortDay(start)}: now click the last day`
        : count > data.maxDays ? `${count} days: at most ${data.maxDays}` : `${rangeText(picked[0], picked[1])}, ${count} day${count === 1 ? '' : 's'}`;
    summary.classList.toggle('error', count > data.maxDays);
    apply.disabled = !picked || end === null || count > data.maxDays;
  }

  apply.onclick = () => {
    const picked = selected();
    if (!picked) return;
    dialog.close();
    onApply(picked[0], picked[1]);
  };
  grid.addEventListener('mouseleave', () => {
    hover = null;
    describe(focus);
    if (start !== null && end === null) draw();
  });

  dialog.className = 'cal-dialog';
  dialog.replaceChildren(title, sub, quick,
    h('div', { class: 'cal-head' }, prev, monthLabel, next),
    grid, detail, legend,
    h('div', { class: 'cal-foot' }, summary, h('span', { class: 'spacer' }), cancel, apply));
  draw();
  describe(focus);
  dialog.showModal();
}

const UNITS = { seconds: 1, minutes: 60, hours: 3600 };
const PRESETS = [[5, 'minutes'], [15, 'minutes'], [30, 'minutes'], [1, 'hours'], [3, 'hours'], [6, 'hours'], [12, 'hours'], [24, 'hours']];
const MIN_SECONDS = 10, MAX_SECONDS = 48 * 3600;

// "45 sec", "30 min", "1 h 30 min", "6 h"
export function lastText(seconds) {
  if (seconds < 60) return `${seconds} sec`;
  const hours = Math.floor(seconds / 3600), minutes = Math.floor((seconds % 3600) / 60), rest = seconds % 60;
  const parts = [];
  if (hours) parts.push(`${hours} h`);
  if (minutes) parts.push(`${minutes} min`);
  if (rest && !hours) parts.push(`${rest} sec`);
  return parts.join(' ');
}

// The "Last ..." picker: any number of seconds, minutes or hours (10 seconds to 48 hours). onApply(seconds).
export function openLast(dialog, { seconds, onApply }) {
  const unit = seconds && seconds % 3600 === 0 ? 'hours' : seconds && seconds % 60 === 0 ? 'minutes' : seconds ? 'seconds' : 'minutes';
  const amount = h('input', { class: 'input', type: 'number', min: '1', step: 'any', inputmode: 'decimal', value: String(seconds ? seconds / UNITS[unit] : 30), 'aria-label': 'How many' });
  const units = h('select', { class: 'select', 'aria-label': 'Unit' }, Object.keys(UNITS).map((name) => h('option', { value: name, selected: name === unit ? true : null }, name)));
  const error = h('p', { class: 'note error', role: 'alert', hidden: true });
  const total = () => Math.round(Number(amount.value) * UNITS[units.value]);
  const apply = h('button', { class: 'button primary', type: 'submit' }, 'Show');
  const check = () => {
    const value = total();
    const ok = value >= MIN_SECONDS && value <= MAX_SECONDS;
    error.hidden = ok || !amount.value;
    error.textContent = value > MAX_SECONDS ? 'At most 48 hours.' : 'At least 10 seconds.';
    apply.disabled = !ok;
  };
  amount.addEventListener('input', check);
  units.addEventListener('change', check);
  const presets = h('div', { class: 'filters' }, PRESETS.map(([value, name]) => h('button', {
    class: 'chip', type: 'button',
    onclick: () => { amount.value = String(value); units.value = name; check(); },
  }, lastText(value * UNITS[name]))));
  const form = h('form', { method: 'dialog' },
    h('div', { class: 'last-row' }, h('span', {}, 'Last'), amount, units),
    presets, error,
    h('p', { class: 'note' }, "Counted from what the game saves each minute, so it's exact to about a minute. Players counted once, D1 and conversion need whole hours or days, so they're not shown here."),
    h('div', { class: 'cal-foot' }, h('span', { class: 'spacer' }), h('button', { class: 'button', type: 'button', onclick: () => dialog.close() }, 'Cancel'), apply));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = total();
    if (!(value >= MIN_SECONDS && value <= MAX_SECONDS)) return;
    dialog.close();
    onApply(value);
  });
  dialog.className = 'last-dialog';
  dialog.replaceChildren(h('h2', {}, 'Last…'), h('p', { class: 'note' }, 'Any stretch of time up to now, against the same length just before it.'), form);
  check();
  dialog.showModal();
  amount.focus();
  amount.select();
}
