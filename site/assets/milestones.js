// The big counter of Roblox's highly engaged players (the goal: 250, Roblox Kids and Select) and the milestones
// card (what each game reached, what's next). The collector's milestones.js says where the numbers come from.

import { h, timeAgo, abbreviate } from './format.js';
import { gameLabel, gameMark, shortName } from './games.js';
import { sparkline } from './charts.js';
import { celebrate } from './celebrate.js';
import { panel } from './ui.js';

const ICONS = { sales: '🛒', ccu: '🔥', engaged: '⭐', players: '🎮', robux: '💰' };
const shown = new Map(); // game -> the count last drawn, so a refresh only counts up when it changed
const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const day = (at) => new Date(at * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// Counts the number up from what was shown before (from 0 the first time)
function countUp(node, game, to) {
  const from = shown.has(game) ? shown.get(game) : 0;
  shown.set(game, to);
  if (from === to || reduced()) { node.textContent = to.toLocaleString(); return; }
  const start = performance.now(), length = Math.min(1600, 500 + Math.abs(to - from) * 6);
  const step = (now) => {
    const t = Math.min(1, (now - start) / length);
    node.textContent = Math.round(from + (to - from) * (1 - (1 - t) ** 3)).toLocaleString();
    if (t < 1 && node.isConnected !== false) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function editor(entry, save) {
  const input = h('input', { class: 'input', inputmode: 'numeric', 'aria-label': 'Highly engaged players', placeholder: 'e.g. 142', value: entry.Count === null ? '' : String(entry.Count) });
  const error = h('p', { class: 'note error', role: 'alert', hidden: true });
  const button = h('button', { class: 'button primary', type: 'submit' }, 'Save');
  const dialog = h('dialog', { class: 'engaged-dialog', 'aria-labelledby': 'engaged-dialog-title' });
  const form = h('form', { onsubmit: async (event) => {
    event.preventDefault();
    error.hidden = true;
    button.disabled = true;
    try {
      await save({ game: entry.Game, count: input.value });
      dialog.close();
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    }
    button.disabled = false;
  } },
    h('ol', { class: 'note bench-steps' },
      h('li', {}, 'On Roblox: Creator Hub → this experience → Publish settings → Manage audience.'),
      h('li', {}, 'Type the number of highly engaged players it shows (the small number under the big heading).')),
    input,
    h('p', { class: 'note' }, 'Roblox counts unique plays by highly engaged players over the last 60 days, so the number can go down as old plays drop out. Roblox updates it in real time: copy it in whenever you like.'),
    error,
    h('div', { class: 'bench-actions' }, h('button', { class: 'button', type: 'button', onclick: () => dialog.close() }, 'Cancel'), button));
  dialog.append(h('h2', { id: 'engaged-dialog-title' }, `Highly engaged players in ${shortName(entry.GameName)}`), form);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  input.focus();
  input.select();
}

// One game's counter
function counter(entry, { single, owner, saveEngaged }) {
  const count = entry.Count;
  const done = count !== null && count >= entry.Goal;
  const share = count === null ? 0 : Math.min(1, count / entry.Goal);
  const number = h('span', { class: 'engaged-num' }, count === null ? '—' : '0');
  const before0 = shown.has(entry.Game) ? Math.min(1, shown.get(entry.Game) / entry.Goal) : 0; // the bar grows from where it was
  if (count !== null) countUp(number, entry.Game, count);
  const history = entry.History || [];
  const before = history.length > 1 ? history[history.length - 2] : null;
  const delta = before && count !== null && count !== before.Count
    ? h('span', { class: `delta ${count > before.Count ? 'good' : 'bad'}` }, `${count > before.Count ? '▲' : '▼'} ${Math.abs(count - before.Count)} since ${day(before.T)}`)
    : null;
  const fill = h('div', { class: 'engaged-fill', style: `width:${(reduced() ? share : before0) * 100}%` });
  if (!reduced() && before0 !== share) requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = `${share * 100}%`; }));
  const ticks = [...new Set([entry.Keep, 50, 100, 150, 200])].filter((value) => value > 0 && value < entry.Goal).map((value) => h('span', { class: `engaged-tick${count !== null && count >= value ? ' passed' : ''}`, style: `left:${(value / entry.Goal) * 100}%`, title: value === entry.Keep ? `${value}: what keeps a game listed once it's in` : String(value) }));
  const foot = count === null
    ? h('p', { class: 'engaged-foot' }, 'Not read yet: Creator Hub → this experience → Publish settings → Manage audience.')
    : h('p', { class: 'engaged-foot' },
      h('span', {}, done ? h('strong', {}, 'Goal reached') : h('strong', {}, `${(entry.Goal - count).toLocaleString()} to go`), done ? `, keep it above ${entry.Keep} to stay in` : ''),
      delta,
      entry.Live ? null : h('span', {}, `copied in ${timeAgo(entry.At)}`),
      entry.Api && !entry.Live ? h('span', { title: "Roblox's Analytics API, UserSegmentationEngagementLevel = High, unique daily players over the last 60 complete days. Roblox doesn't say whether this is Creator Hub's count." },
        `Roblox's Analytics API says ${entry.Api.High.toLocaleString()} (read ${timeAgo(entry.Api.At)})`) : null);
  return h('div', { class: `engaged-row${done ? ' done' : ''}${single ? ' single' : ''}` },
    single ? null : h('a', { class: 'engaged-game', href: `#/overview?game=${encodeURIComponent(entry.Game)}` }, gameLabel({ id: entry.Game, name: entry.GameName, slot: entry.Slot }, 28)),
    h('div', { class: 'engaged-count' }, number, h('span', { class: 'engaged-goal' }, `of ${entry.Goal}`)),
    h('div', { class: 'engaged-meter' },
      h('div', { class: 'engaged-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(entry.Goal), 'aria-valuenow': String(count ?? 0), 'aria-label': `Highly engaged players, ${count ?? 0} of ${entry.Goal}` },
        fill, ticks), foot),
    owner && saveEngaged && !entry.Live ? h('button', { class: 'button small', type: 'button', onclick: () => editor(entry, saveEngaged) }, count === null ? 'Copy in' : 'Update')
      : history.length > 1 ? sparkline(history.map((row) => row.Count), done ? 'var(--engaged-gold)' : 'var(--primary)') : null);
}

// The card. items: one per game (Count null = not copied in yet). ctx: { owner, saveEngaged }
export function engagedCard(items, ctx = {}) {
  if (!items?.length) return null;
  const single = items.length === 1;
  // The games closest to the goal first; the ones not copied in last
  const list = [...items].sort((a, b) => (b.Count ?? -1) - (a.Count ?? -1));
  if (!ctx.owner && list.every((item) => item.Count === null)) return null;
  const updated = Math.max(0, ...list.filter((entry) => entry.Live).map((entry) => entry.Live.UpdatedAt || entry.Live.At));
  const goals = [...new Set(list.map((entry) => entry.Goal))];
  return panel('Highly engaged players',
    h('p', { class: 'card-sub' }, `Roblox's goal is ${goals.join(' or ')} in 60 days, for Roblox Kids and Select.${updated ? ` Roblox updated the count ${timeAgo(updated)}.` : ''}`),
    h('div', { class: 'engaged' }, list.map((entry) => counter(entry, { ...ctx, single }))),
    h('details', { class: 'data' }, h('summary', {}, 'Who counts as highly engaged'), h('p', { class: 'note' }, list.some((item) => item.Live)
      ? "Roblox's own count, read live from Creator Hub (Publish settings → Manage audience) every 15 minutes: unique plays in the last 60 days by age-checked players with enough account age and playtime here who bought something anywhere on Roblox."
      : "Roblox's count from Creator Hub → Publish settings → Manage audience: unique plays in the last 60 days by age-checked players with enough account age and playtime here who bought something anywhere on Roblox. Only Roblox counts them, so it's copied in (or read live once the collector has a Roblox sign-in, see the README).")));
}

export const engagedWidget = (widget, ctx) => engagedCard(widget.Items, ctx);

const progressValue = (kind, value) => (kind === 'robux' ? `R$ ${abbreviate(value)}` : value >= 10000 ? abbreviate(value) : value.toLocaleString());

// A reached milestone, with a button to have its party again
export function milestoneRow(item, { withGame } = {}) {
  return h('li', { class: `milestone ${item.Level}` },
    withGame ? gameMark({ id: item.Game, name: item.GameName, slot: item.Slot }, 30) : h('span', { class: 'milestone-icon', 'aria-hidden': 'true' }, ICONS[item.Kind] || '🎉'),
    h('span', { class: 'milestone-text' },
      h('strong', {}, item.Title),
      h('span', { class: 'muted' }, item.Quiet ? `by ${day(item.At)}` : day(item.At), withGame ? `, ${shortName(item.GameName)}` : '')),
    h('button', { class: 'icon-button', type: 'button', title: 'Celebrate again', 'aria-label': `Celebrate ${item.Title} again`, onclick: () => celebrate({ ...item, Key: `${item.Key}:again:${Date.now()}` }) }, '🎉'));
}

export function milestonesWidget(widget) {
  const next = h('div', { class: 'milestone-next' }, (widget.Next || []).map((item) => h('div', { class: 'milestone-goal' },
    h('span', { class: 'milestone-icon', 'aria-hidden': 'true' }, ICONS[item.Kind]),
    h('div', {}, h('strong', { title: item.Label }, item.Title),
      h('div', { class: 'milestone-track' }, h('div', { style: `width:${Math.min(100, (item.Current / item.Value) * 100)}%` })),
      h('span', { class: 'note' }, `${progressValue(item.Kind, item.Current)} of ${progressValue(item.Kind, item.Value)}`)))));
  const reached = widget.Reached || [];
  const FIRST = 9;
  const list = (items) => h('ul', { class: 'milestone-list' }, items.map((item) => milestoneRow(item)));
  return panel('Milestones', h('p', { class: 'card-sub' }, 'All time. Each one gets a party when it happens.'),
    h('h3', { class: 'sub-title' }, 'Next up'), next,
    h('h3', { class: 'sub-title' }, 'Reached'),
    reached.length ? list(reached.slice(0, FIRST)) : h('p', { class: 'note' }, 'Nothing yet. The first sale gets fireworks.'),
    reached.length > FIRST ? h('details', { class: 'data' }, h('summary', {}, `${reached.length - FIRST} earlier ones`), list(reached.slice(FIRST))) : null,
    reached.some((item) => item.Quiet) ? h('p', { class: 'note' }, '"by" a date: already reached when milestones started being tracked.') : null);
}
