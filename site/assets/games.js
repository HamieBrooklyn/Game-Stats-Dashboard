// Our games as Roblox shows them right now (the collector keeps their titles, icons and thumbnails fresh): the icon
// that stands next to a game's name everywhere, the rail that lists them with who's playing, the cached ones folded
// under it, and the masthead over a game's pages.

import { format, h } from './format.js';
import { eventTag } from './upcoming.js';

let byId = new Map();
let byName = new Map();

// The games from the all-games overview (cached ones included): [{ id, name, slot, icon, thumbs, online, ... }]
export function setGames(list) {
  byId = new Map(list.map((game) => [game.id, game]));
  byName = new Map(list.map((game) => [game.name, game]));
}

// Roblox's link into a game's place, or into one of its servers (a job id): opens the Roblox app
export const joinLink = (place, server = null) =>
  `https://www.roblox.com/games/start?placeId=${encodeURIComponent(place)}${server ? `&gameInstanceId=${encodeURIComponent(server)}` : ''}`;

const colorOf = (slot) => `var(--game-${slot || 1})`;

// "[🎄UPD!]🧊 Break Ice For Animals 🦣" -> "Break Ice For Animals": the update tag and the emoji around a Roblox title
// take the room its name needs in a list. The full title is in the tooltip and on the game's own pages.
export function shortName(name) {
  const text = String(name || '');
  const short = text.replace(/^(\s*[[({【][^\])}】]*[\])}】])+/u, '').replace(/^[^\p{L}\p{N}]+/u, '').replace(/[\s\p{Extended_Pictographic}\u{FE0F}\u{200D}]+$/u, '').trim();
  return short.length >= 3 ? short : text;
}

// A game's icon, or a block in its colour while Roblox hasn't given one. ref: { id?, name?, slot? } (a widget's Game,
// GameName and Slot do).
export function gameMark(ref, size = 16) {
  const game = (ref?.icon ? ref : null) || (ref?.id && byId.get(ref.id)) || (ref?.name && byName.get(ref.name)) || null;
  const block = () => h('span', { class: 'game-icon blank', style: `width:${size}px;height:${size}px;background:${colorOf(ref?.slot || game?.slot)}`, 'aria-hidden': 'true' });
  if (!game?.icon) return block();
  return h('img', {
    class: 'game-icon', src: game.icon, alt: '', width: size, height: size, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer',
    style: `width:${size}px;height:${size}px`,
    onerror: (event) => event.currentTarget.replaceWith(block()),
  });
}

// A dev place: its name without the DEV that often is in it, to stand next to the DEV mark, and the name with it where
// there's only text
const withoutDev = (name) => shortName(String(name || '').replace(/\s*[[({【]\s*dev\s*[\])}】]\s*/giu, ' ').trim() || name);
export const nameOf = (game) => (game?.dev ? `${withoutDev(game.name)} [DEV]` : shortName(game?.name));
export const devMark = () => h('span', { class: 'dev-mark', title: 'A dev place: a game of its own on Roblox, never counted with the others' }, 'DEV');

// An icon and a name on one line that cuts off long titles
export function gameLabel(ref, size = 16) {
  return h('span', { class: 'game-label', title: ref?.name || '' }, gameMark(ref, size), h('span', { class: 'game-name' }, shortName(ref?.name)));
}

const playing = (online) => (Number.isFinite(online) ? format(online, 'int') : '—');

// --- The rail ---
// link(id): the address of the page in view for that game ('all' = every game). bringOut(game): the owner's button on
// a cached game (null: not the owner). dev: the dev places, each right under its main game wherever that is (one whose
// main game isn't there stands on its own). friends: the owner's friends' games, folded like the cached ones.
let cachedOpen = false;
let friendsOpen = false;
export function drawRail(host, { games, cached, dev = [], friends = [], current, adding = false, total, link, bringOut }) {
  const row = (id, mark, name, online, title, game = null) => h('a', { class: 'rail-game', href: link(id), title: title || null, 'aria-current': id === current ? 'true' : null },
    mark, h('span', { class: 'rail-about' }, h('span', { class: 'rail-name' }, name), eventTag(game)), h('span', { class: `rail-now${online ? '' : ' none'}`, title: Number.isFinite(online) ? `${online} playing now` : 'No count right now' }, playing(online)));
  const focused = host.contains(document.activeElement) ? document.activeElement.getAttribute('href') : null;
  const all = h('span', { class: 'all-mark', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'));
  const devRow = (game) => {
    const link = row(game.id, gameMark(game, 22), [devMark(), withoutDev(game.name)], game.online, game.name, game);
    link.classList.add('rail-dev');
    return link;
  };
  const devOf = (game) => dev.filter((place) => place.devOf === game.id);
  const listed = new Set([...games, ...cached].map((game) => game.id));
  const nodes = [row('all', all, 'All games', total),
    ...games.flatMap((game) => [row(game.id, gameMark(game, 32), shortName(game.name), game.online, game.name, game), ...devOf(game).map(devRow)]),
    ...dev.filter((place) => !listed.has(place.devOf)).map(devRow)];
  if (cached.length) {
    const inside = cached.some((game) => game.id === current || devOf(game).some((place) => place.id === current));
    const box = h('details', { class: 'rail-cached', open: cachedOpen || inside, ontoggle: (event) => { cachedOpen = event.currentTarget.open; } },
      h('summary', {}, 'Cached', h('span', { class: 'rail-now none' }, String(cached.length))),
      cached.map((game) => [h('div', { class: 'rail-cached-row' },
        row(game.id, gameMark(game, 24), shortName(game.name), game.online, game.name, game),
        bringOut ? h('button', { class: 'button small', type: 'button', title: `Show ${game.name} in the main list again`, onclick: () => bringOut(game) }, 'Bring out') : null), devOf(game).map(devRow)]));
    nodes.push(box);
  }
  if (friends.length) {
    nodes.push(h('details', { class: 'rail-cached', open: friendsOpen || friends.some((game) => game.id === current), ontoggle: (event) => { friendsOpen = event.currentTarget.open; } },
      h('summary', {}, "Friends' games", h('span', { class: 'rail-now none' }, String(friends.length))),
      friends.map((game) => h('div', { class: 'rail-cached-row' }, row(game.id, gameMark(game, 24), shortName(game.name), game.online, game.name, game)))));
  }
  nodes.push(h('a', { class: 'rail-game rail-add', href: '#/setup', 'aria-current': adding ? 'true' : null }, h('span', { class: 'add-mark', 'aria-hidden': 'true' }), h('span', { class: 'rail-name' }, 'Add a game')));
  host.replaceChildren(...nodes);
  if (focused) [...host.querySelectorAll('a')].find((link) => link.getAttribute('href') === focused)?.focus({ preventScroll: true });
}

// --- The masthead: a game's colour, title, art and the facts that hold on every page ---
const shownArt = new Map(); // game id -> which of its thumbnails is up
const DAY = 86400;
const date = (day, year = false) => new Date(day * DAY * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const RELEASED_BY = { ads: 'Counted from its first ads', players: 'Counted from the first day with 10+ new players', set: 'Set in games.json' };

// launch: the Overview's Launch widget (when it was made, released and first advertised), or null on other pages.
// actions: buttons (Join game, the cache). relation: the line that links a dev place and its main game.
export function masthead(game, status, { launch = null, actions = [], tall = false, relation = null } = {}) {
  const fact = (value, label, title) => h('div', { class: 'mast-fact', title: title || null }, h('dt', {}, label), h('dd', {}, value));
  const facts = [fact(playing(game.online), 'playing now'), fact(playing(game.servers), game.servers === 1 ? 'server' : 'servers')];
  if (launch) {
    facts.push(fact(launch.Live === null ? '—' : format(launch.Live, 'int'), launch.Live === 1 ? 'day live' : 'days live', launch.Live === null ? 'Not released yet, or released before the first stats' : null));
    // (Roblox's own dates and ads are only looked up for the owner's games)
    if (!game.friend) facts.push(fact(launch.Created === null ? '—' : date(launch.Created), 'created'));
    facts.push(fact(launch.Released === null ? '—' : date(launch.Released), 'released', RELEASED_BY[launch.ReleasedBy]));
    if (!game.friend) facts.push(fact(launch.Ads === null ? 'None' : date(launch.Ads), launch.Ads === null ? 'ads yet' : 'ads started'));
  }
  const thumbs = game.thumbs || [];
  const root = h('header', { class: `mast${tall ? ' tall' : ''}` });
  if (thumbs.length) {
    const art = h('img', { class: 'mast-art', alt: '', referrerpolicy: 'no-referrer', onerror: (event) => event.currentTarget.remove() });
    const dots = h('div', { class: 'mast-dots', role: 'group', 'aria-label': 'Thumbnails on Roblox' });
    const pick = (index) => {
      shownArt.set(game.id, index);
      art.src = thumbs[index];
      [...dots.children].forEach((dot, i) => dot.setAttribute('aria-pressed', String(i === index)));
    };
    if (tall && thumbs.length > 1) dots.append(...thumbs.map((_, index) => h('button', { type: 'button', 'aria-label': `Thumbnail ${index + 1}`, onclick: () => pick(index) })));
    pick(Math.min(shownArt.get(game.id) || 0, thumbs.length - 1));
    root.append(h('div', { class: 'mast-frame' }, art), dots.children.length ? dots : '');
  }
  root.append(h('div', { class: 'mast-body' },
    h('div', { class: 'mast-top' }, gameMark(game, tall ? 72 : 48),
      h('div', { class: 'mast-title' }, h('h1', {}, game.name),
        h('span', { class: 'mast-status', title: status.detail || null }, h('span', { class: `dot ${status.state}` }), status.state === 'ok' ? 'Live' : `${status.label}. ${status.detail || ''}`),
        relation,
        game.events ? h('div', { class: 'mast-event' }, eventTag(game, { button: true, long: true }) || 'No event coming up') : null)),
    h('dl', { class: 'mast-facts' }, facts),
    h('div', { class: 'mast-actions' }, actions)));
  return root;
}
