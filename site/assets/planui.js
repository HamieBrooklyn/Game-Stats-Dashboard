// Small pieces the planning pages and the chat share: icons, faces, a menu, a dialog, and Markdown for the AI's answers.

import { h } from './format.js';

const PATHS = {
  back: 'M15 5l-7 7 7 7', close: 'M6 6l12 12M6 18 18 6', plus: 'M12 5v14M5 12h14', more: 'M5 12h.01M12 12h.01M19 12h.01',
  select: 'M5 3l14 8-6 1.500L10 19z', hand: 'M8 12V6a1.500 1.500 0 0 1 3 0v5M11 10V4.500a1.500 1.500 0 0 1 3 0V11M14 11V6a1.500 1.500 0 0 1 3 0v8a6 6 0 0 1-6 6h-.500a6 6 0 0 1-5-2.700L3.500 14a1.500 1.500 0 0 1 2.500-1.500L8 14.500',
  note: 'M5 4h14v10l-5 6H5zM14 20v-6h5', text: 'M5 7V5h14v2M12 5v14M9 19h6', list: 'M4 6l1.500 1.500L8 5M4 13l1.500 1.500L8 12M11 6.500h9M11 13.500h9M11 20h9M5 20h1', frame: 'M7 3v18M17 3v18M3 7h18M3 17h18',
  box: 'M4 6h16v12H4z', oval: 'M12 5c5 0 9 3 9 7s-4 7-9 7-9-3-9-7 4-7 9-7z', pen: 'M4 20l1-4L16.500 4.500l3 3L8 19zM14 7l3 3', eraser: 'M9 19h11M5 14l8.500-8.500 6 6L12 19H8z', arrow: 'M5 19 19 5M10 5h9v9',
  picture: 'M4 5h16v14H4zM4 16l5-5 4 4 2.500-2.500L20 17M15.500 9h.01', undo: 'M8 5 4 9l4 4M4 9h10a5.500 5.500 0 0 1 0 11H9', redo: 'M16 5l4 4-4 4M20 9H10a5.500 5.500 0 0 0 0 11h5', fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1', trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13', front: 'M12 20V6M6 11l6-6 6 6', behind: 'M12 4v14M6 13l6 6 6-6', spark: 'M12 3l2.200 6.300L20.500 12l-6.300 2.200L12 21l-2.200-6.800L3.500 12l6.300-2.700z',
  chat: 'M4 5h16v11H11l-5 4v-4H4z', send: 'M4 12 20 4l-5 16-3.500-6.500z', trend: 'M3 17l6-6 4 4 8-9M15 6h6v6', games: 'M4 8h16v9H4zM8 11v3M6.500 12.500h3M15 12.500h.01M17.500 12.500h.01', people: 'M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM2.500 20a6.500 6.500 0 0 1 13 0M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14.500a6.500 6.500 0 0 1 3.500 5.500',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1', stop: 'M7 7h10v10H7z', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l4.500 4.500', panel: 'M4 5h16v14H4zM15 5v14', edit: 'M4 20l1-4L16.500 4.500l3 3L8 19z', star: 'M12 4l2.500 5.300 5.500.700-4 4 1 5.800L12 17l-5 2.800 1-5.800-4-4 5.500-.700z', check: 'M5 12.500l4.500 4.500L19 7',
};
const NS = 'http://www.w3.org/2000/svg';
export function icon(name) {
  const svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', PATHS[name]);
  if (name === 'more') path.setAttribute('stroke-width', '3');
  svg.append(path);
  return svg;
}
export const iconButton = (name, label, onclick, extra = {}) => h('button', { type: 'button', class: 'icon-button', 'aria-label': label, title: label, onclick, ...extra }, icon(name));

// Somebody's avatar, or their first letter
export function faceOf(person, size = 32) {
  const letter = () => h('span', { class: 'face blank', style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px`, 'aria-hidden': 'true' }, (person.name || '?').charAt(0).toUpperCase());
  if (!person.face) return letter();
  return h('img', { class: 'face', src: person.face, alt: '', width: size, height: size, loading: 'lazy', referrerpolicy: 'no-referrer', style: `width:${size}px;height:${size}px`, onerror: (event) => event.currentTarget.replaceWith(letter()) });
}

// A menu under (or over) a button: entries { label, run, icon?, danger?, on? } or null for a line
let openMenu = null;
export function closeMenu() { openMenu?.remove(); openMenu = null; }
export function menu(anchor, entries) {
  const again = openMenu?.anchor === anchor;
  closeMenu();
  if (again) return;
  const list = h('div', { class: 'pl-menu', role: 'menu' }, entries.filter((entry) => entry !== undefined && entry !== false).map((entry) => (entry === null ? h('hr') : entry instanceof Node ? entry
    : h('button', { type: 'button', role: 'menuitem', class: entry.danger ? 'danger' : null, 'aria-checked': entry.on === undefined ? null : String(entry.on), onclick: () => { closeMenu(); anchor.focus?.(); entry.run(); } }, entry.icon ? (entry.icon instanceof Node ? entry.icon : icon(entry.icon)) : null, h('span', {}, entry.label)))));
  (anchor.closest('dialog[open]') || document.body).append(list);
  const box = anchor.getBoundingClientRect(), width = list.offsetWidth, height = list.offsetHeight;
  list.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, box.right - width < 8 ? box.left : box.left + width > innerWidth - 8 ? box.right - width : box.left))}px`;
  list.style.top = `${box.bottom + height + 8 > innerHeight && box.top > height ? box.top - height - 6 : Math.min(box.bottom + 6, innerHeight - height - 8)}px`;
  list.anchor = anchor;
  openMenu = list;
  list.querySelector('button')?.focus({ preventScroll: true });
}
document.addEventListener('pointerdown', (event) => { if (openMenu && !openMenu.contains(event.target) && !openMenu.anchor.contains(event.target)) closeMenu(); }, true);
document.addEventListener('keydown', (event) => {
  if (!openMenu) return;
  if (event.key === 'Escape') { event.stopPropagation(); const { anchor } = openMenu; closeMenu(); anchor.focus?.(); }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const all = [...openMenu.querySelectorAll('button')], at = all.indexOf(document.activeElement);
    all[(at + (event.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
  }
}, true);

// A dialog with a title: dialog('Share', (close) => [nodes]) ; it's gone from the page once closed
export function dialog(title, build, { wide = false } = {}) {
  const box = h('dialog', { class: `pl-dialog${wide ? ' wide' : ''}`, 'aria-label': title });
  const close = () => box.close();
  const body = h('div', { class: 'pl-dialog-body' });
  const draw = () => body.replaceChildren(...[build(close, draw)].flat(3).filter(Boolean));
  box.append(h('header', {}, h('h2', {}, title), iconButton('close', 'Close', close)), body);
  box.addEventListener('close', () => box.remove());
  box.addEventListener('pointerdown', (event) => { if (event.target === box) close(); });
  document.body.append(box);
  draw();
  box.showModal();
  (matchMedia('(pointer: fine)').matches && body.querySelector('input:not([type="checkbox"], [readonly])') || body.querySelector('button') || box).focus({ preventScroll: true });
  return { close, draw, box };
}

export function clock(at) {
  const date = new Date(at * 1000), today = new Date();
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === today.toDateString()) return time;
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

// Text with its web addresses as links. (Nothing is ever put in as HTML.)
export function linked(text) {
  return String(text).split(/(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)])/g).map((part, index) => (index % 2 ? h('a', { href: part, target: '_blank', rel: 'noopener noreferrer' }, part) : part));
}

// The little Markdown the AI is asked to use: paragraphs, lists, headings, bold, italics, code
function inline(text) {
  const nodes = [];
  let rest = text;
  const rule = /\*\*(.+?)\*\*|`([^`]+)`|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])/;
  for (let found; (found = rule.exec(rest)); rest = rest.slice(found.index + found[0].length)) {
    if (found.index) nodes.push(...linked(rest.slice(0, found.index)));
    nodes.push(found[1] !== undefined ? h('strong', {}, inline(found[1])) : found[2] !== undefined ? h('code', {}, found[2]) : h('em', {}, inline(found[3])));
  }
  if (rest) nodes.push(...linked(rest));
  return nodes;
}
export function markdown(text) {
  const out = [];
  let list = null, words = [];
  const paragraph = () => { if (words.length) out.push(h('p', {}, words.flatMap((line, index) => [index ? h('br') : null, ...inline(line)]))); words = []; };
  let code = null;
  for (const line of String(text).split('\n')) {
    if (/^\s*```/.test(line)) { if (code) { out.push(h('pre', {}, code.join('\n'))); code = null; } else { paragraph(); list = null; code = []; } continue; }
    if (code) { code.push(line); continue; }
    const item = /^(\s*)(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(line), head = /^#{1,6}\s+(.*)$/.exec(line);
    if (item) {
      paragraph();
      const kind = item[2] ? 'ol' : 'ul';
      if (!list || list.localName !== kind) out.push(list = h(kind, item[2] ? { start: item[2] } : {}));
      list.append(h('li', { class: item[1].length > 1 ? 'deeper' : null }, inline(item[3])));
    } else if (head) { paragraph(); list = null; out.push(h('h4', {}, inline(head[1]))); }
    else if (!line.trim()) { paragraph(); if (list) list.loose = true; }
    else if (list && /^\s{2,}/.test(line)) list.lastChild.append(h('br'), ...inline(line.trim()));
    else { list = null; words.push(line); }
  }
  if (code) out.push(h('pre', {}, code.join('\n')));
  paragraph();
  return out;
}
export const nearBottom = (node) => node.scrollHeight - node.scrollTop - node.clientHeight < 80;
// An id for something on a board
export const newId = () => [...crypto.getRandomValues(new Uint8Array(9))].map((byte) => (byte % 36).toString(36)).join('') + Date.now().toString(36).slice(-3);
