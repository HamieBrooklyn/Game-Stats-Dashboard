// The Live page's servers (the Servers widget): each server as a card with its players' Roblox avatars, ringed by
// whether they're back (returning) or new, with how they first found the game (Roblox's acquisition source: Home,
// ads, friends, search...) under their name and as a filter. Click a player to focus them (a short summary under their server),
// click again or "More" for everything their save says (a dialog). Click a server's name to see only it.
// Who's AFK (no input for 2 minutes) or tabbed out (Roblox's window not focused) is dimmed, with a tag saying
// for how long, and is a filter too (games on a Spotlight Admin copy that sends it).
// Over them, everyone online as bubbles, bigger the better they are for us (bubbles.js).
// The focus survives the page's 15-second refreshes. "Join server" (on a server, or a focused player) opens Roblox
// in that very server. Below it, "Your players also like" (tasteWidget): the games
// and genres they favorited on Roblox, for everyone, returning or new players, online now or over 7 days.

import { format, h, timeAgo } from './format.js';
import { bubbleField } from './bubbles.js';
import { joinLink } from './games.js';
import { stackPanel } from './ui.js';

const focus = { game: null, server: null, player: null }; // player: user id (or name, when it has none)
let filter = 'all'; // 'all' | 'returning' | 'new'
let sourceFilter = 'all'; // 'all' or a source name (Ads, HomeRecommendation...)
let awayFilter = 'all'; // 'all' | 'active' | 'Idle' | 'Tabbed'

const KIND_TEXT = { returning: 'Returning', new: 'New', unknown: 'Not read yet' };

// Roblox's UserAcquisitionSource names: [short, how it reads after "first came from"]
const SOURCES = {
  HomeRecommendation: ['Home', 'Home recommendations'],
  Ads: ['Ads', 'an ad (sponsored, search or portal)'],
  Friends: ['Friends', 'a friend'],
  Search: ['Search', 'search'],
  ContinueToPlay: ['Continue', 'Continue on Home'],
  Curation: ['Picks', "Roblox's picks (Today's Picks, event sorts)"],
  HomeOther: ['Charts…', 'elsewhere in the app (Charts, Favorites…)'],
  Teleport: ['Teleport', 'a teleport from another game'],
  Other: ['Links', 'a share link, chat or a notification'],
  PendingAttribution: ['Pending', "not known yet (Roblox hasn't worked it out)"],
};
// Away (the heartbeat's presence): the tag on the avatar, and the longer words
const AWAY = { Idle: ['AFK', 'AFK (no input)'], Tabbed: ['Tab', 'Tabbed out'] };
function shortFor(since) {
  const seconds = Math.max(0, Math.round(Date.now() / 1000 - since));
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h`;
}
const awayLong = (away) => (away ? `${AWAY[away.Kind][1]} for ${timeAgo(away.Since).replace(' ago', '')}` : null);
const awayTag = (away) => (away ? h('span', { class: `pl-away ${away.Kind}` }, `${AWAY[away.Kind][0]} ${shortFor(away.Since)}`) : null);
const awayMatch = (person) => awayFilter === 'all' || (awayFilter === 'active' ? !person.Away : person.Away?.Kind === awayFilter);

const sourceShort = (source) => SOURCES[source]?.[0] || source;
const sourceLong = (source) => (source ? `First came from ${SOURCES[source]?.[1] || source}` : null);

function ordinal(n) {
  const tens = n % 100, ones = n % 10;
  return `${n}${tens >= 11 && tens <= 13 ? 'th' : ones === 1 ? 'st' : ones === 2 ? 'nd' : ones === 3 ? 'rd' : 'th'}`;
}

// "SE" -> 🇸🇪 (regional indicators); anything else -> nothing
function flag(country) {
  return /^[A-Z]{2}$/.test(country || '') ? String.fromCodePoint(...[...country].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '';
}

const dateText = (at) => (at ? new Date(at * 1000).toISOString().slice(0, 10) : '—');
const keyOf = (person) => (person.UserId !== null && person.UserId !== undefined ? String(person.UserId) : `name:${person.Name}`);
const profileUrl = (person) => (person.UserId ? `https://www.roblox.com/users/${person.UserId}/profile` : null);

function avatar(person, size) {
  return h('span', { class: `pl-img pl-${person.Kind}`, style: `--size:${size}px` },
    person.Headshot
      ? h('img', { src: person.Headshot, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', width: size, height: size })
      : h('span', { class: 'pl-initial', 'aria-hidden': 'true' }, (person.DisplayName || person.Name || '?').slice(0, 1).toUpperCase()));
}

// One line on who they are to the game
function kindLine(person) {
  if (person.Kind === 'returning') {
    const bits = [person.Legacy ? `${ordinal(person.Session)} visit since stats began (played before them too)` : `${ordinal(person.Session)} visit`];
    if (person.Days > 1) bits.push(`played on ${person.Days} days`);
    if (person.LastVisitAt) bits.push(`last here ${timeAgo(person.LastVisitAt)}`);
    return bits.join(', ');
  }
  if (person.Kind === 'new') return person.Note || 'First visit';
  return person.Note || "Their save hasn't been read yet (within a minute or so).";
}

function badge(person) {
  if (person.Kind === 'returning') return h('span', { class: 'pl-badge returning', title: kindLine(person) }, `×${person.Session}${person.Legacy ? '+' : ''}`);
  if (person.Kind === 'new') return h('span', { class: 'pl-badge new', title: kindLine(person) }, 'New');
  return null;
}

const fact = (label, value) => h('div', { class: 'fact' }, h('div', { class: 'fact-label' }, label), h('div', { class: 'fact-value' }, value));

// --- The dialog: everything about one player ---
let dialog = null;
let opened = 0;

function savedValue(value) {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Math.abs(value) >= 1e6 ? format(value, 'big') : Number.isInteger(value) ? value.toLocaleString('en-US') : value.toFixed(2);
  if (value && typeof value === 'object') return value.list !== undefined ? `${value.list} item${value.list === 1 ? '' : 's'}` : `${value.table} entr${value.table === 1 ? 'y' : 'ies'}`;
  return value === '' ? '""' : String(value);
}

function detailBody(data) {
  const person = data.player;
  const stats = data.stats;
  const profile = profileUrl(person);
  const nodes = [
    h('div', { class: 'pd-head' },
      avatar(person, 72),
      h('div', { class: 'pd-who' },
        h('h2', {}, person.DisplayName || person.Name),
        h('div', { class: 'muted' }, `@${person.Name}`, person.UserId ? `, user ${person.UserId}` : ''),
        h('div', { class: 'pd-kind' }, h('span', { class: `flag ${person.Kind === 'returning' ? 'good' : ''}` }, KIND_TEXT[person.Kind]), h('span', {}, kindLine(person))),
        h('div', { class: 'muted' }, `In server ${person.Server || '—'}${person.ServerPrivate ? ' (private)' : ''}`, person.SeenFrom ? `, online for ${timeAgo(person.SeenFrom).replace(' ago', '')}` : '')),
      h('button', { class: 'icon-button pd-close', type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() }, '✕')),
  ];
  if (stats) {
    const visits = person.Session || stats.Sessions || 0;
    nodes.push(h('div', { class: 'pd-facts' },
      fact('First played', `${dateText(stats.FirstJoinAt)}${stats.FirstJoinAt ? ` (${timeAgo(stats.FirstJoinAt)})` : ''}`),
      fact('Visits', format(visits, 'int')),
      fact('Days played', format(person.Days ?? stats.Days, 'int')),
      fact('Time played', format(stats.Playtime, 'dur')),
      fact('Average visit', stats.Sessions > 0 ? format(stats.Playtime / stats.Sessions, 'dur') : '—'),
      fact('Robux spent', format(stats.Spent, 'robux')),
      fact('Purchases', format(stats.Purchases, 'int')),
      fact('First purchase', stats.FirstPurchaseAt ? dateText(stats.FirstPurchaseAt) : 'Never'),
      fact('Platform', stats.Platform || '—'),
      fact('Country', stats.Country ? `${flag(stats.Country)} ${stats.Country}` : '—'),
      fact('First came from', person.Source ? (SOURCES[person.Source]?.[1] || person.Source).replace(/^./, (c) => c.toUpperCase()) : '—')));
  } else {
    nodes.push(h('p', { class: 'note' }, data.found === false ? 'No save yet: this is their first visit and the game hasn\'t saved them yet.' : data.readAt ? "Their save has no Spotlight Admin stats." : "Their save hasn't been read yet. Try again in a minute."));
  }
  if (data.funnels.length) {
    const row = (funnel) => h('details', { class: 'pd-funnel' },
        h('summary', {},
          h('span', { class: 'pd-funnel-name' }, funnel.Title),
          h('span', { class: 'pd-bar', 'aria-hidden': 'true' }, h('span', { style: `width:${funnel.Steps ? (funnel.Reached / funnel.Steps) * 100 : 0}%` })),
          h('span', { class: 'pd-funnel-count' }, `${funnel.Reached} of ${funnel.Steps}`),
          h('span', { class: 'pd-funnel-last muted', title: funnel.LastAt ? new Date(funnel.LastAt * 1000).toUTCString() : '' }, funnel.Last || '')),
        h('ol', { class: 'pd-steps' }, funnel.List.map((step) => h('li', { class: step.At ? 'done' : '' },
          h('span', {}, step.Label), h('span', { class: 'muted' }, step.At ? timeAgo(step.At) : '—')))));
    // A game with dozens of funnels: the first few, the rest folded
    const FIRST = 8;
    const rest = data.funnels.slice(FIRST);
    nodes.push(h('h3', { class: 'pd-title' }, 'How far they got'),
      h('p', { class: 'note' }, 'Each funnel they started: steps reached of all its steps, and the latest one. Click one for every step.'),
      h('div', { class: 'pd-funnels' }, data.funnels.slice(0, FIRST).map(row),
        rest.length ? h('details', { class: 'pd-more' }, h('summary', {}, `${rest.length} more funnel${rest.length === 1 ? '' : 's'}`), h('div', { class: 'pd-funnels' }, rest.map(row))) : null));
  }
  if (data.sessions.length) {
    nodes.push(h('h3', { class: 'pd-title' }, 'Recent visits'),
      h('p', { class: 'note' }, 'From the journey log: the game\'s latest 300 visits, so older ones drop off.'),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Joined', 'Visit', 'Length', 'Got to', 'Robux', 'Device'].map((name, index) => h('th', { class: index === 1 || index === 2 || index === 4 ? 'n' : '' }, name)))),
        h('tbody', {}, data.sessions.map((session) => h('tr', {},
          h('td', { title: new Date(session.At * 1000).toUTCString() }, timeAgo(session.At)),
          h('td', { class: 'n' }, format(session.Session, 'int')),
          h('td', { class: 'n' }, format(session.Length, 'dur')),
          h('td', {}, session.Furthest || '—', session.Finished ? ' ✓' : ''),
          h('td', { class: 'n' }, session.Robux ? format(session.Robux, 'robux') : '—'),
          h('td', {}, session.Platform || '—')))))));
  }
  nodes.push(h('h3', { class: 'pd-title' }, 'Games they favorited'), favoritesSection(data.favorites));
  if (data.saved.length) {
    nodes.push(h('details', { class: 'pd-saved' },
      h('summary', {}, `Everything else in their save (${data.saved.length})`),
      h('dl', {}, data.saved.flatMap(([key, value]) => [h('dt', {}, key), h('dd', {}, savedValue(value))]))));
  }
  nodes.push(h('div', { class: 'pd-foot' },
    h('span', { class: 'note' }, data.readAt ? `Save read ${timeAgo(data.readAt)}; read again every 5 minutes while they're online.` : ''),
    profile ? h('a', { class: 'button', href: profile, target: '_blank', rel: 'noopener noreferrer' }, 'Roblox profile') : null));
  return nodes;
}

async function openPlayer(game, person, ctx) {
  if (!dialog) {
    dialog = document.body.appendChild(h('dialog', { class: 'player-dialog', 'aria-label': 'Player' }));
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  }
  const token = ++opened;
  dialog.replaceChildren(h('div', { class: 'pd-head' }, avatar(person, 72), h('div', { class: 'pd-who' }, h('h2', {}, person.DisplayName || person.Name), h('div', { class: 'muted' }, 'Loading…'))));
  if (!dialog.open) dialog.showModal();
  if (!person.UserId || !ctx.loadPlayer) {
    dialog.replaceChildren(h('p', { class: 'note' }, "This player's Roblox account hasn't been looked up yet. Try again in a few seconds."));
    return;
  }
  try {
    const data = await ctx.loadPlayer(game, person.UserId);
    if (token === opened) dialog.replaceChildren(...detailBody(data));
  } catch (error) {
    if (token !== opened) return;
    dialog.replaceChildren(
      h('div', { class: 'pd-head' }, avatar(person, 72), h('div', { class: 'pd-who' }, h('h2', {}, person.DisplayName || person.Name),
        h('p', { class: 'note' }, /not found/i.test(error.message) ? 'They just left: details are only kept for players who are online.' : error.message)),
        h('button', { class: 'icon-button pd-close', type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() }, '✕')));
  }
}

// --- The widget ---
export function serversWidget(widget, ctx = {}) {
  const game = widget.Game;
  if (focus.game !== game) Object.assign(focus, { game, server: null, player: null });
  const servers = widget.Servers || [];
  if (focus.server && !servers.some((server) => server.Id === focus.server)) focus.server = null;
  const root = h('div', { class: 'swap' });
  // Roblox's link into one server: its place and job id (opens the Roblox app, or asks to install it)
  const joinUrl = (server) => (server.Place ? joinLink(server.Place, server.Id) : null);
  const joinButton = (server, label = 'Join server') => {
    const url = joinUrl(server);
    if (url) return h('a', { class: 'button small srv-join', href: url, target: '_blank', rel: 'noopener noreferrer', title: 'Open Roblox in this server' }, label);
    return server.Private ? h('span', { class: 'button small srv-join', 'aria-disabled': 'true', title: "Private servers can't be joined from a link" }, label) : null;
  };

  const draw = () => {
    const shown = focus.server ? servers.filter((server) => server.Id === focus.server) : servers;
    const chip = (id, label, count) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(filter === id), onclick: () => { filter = id; draw(); } }, label, h('span', { class: 'muted' }, format(count, 'int')));
    // How they first found the game, most common first; nothing while the game doesn't send it
    const sources = Object.entries(widget.Sources || {}).sort((a, b) => b[1] - a[1]);
    if (sourceFilter !== 'all' && !sources.some(([source]) => source === sourceFilter)) sourceFilter = 'all';
    const sourceChip = (id, label, count, title) => h('button', { class: 'chip', type: 'button', title, 'aria-pressed': String(sourceFilter === id), onclick: () => { sourceFilter = id; draw(); } }, label, h('span', { class: 'muted' }, format(count, 'int')));
    const sourceRow = sources.length
      ? h('div', { class: 'filters src-filters', role: 'group', 'aria-label': 'Where they first came from' },
        h('span', { class: 'src-filters-label muted' }, 'First came from'),
        sourceChip('all', 'Anywhere', widget.Online, 'Everyone online'),
        sources.map(([source, count]) => sourceChip(source, sourceShort(source), count, sourceLong(source))))
      : null;
    // AFK and tabbed out: only for games that send it
    const presence = Boolean(widget.Presence);
    if (!presence) awayFilter = 'all';
    const awayChip = (id, label, count, title) => h('button', { class: 'chip', type: 'button', title, 'aria-pressed': String(awayFilter === id), onclick: () => { awayFilter = id; draw(); } },
      id === 'Idle' || id === 'Tabbed' ? h('span', { class: `away-dot ${id}`, 'aria-hidden': 'true' }) : null, label, h('span', { class: 'muted' }, format(count, 'int')));
    const awayRow = presence
      ? h('div', { class: 'filters src-filters', role: 'group', 'aria-label': 'Active or away' },
        h('span', { class: 'src-filters-label muted' }, 'Right now'),
        awayChip('all', 'Everyone', widget.Online, 'Everyone online'),
        awayChip('active', 'Active', Math.max(0, widget.Online - widget.Idle - widget.Tabbed), 'Playing: not AFK or tabbed out'),
        awayChip('Idle', 'AFK', widget.Idle, 'No input for 2 minutes or more'),
        awayChip('Tabbed', 'Tabbed out', widget.Tabbed, "Roblox's window isn't focused (another app, or the app in the background)"))
      : null;
    const title = [h('h2', { class: 'card-title' }, focus.server ? `Server ${focus.server.slice(0, 8)}` : 'Servers'),
      h('p', { class: 'card-sub' }, widget.Known ? `${format(widget.Returning, 'int')} of the ${format(widget.Known, 'int')} players we know are back. ` : 'Reading who they are… ', 'Click a player to focus them, again for everything about them.')];
    const head = h('div', { class: 'servers-head' },
      h('div', { class: 'filters' },
        chip('all', 'Everyone', widget.Online),
        chip('returning', 'Returning', widget.Returning),
        chip('new', 'New', widget.New),
        focus.server ? h('button', { class: 'button small', type: 'button', onclick: () => { focus.server = null; draw(); } }, 'All servers') : null));
    if (!servers.length) return root.replaceChildren(stackPanel(null, title, h('p', { class: 'note' }, 'No servers running right now.')));
    if (awayRow) head.append(awayRow);
    if (sourceRow) head.append(sourceRow);
    const cards = shown.map((server) => {
      const people = [...server.People].sort((a, b) => (b.Kind === 'returning') - (a.Kind === 'returning') || (b.Session || 0) - (a.Session || 0));
      const focused = people.find((person) => keyOf(person) === focus.player);
      const share = server.Returning + server.New ? server.Returning / (server.Returning + server.New) : null;
      return h('article', { class: `srv${focus.server ? ' wide' : ''}` },
        h('div', { class: 'srv-top' }, h('button', { class: 'srv-head', type: 'button', title: focus.server ? 'Show every server' : 'Show only this server',
          onclick: () => { focus.server = focus.server ? null : server.Id; draw(); } },
          h('span', { class: 'srv-id' }, server.Short),
          server.Private ? h('span', { class: 'flag' }, 'Private') : null,
          server.Outdated ? h('span', { class: 'flag bad' }, 'Old version') : null,
          h('span', { class: 'spacer' }),
          h('span', { class: 'srv-count' }, `${format(server.Players, 'int')} player${server.Players === 1 ? '' : 's'}`)),
          joinButton(server, 'Join')),
        h('div', { class: 'srv-meta' },
          h('span', {}, `v${server.Version}`), h('span', {}, `up ${format(server.Uptime, 'dur')}`), h('span', {}, `${format(server.Fps, 'int')} FPS`),
          server.Idle + server.Tabbed ? h('span', { class: 'srv-away', title: [server.Idle ? `${server.Idle} AFK` : null, server.Tabbed ? `${server.Tabbed} tabbed out` : null].filter(Boolean).join(' · ') },
            h('span', { class: 'away-dot Idle', 'aria-hidden': 'true' }), `${server.Idle + server.Tabbed} away`) : null,
          share !== null ? h('span', { class: 'srv-back' }, h('span', { class: 'srv-back-bar', 'aria-hidden': 'true' }, h('span', { style: `width:${share * 100}%` })), `${server.Returning} back, ${server.New} new`) : null),
        people.length
          ? h('div', { class: 'srv-people' }, people.map((person) => {
            const key = keyOf(person);
            const match = (filter === 'all' || person.Kind === filter) && (sourceFilter === 'all' || person.Source === sourceFilter) && awayMatch(person);
            return h('button', {
              class: `pl${match ? '' : ' dim'}${person.Away ? ` away ${person.Away.Kind}` : ''}`, type: 'button', 'aria-pressed': String(key === focus.player),
              title: [`${person.DisplayName || person.Name} (@${person.Name})`, awayLong(person.Away), KIND_TEXT[person.Kind], sourceLong(person.Source)].filter(Boolean).join(' · '),
              onclick: () => {
                if (focus.player === key) return openPlayer(game, person, ctx); // a second click: everything about them
                focus.player = key;
                draw();
              },
            }, h('span', { class: 'pl-pic' }, avatar(person, 52), awayTag(person.Away), badge(person)), h('span', { class: 'pl-name' }, person.DisplayName || person.Name),
              person.Source ? h('span', { class: `pl-src src-${person.Source}` }, sourceShort(person.Source)) : null);
          }))
          : h('p', { class: 'note' }, server.Players ? 'The server didn\'t list its players.' : 'Empty.'),
        focused ? h('div', { class: 'pl-focus' },
          // Who: picture, name and a close button on one row
          h('div', { class: 'pl-focus-head' },
            avatar(focused, 40),
            h('div', { class: 'pl-focus-who' },
              h('strong', {}, focused.DisplayName || focused.Name),
              h('span', { class: 'muted' }, `@${focused.Name}`)),
            h('button', { class: 'button small pl-focus-close', type: 'button', 'aria-label': 'Unfocus', onclick: () => { focus.player = null; draw(); } }, '✕')),
          h('div', { class: 'pl-focus-kind' }, h('span', { class: `kind-dot ${focused.Kind}` }), `${KIND_TEXT[focused.Kind]}${focused.Kind === 'unknown' ? '' : `: ${kindLine(focused)}`}`),
          // The rest as short labelled facts, two to a row in a narrow card
          h('dl', { class: 'pl-focus-facts' },
            [
              presence ? ['Right now', focused.Away ? awayLong(focused.Away) : 'Active'] : null,
              focused.Source ? ['Came from', focused.Source === 'PendingAttribution' ? 'Not known yet' : sourceShort(focused.Source), sourceLong(focused.Source)] : null,
              ...(focused.Kind !== 'unknown' && focused.Playtime !== undefined ? [
                ['Played', format(focused.Playtime, 'dur')],
                ['Spent', focused.Spent ? format(focused.Spent, 'robux') : 'Never bought'],
                focused.FirstJoinAt ? ['First played', dateText(focused.FirstJoinAt)] : null,
                focused.Platform ? ['Device', focused.Platform] : null,
                focused.Country ? ['Country', `${flag(focused.Country)} ${focused.Country}`] : null,
              ] : []),
            ].filter(Boolean).map(([label, value, title]) => h('div', { title: title || null }, h('dt', {}, label), h('dd', {}, value)))),
          h('div', { class: 'pl-focus-actions' },
            server.Place ? joinButton(server) : null,
            h('button', { class: 'button small primary', type: 'button', onclick: () => openPlayer(game, focused, ctx) }, 'Everything about them'))) : null);
    });
    root.replaceChildren(stackPanel(null, title, head,
      h('div', { class: 'legend servers-legend' },
        h('span', { class: 'legend-item' }, h('span', { class: 'kind-dot returning' }), 'Returning (×visits; + played before stats)'),
        h('span', { class: 'legend-item' }, h('span', { class: 'kind-dot new' }), 'New'),
        h('span', { class: 'legend-item' }, h('span', { class: 'kind-dot unknown' }), 'Not read yet'),
        presence ? h('span', { class: 'legend-item', title: 'No input (keys, mouse, touch, gamepad) for 2 minutes or more' }, h('span', { class: 'pl-away Idle static' }, 'AFK'), 'no input for 2+ min') : null,
        presence ? h('span', { class: 'legend-item', title: "Roblox's window isn't focused: another app or tab, or the app in the background" }, h('span', { class: 'pl-away Tabbed static' }, 'Tab'), 'tabbed out') : null,
        sources.length ? h('span', { class: 'note' }, "Under each name: how they first found the game, as Roblox counts it (their first visit's way in, not today's).") : null),
      h('div', { class: `srv-grid${focus.server ? ' one' : ''}` }, cards)));
  };
  draw();
  return h('div', { class: 'swap' }, bubblesPanel(game, servers, ctx), root);
}

// Everyone online as bubbles (bubbles.js), and what their size and colour say
function bubblesPanel(game, servers, ctx) {
  const people = servers.flatMap((server) => server.People);
  return stackPanel("Who's playing",
    h('p', { class: 'card-sub' }, 'The bigger the bubble, the better the player is for us: time played, Robux spent and how close they are to our ideal player. Click one for everything about them, or drag and throw them around.'),
    bubbleField(game, people, (person) => openPlayer(game, person, ctx)),
    h('div', { class: 'legend' },
      h('span', { class: 'legend-item' }, h('span', { class: 'kind-dot returning' }), 'Returning'),
      h('span', { class: 'legend-item' }, h('span', { class: 'kind-dot new' }), 'New'),
      h('span', { class: 'legend-item' }, h('span', { class: 'kind-dot unknown' }), 'Not read yet'),
      people.some((person) => person.Friends?.length) ? h('span', { class: 'legend-item' }, 'Chained: friends on Roblox') : null,
      people.some((person) => person.Away) ? h('span', { class: 'legend-item' }, 'Faded: AFK or tabbed out') : null));
}

// --- Your players also like: the games and genres they favorited on Roblox, everyone or returning or new ---
const taste = { window: 'now', group: 'all' };
const GROUP_COUNT = { all: 'All', returning: 'ReturningCount', new: 'NewCount' };
const GROUP_SIZE = { all: 'Players', returning: 'Returning', new: 'New' };
const MIN_SPLIT = 10; // players in each group before returning and new are compared

const shareText = (value) => (Number.isFinite(value) ? `${Math.round(value * 100)}%` : '—');
const gameUrl = (game) => (game.Place ? `https://www.roblox.com/games/${game.Place}` : null);

function gameIcon(game, size = 32) {
  return game.Icon
    ? h('img', { class: 'game-pic', src: game.Icon, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', width: size, height: size, style: `--size:${size}px` })
    : h('span', { class: 'game-pic missing', style: `--size:${size}px`, 'aria-hidden': 'true' }, (game.Name || '?').slice(0, 1));
}

function gameName(game) {
  const url = gameUrl(game);
  return url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', title: game.Name }, game.Name) : h('span', { title: game.Name }, game.Name);
}

// Where returning and new players differ most: share of returning minus share of new, in points
function leans(rows, data, label) {
  if (data.Returning < MIN_SPLIT || data.New < MIN_SPLIT) return [];
  return rows
    .filter((row) => row.ReturningCount + row.NewCount >= 3)
    .map((row) => ({ row, label: label(row), r: row.ReturningCount / data.Returning, n: row.NewCount / data.New }))
    .map((item) => ({ ...item, diff: item.r - item.n }))
    .filter((item) => Math.abs(item.diff) >= 0.03);
}

export function tasteWidget(widget) {
  const root = h('div', { class: 'swap' });
  const draw = () => {
    const data = taste.window === 'week' ? widget.Week : widget.Now;
    const group = data[GROUP_SIZE[taste.group]] > 0 ? taste.group : 'all';
    const size = data[GROUP_SIZE[group]];
    const countOf = (row) => row[GROUP_COUNT[group]];
    const windowButton = (id, text) => h('button', { type: 'button', 'aria-pressed': String(taste.window === id), onclick: () => { taste.window = id; draw(); } }, text);
    const chip = (id, text, count) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(group === id), disabled: id !== 'all' && !count ? true : null, onclick: () => { taste.group = id; draw(); } }, text, h('span', { class: 'muted' }, format(count, 'int')));
    const coverage = taste.window === 'week'
      ? `From the favorites of ${format(data.Players, 'int')} players of the last 7 days${data.Capped ? ' (the latest 5,000)' : ''}: ${format(data.Returning, 'int')} returning, ${format(data.New, 'int')} new.`
      : `From the favorites of ${format(data.Players, 'int')} of the ${format(data.Online, 'int')} players online${data.Pending ? ` (${format(data.Pending, 'int')} not read yet: players are read once they've stayed 3 minutes, 10 a minute across the games)` : ''}.`;
    const controls = h('div', { class: 'taste-controls' },
      h('div', { class: 'segmented', role: 'group', 'aria-label': 'Players' }, windowButton('now', 'Online now'), windowButton('week', 'Last 7 days')),
      h('div', { class: 'filters' }, chip('all', 'Everyone', data.Players), chip('returning', 'Returning', data.Returning), chip('new', 'New', data.New)));
    const head = [
      h('h2', { class: 'card-title' }, widget.Title),
      controls,
      h('p', { class: 'card-sub' }, coverage, ' A share is how many of them favorited it. Favorites only show what they liked enough to favorite, not everything they play.'),
    ];
    if (!size) return root.replaceChildren(stackPanel(null, ...head, h('p', { class: 'note empty' }, taste.window === 'week' ? 'No favorites read yet this week.' : 'No favorites read yet for the players online.')));

    const genres = [...data.Genres].filter((row) => countOf(row) > 0).sort((a, b) => countOf(b) - countOf(a)).slice(0, 10);
    const games = [...data.Games].filter((row) => countOf(row) > 0).sort((a, b) => countOf(b) - countOf(a)).slice(0, 15);
    const topShare = Math.max(0.01, ...genres.map((row) => countOf(row) / size), ...games.map((row) => countOf(row) / size));
    const split = (row) => (group === 'all' && data.Returning >= MIN_SPLIT && data.New >= MIN_SPLIT
      ? h('span', { class: 'taste-split muted', title: 'Share of returning players, then of new players' },
        h('span', { class: 'kind-dot returning' }), shareText(row.ReturningCount / data.Returning), ' ',
        h('span', { class: 'kind-dot new' }), shareText(row.NewCount / data.New))
      : null);
    const bar = (share) => h('div', { class: 'bar-track' }, h('div', { class: `bar-fill ${group}`, style: `width:${(share / topShare) * 100}%` }));

    const genreList = h('div', {},
      h('h3', { class: 'taste-sub' }, 'Genres'),
      genres.length ? h('div', { class: 'bars' }, genres.map((row) => h('div', { class: 'bar-row taste-genre' },
        h('span', { class: 'bar-label', title: row.Genre }, row.Genre),
        bar(countOf(row) / size),
        h('span', { class: 'bar-value' }, shareText(countOf(row) / size)),
        split(row) || h('span'))))
        : h('p', { class: 'note' }, 'Genres come in as their games are looked up (a few minutes).'));
    const gameList = h('div', {},
      h('h3', { class: 'taste-sub' }, 'Games'),
      h('ol', { class: 'taste-games' }, games.map((row) => h('li', {},
        gameIcon(row),
        h('div', { class: 'taste-game-text' },
          h('div', { class: 'taste-game-name' }, gameName(row), row.Ours ? h('span', { class: 'flag good' }, 'Ours') : null),
          h('div', { class: 'muted' }, [row.Genre, row.Sub].filter(Boolean).join(', ') || ' '),
          bar(countOf(row) / size)),
        h('div', { class: 'taste-game-num' }, h('strong', {}, shareText(countOf(row) / size)), h('span', { class: 'muted' }, format(countOf(row), 'int')), split(row))))));

    // Returning against new: what each favorites more
    const all = [...leans(data.Genres, data, (row) => row.Genre).map((item) => ({ ...item, kind: 'Genre' })),
      ...leans(data.Games, data, (row) => row.Name).map((item) => ({ ...item, kind: 'Game' }))];
    const side = (sign) => all.filter((item) => Math.sign(item.diff) === sign).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, 6);
    const leanList = (title, items, dot) => h('div', { class: 'taste-lean' },
      h('h3', { class: 'taste-sub' }, h('span', { class: `kind-dot ${dot}` }), title),
      items.length ? h('ul', {}, items.map((item) => h('li', {},
        h('span', { class: 'taste-lean-name' }, item.kind === 'Game' ? gameIcon(item.row, 20) : h('span', { class: 'tag' }, 'Genre'), item.kind === 'Game' ? gameName(item.row) : item.label),
        h('span', { class: 'muted', title: 'Share of returning players, then of new players' }, `${shareText(item.r)} vs ${shareText(item.n)}`),
        h('strong', {}, `+${Math.round(Math.abs(item.diff) * 100)} pts`))))
        : h('p', { class: 'note' }, 'No clear difference.'));
    const compare = data.Returning >= MIN_SPLIT && data.New >= MIN_SPLIT
      ? h('div', {},
        h('h3', { class: 'taste-sub taste-compare-title' }, 'Returning vs new'),
        h('p', { class: 'note' }, 'What one group favorites more than the other, in points of share. With few players, a few points is chance.'),
        h('div', { class: 'grid-2 taste-leans' }, leanList('Returning players favorite more', side(1), 'returning'), leanList('New players favorite more', side(-1), 'new')))
      : h('p', { class: 'note' }, `Returning and new are compared once each group has ${MIN_SPLIT} players with favorites read (now ${format(data.Returning, 'int')} and ${format(data.New, 'int')}).`);

    root.replaceChildren(stackPanel(null, ...head, h('div', { class: 'grid-2' }, genreList, gameList), compare));
  };
  draw();
  return root;
}

// The favorites part of a player's details
export function favoritesSection(favorites) {
  if (!favorites) return h('p', { class: 'note' }, 'Their favorited games are read once they\'ve stayed 3 minutes (10 players a minute across the games).');
  if (!favorites.Count) return h('p', { class: 'note' }, 'No favorited games (or they keep them private).');
  return h('div', {},
    h('ul', { class: 'pd-favs' }, favorites.Games.map((game) => h('li', {},
      gameIcon(game, 36),
      h('div', { class: 'taste-game-text' },
        h('div', { class: 'taste-game-name' }, gameName(game), game.Ours ? h('span', { class: 'flag good' }, 'Ours') : null),
        h('div', { class: 'muted' }, [game.Genre, game.Sub].filter(Boolean).join(', ') || ' '))))),
    h('p', { class: 'note' }, `${format(favorites.Count, 'int')} favorited${favorites.Count > favorites.Games.length ? `, the newest ${favorites.Games.length} shown` : ''}; read ${timeAgo(favorites.ReadAt)}, again after a week.`));
}
