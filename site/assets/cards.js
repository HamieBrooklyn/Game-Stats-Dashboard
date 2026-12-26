// What's on a planning board, one kind at a time: how big it starts, how it's drawn, and where arrows run. The board
// itself (moving, choosing, sending changes) is canvas.js.

import { h, format } from './format.js';
import { gameMark, shortName } from './games.js';
import { fileUrl } from './live.js';
import { icon, linked } from './planui.js';
import { growthText } from './trends.js';

export const SIZES = { note: [200, 160], text: [320, 48], list: [260, 150], frame: [720, 480], box: [200, 120], oval: [200, 130], word: [220, 92], game: [260, 104], web: [280, 76], clip: [400, 262], image: [360, 240], video: [420, 270] };
export const COLORS = ['yellow', 'orange', 'red', 'pink', 'purple', 'blue', 'green', 'gray', 'ink', 'white'];
export const TYPED = ['note', 'text', 'list', 'frame', 'shape', 'link']; // the ones you write in
export const COLORED = ['note', 'text', 'list', 'frame', 'shape', 'draw', 'link'];
const LETTERS = { note: { s: 13, m: 16, l: 24 }, text: { s: 16, m: 26, l: 42, xl: 68 } };
export const TITLE = 30; // the bar under a video that it's dragged by
export const keepsShape = (item) => ['image', 'video', 'clip', 'draw'].includes(item.kind);

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...children) => {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...children);
  return node;
};

// A smooth line through a stroke's points (x and y in turn)
export function strokePath(points, width, height) {
  const at = (index) => [(points[index * 2] / 1000) * width, (points[index * 2 + 1] / 1000) * height];
  const count = points.length / 2, round = (value) => Math.round(value * 10) / 10;
  let d = `M${at(0).map(round)}`;
  for (let i = 1; i < count - 1; i++) {
    const [x, y] = at(i), [nx, ny] = at(i + 1);
    d += `Q${round(x)},${round(y)} ${round((x + nx) / 2)},${round((y + ny) / 2)}`;
  }
  return `${d}L${at(count - 1).map(round)}`;
}

// From one box's edge to the other's: leaves and arrives at the sides that face each other
export function arrowPath(a, b) {
  const ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2;
  // the gap between them decides, so side-by-side boxes connect sideways however tall they are
  const across = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w)), down = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  const sideways = across >= down;
  const from = sideways ? [bx > ax ? a.x + a.w : a.x, ay] : [ax, by > ay ? a.y + a.h : a.y];
  const to = sideways ? [bx > ax ? b.x : b.x + b.w, by] : [bx, by > ay ? b.y : b.y + b.h];
  const way = sideways ? (bx > ax ? 1 : -1) : by > ay ? 1 : -1;
  const bend = Math.max(24, Math.min(160, (sideways ? Math.abs(to[0] - from[0]) : Math.abs(to[1] - from[1])) / 2));
  const c1 = sideways ? [from[0] + way * bend, from[1]] : [from[0], from[1] + way * bend], c2 = sideways ? [to[0] - way * bend, to[1]] : [to[0], to[1] - way * bend];
  const tip = sideways ? [[to[0] - way * 13, to[1] - 7], [to[0] - way * 13, to[1] + 7]] : [[to[0] - 7, to[1] - way * 13], [to[0] + 7, to[1] - way * 13]];
  const stop = sideways ? [to[0] - way * 9, to[1]] : [to[0], to[1] - way * 9];
  return { d: `M${from}C${c1} ${c2} ${stop}`, head: `M${to}L${tip[0]}L${tip[1]}Z`, middle: [(from[0] + 3 * c1[0] + 3 * c2[0] + to[0]) / 8, (from[1] + 3 * c1[1] + 3 * c2[1] + to[1]) / 8] };
}
export function arrowNode() {
  const wide = svg('path', { class: 'pl-arrow-hit' }), line = svg('path', { class: 'pl-arrow-line' }), head = svg('path', { class: 'pl-arrow-head' });
  const node = svg('g', { class: 'pl-arrow' }, wide, line, head);
  node.place = ({ d, head: tip }) => { wide.setAttribute('d', d); line.setAttribute('d', d); head.setAttribute('d', tip); };
  return node;
}

// The inside of a card. env: { edit (may I change it), wordNow(word), gameNow(universe), ours(game id), tick(item, row),
// ready(item, node) (its size is known now) }
export function cardInside(item, env) {
  switch (item.kind) {
    case 'note': case 'text': case 'shape':
      return [h('div', { class: 'pl-words', style: LETTERS[item.kind] ? `font-size:${LETTERS[item.kind][item.size || 'm']}px` : null }, item.text ? linked(item.text) : h('span', { class: 'pl-blank' }, item.kind === 'note' ? (env.edit ? 'Double-click to write' : '') : item.kind === 'text' ? 'Text' : ''))];
    case 'list': {
      const rows = item.rows || [], done = rows.filter((row) => row.done).length;
      return [h('div', { class: 'pl-list-title' }, h('strong', {}, item.title || 'List'), rows.length ? h('small', {}, `${done}/${rows.length}`) : null),
        h('ul', { class: 'pl-list' }, rows.map((row) => h('li', { class: row.done ? 'done' : null }, h('input', { type: 'checkbox', checked: row.done, disabled: !env.edit, 'aria-label': row.text || 'Item', onchange: () => env.tick(item, row.id) }), h('span', {}, linked(row.text))))),
        rows.length ? null : h('span', { class: 'pl-blank' }, env.edit ? 'Double-click to write' : '')];
    }
    case 'frame': return [h('div', { class: 'pl-frame-title' }, item.title || 'Section')];
    case 'draw': {
      const box = svg('svg', { viewBox: `0 0 ${item.w} ${item.h}`, 'aria-hidden': 'true' });
      // (two of them: a wide one nobody sees, to grab a thin line by)
      for (const name of ['pl-ink-hit', 'pl-ink']) box.append(svg('path', { class: name, d: strokePath(item.points, item.w, item.h) }));
      return [box];
    }
    case 'image': return [h('img', { src: fileUrl(item.file), alt: item.name || 'Picture', draggable: 'false', loading: 'lazy', decoding: 'async' })];
    case 'video': return [h('video', { class: 'pl-live', src: fileUrl(item.file), controls: true, preload: 'metadata', playsinline: true }), h('div', { class: 'pl-bar' }, icon('picture'), h('span', {}, item.name || 'Video'))];
    case 'clip': {
      const holder = h('div', { class: 'pl-clip' });
      const play = h('button', { type: 'button', class: 'pl-play', 'aria-label': 'Play', onclick: () => holder.replaceChildren(h('iframe', { class: 'pl-live', src: `https://www.youtube-nocookie.com/embed/${item.video}?autoplay=1&rel=0${item.start ? `&start=${item.start}` : ''}`, title: 'YouTube video', allow: 'autoplay; encrypted-media; fullscreen; picture-in-picture', referrerpolicy: 'strict-origin-when-cross-origin', allowfullscreen: true })) }, h('i'));
      holder.append(h('img', { src: `https://i.ytimg.com/vi/${item.video}/hqdefault.jpg`, alt: '', draggable: 'false', referrerpolicy: 'no-referrer' }), play);
      return [holder, h('div', { class: 'pl-bar' }, icon('picture'), h('a', { href: `https://www.youtube.com/watch?v=${item.video}`, target: '_blank', rel: 'noopener noreferrer', draggable: 'false' }, 'YouTube'))];
    }
    case 'web': {
      const url = new URL(item.url);
      return [h('span', { class: 'pl-web-mark' }, url.hostname.replace(/^www\./, '').charAt(0).toUpperCase()), h('span', { class: 'pl-web-about' }, h('strong', {}, item.title || url.hostname.replace(/^www\./, '')), h('a', { href: item.url, target: '_blank', rel: 'noopener noreferrer', draggable: 'false' }, `${url.hostname.replace(/^www\./, '')}${url.pathname === '/' ? '' : url.pathname}`))];
    }
    case 'word': {
      const now = env.wordNow(item.word), then = item.week === null || item.week === undefined ? null : { pct: item.week };
      const week = now?.week || then, up = week ? week.fresh || week.pct > 0.005 : false;
      const players = now?.roblox?.players ?? item.players;
      return [h('div', { class: 'pl-word-top' }, h('strong', {}, item.word), week ? h('span', { class: `pl-growth ${up ? 'up' : week.pct < -0.005 ? 'down' : ''}` }, growthText(week), week.fresh ? '' : h('i', {}, ' a week')) : null),
        h('small', {}, players ? `${format(players, 'big')} playing on Roblox` : 'Not in a Roblox title yet'),
        now?.week && then && !now.week.fresh && Math.abs(now.week.pct - then.pct) > 0.05 ? h('small', {}, `${growthText(then)} when it was added`) : null];
    }
    case 'game': {
      const ours = item.game ? env.ours(item.game) : null, now = ours || (item.universe ? env.gameNow(item.universe) : null);
      const playing = ours ? ours.online : now?.playing, place = ours?.place || item.place || now?.place;
      return [gameMark({ ...item, icon: now?.icon || item.icon }, 64), h('div', { class: 'pl-game-about' }, h('strong', {}, shortName(now?.name || item.name || 'Game')), Number.isFinite(playing) ? h('small', {}, `${format(playing, 'int')} playing now`) : null,
        ours ? h('a', { href: `#/overview?game=${encodeURIComponent(item.game)}`, draggable: 'false' }, 'Its stats') : place ? h('a', { href: `https://www.roblox.com/games/${place}`, target: '_blank', rel: 'noopener noreferrer', draggable: 'false' }, 'On Roblox') : null)];
    }
    default: return [];
  }
}
export function cardClass(item) {
  return `pl-item pl-k-${item.kind}${item.kind === 'shape' && item.form === 'oval' ? ' oval' : ''}${COLORED.includes(item.kind) ? ` c-${item.color || { note: 'yellow', list: 'white', frame: 'gray', shape: 'white' }[item.kind] || 'ink'}` : ''}`;
}

// What a pasted or dropped address is: a YouTube video, a Roblox game, or just a link
export function readAddress(text) {
  let url;
  try { url = new URL(text.trim()); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || /\s/.test(text.trim())) return null;
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  const video = host === 'youtu.be' ? url.pathname.slice(1) : host === 'youtube.com' ? url.searchParams.get('v') || /^\/(?:shorts|embed|live)\/([\w-]{11})/.exec(url.pathname)?.[1] : null;
  if (video && /^[\w-]{11}$/.test(video)) {
    const start = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(url.searchParams.get('t') || url.searchParams.get('start') || '');
    return { kind: 'clip', video, start: start ? (Number(start[1]) || 0) * 3600 + (Number(start[2]) || 0) * 60 + (Number(start[3]) || 0) : 0 };
  }
  const place = host === 'roblox.com' ? /^\/(?:[a-z-]+\/)?games\/(\d+)/i.exec(url.pathname)?.[1] || (/^\/games\/start/.test(url.pathname) ? url.searchParams.get('placeId') : null) : null;
  if (place) return { kind: 'game', place: Number(place), url: url.href };
  return { kind: 'web', url: url.href, title: '' };
}

// One line about an item, for quotes (the collector's labelOf in planitems.js says the same)
export function labelOf(item) {
  const short = (value) => { const line = String(value || '').replace(/\s+/g, ' ').trim(); return line.length > 60 ? `${line.slice(0, 59)}…` : line; };
  return { list: () => short(item.title) || 'List', frame: () => short(item.title) || 'Section', word: () => item.word, game: () => shortName(item.name) || 'Game', image: () => short(item.name) || 'Picture', video: () => short(item.name) || 'Video', clip: () => 'YouTube video', web: () => short(item.title || item.url), draw: () => 'Drawing', link: () => short(item.text) || 'Arrow' }[item.kind]?.()
    || short(item.text) || { note: 'Empty note', text: 'Empty text', shape: 'Shape' }[item.kind] || item.kind;
}
