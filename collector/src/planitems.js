// What may be on a planning board. Everything a browser sends is somebody else's data to everyone else on the board, so
// only known fields of known kinds are kept, in their right shape; the rest is dropped.

export const KINDS = ['note', 'text', 'list', 'frame', 'shape', 'draw', 'image', 'video', 'clip', 'web', 'word', 'game', 'link'];
export const COLORS = ['yellow', 'orange', 'red', 'pink', 'purple', 'blue', 'green', 'gray', 'ink', 'white'];
export const ID = /^[A-Za-z0-9_-]{6,32}$/;
export const FILE = /^[A-Za-z0-9_-]{22}$/;
const FAR = 1e6; // the canvas's edge

const number = (least, most, digits = 1) => (value) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.min(most, Math.max(least, value)) * 10 ** digits) / 10 ** digits : undefined);
const words = (most) => (value) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').slice(0, most) : undefined);
const among = (list) => (value) => (list.includes(value) ? value : undefined);
const id = (value) => (typeof value === 'string' && ID.test(value) ? value : undefined);
const file = (value) => (typeof value === 'string' && FILE.test(value) ? value : undefined);
const whole = (value) => (Number.isSafeInteger(value) && value > 0 ? value : undefined);
const address = (value) => {
  try {
    const url = new URL(String(value));
    return /^https?:$/.test(url.protocol) && url.href.length <= 2000 ? url.href : undefined;
  } catch {
    return undefined;
  }
};
const picture = (value) => (typeof value === 'string' && /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\/[^\s"'<>]*$/i.test(value) && value.length < 500 ? value : undefined);
const rows = (value) => (Array.isArray(value) ? value.slice(0, 200).map((row) => ({ id: id(row?.id) || Math.random().toString(36).slice(2, 10).padEnd(8, '0'), text: words(500)(row?.text) ?? '', done: row?.done === true })) : undefined);
// A stroke's points, x and y in turn, as thousandths of its box
const points = (value) => (Array.isArray(value) && value.length >= 4 && value.length <= 6000 && value.length % 2 === 0 && value.every((entry) => Number.isFinite(entry)) ? value.map((entry) => Math.round(Math.min(1000, Math.max(0, entry)))) : undefined);
// How a word was doing when it was put on the board
const share = (value) => (value === null ? null : number(-1, 10000, 4)(value));

const SHARED = { x: number(-FAR, FAR), y: number(-FAR, FAR), w: number(8, 20000), h: number(8, 20000), z: number(-1e9, 1e9, 3) };
const FIELDS = {
  note: { ...SHARED, text: words(8000), color: among(COLORS), size: among(['s', 'm', 'l']) },
  text: { ...SHARED, text: words(8000), color: among(COLORS), size: among(['s', 'm', 'l', 'xl']) },
  list: { ...SHARED, title: words(200), rows, color: among(COLORS) },
  frame: { ...SHARED, title: words(200), color: among(COLORS) },
  shape: { ...SHARED, form: among(['box', 'oval']), text: words(2000), color: among(COLORS) },
  draw: { ...SHARED, points, color: among(COLORS), width: number(1, 40) },
  image: { ...SHARED, file, name: words(200) },
  video: { ...SHARED, file, name: words(200) },
  clip: { ...SHARED, video: (value) => (typeof value === 'string' && /^[\w-]{11}$/.test(value) ? value : undefined), start: number(0, 86400, 0) },
  web: { ...SHARED, url: address, title: words(300) },
  word: { ...SHARED, word: words(80), week: share, month: share, players: number(0, 1e10, 0), at: number(0, 1e11, 0) },
  game: { ...SHARED, game: (value) => (typeof value === 'string' && /^[\w-]{1,80}$/.test(value) ? value : undefined), universe: whole, place: whole, name: words(150), icon: picture },
  link: { from: id, to: id, text: words(200), color: among(COLORS), z: SHARED.z },
};
const NEEDS = { note: ['x', 'y', 'w', 'h'], image: ['x', 'y', 'w', 'h', 'file'], video: ['x', 'y', 'w', 'h', 'file'], draw: ['x', 'y', 'w', 'h', 'points'], clip: ['x', 'y', 'w', 'h', 'video'], web: ['x', 'y', 'w', 'h', 'url'], word: ['x', 'y', 'w', 'h', 'word'], link: ['from', 'to'] };

// A change to an item (or a new one), cleaned: { id, kind?, ...fields }, or null when it can't be used.
// before: the item as it is now, or undefined for a new one.
export function cleanItem(change, before) {
  if (!change || typeof change !== 'object' || !id(change.id)) return null;
  const kind = before ? before.kind : among(KINDS)(change.kind);
  if (!kind) return null;
  const clean = before ? { id: change.id } : { id: change.id, kind };
  for (const [name, check] of Object.entries(FIELDS[kind])) {
    if (!(name in change)) continue;
    const value = check(change[name]);
    if (value !== undefined) clean[name] = value;
  }
  if (!before && (NEEDS[kind] || ['x', 'y', 'w', 'h']).some((name) => clean[name] === undefined)) return null;
  if (!before && kind === 'link' && clean.from === clean.to) return null;
  return clean;
}

// One line about an item, for quotes, the chat and the AI
export function labelOf(item) {
  const short = (value, most = 80) => { const line = String(value || '').replace(/\s+/g, ' ').trim(); return line.length > most ? `${line.slice(0, most - 1)}…` : line; };
  switch (item.kind) {
    case 'list': return short(item.title) || 'List';
    case 'frame': return short(item.title) || 'Section';
    case 'word': return item.word;
    case 'game': return short(item.name) || 'Game';
    case 'image': return short(item.name) || 'Picture';
    case 'video': return short(item.name) || 'Video';
    case 'clip': return 'YouTube video';
    case 'web': return short(item.title || item.url);
    case 'draw': return 'Drawing';
    case 'link': return short(item.text) || 'Arrow';
    default: return short(item.text) || { note: 'Empty note', text: 'Empty text', shape: 'Shape' }[item.kind];
  }
}
