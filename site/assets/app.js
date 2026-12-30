// Game Stats: pages, the API client (sign-in, ETags, polling) and the shell (the rail of games, page tabs, range,
// theme). Everything shown comes from the collector (collector/), which mirrors each game's Spotlight Admin stats.

import { format, h, timeAgo, utcTime } from './format.js';
import { sparkline } from './charts.js';
import { renderWidgets, figures } from './widgets.js';
import { engagedCard, milestoneRow } from './milestones.js';
import { celebrateNew } from './celebrate.js';
import { eventTag } from './upcoming.js';
import { setGames, gameMark, gameLabel, joinLink, shortName, nameOf, devMark, drawRail, masthead } from './games.js';
import { iconsPage, iconsBusy } from './icons.js';
import { openCalendar, openLast, dayText, dayOfText, rangeText, lastText } from './calendar.js';
import { board } from './board.js';
import { buildBricks } from './bricks.js';
import { earningsBlock } from './earnings.js';
import { startUpdates, updatesBefore, hearUpdate, lookForPages } from './update.js';
import { panel, stackPanel, sortTable, notice } from './ui.js';
import { setupPage, setupBusy, leaveSetup } from './setup.js';
import { live, setFiles } from './live.js';
import { startChat } from './chat.js';
import { plansPage, newPlan } from './plan.js';
import { openBoard } from './canvas.js';
import { createTrends, addToPlan, draggable } from './trends.js';
import { iconButton } from './planui.js';
import { APP, HOME, SAVED, isOffline, appPass, renewPass, pathOf, earningsPath, warm, warmOnHover, tellPhone } from './native.js';

window.statsStarted?.(); // every file is here (boot.js)

const API = String(window.STATS_API || '').replace(/\/$/, '');
const PAGES = { overview: 'Overview', funnels: 'Funnels', money: 'Money', home: 'Roblox Home', ads: 'Ads', audience: 'Audience', live: 'Live', icons: 'Icons', feedback: 'Feedback', plans: 'Plans', trends: 'Trends', people: 'People', ai: 'AI', setup: 'Add a game' };
const REFRESH = { overview: 60, funnels: 60, money: 30, home: 300, ads: 60, audience: 300, live: 15, icons: 30, feedback: 120, plans: 60, trends: 300, people: 120, ai: 5, setup: 10 }; // seconds
const RANGES = ['24h', '7d', '30d', 'update', 'dates', 'last']; // 'update': since each game's latest update; 'dates', 'last': picked
const RANGED = ['overview', 'funnels', 'money']; // pages the range applies to: Home, Ads and Audience have their own windows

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
  games: [], // the main list, from the all-games overview
  cached: [], // games put away: only listed under Cached
  dev: [], // dev places: listed under their main game (devOf), never counted
  friends: [], // the owner's friends' games: only listed under Friends' games
  loaded: false,
  online: null, // everyone playing now, over the main list
  feedbackFilter: { sentiment: '', status: '', search: '' },
};

const content = document.getElementById('content');
const connection = document.getElementById('connection');
const connectionPhone = document.getElementById('connection-phone');

// --- Sign-in and the API ---
// Roblox sign-in leaves an HttpOnly cookie (sent with every request); the owner's secret gives a token kept in
// sessionStorage (this tab only) and sent as a Bearer header. ETags: unchanged views aren't sent again.
const TIMEOUT = 30000; // ms: a request that hangs is tried again
const cache = new Map(); // path -> { etag, data }
let savedWillDo = false; // in the app, while a page is being opened: its last numbers now, newer ones when they're here (native.js)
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
  no_invite: "Only invited people can sign in right now. Ask the owner for an invite link.",
  blocked: "This Roblox account was removed from the dashboard. Only the owner can let it back in.",
  invite_used: 'That invite link has already been used. Ask for a new one.',
  invite_expired: 'That invite link has expired. Ask for a new one.',
  invite_revoked: 'That invite link was cancelled. Ask for a new one.',
  failed: "Roblox sign-in didn't work. Try again in a minute.",
  busy: 'Too many tries. Wait 15 minutes.',
};

const authHeaders = () => (sessionStorage.getItem('session') ? { Authorization: `Bearer ${sessionStorage.getItem('session')}` } : {});

async function loadMe({ saved = false } = {}) {
  const response = await fetch(`${API}/v1/me`, { headers: { ...authHeaders(), ...(saved ? SAVED : {}) }, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) }).catch(() => null);
  if (!response || response.status >= 500) throw new Error("Can't reach the collector. Is the Mac on?");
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
    document.getElementById('sign-in-note').textContent = "Sign in with Roblox, then add your games.";
  }
  roblox.hidden = !options.roblox;
  if (APP) {
    // The app signs in through the person's own browser, and says when they're back (heard, below)
    secretBox.hidden = true;
    updatesBefore(dialog.querySelector('.legal'));
    roblox.onclick = async (event) => {
      event.preventDefault();
      error.hidden = true;
      try {
        await APP.call('sign-in');
        document.getElementById('sign-in-note').textContent = 'Finish signing in in your browser, then come back here.';
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
      }
    };
  }
  roblox.href = `${API}/auth/roblox${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`;
  secretBox.open = !options.roblox;
  if (!options.roblox) document.getElementById('sign-in-note').textContent = 'Use your dashboard secret to view your Roblox game stats.';
  if (authError) {
    error.textContent = AUTH_ERRORS[authError] || 'Sign-in failed. Try again.';
    error.hidden = false;
  }
  buildBricks(document.getElementById('bricks'));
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
  if (savedWillDo) Object.assign(headers, SAVED);
  let response;
  try {
    response = await fetch(`${API}${path}`, { headers, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) });
    if (isOffline(response)) throw new Error('offline');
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
    setConnection('ok');
    return { data: cached.data, changed: false };
  }
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `The collector answered ${response.status}.`);
  const data = await response.json().catch(() => { throw new Error("The collector's answer was cut off."); });
  if (response.headers.get('ETag')) cache.set(path, { etag: response.headers.get('ETag'), data });
  setConnection('ok');
  return { data, changed: true };
}

async function apiPost(path, body) {
  const response = await fetch(`${API}${path}`, { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `The collector answered ${response.status}.`);
  return data;
}

// One status line for both: are we connected, and how fresh are the numbers
let offline = null; // the reason, while it is
let lastAt = null;
function setConnection(kind, text = '') {
  offline = kind === 'error' ? text : null;
  drawStatus();
}
function setAsOf(at) {
  lastAt = at;
  drawStatus();
}
function drawStatus() {
  const dot = () => h('span', { class: `dot ${offline ? 'error' : lastAt ? 'ok' : 'pending'}` });
  connection.replaceChildren(dot(), offline ? `${offline}.${lastAt ? ' Showing the last numbers.' : ''}` : lastAt ? `Updated ${utcTime(lastAt)}` : 'Connecting…');
  connection.title = lastAt ? `Built ${timeAgo(lastAt)}. Days and hours are UTC, like the in-game panel.` : '';
  connectionPhone.replaceChildren(dot(), offline ? 'Offline' : lastAt ? utcTime(lastAt).replace(' UTC', '') : '');
  connectionPhone.title = connection.textContent;
  for (const node of [connection, connectionPhone]) node.classList.toggle('offline', Boolean(offline));
}

// --- Shell ---
function readHash() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const params = new URLSearchParams(query);
  state.page = PAGES[path] ? path : 'overview';
  state.game = params.get('game') || 'all';
  state.board = state.page === 'plans' ? params.get('board') : null;
  // An invite to a board: kept while they sign in with Roblox, which comes back to the front page
  if (state.page === 'plans' && params.get('join')) { sessionStorage.setItem('join', params.get('join')); history.replaceState(null, '', `${location.pathname}#/plans`); }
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

// The range in words, over what it applies to
function rangeWords() {
  if (state.range === 'dates' && state.dates) return rangeText(dayOfText(state.dates.from), dayOfText(state.dates.to));
  if (state.range === 'last' && state.last) return `Last ${lastText(state.last)}`;
  return { '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days', update: state.game === 'all' ? "Since each game's update" : 'Since the update' }[state.range] || 'Last 7 days';
}

// What the all-games overview says about the games: the rail, the names and the icons all come from it
function takeGames(data) {
  state.games = data.games;
  state.cached = data.cached || [];
  state.dev = data.dev || [];
  state.friends = data.friends || [];
  state.online = data.kpis.online;
  state.loaded = true;
  setGames([...state.dev, ...state.games, ...state.cached, ...state.friends]); // (a dev place can have its main game's name: that one's first by name)
  syncShell();
}

// The rail's players, titles and icons stay fresh on the pages that don't load every game
setInterval(async () => {
  if (!me || document.hidden || (state.game === 'all' && ['overview', 'live'].includes(state.page))) return;
  try {
    const { data, changed } = await api('/v1/overview?range=24h');
    if (changed) takeGames(data);
  } catch {
    // offline or signed out: the next try, or the page itself, says so
  }
}, 60 * 1000);

// The dialog the date and "Last ..." pickers open in
const picker = document.body.appendChild(h('dialog', { id: 'picker' }));
// The page is drawn again under it, so the range button that opened it takes the focus back once it's on the page
let refocusRange = false;
picker.addEventListener('close', () => { refocusRange = !content.contains(document.activeElement); });

// One rail: beside the page on a wide screen, in a dialog (focus kept inside, Escape closes) on a phone
const drawer = document.getElementById('drawer');
const rail = document.getElementById('rail');
const app = document.querySelector('.app');
const narrow = matchMedia('(max-width: 860px)');
function placeRail() {
  if (drawer.open) drawer.close();
  if (narrow.matches) drawer.append(rail);
  else app.prepend(rail);
}
placeRail();
narrow.addEventListener('change', placeRail);
const openRail = document.getElementById('open-rail');
openRail.addEventListener('click', () => drawer.showModal());
document.getElementById('close-rail').addEventListener('click', () => drawer.close());
drawer.addEventListener('click', (event) => {
  if (event.target === drawer || event.target.closest('a')) drawer.close();
});

// The page tabs. On a phone they're the bar at the bottom: four of them, the rest behind More.
const pages = document.getElementById('pages');
const more = document.getElementById('more-pages');
function openMore(open) {
  pages.classList.toggle('open', open);
  more.setAttribute('aria-expanded', String(open));
}
more.addEventListener('click', () => openMore(!pages.classList.contains('open')));
document.addEventListener('click', (event) => { if (!pages.contains(event.target)) openMore(false); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && pages.classList.contains('open')) { openMore(false); more.focus(); } });

const withGame = (page, id = state.game) => `#/${page}${id !== 'all' ? `?game=${encodeURIComponent(id)}` : ''}`;
const isOwner = () => me?.role === 'owner';
// People and Setup aren't about one game
const aboutGames = () => !['people', 'ai', 'setup'].includes(state.page);
// Roblox Home, Ads, Audience and Icons come from the owner's own Roblox access, so friends' games don't have them
const OWN_PAGES = ['audience', 'home', 'ads', 'icons'];
function hasPage(page, game = gameById(state.game)) {
  if (!OWN_PAGES.includes(page)) return true;
  if (game) return !game.friend;
  return isOwner() || !state.loaded || state.games.some((entry) => !entry.friend) || state.cached.length > 0 || state.dev.length > 0;
}

// The page in view, for another game ('all' = every game)
const samePage = (id) => withGame(aboutGames() && hasPage(state.page, gameById(id)) ? state.page : 'overview', id);

function syncShell() {
  const game = gameById(state.game);
  document.title = `${state.board ? `${live.state?.boards.find((board) => board.id === state.board)?.title || 'Plan'} | ` : game && aboutGames() ? `${nameOf(game)}, ` : ''}${PAGES[state.page]} | Game Stats`;
  chat?.retitle();
  // In a game's pages everything takes its colour
  if (game && aboutGames()) document.documentElement.dataset.slot = String(game.slot || 1);
  else delete document.documentElement.dataset.slot;
  for (const link of pages.querySelectorAll('a[data-page]')) {
    const page = link.dataset.page;
    link.href = withGame(page);
    link.hidden = !hasPage(page);
    if (page === state.page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  pages.querySelector('[data-page="people"]').hidden = !isOwner();
  pages.querySelector('[data-page="ai"]').hidden = !isOwner();
  const later = pages.querySelector('.later[aria-current]');
  more.classList.toggle('current', Boolean(later));
  more.querySelector('span').textContent = later ? PAGES[state.page] : 'More';
  document.getElementById('who').textContent = me ? me.name : '';
  document.getElementById('who').title = me?.username ? `@${me.username}` : '';
  drawRail(document.getElementById('rail-games'), {
    games: state.games, cached: state.cached, dev: state.dev, friends: state.friends, current: aboutGames() ? state.game : null, adding: state.page === 'setup', total: state.online,
    link: samePage,
    bringOut: isOwner() ? (cachedGame) => setCached(cachedGame, false) : null,
  });
  openRail.replaceChildren(...(game && aboutGames()
    ? [gameMark(game, 32), h('span', {}, nameOf(game))]
    : [h('span', { class: 'all-mark', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')), h('span', {}, 'All games')]),
  h('span', { class: 'phone-count' }, format((game && aboutGames() ? game.online : state.online) ?? null, 'int')));
  tellPhone({ page: state.page, game: aboutGames() ? state.game : 'all', board: Boolean(state.board), pages: me ? [...pages.querySelectorAll('a[data-page]')].filter((link) => !link.hidden).map((link) => link.dataset.page) : [], theme: localStorage.getItem('theme') || 'system' });
  openRail.setAttribute('aria-label', `Choose a game. Now: ${game ? nameOf(game) : 'all games'}`);
}

// --- The range: one group of buttons that lives in the page bar of whichever page is up ---
const rangeGroup = h('div', { class: 'segmented range', role: 'group', 'aria-label': 'Range' },
  [['24h', '24h', 'Last 24 hours'], ['7d', '7d', 'Last 7 days'], ['30d', '30d', 'Last 30 days'], ['update', 'Update', "Since each game's latest update"], ['dates', 'Dates', 'Pick days from the calendar'], ['last', 'Last…', 'Any stretch of time up to now']]
    .map(([range, label, title]) => h('button', { type: 'button', 'data-range': range, title }, label)));
function syncRange() {
  for (const button of rangeGroup.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.range === state.range));
  // The picked ranges' buttons say what's picked
  rangeGroup.querySelector('[data-range="dates"]').textContent = state.range === 'dates' && state.dates ? rangeText(dayOfText(state.dates.from), dayOfText(state.dates.to)) : 'Dates';
  rangeGroup.querySelector('[data-range="last"]').textContent = state.range === 'last' && state.last ? `Last ${lastText(state.last)}` : 'Last…';
}

// The line over a page's contents: what it is, and the range when it has one
function pageBar(title, { level = 'h1', note = null } = {}) {
  const ranged = RANGED.includes(state.page);
  if (ranged) syncRange();
  return h('div', { class: 'page-bar' }, h('div', {}, h(level, {}, title), note ? h('p', { class: 'note' }, note) : null), ranged ? rangeGroup : null);
}

// --- One game: its masthead, joining it, and the cache ---
// Join game is on every page of a game (also the J key)
document.addEventListener('keydown', (event) => {
  if (event.key?.toLowerCase() !== 'j' || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
  if (document.querySelector('dialog[open]') || event.target.closest?.('input, select, textarea, [contenteditable]')) return;
  content.querySelector('.join-game')?.click();
});

const isCached = (game) => state.cached.some((entry) => entry.id === game.id);
const isFriends = (game) => state.friends.some((entry) => entry.id === game.id);

// Moves a game into the cache or back into the main list, for everyone and for good (the collector keeps it).
// The collector rebuilds every page before it answers, which takes a few seconds: until then the notice says so.
let moving = false;
async function setCached(game, cached) {
  if (moving) return;
  moving = true;
  if (drawer.open) drawer.close(); // the notice, with its Undo, is under it
  notice(cached ? `Moving ${shortName(game.name)} to the cache…` : `Bringing ${shortName(game.name)} out of the cache…`, { stay: true });
  try {
    await apiPost('/v1/admin/games/cached', { game: game.id, cached });
    cache.clear(); // every all-games page changes with it
    takeGames((await api(`/v1/overview?${rangeQuery()}`)).data);
  } catch (error) {
    return notice(error.message);
  } finally {
    moving = false;
  }
  notice(cached ? `${shortName(game.name)} is in the cache now` : `${shortName(game.name)} is back in the main list`,
    { label: 'Undo', run: () => setCached(game, !cached) });
  render({ quiet: true, fresh: true });
}

// Under a dev place's name which game it's of, and under a main game's its dev place: the same page of the other one
function devLine(game) {
  const link = (other, name) => h('a', { href: samePage(other.id) }, name);
  if (game.dev) {
    const main = game.devOf ? gameById(game.devOf) : null;
    return h('p', { class: 'mast-dev' }, devMark(), main ? ['Dev place of ', link(main, shortName(main.name))] : 'Dev place');
  }
  const places = state.dev.filter((place) => place.devOf === game.id);
  return places.length ? h('p', { class: 'mast-dev' }, places.length > 1 ? 'Dev places: ' : 'Dev place: ', places.flatMap((place, index) => [index ? ', ' : null, link(place, nameOf(place))])) : null;
}

function gameHead(game, status = game.status, options = {}) {
  const cached = isCached(game), friends = isFriends(game);
  return masthead(game, status, {
    ...options,
    relation: devLine(game),
    actions: [
      h('button', { class: 'button', type: 'button', onclick: () => newPlan(planning, game.id) }, 'Plan an update'),
      game.place ? h('a', { class: 'button join-game', href: joinLink(game.place), title: `Join ${game.name} in Roblox (J)` }, 'Join game') : null,
      cached ? h('span', { class: 'mast-cached', title: 'Kept out of the main list, the totals and every all-games page. Its stats are still collected.' }, 'Cached') : null,
      friends ? h('span', { class: 'mast-cached', title: 'Kept out of your list, your totals and every all-games page. Whoever added it sees it as a game of their own.' }, "Friend's game") : null,
      isOwner() && !friends && !game.dev ? h('button', {
        class: 'button', type: 'button', onclick: () => setCached(game, !cached),
        title: cached ? 'Show it in the main list and count it in the totals again' : 'Take it out of the main list and the totals. Its stats are still collected, and you find it under Cached.',
      }, cached ? 'Bring out of cache' : 'Move to cache') : null,
    ].filter(Boolean),
  });
}

const gameColor = (game) => `var(--game-${game.slot || 1})`;
const gameById = (id) => state.games.find((game) => game.id === id) || state.cached.find((game) => game.id === id) || state.dev.find((game) => game.id === id) || state.friends.find((game) => game.id === id) || null;

// Puts nodes on the page (null ones skipped: replaceChildren would print "null"). The range buttons keep the focus.
function show(...nodes) {
  const focused = rangeGroup.contains(document.activeElement) ? document.activeElement : null;
  content.replaceChildren(...nodes.flat().filter((node) => node !== null && node !== undefined && node !== false));
  if (focused && content.contains(focused)) focused.focus({ preventScroll: true });
  else if (refocusRange && content.contains(rangeGroup)) rangeGroup.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  if (content.contains(rangeGroup)) refocusRange = false;
}

function message(text, tone = '') {
  return panel(null, h('p', { class: `note ${tone}` }, text));
}

function skeleton() {
  return [h('div', { class: 'skeleton tall' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })];
}

// --- Pages ---
const coverageNote = (coverage) => (coverage.reporting < coverage.total
  ? `${coverage.reporting} of ${coverage.total} games are reporting, so totals only have those.` : null);

async function overviewAll(quiet, token) {
  const { data, changed } = await api(`/v1/overview?${rangeQuery()}`);
  if (token !== renderToken || (quiet && !changed)) return;
  takeGames(data);
  setAsOf(data.at);
  if (!data.games.length) return show(noMainGames());
  const k = data.kpis;
  show(
    h('h1', { class: 'sr-only' }, 'Overview of every game'),
    board({ online: data.online, games: data.games, now: k.online }),
    pageBar(rangeWords(), { level: 'h2', note: [coverageNote(data.coverage), state.range === 'update' ? 'Each game counts from its own latest update, against the same time just before it.' : null].filter(Boolean).join(' ') || null }),
    figures([
      { label: 'Players', value: format(k.playersSummed, 'int'), title: 'Each game counts its players once; a person in two games counts twice' },
      { label: 'New players', value: format(k.newPlayers, 'int') },
      { label: 'Average session', value: format(k.avgSession, 'dur') },
      { label: 'Robux spent', value: format(k.robux, 'robux'), title: 'Robux players spent (you keep about 70%)' },
      { label: 'Payer conversion', value: format(k.conversion, 'pct'), title: 'Paying player-days ÷ player-days' },
      { label: 'D1 retention', value: format(k.d1, 'pct'), title: 'New players back the next day, of the days old enough to know' },
    ]),
    gamesTable(data.games), engagedCard(data.engaged, engagedContext()), recentMilestones(data.milestones));
}

function noMainGames() {
  return message(state.cached.length
    ? 'Every game is in the cache. Open one under Cached in the list of games, or bring it out to see it here.'
    : state.dev.length ? 'Only a dev place so far. Open it in the list of games.'
    : isOwner() ? 'No games yet. Add one to collector/games.json and restart the collector.' : 'No games yet.');
}

// The latest milestones of every game (each game's Overview has them all, and what's next)
function recentMilestones(items) {
  if (!items) return null;
  return panel('Milestones', h('p', { class: 'card-sub' }, "The latest of every game. A game's own Overview shows what's next."),
    items.length
      ? h('ul', { class: 'milestone-list' }, items.map((item) => milestoneRow(item, { withGame: true })))
      : h('p', { class: 'note' }, 'Nothing yet. The first sale and 100 playing at once get a party.'));
}

// Roblox's highly engaged players, copied in by the owner: saved, then the page again (and its party, if any)
function engagedContext() {
  return {
    owner: isOwner(),
    saveEngaged: async (body) => {
      await apiPost('/v1/admin/engaged', body);
      for (const key of [...cache.keys()]) if (key.startsWith('/v1/overview') || key.startsWith(`/v1/games/${encodeURIComponent(body.game)}/overview`)) cache.delete(key);
      render({ quiet: true });
      checkMilestones();
    },
  };
}

// A row of a table that goes to a game's page
const rowLink = (page, game) => ({
  class: 'row-link', tabindex: '0',
  onclick: (event) => { if (!event.target.closest('a, button')) go(page, game.id); },
  onkeydown: (event) => { if (event.key === 'Enter' && event.target === event.currentTarget) go(page, game.id); },
});
const gameLink = (page, game, size) => h('a', { class: 'game-link', href: withGame(page, game.id), tabindex: '-1' }, gameLabel(game, size));

const gamesSort = { key: 'players', descending: true };
function gamesTable(games) {
  const column = (key, name, kind, title) => ({ key, name, title, value: (game) => game[key], cell: (game) => format(game[key], kind) });
  return stackPanel('Games', sortTable([
    { key: 'name', name: 'Game', text: true, value: (game) => shortName(game.name), cell: (game) => gameLink('overview', game, 28) },
    column('players', 'Players', 'int'), column('newPlayers', 'New', 'int'), column('avgSession', 'Average session', 'dur'),
    column('robux', 'Robux', 'robux'), column('d1', 'D1', 'pct', 'New players back the next day'),
    { ...column('daysLive', 'Days live', 'int'), cell: (game) => h('span', { title: game.released !== null ? `Released ${dayText(game.released)} (UTC)` : 'Not released yet' }, format(game.daysLive, 'int')) },
    { key: 'event', name: 'Next event', title: "When it starts, and whether its update is on every server", value: (game) => game.events?.next?.start ?? null, cell: (game) => eventTag(game, { button: true }) || '—' },
    { key: 'spark', name: 'Players each day', sortable: false, cell: (game) => (game.spark.length > 1 ? sparkline(game.spark, gameColor(game)) : '') },
    ...(state.range === 'update' ? [{
      key: 'since', name: 'Since', value: (game) => game.since?.at ?? null,
      cell: (game) => h('span', { title: game.since ? `${game.since.text} went live ${new Date(game.since.at * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'No update recorded yet: the last 30 days' }, game.since ? `${game.since.text}, ${timeAgo(game.since.at)}` : '—'),
    }] : []),
  ], games, gamesSort, (game) => rowLink('overview', game)));
}

// The range's numbers and trends come before what's true for all time
const OVERVIEW_ORDER = { Text: 0, Tiles: 1, Line: 2, Engaged: 3 };
const overviewOrder = (widget) => OVERVIEW_ORDER[widget.Type] ?? 4;

// What the sales are worth (earnings.js), over the rest of the Money page: whether there's anything new in it, and
// drawing it. Without it the rest of the page is still there.
let earnSettings = null; // this person's currency and taxes
async function earnings(quiet) {
  try {
    const [{ data, changed }, settings] = await Promise.all([api(earningsPath(state.game)), quiet && earnSettings ? null : api('/v1/earnings/settings')]);
    if (settings) earnSettings = settings.data;
    return {
      changed: changed || Boolean(settings?.changed),
      draw: (multi) => earningsBlock({
        data, multi, settings: earnSettings, title: h(multi ? 'h1' : 'h2', {}, PAGES.money),
        save: async (change) => { earnSettings = await apiPost('/v1/earnings/settings', change); return earnSettings; },
      }),
    };
  } catch {
    return { changed: false, draw: () => null };
  }
}

async function gamePage(tab, withRange, quiet, token) {
  const game = gameById(state.game);
  const path = `/v1/games/${encodeURIComponent(state.game)}/${tab}${withRange ? `?${rangeQuery()}` : ''}`;
  const [{ data, changed }, earned] = await Promise.all([api(path), tab === 'money' ? earnings(quiet) : null]);
  if (token !== renderToken || (quiet && !changed && !earned?.changed)) return;
  setAsOf(data.at);
  const overview = tab === 'overview';
  const head = gameHead({ ...game, ...data.game, slot: data.game.slot || game?.slot }, data.status,
    { tall: overview, launch: overview ? data.widgets.find((widget) => widget.Type === 'Launch') : null });
  const body = h('div', { class: 'widget-stack' });
  const widgets = overview ? [...data.widgets].sort((a, b) => overviewOrder(a) - overviewOrder(b)) : data.widgets;
  renderWidgets(widgets, body, {
    ...engagedContext(),
    ...adControls(),
    owner: isOwner(),
    // A player's details on the Live page (only kept while they're online)
    loadPlayer: async (gameId, userId) => (await api(`/v1/games/${encodeURIComponent(gameId)}/players/${encodeURIComponent(userId)}`)).data,
    // Roblox's benchmarks, copied in by the owner: saved, then the page again with them
    saveBenchmarks: async (benchmarks) => {
      await apiPost('/v1/admin/benchmarks', benchmarks);
      for (const key of [...cache.keys()]) if (key.startsWith(`/v1/games/${encodeURIComponent(benchmarks.game)}/overview`)) cache.delete(key);
      render({ quiet: true });
    },
  });
  show(head, earned?.draw(false), pageBar(overview ? rangeWords() : tab === 'money' ? 'What sells' : PAGES[tab], { level: 'h2', note: withRange && !overview ? rangeWords() : null }), body);
}

// Funnels and icons are per game: which one?
function pickGame(page) {
  const ready = state.games.filter((game) => page === 'icons' || (game.status.state !== 'unconfigured' && game.status.state !== 'empty'));
  show(pageBar(PAGES[page], { note: `Each game has its own ${PAGES[page].toLowerCase()}. Pick one.` }),
    ready.length
      ? panel(null, h('div', { class: 'game-choices' }, ready.map((game) => h('a', { href: withGame(page, game.id) }, gameMark(game, 48), h('span', {}, shortName(game.name))))))
      : state.games.length ? message('No game is reporting stats yet.') : noMainGames());
}

// Money across every game (each game's own page says why for its suggestions)
async function moneyAll(quiet, token) {
  const [{ data, changed }, earned] = await Promise.all([api(`/v1/money?${rangeQuery()}`), earnings(quiet)]);
  if (token !== renderToken || (quiet && !changed && !earned.changed)) return;
  setAsOf(data.at);
  const body = h('div', { class: 'widget-stack' });
  renderWidgets(data.widgets, body);
  show(earned.draw(true), pageBar('What sells', { level: 'h2', note: [`${rangeWords()}, all games.`, coverageNote(data.coverage)].filter(Boolean).join(' ') }), body);
}

function adControls() {
  if (!isOwner() || state.page !== 'ads') return {};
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
  show(pageBar(PAGES[page], { note: 'All games' }), body);
}

const liveSort = { key: 'online', descending: true };
async function liveAll(quiet, token) {
  const { data, changed } = await api('/v1/overview?range=24h');
  if (token !== renderToken || (quiet && !changed)) return;
  takeGames(data);
  setAsOf(data.at);
  const rows = data.games.filter((game) => game.status.state !== 'unconfigured');
  if (!rows.length) return show(pageBar(PAGES.live), noMainGames());
  const sum = (key) => (rows.some((game) => Number.isFinite(game[key])) ? rows.reduce((total, game) => total + (game[key] || 0), 0) : null);
  const top = Math.max(1, ...rows.map((game) => game.online || 0));
  const count = (key, name, title) => ({ key, name, title, value: (game) => game[key], cell: (game) => format(game[key], 'int') });
  const table = stackPanel('Right now', sortTable([
    { key: 'name', name: 'Game', text: true, value: (game) => shortName(game.name), cell: (game) => h('span', { class: 'live-game' }, gameLink('live', game, 40), game.status.state !== 'ok' ? h('span', { class: 'status', title: game.status.detail || '' }, h('span', { class: `dot ${game.status.state}` }), game.status.label) : null) },
    { key: 'online', name: 'Playing now', value: (game) => game.online, cell: (game) => h('span', { class: 'live-now' }, h('span', { class: 'live-bar', 'aria-hidden': 'true' }, h('i', { style: `width:${((game.online || 0) / top) * 100}%;background:${gameColor(game)}` })), h('strong', {}, format(game.online, 'int'))) },
    count('servers', 'Servers'), count('returning', 'Returning', 'Players online now who played before'),
    count('away', 'Away', "AFK (no input for 2+ minutes) or tabbed out; — for a game whose Spotlight Admin doesn't send it yet"),
  ], rows, liveSort, (game) => rowLink('live', game)));
  table.classList.add('live-table');
  show(pageBar(PAGES.live, { note: 'All games, read every 15 seconds.' }),
    figures([
      { label: 'Playing now', value: format(data.kpis.online, 'int') },
      { label: 'Servers', value: format(sum('servers'), 'int') },
      { label: 'Returning players', value: format(sum('returning'), 'int'), title: 'Players online now who played before' },
      { label: 'Away', value: format(sum('away'), 'int'), title: 'AFK (no input for 2+ minutes) or tabbed out' },
    ]), table);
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
  show(gameHead(game), pageBar(PAGES.icons, { level: 'h2' }), h('div', { class: 'widget-stack' }, parts));
}

async function feedbackPage(quiet, token) {
  const { data, changed } = await api(state.game === 'all' ? '/v1/feedback' : `/v1/games/${encodeURIComponent(state.game)}/feedback`);
  if (token !== renderToken || (quiet && !changed)) return;
  setAsOf(Math.floor(Date.now() / 1000));
  const filter = state.feedbackFilter;
  const list = h('div', { class: 'feedback-list' });
  const game = gameById(state.game);
  const inView = data.items.filter((item) => (game ? item.game === game.id : !item.cached));
  const draw = () => {
    const words = filter.search.trim().toLowerCase();
    const items = inView.filter((item) =>
      (!filter.sentiment || item.sentiment === filter.sentiment)
      && (!filter.status || item.status === filter.status)
      && (!words || `${item.text} ${item.name} ${item.displayName} ${item.tags.join(' ')}`.toLowerCase().includes(words)));
    list.replaceChildren(...(items.length ? items.slice(0, 200).map((item) => {
      const from = gameById(item.game);
      const card = { kind: 'note', text: `“${item.text}”\n${item.displayName || item.name}, a player`, color: 'orange', size: 's', w: 240, h: 150, name: 'this feedback' };
      return h('article', { class: 'feedback', ...draggable(card) },
        h('div', { class: 'feedback-top' }, h('p', { class: 'feedback-text' }, item.text), // text only: never rendered as HTML
          iconButton('plus', 'Add to a plan', (event) => addToPlan(event.currentTarget, card))),
        h('div', { class: 'feedback-about' },
          game ? null : gameLabel(from || { name: item.gameName }, 18),
          h('strong', { title: `@${item.name}` }, item.displayName || item.name),
          h('time', { datetime: new Date(item.at * 1000).toISOString(), title: new Date(item.at * 1000).toUTCString() }, timeAgo(item.at)),
          [item.sentiment, item.platform, ...item.tags].filter(Boolean).map((tag) => h('span', { class: 'tag' }, tag)),
          item.status ? h('span', { class: 'tag' }, item.resolvedBy ? `${item.status} by ${item.resolvedBy}` : item.status) : null));
    }) : [h('p', { class: 'note' }, inView.length ? 'No feedback matches.' : 'No feedback yet.')]));
  };
  const select = (key, label, values) => h('select', { class: 'select', 'aria-label': label, onchange: (event) => { filter[key] = event.target.value; draw(); } },
    h('option', { value: '' }, label), values.map((value) => h('option', { value, selected: filter[key] === value ? true : null }, value)));
  const unique = (field) => [...new Set(inView.map((item) => item[field]).filter(Boolean))].sort();
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search text, player or tag', value: filter.search, oninput: (event) => { filter.search = event.target.value; draw(); } });
  show(
    game ? gameHead(game) : null,
    pageBar(PAGES.feedback, { level: game ? 'h2' : 'h1', note: game ? null : 'All games' }),
    panel(null, h('div', { class: 'filters feedback-filters' }, search, select('sentiment', 'Any sentiment', unique('sentiment')), select('status', 'Any status', unique('status'))),
      data.games.length ? null : h('p', { class: 'note' }, 'No game has a feedback source set up yet (games.json "feedback").'),
      list));
  draw();
}

// Adding games of one's own (setup.js). It draws itself again after everything done on it.
async function addGames(quiet, token) {
  if (quiet && setupBusy()) return;
  const { data } = await api('/v1/setup');
  if (token !== renderToken) return;
  setAsOf(data.at);
  const draw = () => {
    if (token !== renderToken) return;
    // Opened and typed-in parts stay as they are
    const open = content.querySelector('.setup-more')?.open;
    const typing = document.activeElement?.getAttribute?.('aria-label');
    show(pageBar(PAGES.setup), setupPage({ data, api, post: apiPost, rerender: draw, reload: async () => {
      cache.delete('/v1/setup/choices');
      await loadMe();
      state.loaded = false; // the list of games may have changed
      if (state.page === 'setup') await render({ quiet: true });
    } }));
    if (open) content.querySelector('.setup-more')?.setAttribute('open', '');
    if (typing === 'Game link') content.querySelector('[aria-label="Game link"]')?.focus();
  };
  draw();
}

// The owner's People page: who may sign in, who's in, which games they see and the games they added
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
      const viaRoblox = member.shared.includes(game.id), added = member.added.includes(game.id);
      const box = h('input', { type: 'checkbox', value: game.id, checked: viaRoblox || added || member.granted.includes(game.id), disabled: viaRoblox || added });
      return h('label', { class: 'game-pick', title: viaRoblox ? 'Shared by their Roblox account at sign-in' : added ? 'They added this game' : null }, box, ` ${game.name}`,
        added ? h('span', { class: 'muted' }, ' (theirs)') : game.friend ? h('span', { class: 'muted' }, ` (${game.addedBy || 'a friend'}'s)`) : viaRoblox ? h('span', { class: 'muted' }, ' (Roblox)') : null);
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
  // Whether they may change their games' live icons: saved as soon as it's ticked
  const iconSwitch = (member) => {
    const box = h('input', { type: 'checkbox', checked: member.icons, 'aria-label': `${member.displayName || member.username || member.id} can change icons` });
    box.addEventListener('change', async () => {
      box.disabled = true;
      try {
        await apiPost('/v1/admin/members/icons', { id: member.id, allowed: box.checked });
        cache.delete('/v1/admin/people');
      } catch (error) {
        box.checked = !box.checked;
        alert(error.message);
      }
      box.disabled = false;
    });
    return h('label', { class: 'game-pick', title: "Lets them schedule and replace these games' live icons on Roblox" }, box, ' Can change');
  };
  const members = data.members.length
    ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Name', 'Role', 'Games they see', 'Game icons', 'Last sign-in', ''].map((name) => h('th', {}, name)))),
      h('tbody', {}, data.members.map((member) => h('tr', {},
        h('td', {}, member.displayName || member.username || member.id, member.username ? h('span', { class: 'muted' }, ` @${member.username}`) : null),
        h('td', {}, roleLabel(member.role)),
        h('td', {}, member.role === 'owner' ? 'Every game' : gamePicker(member)),
        h('td', {}, member.role === 'owner' ? 'Can change' : iconSwitch(member)),
        h('td', {}, when(member.lastLogin)),
        h('td', { class: 'n' }, String(member.id) === String(me.id) ? '' : (() => {
          const button = h('button', { class: 'button small danger', type: 'button' }, 'Remove');
          button.addEventListener('click', () => act(button, '/v1/admin/members/remove', { id: member.id }, `Remove ${member.displayName || member.username}? They're signed out at once and can't sign in again until you let them. Games they added stop sending stats.`));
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

  // Anyone, or only invited people
  const openBox = h('input', { type: 'checkbox', checked: data.open, disabled: me.roblox ? null : true });
  openBox.addEventListener('change', () => act(openBox, '/v1/admin/open', { open: openBox.checked }));
  const blocked = data.blocked.length ? h('div', { class: 'game-picks' }, h('p', { class: 'note' }, "Removed, and can't sign in again:"), data.blocked.map((person) => {
    const button = h('button', { class: 'button small', type: 'button' }, 'Let back in');
    button.addEventListener('click', () => act(button, '/v1/admin/members/let-back', { id: person.id }));
    return h('div', { class: 'game-pick' }, person.name || person.id, button);
  })) : null;
  const friends = data.allGames.filter((game) => game.friend);
  const added = friends.length ? stackPanel("Friends' games", h('p', { class: 'card-sub' }, 'Games people added themselves. They send their own stats, and never count with yours.'),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Game', 'Added by', ''].map((name) => h('th', {}, name)))),
      h('tbody', {}, friends.map((game) => h('tr', {},
        h('td', {}, h('a', { href: withGame('overview', game.id) }, game.name)), h('td', {}, game.addedBy || h('span', { class: 'muted' }, 'Removed')),
        h('td', { class: 'n' }, (() => {
          const button = h('button', { class: 'button small danger', type: 'button' }, 'Remove');
          button.addEventListener('click', () => { state.loaded = false; act(button, '/v1/setup/remove', { game: game.id }, `Remove ${game.name} and all its stats from the dashboard?`); });
          return button;
        })()))))))) : null;

  show(pageBar(PAGES.people),
    panel('Who can sign in', h('label', { class: 'game-pick' }, openBox, ' Anyone with a Roblox account'),
      h('p', { class: 'note' }, 'They only ever see games they added themselves and the ones you tick for them. Turned off, new people need an invite link; everyone already in stays.'),
      me.roblox ? null : h('p', { class: 'note error' }, "Roblox sign-in isn't set up yet, so nobody can (see the README)."), blocked),
    stackPanel('Who has access', members),
    added,
    data.open ? null : panel('Invite someone', h('p', { class: 'card-sub' }, 'They open the link and sign in with Roblox. Tick games for them above once they have.'), form, result),
    data.open && !data.invites.some((item) => item.state === 'open') ? null : stackPanel('Invite links', invites));
}

// --- AI: what an AI app proposed for a game (collector/src/panel.js). It waits for the owner here, or runs at once: their level decides ---
const CARD_STATES = { running: 'Running…', done: 'Done', rejected: 'Turned down', expired: 'Too late', failed: 'Failed', unknown: "No answer from the game. It may have run: look in the game's log before trying again." };
const SCOPES = { Player: 'one player', Server: 'everyone in one server', Global: 'everyone in every server' };

const LEVELS = [
  ['ask', 'Always ask', 'Every change waits here until you press Run it.'],
  ['important', 'Ask if important', 'Runs at once: anything for you alone, and effects in one server, like weather or speed. Asks first: gifts to other players, announcements, restarts and anything in every server.'],
  ['free', 'Never ask', 'Runs whatever you tell the AI to, also for all players in every server. Only scripts still ask: they can do nearly anything. Custom can change that.'],
  ['custom', 'Custom', 'Each command of each game has a level of its own, and asks until you change it.'],
];

async function aiPage(quiet, token) {
  const { data, changed } = await api('/v1/admin/panel');
  if (token !== renderToken || (quiet && !changed)) return;
  setAsOf(Math.floor(Date.now() / 1000));
  const press = (label, path, card, style = '') => {
    const button = h('button', { class: `button small ${style}`, type: 'button' }, label);
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = '…';
      try {
        await apiPost(path, { id: card.id });
      } catch (error) {
        alert(error.message);
      }
      cache.delete('/v1/admin/panel');
      render();
    });
    return button;
  };
  const values = (run) => Object.values(run.args).join(' ');
  // Which of the two it is, wherever a dev place or its main game comes up
  const games = Object.fromEntries(data.games.map((game) => [game.id, { ...game, dev: game.devOf !== undefined }]));
  const titleOf = (id, name) => (games[id] ? nameOf(games[id]) : name);
  const placed = (id) => {
    const game = games[id];
    if (!game) return null;
    if (game.dev) return games[game.devOf] ? `Dev place of ${titleOf(game.devOf)}` : 'Dev place';
    return data.games.some((other) => other.devOf === id) ? 'The main game, not its dev place' : null;
  };
  const cardView = (card) => panel(titleOf(card.game, card.gameName), placed(card.game) ? h('p', { class: 'note' }, placed(card.game)) : null,
    card.say ? h('p', {}, card.say) : null,
    h('ul', {}, card.runs.map((run) => h('li', {}, h('strong', {}, `${run.title} ${values(run)}`), ` for ${run.scope === 'Player' ? run.target : SCOPES[run.scope]}${run.forSeconds ? `, ${Math.round(run.forSeconds / 60)} min` : ''}`,
      // A script is run as it stands: they can read it first
      run.code ? h('details', { open: card.state === 'waiting' }, h('summary', {}, 'The script'), h('pre', {}, run.code)) : null))),
    card.state === 'waiting'
      ? h('p', {}, press('Run it', '/v1/admin/panel/approve', card), ' ', press('No', '/v1/admin/panel/reject', card, 'danger'))
      : h('p', { class: 'note' }, CARD_STATES[card.state] || card.state, card.results?.length ? `: ${card.results.join(' ')}` : ''),
    h('p', { class: 'note' }, timeAgo(card.at)));
  const waiting = data.cards.filter((card) => card.state === 'waiting'), past = data.cards.filter((card) => card.state !== 'waiting');

  // One level for everything, or Custom: one per command
  const setLevel = (change) => async () => {
    try {
      await apiPost('/v1/admin/panel/level', change);
    } catch (error) {
      alert(error.message);
    }
    cache.delete('/v1/admin/panel');
    render();
  };
  const choice = (label, options, current, change) => h('div', { class: 'segmented wraps', role: 'group', 'aria-label': label }, options.map(([id, name]) => {
    const button = h('button', { type: 'button', 'aria-pressed': String(id === current) }, name);
    button.addEventListener('click', setLevel(change(id)));
    return button;
  }));
  // (each dev place right after its main game)
  const order = data.games.filter((game) => !games[game.devOf]).flatMap((game) => [game.id, ...data.games.filter((place) => place.devOf === game.id).map((place) => place.id)]);
  const custom = data.level !== 'custom' ? null : order.filter((game) => data.commands[game]).map((game) => h('details', { class: `ai-levels${games[game].dev ? ' ai-dev' : ''}`, open: true },
    h('summary', {}, titleOf(game), placed(game) ? h('span', { class: 'note' }, placed(game)) : null),
    data.commands[game].map(({ name, title }) => h('div', { class: 'ai-level' }, h('span', {}, title),
      choice(`${titleOf(game)}, ${title}: what an AI may do`, [['ask', 'Ask'], ['important', 'If important'], ['free', 'Never ask']], data.custom[game]?.[name] || 'ask', (level) => ({ game, command: name, level }))))));

  // The token opens the MCP and nothing else, but it's still a key: shown when asked for
  const connect = h('button', { class: 'button small', type: 'button' }, 'Show how to connect');
  const how = h('div', {});
  connect.addEventListener('click', async () => {
    const { token: key } = await apiPost('/v1/admin/panel/token', {});
    const address = `${APP ? HOME : API || location.origin}/mcp`;
    how.replaceChildren(
      h('p', { class: 'card-sub' }, 'Claude Code, in a terminal:'), h('pre', {}, `claude mcp add --scope user --transport http game-panels ${address} --header "Authorization: Bearer ${key}"`),
      h('p', { class: 'card-sub' }, 'Any other AI app that takes an MCP server over HTTP: this address, with this header.'), h('pre', {}, `${address}\nAuthorization: Bearer ${key}`),
      h('p', { class: 'note' }, "Keep it to yourself. With it an AI can look at your games and change what your level above allows."));
    connect.hidden = true;
  });
  const ready = data.games.filter((game) => game.panel);

  show(pageBar(PAGES.ai),
    waiting.length ? waiting.map(cardView) : panel('Nothing is waiting', h('p', { class: 'note' }, 'When an AI wants to change something in a game, it waits here for you.')),
    past.length ? past.slice(0, 15).map(cardView) : null,
    panel('What a connected AI may do by itself', choice('What a connected AI may do by itself', LEVELS, data.level, (level) => ({ level })),
      h('p', { class: 'note' }, LEVELS.find(([id]) => id === data.level)[2]),
      data.games.some((game) => games[game.id].dev) ? h('p', { class: 'note' }, custom ? "A dev place's levels are its own: changing them never changes its main game's, nor the other way round." : 'This goes for dev places too. To set a dev place apart from its main game, pick Custom.') : null, custom,
      h('p', { class: 'note' }, 'This goes for the chat inside your games too. It never kicks, bans or wipes a player. Scripts ask first at every level, except where you set theirs under Custom.')),
    panel('Connect an AI', connect, how,
      h('p', { class: 'note' }, ready.length ? `Games it can use: ${ready.map((game) => titleOf(game.id)).join(', ')}.` : "No game has the panel's version 2 yet."),
      h('p', { class: 'note' }, 'In a game itself, press Enter and start with ? to ask.')));
}

// --- Rendering and polling ---
let timer = null;
let renderToken = 0;
let placeholders = null;
let opening = false; // a page was asked for and isn't drawn yet
let errorShown = false; // the page is an error message, so the next refresh draws it whatever changed

async function render({ quiet = false, fresh = false } = {}) {
  const token = ++renderToken;
  let failed = false;
  // A refresh that comes while a page is still opening takes over from it, so it has to draw it, changed or not
  if (opening) quiet = false;
  opening = !quiet;
  clearTimeout(timer);
  syncShell();
  savedWillDo = Boolean(APP) && !quiet && !fresh;
  // (in the app a page is nearly always there before anyone would see its placeholders)
  clearTimeout(placeholders);
  if (!quiet && !APP) show(...skeleton());
  else if (!quiet) placeholders = setTimeout(() => { if (token === renderToken) show(...skeleton()); }, 120);
  if (fresh || errorShown) quiet = false; // drawn again whatever changed, without the placeholders
  try {
    // Nothing to see yet: start with adding a game
    const none = me && me.games && !me.games.length;
    if (none && !['setup', 'plans', 'trends'].includes(state.page)) return go('setup', 'all');
    if (!none && !state.loaded) takeGames((await api(`/v1/overview?${rangeQuery()}`)).data);
    if (state.page === 'people') {
      if (!isOwner()) return go('overview');
      return await peoplePage(quiet, token);
    }
    if (state.page === 'ai') {
      if (!isOwner()) return go('overview');
      return await aiPage(quiet, token);
    }
    if (token !== renderToken) return;
    if (state.page === 'setup') {
      if (quiet && me.games && !me.games.length) await loadMe(); // the owner may have given them one
      return await addGames(quiet, token);
    }
    if (state.board) return showBoard();
    if (!hasPage(state.page)) return go('overview');
    const game = state.game !== 'all' ? gameById(state.game) : null;
    if (state.game !== 'all' && !game) {
      state.game = 'all';
      return go(state.page, 'all');
    }
    // A quiet refresh leaves the page alone while someone types in it
    const typing = quiet && content.contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName);
    if (typing) {
      // try again at the next refresh
    } else if (state.page === 'plans') await plansPage({ ...planning, game, show, here: () => token === renderToken });
    else if (state.page === 'trends') { trendsHere = () => token === renderToken; await trends.load(quiet); } else if (game?.status?.state === 'unconfigured' && state.page !== 'feedback') {
      // Only its name so far: the collector has no pages for it
      show(gameHead(game), panel('Not set up yet', h('p', { class: 'note' }, "There's nothing to show until the collector knows which Roblox game this is. Add its universe id (\"universeId\") to the games list and restart the collector.")));
    } else if (state.page === 'overview') await (game ? gamePage('overview', true, quiet, token) : overviewAll(quiet, token));
    else if (state.page === 'funnels') await (game ? gamePage('funnels', true, quiet, token) : pickGame('funnels'));
    else if (state.page === 'money') await (game ? gamePage('money', true, quiet, token) : moneyAll(quiet, token));
    else if (state.page === 'live') await (game ? gamePage('live', false, quiet, token) : liveAll(quiet, token));
    else if (state.page === 'icons') await (game ? iconsView(game, quiet, token) : pickGame('icons'));
    else if (state.page === 'home' || state.page === 'ads' || state.page === 'audience') await (game ? gamePage(state.page, false, quiet, token) : promoAll(state.page, quiet, token));
    else await feedbackPage(quiet, token);
  } catch (error) {
    if (token === renderToken && !quiet) {
      show(message(error.message, 'error'));
      errorShown = true;
    }
    setConnection('error', error.message.split('.')[0]);
    failed = true;
  } finally {
    if (token === renderToken) { clearTimeout(placeholders); opening = false; }
    if (!failed && token === renderToken) errorShown = false;
    if (!failed && !quiet && token === renderToken) warmAround();
    schedule(token, failed);
  }
}
// (soon again after a failure: the collector restarting takes a few seconds)
function schedule(token, failed = false) {
  clearTimeout(timer);
  if (token === renderToken && !document.hidden) timer = setTimeout(() => render({ quiet: true }), Math.min(REFRESH[state.page], failed ? 10 : Infinity) * 1000);
}

// --- In the app (native.js) ---
// The pages one click away from this one, fetched before the click
const ALL_PAGES = ['overview', 'live', 'money', 'home', 'ads', 'audience', 'feedback'];
function warmAround() {
  if (!APP || !me) return;
  const query = rangeQuery(), game = state.game !== 'all' ? gameById(state.game) : null;
  const ranges = RANGED.includes(state.page) ? ['24h', '7d', '30d', 'update'].map((range) => pathOf(state.page, state.game, `range=${range}`)) : [];
  warm([
    ...(game ? [...RANGED, 'live', ...OWN_PAGES, 'feedback'].filter((page) => hasPage(page, game)).map((page) => pathOf(page, game.id, query)) : []),
    ...ranges,
    earningsPath(state.game), '/v1/earnings/settings',
    ...ALL_PAGES.filter((page) => hasPage(page, null)).map((page) => pathOf(page, null, query)),
    ...state.games.map((entry) => pathOf('overview', entry.id, query)),
  ]);
}
startUpdates(document.querySelector('.rail-foot'), document.getElementById('version'));
if (APP) {
  document.documentElement.dataset.app = APP.phone ? 'phone' : APP.os;
  // An app's screen doesn't zoom (boards do their own)
  if (APP.phone) document.querySelector('meta[name="viewport"]').content += ', maximum-scale=1, user-scalable=no';
  warmOnHover(rangeQuery);
  let redraw = null;
  const heard = {
    // Newer numbers for something that was shown from what was saved
    fresh(path) {
      if (path === '/v1/earnings/settings') earnSettings = null; // (changed on another device)
      if (path === '/v1/me') return loadMe().then(() => { if (!me) location.reload(); else syncShell(); }, () => {});
      if (path.startsWith('/v1/overview') && state.loaded) api(path).then(({ data }) => { if (!(state.game === 'all' && state.page === 'overview')) takeGames(data); }, () => {});
      clearTimeout(redraw);
      redraw = setTimeout(() => render({ quiet: true }), 30);
    },
    update: hearUpdate, // a new version of the app itself
    offline() { setConnection('error', "Can't reach the collector"); },
    'signed-out': () => location.reload(),
    'signed-in': () => location.reload(),
    'sign-in-failed'(code) {
      const error = document.getElementById('sign-in-error');
      error.textContent = AUTH_ERRORS[code] || AUTH_ERRORS.failed;
      error.hidden = false;
    },
    // (the phone's bar can be pressed with a box open: it belongs to the page that's left)
    go(hash) { for (const box of document.querySelectorAll('dialog[open]')) box.close(); location.hash = `#${hash}`; },
    // The app has got newer pages: they're used from the next start, or now
    site: () => lookForPages(true),
  };
  APP.listen((type, value) => heard[type]?.(value));
  // Refresh, where a browser has it
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'r') { event.preventDefault(); document.getElementById('refresh').click(); }
  });
}

// --- Plans, trends and the chat ---
const planning = { api, ours: () => [...state.games, ...state.cached, ...state.dev.map((game) => ({ ...game, name: nameOf(game) })), ...state.friends], asOf: setAsOf, open: (id) => { location.hash = `#/plans?board=${id}`; } };
let trendsHere = () => false; // is the Trends page still up?
const trends = createTrends({ api, post: apiPost, asOf: setAsOf, draw: (nodes) => { if (trendsHere()) show(...nodes.flat(Infinity).filter(Boolean)); } });
let onBoard = null, showItems = [], chat = null;
function openItems(board, items = []) {
  if (onBoard?.id === board) return items.length ? onBoard.focus(items) : undefined;
  showItems = items;
  planning.open(board);
}
function showBoard() {
  if (onBoard?.id === state.board) return onBoard.refresh();
  leaveBoard();
  onBoard = openBoard({ id: state.board, api, ours: planning.ours, chat, show: showItems, leave: (why) => { notice(why); go('plans', 'all'); } });
  showItems = [];
}
function leaveBoard() { onBoard?.stop(); onBoard = null; }
// Once signed in: the socket that carries the chat and the boards, and the cookie that lets pictures load
function connectLive() {
  setFiles(API, authHeaders, APP ? { base: APP.home, headers: () => ({ Authorization: `Bearer ${appPass()}` }) } : null);
  const pass = () => (APP ? renewPass().catch(() => {}) : sessionStorage.getItem('session') ? apiPost('/v1/plan/pass', {}).catch(() => {}) : null);
  const passed = pass();
  setInterval(pass, 6 * 3600 * 1000);
  chat = startChat({ openBoard: openItems, boardChat: (id) => { if (onBoard?.id !== id) return false; onBoard.chat(); return true; } });
  live.on('invited', (message) => notice(`${message.by} invited you to plan “${message.title}”`, { label: 'Open', run: () => openItems(message.board) }));
  live.on('joined', (message) => notice(`${message.by} joined “${message.title}”`));
  live.on('up', join);
  live.on('up', () => lookForPages(true)); // (it was away: often because there's a new version)
  const start = () => live.start({ url: `${(APP ? APP.home : API).replace(/^http/, 'ws')}/v1/live`, token: () => (APP ? appPass() : sessionStorage.getItem('session')), signedOut: async () => { sessionStorage.removeItem('session'); if (!(await loadMe())) { await signIn(); render(); } await pass(); } });
  if (APP) passed.then(start);
  else start();
}
async function join() {
  const code = sessionStorage.getItem('join');
  if (!code) return;
  sessionStorage.removeItem('join');
  try { openItems((await live.ask('use-link', { code })).board); } catch (error) { notice(error.message); }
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

window.addEventListener('hashchange', () => { readHash(); openMore(false); window.scrollTo(0, 0); if (state.page !== 'people') lastInvite = null; if (state.page !== 'setup') leaveSetup(); if (onBoard && onBoard.id !== state.board) leaveBoard(); if (live.up) join(); render(); });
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
for (const id of ['refresh', 'refresh-phone']) document.getElementById(id).addEventListener('click', () => { cache.clear(); render({ quiet: true, fresh: true }); });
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
  syncShell(); // (the phone app takes the same theme)
});
applyTheme(localStorage.getItem('theme') || 'system');

if (!API || API.includes('example.com')) {
  show(message('Set your collector address in site/config.js (window.STATS_API).', 'error'));
} else {
  readHash();
  (async () => {
    // Until the collector answers: how to sign in, and who this is
    for (;;) {
      try {
        [options] = await Promise.all([
          fetch(`${API}/auth/options`, { signal: AbortSignal.timeout(TIMEOUT) }).then((response) => response.json()).catch(() => { throw new Error("Can't reach the collector. Is the Mac on?"); }),
          loadMe({ saved: true }),
        ]);
        break;
      } catch (error) {
        setConnection('error', error.message.split('.')[0]);
        show(message(`${error.message} Trying again…`, 'error'));
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
    if (!me) await signIn();
    connectLive();
    render();
    checkMilestones();
  })();
}

