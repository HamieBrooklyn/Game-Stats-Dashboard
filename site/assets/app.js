// Game Stats: pages, the API client (sign-in, ETags, polling) and the shell (game picker, range, theme).
// Everything shown comes from the collector (collector/), which mirrors each game's Spotlight Admin stats.

import { format, h, timeAgo, utcTime } from './format.js';
import { lineChart, sparkline } from './charts.js';
import { renderWidgets, card } from './widgets.js';
import { engagedCard, milestoneRow } from './milestones.js';
import { celebrateNew } from './celebrate.js';
import { setGames, gameMark, gameLabel, joinLink, createPicker, createBanner } from './games.js';
import { iconsPage, iconsBusy } from './icons.js';
import { openCalendar, openLast, dayText, dayOfText, rangeText, lastText } from './calendar.js';

const API = String(window.STATS_API || '').replace(/\/$/, '');
const PAGES = { overview: 'Overview', funnels: 'Funnels', money: 'Monetization', home: 'Home', ads: 'Ads', audience: 'Audience', live: 'Live', icons: 'Icons', feedback: 'Feedback', people: 'People' };
const REFRESH = { overview: 60, funnels: 60, money: 30, home: 300, ads: 60, audience: 300, live: 15, icons: 30, feedback: 120, people: 120 }; // seconds
const RANGES = ['24h', '7d', '30d', 'update', 'dates', 'last']; // 'update': since each game's latest update; 'dates', 'last': picked
const MAX_GAME_LINES = 3; // game lines on one chart (more stop being tellable apart)

// A remembered pick from localStorage, or null when it's missing or doesn't look right
function stored(name, valid) {
  try {
    const value = JSON.parse(localStorage.getItem(name));
    return valid(value) ? value : null;
  } catch {
    return null;
  }
}

const state = {
  page: 'overview',
  game: 'all',
  range: RANGES.includes(localStorage.getItem('range')) ? localStorage.getItem('range') : '7d',
  dates: stored('rangeDates', (value) => /^\d{4}-\d{2}-\d{2}$/.test(value?.from) && /^\d{4}-\d{2}-\d{2}$/.test(value?.to)), // { from, to } UTC days
  last: stored('rangeLast', (value) => Number.isInteger(value) && value >= 10), // seconds
  games: [], // from the all-games overview
  shownGames: new Set(), // game lines added to the online chart
  feedbackFilter: { sentiment: '', status: '', search: '' },
};

const content = document.getElementById('content');
const rangeGroup = document.getElementById('range');
const asOf = document.getElementById('as-of');
const connection = document.getElementById('connection');

// --- Sign-in and the API ---
// Roblox sign-in leaves an HttpOnly cookie (sent with every request); the owner's secret gives a token kept in
// sessionStorage (this tab only) and sent as a Bearer header. ETags: unchanged views aren't sent again.
const cache = new Map(); // path -> { etag, data }
let signingIn = null;
let me = null; // { name, role, games (null = every game), roblox }
let options = { roblox: false };

// ?invite=..., ?auth_error=... (from an invite link or a sign-in that came back): read once, then cleaned from the URL
const landing = new URLSearchParams(location.search);
const invite = landing.get('invite');
const authError = landing.get('auth_error');
if (invite || authError) history.replaceState(null, '', location.pathname + location.hash);
const AUTH_ERRORS = {
  not_configured: "Roblox sign-in isn't set up yet.",
  denied: 'Roblox sign-in was cancelled.',
  expired: 'That sign-in took too long, or was finished in another browser. Try again.',
  no_invite: "This Roblox account hasn't been invited. Ask the owner for an invite link.",
  invite_used: 'That invite link has already been used. Ask for a new one.',
  invite_expired: 'That invite link has expired. Ask for a new one.',
  invite_revoked: 'That invite link was cancelled. Ask for a new one.',
  failed: "Roblox sign-in didn't work. Try again in a minute.",
  busy: 'Too many tries. Wait 15 minutes.',
};

const authHeaders = () => (sessionStorage.getItem('session') ? { Authorization: `Bearer ${sessionStorage.getItem('session')}` } : {});

async function loadMe() {
  const response = await fetch(`${API}/v1/me`, { headers: authHeaders(), cache: 'no-store' }).catch(() => null);
  if (!response) throw new Error("Can't reach the collector. Is the Mac on?");
  me = response.ok ? await response.json() : null;
  return me;
}

function signIn() {
  if (signingIn) return signingIn;
  const dialog = document.getElementById('sign-in');
  const form = document.getElementById('sign-in-form');
  const input = document.getElementById('secret');
  const error = document.getElementById('sign-in-error');
  const roblox = document.getElementById('roblox-sign-in');
  const secretBox = document.getElementById('secret-box');
  if (invite) {
    document.getElementById('sign-in-title').textContent = "You're invited";
    document.getElementById('sign-in-note').textContent = "Sign in with Roblox and choose the games you work on to see their stats.";
  }
  roblox.hidden = !options.roblox;
  roblox.href = `${API}/auth/roblox${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`;
  secretBox.open = !options.roblox;
  if (!options.roblox) document.getElementById('sign-in-note').textContent = 'Use your dashboard secret to view your Roblox game stats.';
  if (authError) {
    error.textContent = AUTH_ERRORS[authError] || 'Sign-in failed. Try again.';
    error.hidden = false;
  }
  signingIn = new Promise((resolve) => {
    const submit = async (event) => {
      event.preventDefault();
      error.hidden = true;
      try {
        const response = await fetch(`${API}/v1/session`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret: input.value }),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || `Sign-in failed (${response.status})`);
        sessionStorage.setItem('session', body.token);
        input.value = '';
        await loadMe();
        form.removeEventListener('submit', submit);
        dialog.close();
        signingIn = null;
        resolve();
      } catch (failure) {
        error.textContent = failure.message === 'Failed to fetch' ? "Can't reach the collector. Is the Mac on?" : failure.message;
        error.hidden = false;
      }
    };
    form.addEventListener('submit', submit);
    dialog.addEventListener('cancel', (event) => event.preventDefault()); // nothing works without signing in
    dialog.showModal();
    (options.roblox ? roblox : input).focus();
  });
  return signingIn;
}

async function api(path) {
  const cached = cache.get(path);
  const headers = authHeaders();
  if (cached) headers['If-None-Match'] = cached.etag;
  let response;
  try {
    response = await fetch(`${API}${path}`, { headers, cache: 'no-store' });
  } catch {
    setConnection('error', "Can't reach the collector");
    throw new Error("Can't reach the collector. Is the Mac on and the tunnel running?");
  }
  if (response.status === 401) {
    sessionStorage.removeItem('session');
    me = null;
    await signIn();
    return api(path);
  }
  if (response.status === 304 && cached) {
    setConnection('ok', 'Connected');
    return { data: cached.data, changed: false };
  }
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `The collector answered ${response.status}.`);
  const data = await response.json();
  cache.set(path, { etag: response.headers.get('ETag'), data });
  setConnection('ok', 'Connected');
  return { data, changed: true };
}

async function apiPost(path, body) {
  const response = await fetch(`${API}${path}`, { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `The collector answered ${response.status}.`);
  return data;
}

let offline = false;
let lastAt = null;
function setConnection(kind, text) {
  connection.replaceChildren(h('span', { class: `dot ${kind}` }), text);
  const wasOffline = offline;
  offline = kind === 'error';
  asOf.classList.toggle('offline', offline);
  if (offline) asOf.replaceChildren(h('span', { class: 'dot error' }), 'Offline · showing the last numbers');
  else if (wasOffline) setAsOf(lastAt); // back: the time again, even if nothing changed meanwhile
}

// --- Shell ---
function readHash() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const params = new URLSearchParams(query);
  state.page = PAGES[path] ? path : 'overview';
  state.game = params.get('game') || 'all';
}

function go(page, game = state.game) {
  const query = game && game !== 'all' ? `?game=${encodeURIComponent(game)}` : '';
  location.hash = `#/${page}${query}`;
}

// The range in an API query: "range=7d", "range=dates&from=...&to=...", "range=last&seconds=..."
function rangeQuery() {
  if (state.range === 'dates' && state.dates) return `range=dates&from=${state.dates.from}&to=${state.dates.to}`;
  if (state.range === 'last' && state.last) return `range=last&seconds=${state.last}`;
  return `range=${state.range === 'dates' || state.range === 'last' ? '7d' : state.range}`;
}

// The range in words, under the all-games tiles
function rangeWords() {
  if (state.range === 'dates' && state.dates) return rangeText(dayOfText(state.dates.from), dayOfText(state.dates.to));
  if (state.range === 'last' && state.last) return `last ${lastText(state.last)}`;
  return { '24h': 'last 24 hours', '7d': 'last 7 days', '30d': 'last 30 days', update: 'since each update' }[state.range] || 'last 7 days';
}

// The game picker (a card for every game, with its Roblox icon) and the banner of the games' thumbnails
const gamePicker = createPicker(document.getElementById('game'), (id) => go(state.page, id));
const banner = createBanner(document.getElementById('banner'));

// The picker's and the banner's titles, icons and players stay fresh on the pages that don't load every game
setInterval(async () => {
  if (!me || document.hidden || (state.game === 'all' && ['overview', 'live'].includes(state.page))) return;
  try {
    const { data, changed } = await api('/v1/overview?range=24h');
    if (changed && data?.games) {
      state.games = data.games;
      syncShell();
    }
  } catch {
    // offline or signed out: the next try, or the page itself, says so
  }
}, 60 * 1000);

// The dialog the date and "Last ..." pickers open in
const picker = document.body.appendChild(h('dialog', { id: 'picker' }));

// Keep one navigation tree. On narrow screens the modal supplies focus trapping and Escape.
const drawer = document.getElementById('drawer');
const sidebar = document.querySelector('.sidebar');
const narrow = matchMedia('(max-width: 860px)');
function placeNavigation() {
  drawer.close();
  if (narrow.matches) drawer.append(sidebar);
  else drawer.before(sidebar);
}
placeNavigation();
narrow.addEventListener('change', placeNavigation);
document.getElementById('open-nav').addEventListener('click', () => drawer.showModal());
document.getElementById('close-nav').addEventListener('click', () => drawer.close());
drawer.addEventListener('click', (event) => {
  if (event.target === drawer || event.target.closest('a')) drawer.close();
});

function syncShell() {
  document.getElementById('page-title').textContent = PAGES[state.page];
  document.title = `${PAGES[state.page]} · Game Stats`;
  document.getElementById('initial').textContent = me?.name?.slice(0, 1).toUpperCase() || '';
  for (const link of document.querySelectorAll('.nav-item[data-page]')) {
    const page = link.dataset.page;
    link.href = `#/${page}${state.game !== 'all' ? `?game=${encodeURIComponent(state.game)}` : ''}`;
    if (page === state.page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const owner = me?.role === 'owner';
  document.querySelector('.nav-item[data-page="people"]').hidden = !owner;
  document.getElementById('who').textContent = me ? `${me.name}${me.username ? ` (@${me.username})` : ''}` : '';
  rangeGroup.hidden = ['live', 'icons', 'feedback', 'people', 'home', 'ads', 'audience'].includes(state.page); // Home, Ads and Audience have their own windows
  for (const button of rangeGroup.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.range === state.range));
  // The picked ranges' buttons say what's picked
  rangeGroup.querySelector('[data-range="dates"]').textContent = state.range === 'dates' && state.dates ? rangeText(dayOfText(state.dates.from), dayOfText(state.dates.to)) : 'Dates';
  rangeGroup.querySelector('[data-range="last"]').textContent = state.range === 'last' && state.last ? `Last ${lastText(state.last)}` : 'Last…';
  setGames(state.games);
  gamePicker.update(state.games, state.game);
  gamePicker.hidden = state.page === 'people';
  syncJoin();
  banner.hidden = state.page !== 'overview';
  if (state.page === 'overview') banner.update(state.game === 'all' ? state.games : state.games.filter((game) => game.id === state.game));
}

// Join game: next to the picker on every page while one game is in view (also the J key)
const joinGame = document.getElementById('join-game');
function syncJoin() {
  const game = state.page === 'people' ? null : gameById(state.game);
  joinGame.hidden = !game?.place;
  if (joinGame.hidden) return joinGame.removeAttribute('href');
  joinGame.href = joinLink(game.place);
  joinGame.title = `Join ${game.name} in Roblox (J)`;
  joinGame.setAttribute('aria-label', `Join game: ${game.name}`);
}
document.addEventListener('keydown', (event) => {
  if (event.key?.toLowerCase() !== 'j' || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
  if (joinGame.hidden || document.querySelector('dialog[open]') || event.target.closest?.('input, select, textarea, [contenteditable]')) return;
  joinGame.click();
});

const gameColor = (game) => `var(--game-${game.slot || 1})`;
const gameById = (id) => state.games.find((game) => game.id === id);

function statusBadge(status) {
  return h('span', { class: 'status', title: status.detail || '' }, h('span', { class: `dot ${status.state}` }), status.label);
}

function setAsOf(at) {
  lastAt = at;
  if (offline) return;
  asOf.replaceChildren(at ? `As of ${utcTime(at)}` : '');
  asOf.title = at ? `Built ${timeAgo(at)}. Days and hours are UTC, like the in-game panel.` : '';
}

// Puts nodes on the page (null ones skipped: replaceChildren would print "null")
function show(...nodes) {
  content.replaceChildren(...nodes.flat().filter((node) => node !== null && node !== undefined && node !== false));
}

function message(text, tone = '') {
  return h('div', { class: 'card empty' }, h('p', { class: `note ${tone}`, style: 'font-size:13px' }, text));
}

function skeleton() {
  return [h('div', { class: 'skeleton', style: 'height:86px' }), h('div', { class: 'skeleton', style: 'height:240px' })];
}

// --- Pages ---
const metricPaths = [
  'M15 20v-1a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v1M12 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M16 4a3.5 3.5 0 0 1 0 7M18 14a5 5 0 0 1 4 5v1',
  'M15 20v-1a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v1M12 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M16 10h6m-3-3v6',
  'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2',
  'M12 2 21 7v10l-9 5-9-5V7ZM9.5 9.5h5v5h-5z',
  'M5 19 19 5M9 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M20 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0',
  'M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2',
];
function metricIcon(index) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(icon.namespaceURI, 'path');
  path.setAttribute('d', metricPaths[index]);
  icon.append(path);
  return icon;
}

async function overviewAll(quiet, token) {
  const { data, changed } = await api(`/v1/overview?${rangeQuery()}`);
  if (token !== renderToken || (quiet && !changed)) return;
  state.games = data.games;
  syncShell();
  setAsOf(data.at);
  const k = data.kpis;
  const rangeLabel = rangeWords();
  const tiles = h('div', { class: 'tiles' }, [
    ['Players', k.playersSummed, 'int', 'Each game counts its players once; a person in two games counts twice'],
    ['New players', k.newPlayers, 'int'],
    ['Avg session', k.avgSession, 'dur'],
    ['Robux spent', k.robux, 'robux', 'Robux players spent (you keep about 70%)'],
    ['Payer conversion', k.conversion, 'pct', 'Paying player-days ÷ player-days'],
    ['D1 retention', k.d1, 'pct', 'New players back the next day, of the days old enough to know'],
  ].map(([label, value, kind, hint], i) => h('div', { class: 'tile', title: hint || '' },
    metricIcon(i),
    h('div', { class: 'tile-label' }, label), h('div', { class: 'tile-value' }, format(value, kind)),
    h('div', { class: 'tile-foot' }, label === 'Players' ? 'Sum across games' : rangeLabel))));
  const coverage = data.coverage.reporting < data.coverage.total
    ? h('p', { class: 'note' }, `${data.coverage.reporting} of ${data.coverage.total} games are reporting. Totals include only those games.`)
    : null;
  const since = state.range === 'update'
    ? h('p', { class: 'note' }, "Each game counts from its own latest update (the Games table says which), compared with the same time just before it.")
    : null;
  tiles.classList.add('overview-metrics');
  const reporting = data.games.filter((game) => game.status.state !== 'unconfigured');
  const count = reporting.length && reporting.every((game) => Number.isFinite(game.servers))
    ? reporting.reduce((total, game) => total + game.servers, 0)
    : null;
  const now = h('section', { class: 'now' },
    h('h2', {}, Number.isFinite(k.online) ? h('span', { class: 'live-dot' }) : null, 'Playing now'),
    h('strong', {}, k.online?.toLocaleString() ?? '—'),
    count !== null ? h('span', {}, `${count.toLocaleString()} active server${count === 1 ? '' : 's'}`) : null,
    h('a', { href: '#/live' }, 'View live', h('span', { 'aria-hidden': 'true' }, '↗')));
  show(h('div', { class: 'overview-live' }, onlineCard(data.online), now),
    tiles, since, gamesTable(data.games, coverage), engagedCard(data.engaged, engagedContext()), recentMilestones(data.milestones));
}

// The latest milestones of every game (each game's Overview has them all, and what's next)
function recentMilestones(items) {
  if (!items) return null;
  return card(null,
    h('h3', { class: 'card-title' }, 'Milestones', h('span', { class: 'meta' }, 'the latest, all games · a game\'s Overview shows what\'s next')),
    items.length
      ? h('ul', { class: 'milestone-list' }, items.map((item) => milestoneRow(item, { withGame: true })))
      : h('p', { class: 'note' }, 'Nothing yet. The first sale and 100 playing at once get a party.'));
}

// Roblox's highly engaged players, copied in by the owner: saved, then the page again (and its party, if any)
function engagedContext() {
  return {
    owner: me?.role === 'owner',
    saveEngaged: async (body) => {
      await apiPost('/v1/admin/engaged', body);
      for (const key of [...cache.keys()]) if (key.startsWith('/v1/overview') || key.startsWith(`/v1/games/${encodeURIComponent(body.game)}/overview`)) cache.delete(key);
      render({ quiet: true });
      checkMilestones();
    },
  };
}

// Players online over 24 hours: the total, plus up to MAX_GAME_LINES games picked with the chips
function onlineCard(online) {
  const host = h('div');
  const chips = h('div', { class: 'compare-options' });
  const toggle = h('summary');
  const compare = h('details', { class: 'compare' }, toggle, chips);
  compare.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !compare.contains(event.relatedTarget)) compare.open = false;
  });
  compare.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { compare.open = false; toggle.focus(); }
  });
  const draw = () => {
    const series = [{ name: 'All games', values: online.total, color: 'var(--primary)' }];
    for (const entry of online.series) {
      const game = state.games.find((item) => item.name === entry.Name);
      if (game && state.shownGames.has(game.id)) series.push({ name: entry.Name, values: entry.Values, color: gameColor(game) });
    }
    toggle.textContent = series.length > 1 ? `Compare (${series.length - 1})` : 'Compare games';
    chips.replaceChildren(...online.series.map((entry) => {
      const game = state.games.find((item) => item.name === entry.Name);
      if (!game) return null;
      const on = state.shownGames.has(game.id);
      return h('button', {
        class: 'chip', type: 'button', 'aria-pressed': String(on),
        disabled: !on && state.shownGames.size >= MAX_GAME_LINES ? true : null,
        onclick: (event) => {
          const index = [...chips.children].indexOf(event.currentTarget);
          if (on) state.shownGames.delete(game.id);
          else state.shownGames.add(game.id);
          draw();
          chips.children[index]?.focus({ preventScroll: true });
        },
      }, gameMark(game, 20), game.name);
    }));
    host.replaceChildren(lineChart(series, { labels: online.labels, format: 'int', title: 'Players online', area: true, height: 190 }));
  };
  draw();
  const hasSamples = online.total.some((value) => value !== null);
  return h('section', { class: 'card activity' },
    h('div', { class: 'activity-head' },
      h('div', {}, h('h2', { class: 'card-title' }, 'Players online'),
        h('p', { class: 'note', title: 'Gaps indicate the collector was offline.' }, 'Last 24 hours · 5-minute averages in UTC')),
      hasSamples && online.series.length ? compare : null),
    hasSamples ? host : h('p', { class: 'note' }, 'No samples yet: the collector takes one every 15 seconds.'));
}

function gamesTable(games, coverage) {
  const withSince = state.range === 'update';
  const rows = games.map((game) => h('tr', {
    class: game.status.state === 'unconfigured' ? '' : 'row-link',
    tabindex: game.status.state === 'unconfigured' ? null : '0',
    onclick: () => game.status.state !== 'unconfigured' && go('overview', game.id),
    onkeydown: (event) => { if (event.key === 'Enter' && game.status.state !== 'unconfigured') go('overview', game.id); },
  },
  h('td', {}, gameLabel(game, 28)),
  h('td', {}, statusBadge(game.status)),
  h('td', { class: 'n' }, format(game.online, 'int')),
  h('td', { class: 'n' }, format(game.players, 'int')),
  h('td', { class: 'n' }, format(game.newPlayers, 'int')),
  h('td', { class: 'n' }, format(game.avgSession, 'dur')),
  h('td', { class: 'n' }, format(game.robux, 'robux')),
  h('td', { class: 'n' }, format(game.d1, 'pct')),
  h('td', { class: 'n', title: game.released !== null ? `Released ${new Date(game.released * 86400000).toISOString().slice(0, 10)} (UTC)` : 'Not released yet' }, game.daysLive === null ? '—' : `${game.daysLive} d`),
  h('td', {}, game.spark.length > 1 ? sparkline(game.spark, gameColor(game)) : ''),
  withSince ? h('td', { title: game.since ? `${game.since.text} went live ${new Date(game.since.at * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'No update recorded yet: the last 30 days' }, game.since ? `${game.since.text}, ${timeAgo(game.since.at)}` : '—') : null));
  return card(null, h('div', { class: 'games-title' }, h('h2', { class: 'card-title' }, 'Games'), coverage),
    h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Game', 'Status', 'Online', 'Players', 'New', 'Avg session', 'Robux', 'D1', 'Live', 'Trend', ...(withSince ? ['Since'] : [])].map((name, index) => h('th', { class: index >= 2 && index <= 8 ? 'n' : '' }, name)))),
    h('tbody', {}, rows))));
}

function overviewOrder(widget) {
  return { Text: 0, Tiles: 1, Line: 2 }[widget.Type] ?? 3;
}

async function gamePage(tab, withRange, quiet, token) {
  const game = gameById(state.game);
  const path = `/v1/games/${encodeURIComponent(state.game)}/${tab}${withRange ? `?${rangeQuery()}` : ''}`;
  const { data, changed } = await api(path);
  if (token !== renderToken || (quiet && !changed)) return;
  setAsOf(data.at);
  const head = h('div', { class: 'game-head' },
    gameMark({ ...data.game, slot: data.game.slot || game?.slot }, 28),
    h('strong', {}, data.game.name), statusBadge(data.status),
    data.status.state !== 'ok' ? h('span', { class: 'note' }, data.status.detail) : null);
  const body = h('div', { class: 'widget-stack' });
  // Keep the range notes, totals and trends together before the lifetime information.
  const overview = tab === 'overview';
  const widgets = overview
    ? [...data.widgets].sort((a, b) => overviewOrder(a) - overviewOrder(b))
    : data.widgets;
  if (overview) body.classList.add('game-overview');
  renderWidgets(widgets, body, {
    ...engagedContext(),
    ...adControls(),
    owner: me?.role === 'owner',
    // A player's details on the Live page (only kept while they're online)
    loadPlayer: async (gameId, userId) => (await api(`/v1/games/${encodeURIComponent(gameId)}/players/${encodeURIComponent(userId)}`)).data,
    // Roblox's benchmarks, copied in by the owner: saved, then the page again with them
    saveBenchmarks: async (benchmarks) => {
      await apiPost('/v1/admin/benchmarks', benchmarks);
      for (const key of [...cache.keys()]) if (key.startsWith(`/v1/games/${encodeURIComponent(benchmarks.game)}/overview`)) cache.delete(key);
      render({ quiet: true });
    },
  });
  show(head, body);
}

function pickGame(page) {
  const ready = state.games.filter((game) => game.status.state !== 'unconfigured' && game.status.state !== 'empty');
  show(card('Pick a game', h('p', { class: 'note', style: 'margin-bottom:10px' }, `${PAGES[page]} are per game.`),
    ready.length
      ? h('div', { class: 'game-choices' }, ready.map((game) => h('button', { class: 'chip', type: 'button', onclick: () => go(page, game.id) },
        gameMark(game, 40), game.name)))
      : h('p', { class: 'note' }, 'No game is reporting stats yet.')));
}

// Monetization across every game (each game's own page says why for its suggestions)
async function moneyAll(quiet, token) {
  const { data, changed } = await api(`/v1/money?${rangeQuery()}`);
  if (token !== renderToken || (quiet && !changed)) return;
  setAsOf(data.at);
  const body = h('div', { class: 'widget-stack' });
  renderWidgets(data.widgets, body);
  const coverage = data.coverage.reporting < data.coverage.total
    ? h('p', { class: 'note' }, `${data.coverage.reporting} of ${data.coverage.total} games are reporting. Totals include only those games.`)
    : null;
  show(coverage, body);
}

function adControls() {
  if (me?.role !== 'owner' || state.page !== 'ads') return {};
  return {
    async changeAdStatus(body) {
      try {
        await apiPost('/v1/admin/ads/status', body);
      } finally {
        cache.delete('/v1/ads');
        cache.delete(`/v1/games/${encodeURIComponent(body.game)}/ads`);
        if (state.page === 'ads') await render({ quiet: true });
      }
    },
  };
}

// Home, Ads and Audience across every game
async function promoAll(page, quiet, token) {
  const { data, changed } = await api(`/v1/${page}`);
  if (token !== renderToken || (quiet && !changed)) return;
  setAsOf(data.at);
  const body = h('div', { class: 'widget-stack' });
  renderWidgets(data.widgets, body, { allGames: true, ...adControls() });
  show(body);
}

async function liveAll(quiet, token) {
  const { data, changed } = await api(`/v1/overview?range=24h`);
  if (token !== renderToken || (quiet && !changed)) return;
  state.games = data.games;
  syncShell();
  setAsOf(data.at);
  const rows = data.games.filter((game) => game.status.state !== 'unconfigured');
  show(
    h('div', { class: 'tiles' }, [
      h('div', { class: 'tile' }, h('div', { class: 'tile-label' }, 'Playing now'), h('div', { class: 'tile-value' }, format(data.kpis.online, 'int')), h('div', { class: 'tile-foot' }, 'all games')),
      h('div', { class: 'tile' }, h('div', { class: 'tile-label' }, 'Servers'), h('div', { class: 'tile-value' }, format(rows.reduce((sum, game) => sum + (game.servers || 0), 0), 'int')), h('div', { class: 'tile-foot' }, 'running now')),
      h('div', { class: 'tile' }, h('div', { class: 'tile-label' }, 'Returning players'), h('div', { class: 'tile-value' }, format(rows.some((game) => Number.isFinite(game.returning)) ? rows.reduce((sum, game) => sum + (game.returning || 0), 0) : null, 'int')), h('div', { class: 'tile-foot' }, 'playing now, back again')),
    ]),
    // Each game's own live count, next to the combined one above
    rows.length ? h('div', { class: 'tiles', 'aria-label': 'Playing now, by game' }, rows.map((game) => h('div', {
      class: 'tile row-link', tabindex: '0', title: `${game.name}: open its Live page`,
      onclick: () => go('live', game.id), onkeydown: (event) => event.key === 'Enter' && go('live', game.id),
    },
    h('div', { class: 'tile-label' }, gameLabel(game, 18)),
    h('div', { class: 'tile-value' }, format(game.online, 'int')),
    h('div', { class: 'tile-foot' }, game.status.state !== 'ok' ? statusBadge(game.status)
      : `playing now${Number.isFinite(game.servers) ? ` · ${format(game.servers, 'int')} server${game.servers === 1 ? '' : 's'}` : ''}`)))) : null,
    onlineCard(data.online),
    card('Right now', h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Game', 'Status', 'Online', 'Returning', 'Away', 'Servers'].map((name, index) => h('th', { class: index >= 2 ? 'n' : '' }, name)))),
      h('tbody', {}, rows.map((game) => h('tr', { class: 'row-link', tabindex: '0', onclick: () => go('live', game.id), onkeydown: (event) => event.key === 'Enter' && go('live', game.id) },
        h('td', {}, gameLabel(game, 28)),
        h('td', {}, statusBadge(game.status)),
        h('td', { class: 'n' }, format(game.online, 'int')),
        h('td', { class: 'n', title: 'Players online now who played before' }, format(game.returning, 'int')),
        h('td', { class: 'n', title: "AFK (no input for 2+ minutes) or tabbed out; — for a game whose Spotlight Admin doesn't send it yet" }, format(game.away, 'int')),
        h('td', { class: 'n' }, format(game.servers, 'int')))))))));
}

// Scheduled icons (icons.js). A refresh leaves the page alone while an image is picked or uploading.
async function iconsView(game, quiet, token) {
  if (quiet && iconsBusy()) return;
  const parts = await iconsPage(game.id, {
    api, post: apiPost,
    rerender: () => {
      const again = ++renderToken;
      return iconsView(game, false, again).catch((error) => show(message(error.message, 'error')));
    },
  });
  if (token !== renderToken) return;
  setAsOf(Math.floor(Date.now() / 1000));
  show(h('div', { class: 'game-head' }, gameMark(game, 28), h('strong', {}, game.name)), ...parts);
}

async function feedbackPage(quiet, token) {
  const { data, changed } = await api('/v1/feedback');
  if (token !== renderToken || (quiet && !changed)) return;
  setAsOf(Math.floor(Date.now() / 1000));
  const filter = state.feedbackFilter;
  const list = h('div', { class: 'feedback-list' });
  const draw = () => {
    const words = filter.search.trim().toLowerCase();
    const items = data.items.filter((item) =>
      (state.game === 'all' || item.game === state.game)
      && (!filter.sentiment || item.sentiment === filter.sentiment)
      && (!filter.status || item.status === filter.status)
      && (!words || `${item.text} ${item.name} ${item.displayName} ${item.tags.join(' ')}`.toLowerCase().includes(words)));
    list.replaceChildren(...(items.length ? items.slice(0, 200).map((item) => {
      const game = gameById(item.game);
      return h('article', { class: 'card feedback' },
        h('div', { class: 'feedback-head' },
          game ? gameMark(game, 16) : null,
          h('span', {}, item.gameName),
          h('span', {}, '·'),
          h('span', { title: `@${item.name}` }, item.displayName || item.name),
          item.sentiment ? h('span', { class: 'sentiment' }, item.sentiment) : null,
          item.platform ? h('span', { class: 'tag' }, item.platform) : null,
          item.tags.map((tag) => h('span', { class: 'tag' }, tag)),
          h('span', { class: 'spacer' }),
          item.status ? h('span', { class: 'tag' }, item.status, item.resolvedBy ? ` · ${item.resolvedBy}` : '') : null,
          h('time', { datetime: new Date(item.at * 1000).toISOString(), title: new Date(item.at * 1000).toUTCString() }, timeAgo(item.at))),
        h('p', { class: 'feedback-text', style: 'margin:0' }, item.text)); // text only: never rendered as HTML
    }) : [message('No feedback matches.')]));
  };
  const select = (key, label, values) => h('select', { class: 'select', 'aria-label': label, onchange: (event) => { filter[key] = event.target.value; draw(); } },
    h('option', { value: '' }, label), values.map((value) => h('option', { value, selected: filter[key] === value ? true : null }, value)));
  const unique = (field) => [...new Set(data.items.map((item) => item[field]).filter(Boolean))].sort();
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search text, player or tag', value: filter.search, style: 'flex:1;min-width:180px', oninput: (event) => { filter.search = event.target.value; draw(); } });
  show(
    h('div', { class: 'filters' }, select('sentiment', 'Any sentiment', unique('sentiment')), select('status', 'Any status', unique('status')), search),
    data.games.length ? null : h('p', { class: 'note' }, 'No game has a feedback source set up yet (games.json "feedback").'),
    list);
  draw();
}

// The owner's People page: invite links, who's in and which games they see
let lastInvite = null; // the link just made, shown until the page is left
async function peoplePage(quiet, token) {
  const { data, changed } = await api('/v1/admin/people');
  if (token !== renderToken || (quiet && !changed)) return;
  setAsOf(Math.floor(Date.now() / 1000));
  const when = (at) => (at ? h('span', { title: new Date(at * 1000).toUTCString() }, timeAgo(at)) : '—');
  const refresh = () => { cache.delete('/v1/admin/people'); render(); };
  const act = async (button, path, body, confirmText) => {
    if (confirmText && !confirm(confirmText)) return;
    button.disabled = true;
    try {
      await apiPost(path, body);
      refresh();
    } catch (error) {
      button.disabled = false;
      alert(error.message);
    }
  };

  const result = h('div', { class: 'invite-result', hidden: true });
  const showInvite = (made) => {
    const link = h('input', { class: 'input', readonly: true, value: made.link, 'aria-label': 'Invite link', onfocus: (e) => e.target.select() });
    const copy = h('button', { class: 'button', type: 'button', onclick: async () => {
      try { await navigator.clipboard.writeText(made.link); copy.textContent = 'Copied'; } catch { link.select(); }
    } }, 'Copy');
    result.replaceChildren(h('div', { class: 'row' }, link, copy),
      h('p', { class: 'note' }, `Works once, until ${new Date(made.expiresAt * 1000).toLocaleDateString()}. Send it to them privately: whoever opens it first gets in.`));
    result.hidden = false;
  };
  if (lastInvite) showInvite(lastInvite);
  const note = h('input', { class: 'input', type: 'text', maxlength: '120', placeholder: 'Who is it for? (only you see this)', 'aria-label': 'Who is it for' });
  const make = h('button', { class: 'button primary', type: 'submit', disabled: me.roblox ? null : true }, 'Make invite link');
  const form = h('form', { class: 'invite-form', onsubmit: async (event) => {
    event.preventDefault();
    make.disabled = true;
    try {
      lastInvite = await apiPost('/v1/admin/invites', { note: note.value });
      return refresh();
    } catch (error) {
      alert(error.message);
    }
    make.disabled = false;
  } }, note, make);

  const roleLabel = (role) => (role === 'owner' ? 'Owner' : 'Member');
  // Which games a member sees: tick them here (kept across sign-ins); the ones Roblox shared at sign-in stay on
  const gamePicker = (member) => {
    const boxes = data.allGames.map((game) => {
      const viaRoblox = member.shared.includes(game.id);
      const box = h('input', { type: 'checkbox', value: game.id, checked: viaRoblox || member.granted.includes(game.id), disabled: viaRoblox });
      return h('label', { class: 'game-pick', title: viaRoblox ? 'Shared by their Roblox account at sign-in' : null }, box, ` ${game.name}`, viaRoblox ? h('span', { class: 'muted' }, ' (Roblox)') : null);
    });
    const save = h('button', { class: 'button small primary', type: 'button' }, 'Save');
    save.addEventListener('click', () => act(save, '/v1/admin/members/games', {
      id: member.id,
      games: boxes.map((label) => label.querySelector('input')).filter((box) => box.checked && !box.disabled).map((box) => box.value),
    }));
    return h('details', { class: 'game-picker' },
      h('summary', {}, member.games.length ? member.games.join(', ') : h('span', { class: 'muted' }, 'None yet: choose')),
      h('div', { class: 'game-picks' }, boxes, save));
  };
  const members = data.members.length
    ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Name', 'Role', 'Games they see', 'Last sign-in', ''].map((name) => h('th', {}, name)))),
      h('tbody', {}, data.members.map((member) => h('tr', {},
        h('td', {}, member.displayName || member.username || member.id, member.username ? h('span', { class: 'muted' }, ` @${member.username}`) : null),
        h('td', {}, roleLabel(member.role)),
        h('td', {}, member.role === 'owner' ? 'Every game' : gamePicker(member)),
        h('td', {}, when(member.lastLogin)),
        h('td', { class: 'n' }, String(member.id) === String(me.id) ? '' : (() => {
          const button = h('button', { class: 'button small danger', type: 'button' }, 'Remove');
          button.addEventListener('click', () => act(button, '/v1/admin/members/remove', { id: member.id }, `Remove ${member.displayName || member.username}? They're signed out at once.`));
          return button;
        })()))))))
    : h('p', { class: 'note' }, 'Nobody has signed in with Roblox yet.');

  const invites = data.invites.length
    ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['For', 'Made', 'Status', ''].map((name) => h('th', {}, name)))),
      h('tbody', {}, data.invites.map((item) => h('tr', {},
        h('td', {}, item.note || h('span', { class: 'muted' }, '—'), item.role === 'owner' ? h('span', { class: 'muted' }, ' (owner)') : null),
        h('td', {}, when(item.createdAt)),
        h('td', {}, { open: `Open until ${new Date(item.expiresAt * 1000).toLocaleDateString()}`, used: `Used by ${item.usedBy || 'someone'}`, expired: 'Expired', revoked: 'Cancelled' }[item.state]),
        h('td', { class: 'n' }, item.state === 'open' ? (() => {
          const button = h('button', { class: 'button small', type: 'button' }, 'Cancel');
          button.addEventListener('click', () => act(button, '/v1/admin/invites/revoke', { id: item.id }));
          return button;
        })() : ''))))))
    : h('p', { class: 'note' }, 'No invites yet.');

  show(
    card('Invite someone',
      h('p', { class: 'card-sub' }, "They open the link and sign in with Roblox. Roblox asks which experiences to share; they see those of yours, plus the games you tick for them under People (group games often don't come through Roblox's screen)."),
      me.roblox ? null : h('p', { class: 'note error' }, "Roblox sign-in isn't set up yet, so invites can't be used (see the README)."),
      form, result),
    card('People', members),
    card('Invite links', invites));
}

// --- Rendering and polling ---
let timer = null;
let renderToken = 0;

async function render({ quiet = false } = {}) {
  const token = ++renderToken;
  clearTimeout(timer);
  syncShell();
  if (!quiet) show(...skeleton());
  try {
    if (me && me.games && !me.games.length) {
      return show(message("Your Roblox account didn't share any of this dashboard's games. Sign out, sign in again, and on Roblox's screen tick the games you work on.", ''));
    }
    if (state.page === 'people') {
      if (me?.role !== 'owner') return go('overview');
      return await peoplePage(quiet, token);
    }
    if (!state.games.length) {
      const { data } = await api(`/v1/overview?${rangeQuery()}`);
      state.games = data.games;
      syncShell();
    }
    if (token !== renderToken) return;
    const game = state.game !== 'all' ? gameById(state.game) : null;
    if (state.game !== 'all' && !game) {
      state.game = 'all';
      return go(state.page, 'all');
    }
    // A quiet refresh leaves the page alone while someone types in it
    const typing = quiet && content.contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName);
    if (typing) {
      // try again at the next refresh
    } else if (state.page === 'overview') await (game ? gamePage('overview', true, quiet, token) : overviewAll(quiet, token));
    else if (state.page === 'funnels') await (game ? gamePage('funnels', true, quiet, token) : pickGame('funnels'));
    else if (state.page === 'money') await (game ? gamePage('money', true, quiet, token) : moneyAll(quiet, token));
    else if (state.page === 'live') await (game ? gamePage('live', false, quiet, token) : liveAll(quiet, token));
    else if (state.page === 'icons') await (game ? iconsView(game, quiet, token) : pickGame('icons'));
    else if (state.page === 'home' || state.page === 'ads' || state.page === 'audience') await (game ? gamePage(state.page, false, quiet, token) : promoAll(state.page, quiet, token));
    else await feedbackPage(quiet, token);
  } catch (error) {
    if (token === renderToken && !quiet) show(message(error.message, 'error'));
    if (quiet) setConnection('error', error.message.split('.')[0]);
  }
  if (token === renderToken && !document.hidden) timer = setTimeout(() => render({ quiet: true }), REFRESH[state.page] * 1000);
}

// Milestones: checked every 30 seconds whatever the page, and each new one celebrated once in this browser
const MILESTONE_CHECK = 30; // seconds
let checking = false;
async function checkMilestones() {
  if (checking || document.hidden || !me) return;
  checking = true;
  try {
    const { data } = await api('/v1/milestones');
    celebrateNew(data.items);
  } catch {
    // the page's own refresh reports connection trouble
  } finally {
    checking = false;
  }
}
setInterval(checkMilestones, MILESTONE_CHECK * 1000);

window.addEventListener('hashchange', () => { readHash(); window.scrollTo(0, 0); if (state.page !== 'people') lastInvite = null; render(); });
document.addEventListener('click', (event) => {
  const compare = content.querySelector('.compare[open]');
  if (compare && !compare.contains(event.target)) compare.open = false;
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render({ quiet: true }); checkMilestones(); } else clearTimeout(timer); });
function setRange(range) {
  state.range = range;
  localStorage.setItem('range', range);
  render();
}
rangeGroup.addEventListener('click', async (event) => {
  const range = event.target.closest('button')?.dataset.range;
  if (!range) return;
  // Dates and Last open their pickers (again, to change the pick); the range changes only when one is made
  if (range === 'dates') {
    const game = state.game !== 'all' ? state.game : null;
    try {
      const { data } = await api(game ? `/v1/games/${encodeURIComponent(game)}/calendar` : '/v1/calendar');
      openCalendar(picker, {
        data, multi: !game,
        from: state.dates ? dayOfText(state.dates.from) : null,
        to: state.dates ? dayOfText(state.dates.to) : null,
        onApply: (from, to) => {
          state.dates = { from: dayText(from), to: dayText(to) };
          localStorage.setItem('rangeDates', JSON.stringify(state.dates));
          setRange('dates');
        },
      });
    } catch (error) {
      show(message(error.message, 'error'));
    }
    return;
  }
  if (range === 'last') {
    openLast(picker, {
      seconds: state.last,
      onApply: (seconds) => {
        state.last = seconds;
        localStorage.setItem('rangeLast', JSON.stringify(seconds));
        setRange('last');
      },
    });
    return;
  }
  if (range !== state.range) setRange(range);
});
document.getElementById('refresh').addEventListener('click', () => { cache.clear(); render(); });
document.getElementById('sign-out').addEventListener('click', async () => {
  await fetch(`${API}/auth/logout`, { method: 'POST' }).catch(() => {});
  sessionStorage.removeItem('session');
  cache.clear();
  location.reload();
});

// Theme: system -> light -> dark
const themeButton = document.getElementById('theme');
const THEME_ICONS = {
  system: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
  light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
};
function applyTheme(theme) {
  if (theme === 'system') {
    localStorage.removeItem('theme');
    document.documentElement.removeAttribute('data-theme');
  } else {
    localStorage.setItem('theme', theme);
    document.documentElement.setAttribute('data-theme', theme);
  }
  themeButton.innerHTML = THEME_ICONS[theme]; // static markup, no data
  themeButton.setAttribute('aria-label', `Theme: ${theme}`);
  themeButton.title = `Theme: ${theme}`;
}
themeButton.addEventListener('click', () => {
  const order = ['system', 'light', 'dark'];
  applyTheme(order[(order.indexOf(localStorage.getItem('theme') || 'system') + 1) % order.length]);
});
applyTheme(localStorage.getItem('theme') || 'system');

if (!API || API.includes('example.com')) {
  show(message('Set your collector address in site/config.js (window.STATS_API).', 'error'));
} else {
  readHash();
  (async () => {
    options = await fetch(`${API}/auth/options`).then((response) => response.json()).catch(() => ({ roblox: false }));
    try {
      if (!(await loadMe())) await signIn();
    } catch (error) {
      return show(message(error.message, 'error'));
    }
    render();
    checkMilestones();
  })();
}

