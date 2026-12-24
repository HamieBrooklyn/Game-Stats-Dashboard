// Each game's next Roblox event: a tag with its date and time, and a card with the event itself on hover (or a click where the
// tag is a button). The mark on the tag is how far the update for it is, filling up as it gets there: a dashed ring
// (the game doesn't say), an empty ring (not published), half (published, not on every server), full (on every server).

import { format, h, timeAgo } from './format.js';

const DAY = 86400;
const day = (at) => new Date(at * 1000).toDateString();
const clock = (at) => new Date(at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const shortDate = (at) => new Date(at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });
const longDate = (at) => new Date(at * 1000).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const nowSeconds = () => Date.now() / 1000;

// "Today 18:00", "Tomorrow 18:00", "Dec 26, 18:00" (long: "Sat, Dec 26, 18:00"), in this browser's time
function dateText(at, long = false) {
  if (day(at) === day(nowSeconds())) return `Today ${clock(at)}`;
  if (day(at) === day(nowSeconds() + DAY)) return `Tomorrow ${clock(at)}`;
  return `${long ? longDate(at) : shortDate(at)}, ${clock(at)}`;
}
function until(at) {
  const minutes = Math.max(1, Math.ceil((at - nowSeconds()) / 60));
  if (minutes < 60) return `in ${minutes} min`;
  if (minutes < 48 * 60) return `in ${Math.floor(minutes / 60)} h${minutes % 60 && minutes < 600 ? ` ${minutes % 60} min` : ''}`;
  return `in ${Math.floor(minutes / 1440)} days`;
}
function span(event) {
  const same = day(event.start) === day(event.end);
  return `${longDate(event.start)}, ${clock(event.start)} to ${same ? '' : `${longDate(event.end)}, `}${clock(event.end)}`;
}

// The update for the event in words: { mark, tone, title, detail }
export function updateText(event) {
  const { state, have, servers, newest, version, publishedAt, gameStart } = event.update;
  const soon = event.start - nowSeconds() < DAY;
  const published = version ? `Version ${version}${publishedAt ? `, published ${timeAgo(publishedAt)},` : ''}` : 'The newest version';
  const count = (n) => `${n} ${n === 1 ? 'server' : 'servers'}`;
  const spread = version && newest !== null && servers ? `${published} runs on ${newest} of ${count(servers)}.` : version ? `${published} is the newest.` : '';
  switch (state) {
    case 'ready': return { mark: 'full', tone: 'good', title: servers ? 'On every server' : 'Published',
      detail: servers ? `${servers === 1 ? 'The one server running has' : `All ${count(servers)} have`} it and ${servers === 1 ? 'starts' : 'start'} it without a restart.${newest === 0 ? ` ${published} came out since, and no server runs that one yet.` : ''}` : `${published} has it. No server is running now; new ones start with it.` };
    case 'some': return { mark: 'half', tone: 'warn', title: `On ${have} of ${count(servers)}`, detail: `It's published, but ${count(servers - have)} still ${servers - have === 1 ? 'runs' : 'run'} an older version. Restart ${servers - have === 1 ? 'it' : 'them'} before it starts.` };
    case 'waiting': return { mark: 'half', tone: 'warn', title: 'New version, not running yet', detail: `${published} hasn't run on any server yet, so whether it has the event shows once one starts.` };
    case 'missing': return { mark: 'empty', tone: soon ? 'bad' : 'warn', title: 'Not published yet', detail: `${published} doesn't have this event.${have ? ` ${count(have)} on another version ${have === 1 ? 'does' : 'do'}.` : ''}` };
    case 'time': return { mark: 'wrong', tone: 'bad', title: 'Set to another time', detail: `The game starts it ${dateText(gameStart, true)}, Roblox says ${dateText(event.start, true)}. Change one of them.` };
    case 'unknown': return { mark: 'unsure', tone: '', title: "Servers can't be read right now", detail: spread };
    default: return { mark: 'unsure', tone: '', title: 'No auto events in this game yet', detail: `${spread} Whether that has this event can't be seen until the game uses auto events (Spotlight Admin).`.trim().replace(/^Whether that has/, 'Whether its servers have') };
  }
}

const mark = (text) => h('span', { class: `update-mark ${text.mark} ${text.tone}`, 'aria-hidden': 'true' });

// --- The card ---
let card = null; // { node, anchor, pinned, draw }
let closing = null;
function close() {
  clearTimeout(closing);
  clearInterval(card?.timer);
  card?.node.remove();
  card?.anchor.setAttribute?.('aria-expanded', 'false');
  card = null;
}
const closeSoon = () => { if (!card?.pinned) { clearTimeout(closing); closing = setTimeout(close, 160); } };

function contents(events) {
  const event = events.next || events.now;
  const update = event.update && updateText(event);
  return [
    event.image ? h('img', { class: 'event-art', src: event.image, alt: '', referrerpolicy: 'no-referrer', onerror: (error) => error.currentTarget.remove() }) : null,
    h('div', { class: 'event-body' },
      h('p', { class: 'event-when' }, h('strong', {}, events.next ? `Starts ${until(event.start)}` : 'On now'), ' ', span(event)),
      h('h3', {}, event.title),
      event.subtitle && event.subtitle !== event.title ? h('p', { class: 'event-sub' }, event.subtitle) : null,
      event.about ? h('p', { class: 'event-about' }, event.about) : null,
      update ? h('div', { class: 'event-update' }, mark(update), h('div', {}, h('strong', {}, update.title), h('p', {}, update.detail))) : null,
      events.next && events.now ? h('p', { class: 'event-about' }, `On now: ${events.now.title}, until ${dateText(events.now.end, true)}.`) : null,
      h('p', { class: 'event-foot' },
        h('a', { href: `https://www.roblox.com/events/${encodeURIComponent(event.id)}`, target: '_blank', rel: 'noopener noreferrer' }, 'Open on Roblox'),
        event.going !== null ? h('span', {}, `${format(event.going, 'int')} going`) : null,
        event.visibility === 'private' ? h('span', {}, 'Private event') : null)),
  ];
}

function open(anchor, events, pinned = false) {
  clearTimeout(closing);
  if (card?.anchor === anchor) { card.pinned ||= pinned; return; }
  close();
  const node = h('div', { class: 'event-card', popover: 'manual', role: 'dialog', 'aria-label': 'Next event', onpointerenter: () => clearTimeout(closing), onpointerleave: closeSoon }, contents(events));
  document.body.append(node);
  node.showPopover?.();
  const place = () => {
    const at = anchor.getBoundingClientRect(), box = node.getBoundingClientRect(), edge = 8;
    const below = at.bottom + 6 + box.height <= innerHeight - edge;
    node.style.left = `${Math.max(edge, Math.min(at.left, innerWidth - box.width - edge))}px`;
    node.style.top = `${Math.max(edge, below ? at.bottom + 6 : at.top - 6 - box.height >= edge ? at.top - 6 - box.height : innerHeight - box.height - edge)}px`;
  };
  place();
  node.querySelector('img')?.addEventListener('error', place);
  anchor.setAttribute('aria-expanded', 'true');
  // (A refresh draws the page again under it: the tag it belongs to is gone then)
  card = { node, anchor, pinned, timer: setInterval(() => { if (!anchor.isConnected) close(); }, 500) };
}
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !card) return;
  const { anchor } = card;
  if (card.node.contains(document.activeElement)) anchor.focus();
  close();
});
document.addEventListener('pointerdown', (event) => { if (card && !card.node.contains(event.target) && !card.anchor.contains(event.target)) close(); });
document.addEventListener('scroll', (event) => { if (card && !card.node.contains(event.target)) close(); }, { capture: true, passive: true });
window.addEventListener('hashchange', close);

// --- The tag ---
// button: it can be clicked and tabbed to (not inside a link, like in the rail). long: the header's, with the state in
// words. Null when the game has nothing coming up.
export function eventTag(game, { button = false, long = false } = {}) {
  const events = game?.events;
  const event = events?.next || events?.now;
  if (!event) return null;
  const update = event.update && updateText(event);
  const text = events.next ? dateText(event.start, long) : 'On now';
  const near = events.next && event.start - nowSeconds() < DAY;
  const show = (pointer) => { if (pointer.pointerType !== 'touch') open(tag, events); };
  const tag = h(button ? 'button' : 'span', {
    class: `event-tag${near ? ' near' : ''}${long ? ' long' : ''}`, type: button ? 'button' : null, 'aria-expanded': button ? 'false' : null, 'aria-haspopup': button ? 'dialog' : null,
    onpointerenter: show, onpointerleave: closeSoon,
    onclick: button ? (click) => {
      click.stopPropagation();
      if (card?.anchor === tag && card.pinned) return close();
      open(tag, events, true);
      if (click.detail === 0) card.node.querySelector('a')?.focus(); // (from the keyboard)
    } : null,
  }, update ? mark(update) : null, h('span', { class: 'sr-only' }, events.next ? 'Next event ' : 'Event '), long && events.next ? 'Next event ' : null, h('b', {}, text),
  long && update ? h('span', { class: 'event-tag-state' }, update.title) : h('span', { class: 'sr-only' }, `: ${event.title}. ${update ? update.title : ''}`));
  return tag;
}
