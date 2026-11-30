// The Live page's servers (the Servers widget): each server as a card with its players' Roblox avatars, ringed by
// whether they're back (returning) or new. Click a player to focus them (a short summary under their server),
// click again or "More" for everything their save says (a dialog). Click a server's name to see only it.
// The focus survives the page's 15-second refreshes.

import { format, h, timeAgo } from './format.js';

const focus = { game: null, server: null, player: null }; // player: user id (or name, when it has none)
let filter = 'all'; // 'all' | 'returning' | 'new'

const KIND_TEXT = { returning: 'Returning', new: 'New', unknown: 'Not read yet' };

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
    return bits.join(' · ');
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
        h('div', { class: 'muted' }, `@${person.Name}`, person.UserId ? ` · ${person.UserId}` : ''),
        h('div', { class: 'pd-kind' }, h('span', { class: `flag ${person.Kind === 'returning' ? 'good' : ''}` }, KIND_TEXT[person.Kind]), h('span', {}, kindLine(person))),
        h('div', { class: 'muted' }, `In server ${person.Server || '—'}${person.ServerPrivate ? ' (private)' : ''}`, person.SeenFrom ? ` · online since ${timeAgo(person.SeenFrom).replace(' ago', '')}` : '')),
      h('button', { class: 'button icon-button pd-close', type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() }, '✕')),
  ];
  if (stats) {
    const visits = person.Session || stats.Sessions || 0;
    nodes.push(h('div', { class: 'pd-facts' },
      fact('First played', `${dateText(stats.FirstJoinAt)}${stats.FirstJoinAt ? ` · ${timeAgo(stats.FirstJoinAt)}` : ''}`),
      fact('Visits', format(visits, 'int')),
      fact('Days played', format(person.Days ?? stats.Days, 'int')),
      fact('Time played', format(stats.Playtime, 'dur')),
      fact('Average visit', stats.Sessions > 0 ? format(stats.Playtime / stats.Sessions, 'dur') : '—'),
      fact('Robux spent', format(stats.Spent, 'robux')),
      fact('Purchases', format(stats.Purchases, 'int')),
      fact('First purchase', stats.FirstPurchaseAt ? dateText(stats.FirstPurchaseAt) : 'Never'),
      fact('Platform', stats.Platform || '—'),
      fact('Country', stats.Country ? `${flag(stats.Country)} ${stats.Country}` : '—')));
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
  if (data.saved.length) {
    nodes.push(h('details', { class: 'pd-saved' },
      h('summary', {}, `Everything else in their save (${data.saved.length})`),
      h('dl', {}, data.saved.flatMap(([key, value]) => [h('dt', {}, key), h('dd', {}, savedValue(value))]))));
  }
  nodes.push(h('div', { class: 'pd-foot' },
    h('span', { class: 'note' }, data.readAt ? `Save read ${timeAgo(data.readAt)}; read again every 5 minutes while they're online.` : ''),
    profile ? h('a', { class: 'button', href: profile, target: '_blank', rel: 'noopener noreferrer' }, 'Roblox profile ↗') : null));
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
        h('button', { class: 'button icon-button pd-close', type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() }, '✕')));
  }
}

// --- The widget ---
export function serversWidget(widget, ctx = {}) {
  const game = widget.Game;
  if (focus.game !== game) Object.assign(focus, { game, server: null, player: null });
  const servers = widget.Servers || [];
  if (focus.server && !servers.some((server) => server.Id === focus.server)) focus.server = null;
  const root = h('section', { class: 'card servers-card' });

  const draw = () => {
    const shown = focus.server ? servers.filter((server) => server.Id === focus.server) : servers;
    const chip = (id, label, count) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(filter === id), onclick: () => { filter = id; draw(); } }, label, h('span', { class: 'muted' }, format(count, 'int')));
    const head = h('div', { class: 'servers-head' },
      h('h3', { class: 'card-title' }, focus.server ? `Server ${focus.server.slice(0, 8)}` : 'Servers',
        h('span', { class: 'meta' }, widget.Known ? `${format(widget.Returning, 'int')} of ${format(widget.Known, 'int')} players are back` : 'Reading who they are…')),
      h('div', { class: 'filters' },
        chip('all', 'Everyone', widget.Online),
        chip('returning', 'Returning', widget.Returning),
        chip('new', 'New', widget.New),
        focus.server ? h('button', { class: 'button small', type: 'button', onclick: () => { focus.server = null; draw(); } }, '← All servers') : null));
    if (!servers.length) return root.replaceChildren(head, h('p', { class: 'note' }, 'No servers running right now.'));
    const cards = shown.map((server) => {
      const people = [...server.People].sort((a, b) => (b.Kind === 'returning') - (a.Kind === 'returning') || (b.Session || 0) - (a.Session || 0));
      const focused = people.find((person) => keyOf(person) === focus.player);
      const share = server.Returning + server.New ? server.Returning / (server.Returning + server.New) : null;
      return h('article', { class: `srv${focus.server ? ' wide' : ''}` },
        h('button', { class: 'srv-head', type: 'button', title: focus.server ? 'Show every server' : 'Show only this server',
          onclick: () => { focus.server = focus.server ? null : server.Id; draw(); } },
          h('span', { class: 'srv-id' }, server.Short),
          server.Private ? h('span', { class: 'flag' }, 'Private') : null,
          server.Outdated ? h('span', { class: 'flag bad' }, 'Old version') : null,
          h('span', { class: 'spacer' }),
          h('span', { class: 'srv-count' }, `${format(server.Players, 'int')} player${server.Players === 1 ? '' : 's'}`)),
        h('div', { class: 'srv-meta' },
          h('span', {}, `v${server.Version}`), h('span', {}, `up ${format(server.Uptime, 'dur')}`), h('span', {}, `${format(server.Fps, 'int')} FPS`),
          share !== null ? h('span', { class: 'srv-back' }, h('span', { class: 'srv-back-bar', 'aria-hidden': 'true' }, h('span', { style: `width:${share * 100}%` })), `${server.Returning} back · ${server.New} new`) : null),
        people.length
          ? h('div', { class: 'srv-people' }, people.map((person) => {
            const key = keyOf(person);
            const match = filter === 'all' || person.Kind === filter;
            return h('button', {
              class: `pl${match ? '' : ' dim'}`, type: 'button', 'aria-pressed': String(key === focus.player),
              title: `${person.DisplayName || person.Name} (@${person.Name}) · ${KIND_TEXT[person.Kind]}`,
              onclick: () => {
                if (focus.player === key) return openPlayer(game, person, ctx); // a second click: everything about them
                focus.player = key;
                draw();
              },
            }, h('span', { class: 'pl-pic' }, avatar(person, 52), badge(person)), h('span', { class: 'pl-name' }, person.DisplayName || person.Name));
          }))
          : h('p', { class: 'note' }, server.Players ? 'The server didn\'t list its players.' : 'Empty.'),
        focused ? h('div', { class: 'pl-focus' },
          avatar(focused, 44),
          h('div', { class: 'pl-focus-text' },
            h('div', {}, h('strong', {}, focused.DisplayName || focused.Name), h('span', { class: 'muted' }, ` @${focused.Name}`)),
            h('div', { class: 'muted' }, h('span', { class: `kind-dot ${focused.Kind}` }), `${KIND_TEXT[focused.Kind]} · ${kindLine(focused)}`),
            focused.Kind !== 'unknown' && focused.Playtime !== undefined ? h('div', { class: 'pl-focus-facts' },
              h('span', {}, `${format(focused.Playtime, 'dur')} played`),
              h('span', {}, focused.Spent ? `${format(focused.Spent, 'robux')} spent` : 'Never bought'),
              focused.FirstJoinAt ? h('span', {}, `first played ${dateText(focused.FirstJoinAt)}`) : null,
              focused.Platform ? h('span', {}, focused.Platform) : null,
              focused.Country ? h('span', {}, `${flag(focused.Country)} ${focused.Country}`) : null) : null),
          h('div', { class: 'pl-focus-actions' },
            h('button', { class: 'button small primary', type: 'button', onclick: () => openPlayer(game, focused, ctx) }, 'More'),
            h('button', { class: 'button small', type: 'button', 'aria-label': 'Unfocus', onclick: () => { focus.player = null; draw(); } }, '✕'))) : null);
    });
    root.replaceChildren(head,
      h('div', { class: 'legend servers-legend' },
        h('span', { class: 'legend-item' }, h('span', { class: 'kind-dot returning' }), 'Returning (×visits; + played before stats)'),
        h('span', { class: 'legend-item' }, h('span', { class: 'kind-dot new' }), 'New'),
        h('span', { class: 'legend-item' }, h('span', { class: 'kind-dot unknown' }), 'Not read yet'),
        h('span', { class: 'note' }, 'Click a player to focus them, again for everything about them.')),
      h('div', { class: `srv-grid${focus.server ? ' one' : ''}` }, cards));
  };
  draw();
  return root;
}
