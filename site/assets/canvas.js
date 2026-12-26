// A planning board: the canvas you pan and zoom, everything on it, and everyone who's on it with you. What the cards
// look like is cards.js, keeping them the same for everyone is boardsync.js, and the panel beside it is boardside.js.
//
// Places are in the board's own units; the camera (x, y, k) says which of them is at the top left, and how big.

import { h } from './format.js';
import { shortName, gameMark } from './games.js';
import { notice } from './ui.js';
import { live, upload } from './live.js';
import { closeMenu, faceOf, icon, iconButton, menu, newId } from './planui.js';
import { DRAG } from './trends.js';
import { SIZES, COLORS, TYPED, COLORED, TITLE, keepsShape, arrowNode, arrowPath, cardClass, cardInside, labelOf, readAddress } from './cards.js';
import { createSync } from './boardsync.js';
import { createSide } from './boardside.js';
import { shareDialog, gamesDialog } from './share.js';

const TOOLS = [
  ['select', 'select', 'Select', 'V'], ['hand', 'hand', 'Move around', 'H'], null,
  ['note', 'note', 'Note', 'N'], ['text', 'text', 'Text', 'T'], ['list', 'list', 'To-do list', 'L'], ['frame', 'frame', 'Section', 'F'], ['box', 'box', 'Box', 'R'], ['oval', 'oval', 'Oval', 'O'], ['arrow', 'arrow', 'Arrow', 'A'], null,
  ['pen', 'pen', 'Draw', 'P'], ['eraser', 'eraser', 'Erase drawings', 'E'], ['picture', 'picture', 'Picture or video', 'I'],
];
const CLIP = 'application/x-game-stats-items';
const LEAST = 0.08, MOST = 4;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const typing = (node) => node?.closest?.('input, textarea, select, [contenteditable]');
const touches = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const around = (list) => { const x = Math.min(...list.map((item) => item.x)), y = Math.min(...list.map((item) => item.y)); return { x, y, w: Math.max(...list.map((item) => item.x + item.w)) - x, h: Math.max(...list.map((item) => item.y + item.h)) - y }; };

// id: the board. ours(): our games [{ id, name, icon, online, place, universe }]. show: item ids to go to at once.
// leave(why): back to the list. chat: the site's chat (chat.js).
export function openBoard({ id, api, ours, leave, chat, show = [] }) {
  // --- The page ---
  const frames = h('div', { class: 'pl-frames' }), things = h('div', { class: 'pl-things' }), labels = h('div', { class: 'pl-labels' });
  const arrows = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  arrows.setAttribute('class', 'pl-arrows');
  const world = h('div', { class: 'pl-world' }, frames, arrows, things, labels);
  const over = h('div', { class: 'pl-over' }), people = h('div', { class: 'pl-cursors' }), guides = h('div', { class: 'pl-guides' });
  const view = h('div', { class: 'pl-view', tabindex: '0', role: 'application', 'aria-label': 'Board' }, world, guides, over, people);
  const picks = h('div', { class: 'pl-picked', role: 'toolbar', 'aria-label': 'What you picked', hidden: true });
  const tools = h('div', { class: 'pl-tools', role: 'toolbar', 'aria-label': 'Tools' }), ink = h('div', { class: 'pl-pens', hidden: true });
  const zoomText = h('button', { type: 'button', title: 'Back to 100%', onclick: () => zoomTo(1) });
  const zoom = h('div', { class: 'pl-zoom' }, h('button', { type: 'button', 'aria-label': 'Zoom out', title: 'Zoom out', onclick: () => zoomTo(cam.k / 1.25) }, '−'), zoomText, h('button', { type: 'button', 'aria-label': 'Zoom in', title: 'Zoom in', onclick: () => zoomTo(cam.k * 1.25) }, '+'), iconButton('fit', 'See everything (Shift 1)', () => fit()));
  const empty = h('div', { class: 'pl-empty', hidden: true });
  const pickFile = h('input', { type: 'file', accept: 'image/*,video/*', multiple: true, hidden: true });
  const stage = h('div', { class: 'pl-stage' }, view, empty, picks, zoom, h('div', { class: 'pl-dock' }, ink, tools), pickFile);
  const title = h('input', { class: 'pl-title', 'aria-label': 'Name of the plan', maxlength: '120', spellcheck: 'false' });
  const about = h('div', { class: 'pl-about' }), here = h('div', { class: 'pl-here', 'aria-label': 'On this board now' }), state = h('span', { class: 'pl-state', role: 'status' });
  const undoButton = iconButton('undo', 'Undo', () => travel('undo')), redoButton = iconButton('redo', 'Redo', () => travel('redo'));
  const shareButton = h('button', { type: 'button', class: 'button small primary', onclick: () => shareDialog(id) }, icon('people'), h('span', {}, 'Share'));
  const sideButton = iconButton('panel', 'Side panel', () => side.toggle());
  const top = h('header', { class: 'pl-top' }, h('a', { class: 'icon-button', href: '#/plans', 'aria-label': 'All plans', title: 'All plans' }, icon('back')), title, about, state, h('span', { class: 'spacer' }), here, undoButton, redoButton, shareButton, sideButton);
  const root = h('div', { class: 'pl-root' }, top, h('div', { class: 'pl-main' }, stage));

  // --- What it knows ---
  let role = 'view', page = null, info = null, tool = 'select', gesture = null, editing = null, space = false, pen = { color: 'ink', width: 4 }, stopped = false, seen = false;
  const cam = { x: -400, y: -300, k: 1 };
  const nodes = new Map(), picked = new Set(), others = new Map(), onBoard = new Map(), growing = new Map(), universe = new Map(), words = new Map(), asked = new Set();
  const mayEdit = () => role !== 'view';
  const sync = createSync({ board: id, draw: drawItems, trouble: (text) => { notice(text); reopen(); } });
  const get = (key) => sync.items.get(key);
  const env = {
    get edit() { return mayEdit(); },
    ours: (game) => ours().find((entry) => entry.id === game) || null, gameNow: (key) => universe.get(key), wordNow: (word) => words.get(word),
    tick(item, row) { sync.change([{ id: item.id, rows: get(item.id).rows.map((entry) => (entry.id === row ? { ...entry, done: !entry.done } : entry)) }]); sync.done(); },
  };

  // --- Drawing it ---
  function drawItems(ids, removed) {
    for (const key of removed) {
      nodes.get(key)?.node.remove();
      nodes.get(key)?.label?.remove();
      nodes.delete(key);
      if (editing?.id === key) { editing = null; notice('Somebody deleted what you were writing in.'); }
      picked.delete(key);
    }
    for (const key of ids) { const item = get(key); if (item) (item.kind === 'link' ? drawArrow : drawCard)(item); }
    soon();
    askAbout();
  }
  function drawCard(item) {
    let known = nodes.get(item.id);
    if (!known) {
      known = { node: h('div', { 'data-id': item.id }), item: null };
      nodes.set(item.id, known);
      (item.kind === 'frame' ? frames : things).append(known.node);
    }
    const { node, item: before } = known;
    node.style.transform = `translate(${item.x}px, ${item.y}px)`;
    node.style.width = `${item.w}px`;
    node.style.height = `${item.h}px`;
    node.style.zIndex = String(Math.round(item.z || 0));
    known.item = item;
    const mine = editing?.id === item.id;
    const inside = !before || Object.keys(item).some((field) => !(item.kind === 'draw' ? ['x', 'y', 'z'] : ['x', 'y', 'w', 'h', 'z']).includes(field) && item[field] !== before[field]);
    if (!inside) return;
    node.className = `${cardClass(item)}${picked.has(item.id) ? ' picked' : ''}${mine ? ' editing' : ''}`;
    if (item.kind === 'draw') node.style.setProperty('--width', item.width || 4);
    if (!mine) node.replaceChildren(...cardInside(item, env).filter(Boolean));
  }
  const redraw = (item) => { const known = nodes.get(item.id); if (known) { known.item = null; drawCard(item); } };
  function drawArrow(item) {
    const from = get(item.from), to = get(item.to);
    let known = nodes.get(item.id);
    if (!from || !to || from.kind === 'link' || to.kind === 'link') { known?.node.remove(); known?.label?.remove(); nodes.delete(item.id); return; }
    if (!known) {
      known = { node: arrowNode(), label: h('div', { class: 'pl-label', 'data-id': item.id }) };
      known.node.setAttribute('data-id', item.id);
      nodes.set(item.id, known);
      arrows.append(known.node);
      labels.append(known.label);
    }
    const path = arrowPath(from, to);
    known.node.place(path);
    known.node.setAttribute('class', `pl-arrow c-${item.color || 'ink'}${picked.has(item.id) ? ' picked' : ''}`);
    known.label.style.transform = `translate(${path.middle[0]}px, ${path.middle[1]}px) translate(-50%, -50%)`;
    if (editing?.id !== item.id) { known.label.textContent = item.text || ''; known.label.hidden = !item.text; }
  }
  const boxOf = (item) => { if (item.kind !== 'link') return item; const a = get(item.from), b = get(item.to); if (!a || !b) return { x: 0, y: 0, w: 1, h: 1 }; const [x, y] = arrowPath(a, b).middle; return { x: x - 10, y: y - 10, w: 20, h: 20 }; };

  let due = false;
  const soon = () => { if (!due) { due = true; requestAnimationFrame(() => { due = false; if (!stopped) drawOver(); }); } };
  const screen = (x, y) => [(x - cam.x) * cam.k, (y - cam.y) * cam.k];
  function drawCamera() {
    world.style.transform = `scale(${cam.k}) translate(${-cam.x}px, ${-cam.y}px)`;
    const step = 24 * cam.k * (cam.k < 0.5 ? 4 : 1);
    view.style.backgroundSize = `${step}px ${step}px`;
    view.style.backgroundPosition = `${-cam.x * cam.k}px ${-cam.y * cam.k}px`;
    zoomText.textContent = `${Math.round(cam.k * 100)}%`;
    people.classList.add('still');
    drawPeople();
    soon();
  }
  // Everything that stays the same size on the screen: outlines, handles, other people's picks
  function drawOver() {
    const list = [...picked].map(get).filter(Boolean), out = [];
    const outline = (box, className, ...inside) => { const [x, y] = screen(box.x, box.y); return h('div', { class: className, style: `transform:translate(${x}px,${y}px);width:${box.w * cam.k}px;height:${box.h * cam.k}px` }, inside); };
    for (const [key, other] of others) {
      const who = onBoard.get(key);
      if (!who) continue;
      for (const item of other.picked.map(get).filter((entry) => entry && entry.kind !== 'link').slice(0, 30)) out.push(outline(item, `pl-theirs p-${who.color}`, item.id === other.editing ? h('span', {}, `${who.name} is writing`) : null));
    }
    const solid = list.filter((item) => item.kind !== 'link');
    if (solid.length > 1) for (const item of solid.slice(0, 150)) out.push(outline(item, 'pl-outline thin'));
    if (solid.length && !(editing && solid.length === 1 && TYPED.includes(solid[0].kind) && gesture)) {
      const edges = mayEdit() ? ['nw', 'ne', 'sw', 'se'].map((edge) => h('i', { class: `pl-handle ${edge}`, 'data-handle': edge })) : [];
      const ports = mayEdit() && solid.length === 1 && !editing && !gesture ? ['n', 'e', 's', 'w'].map((edge) => h('b', { class: `pl-port ${edge}`, 'data-port': edge, title: 'Drag to connect' })) : [];
      out.push(outline(around(solid), 'pl-outline', edges, ports));
    }
    if (gesture?.box) out.push(outline(gesture.box, 'pl-marquee'));
    if (gesture?.line) {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = arrowNode();
      path.setAttribute('class', 'pl-arrow c-ink');
      path.place(arrowPath(gesture.line.from, gesture.line.to));
      path.style.transform = `scale(${cam.k}) translate(${-cam.x}px, ${-cam.y}px)`;
      line.setAttribute('class', 'pl-arrows');
      line.append(path);
      out.push(line);
    }
    if (gesture?.stroke) {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      line.setAttribute('class', `pl-arrows pl-stroke c-${pen.color}`);
      path.setAttribute('points', gesture.stroke.map(([x, y]) => screen(x, y).join(',')).join(' '));
      path.setAttribute('stroke-width', String(pen.width * cam.k));
      line.append(path);
      out.push(line);
    }
    for (const entry of growing.values()) out.push(outline(entry.box, 'pl-growing', h('span', {}, `${Math.round(entry.done * 100)}%`)));
    over.replaceChildren(...out);
    guides.replaceChildren(...(gesture?.guides || []).map(([way, at]) => h('i', { class: way, style: way === 'x' ? `left:${(at - cam.x) * cam.k}px` : `top:${(at - cam.y) * cam.k}px` })));
    placePicks(list);
    const nothing = seen && !sync.items.size && !growing.size;
    if (empty.hidden === nothing) { empty.hidden = !nothing; if (nothing) drawEmpty(); }
    undoButton.disabled = !sync.canUndo;
    redoButton.disabled = !sync.canRedo;
  }
  function drawEmpty() {
    empty.replaceChildren(...(mayEdit() ? [h('h2', {}, 'An empty board'), h('p', {}, 'Double-click anywhere to write a note. Drop or paste pictures, videos and links. Drag words in from Trends.'),
      h('div', { class: 'filters' }, h('button', { type: 'button', class: 'button', onclick: () => side.show('trends') }, icon('trend'), 'What’s popular'), live.state?.me.owner ? h('button', { type: 'button', class: 'button', onclick: () => side.show('ai') }, icon('spark'), 'Ask the AI') : null)] : [h('h2', {}, 'Nothing here yet')]).filter(Boolean));
  }
  function drawPeople() {
    const nodesNow = new Map([...people.children].map((node) => [node.dataset.page, node]));
    for (const [key, other] of others) {
      const who = onBoard.get(key);
      if (!who || other.x === null) continue;
      let node = nodesNow.get(key);
      if (!node) {
        const pointer = icon('select');
        node = h('div', { class: `pl-cursor p-${who.color}`, 'data-page': key }, pointer, h('span', {}, who.name));
        people.append(node);
      }
      nodesNow.delete(key);
      const [x, y] = screen(other.x, other.y);
      node.style.transform = `translate(${x}px, ${y}px)`;
    }
    for (const node of nodesNow.values()) node.remove();
  }
  function drawHere() {
    const all = [...onBoard.values()];
    here.replaceChildren(...all.filter((entry) => entry.page !== page).slice(0, 6).map((entry) => h('button', { type: 'button', class: `p-${entry.color}`, title: `Go to ${entry.name}`, 'aria-label': `Go to ${entry.name}`, onclick: () => { const at = others.get(entry.page); if (at && at.x !== null) lookAt(at.x, at.y); else notice(`${entry.name} hasn't moved on the board yet.`); } }, faceOf(entry, 26))));
  }
  function drawTop() {
    if (!info) return;
    if (document.activeElement !== title) title.value = info.title;
    title.readOnly = !mayEdit();
    title.size = Math.max(8, Math.min(44, title.value.length + 1));
    const games = info.games.map((game) => ours().find((entry) => entry.id === game)).filter(Boolean);
    about.replaceChildren(...[...games.slice(0, 4).map((game) => h('a', { href: `#/overview?game=${encodeURIComponent(game.id)}`, title: `${shortName(game.name)}: its stats` }, gameMark(game, 24))),
      mayEdit() ? h('button', { type: 'button', class: 'button small', onclick: () => gamesDialog(id, ours()) }, games.length ? 'Games' : 'Which games?') : null].filter(Boolean));
    shareButton.hidden = !info;
    state.textContent = !live.up ? 'Offline. What you change is kept until you’re back.' : role === 'view' ? 'You can look, not change' : '';
  }

  // --- The camera ---
  const bounds = () => view.getBoundingClientRect();
  const toWorld = (clientX, clientY) => { const box = bounds(); return [(clientX - box.left) / cam.k + cam.x, (clientY - box.top) / cam.k + cam.y]; };
  function zoomTo(k, clientX = null, clientY = null) {
    const box = bounds(), x = clientX ?? box.left + box.width / 2, y = clientY ?? box.top + box.height / 2;
    const [wx, wy] = toWorld(x, y);
    cam.k = clamp(k, LEAST, MOST);
    cam.x = wx - (x - box.left) / cam.k;
    cam.y = wy - (y - box.top) / cam.k;
    drawCamera();
  }
  const center = () => { const box = bounds(); return [cam.x + box.width / 2 / cam.k, cam.y + box.height / 2 / cam.k]; };
  function lookAt(x, y) { const box = bounds(); cam.x = x - box.width / 2 / cam.k; cam.y = y - box.height / 2 / cam.k; drawCamera(); }
  function fit(list = [...sync.items.values()].filter((item) => item.kind !== 'link')) {
    const box = bounds();
    if (!list.length || !box.width) return drawCamera();
    const all = around(list), room = narrow() ? 24 : 70;
    cam.k = clamp(Math.min((box.width - room * 2) / all.w, (box.height - room * 2 - 60) / all.h), LEAST, 1);
    lookAt(all.x + all.w / 2, all.y + all.h / 2 + 20 / cam.k);
  }
  const narrow = () => matchMedia('(max-width: 860px)').matches;
  const inSight = (box) => { const all = bounds(); return touches(box, { x: cam.x, y: cam.y, w: all.width / cam.k, h: all.height / cam.k }); };

  // --- Picking ---
  function pick(ids, add = false) {
    const before = new Set(picked);
    if (!add) picked.clear();
    for (const key of ids) if (get(key)) picked.add(key);
    for (const key of new Set([...before, ...picked])) if (before.has(key) !== picked.has(key)) { const known = nodes.get(key); if (known) known.node.classList.toggle('picked', picked.has(key)); }
    side.picked([...picked]);
    picks.key = null;
    tell();
    soon();
  }
  const solids = () => [...picked].map(get).filter((item) => item && item.kind !== 'link');
  // The bar over what's picked
  function placePicks(list) {
    const off = !list.length || editing || (gesture && gesture.moved);
    picks.hidden = Boolean(off);
    if (off) return;
    const key = JSON.stringify([list.map((item) => [item.id, item.color, item.size]), role]);
    if (picks.key !== key) { picks.key = key; picks.replaceChildren(...pickedTools(list).filter(Boolean)); }
    const all = around(list.map(boxOf)), [x, y] = screen(all.x + all.w / 2, all.y), size = bounds(), width = picks.offsetWidth, height = picks.offsetHeight;
    const above = y - height - 22;
    picks.style.transform = `translate(${clamp(x - width / 2, 8, Math.max(8, size.width - width - 8))}px, ${clamp(above > 8 ? above : screen(0, all.y + all.h)[1] + 22, 8, size.height - height - 84)}px)`;
  }
  function pickedTools(list) {
    const edit = mayEdit(), one = list.length === 1 ? list[0] : null, ids = list.map((item) => item.id);
    const colored = list.filter((item) => COLORED.includes(item.kind)), sized = list.filter((item) => ['note', 'text'].includes(item.kind));
    const set = (changes) => { sync.change(changes); sync.done(); fitText(changes.map((entry) => entry.id)); };
    return [
      edit && colored.length ? h('button', { type: 'button', class: `pl-swatch c-${colored[0].color || 'white'}`, 'aria-label': 'Color', title: 'Color', onclick: (event) => colorMenu(event.currentTarget, colored[0].color, (color) => set(colored.map((item) => ({ id: item.id, color })))) }) : null,
      edit && sized.length ? h('button', { type: 'button', class: 'pl-size', title: 'Letter size', onclick: (event) => menu(event.currentTarget, [['s', 'Small'], ['m', 'Medium'], ['l', 'Large'], ...(sized.every((item) => item.kind === 'text') ? [['xl', 'Huge']] : [])].map(([size, label]) => ({ label, on: sized[0].size === size, run: () => set(sized.map((item) => ({ id: item.id, size }))) }))) }, 'Aa') : null,
      edit && one && TYPED.includes(one.kind) ? iconButton('edit', 'Write (Enter)', () => write(one.id)) : null,
      one?.kind === 'word' ? iconButton('trend', 'How it’s doing', () => side.look(one.word)) : null,
      live.state?.me.owner ? h('button', { type: 'button', class: 'pl-ask', onclick: () => side.quote(ids) }, icon('spark'), 'Ask AI') : null,
      iconButton('chat', 'Send to a chat', (event) => chat.share(event.currentTarget, { board: id, items: ids, label: one ? labelOf(one) : `${ids.length} things from the board`, here: (ref) => side.attach(ref) })),
      edit ? iconButton('more', 'More', (event) => menu(event.currentTarget, moreEntries())) : null,
      edit ? iconButton('trash', 'Delete', remove) : null,
    ];
  }
  const colorMenu = (anchor, now, run) => menu(anchor, [h('div', { class: 'pl-colors', role: 'group', 'aria-label': 'Color' }, COLORS.map((color) => h('button', { type: 'button', class: `pl-swatch c-${color}`, 'aria-label': color, title: color, 'aria-pressed': String(color === now), onclick: () => { closeMenu(); run(color); } })))]);
  const moreEntries = () => [
    { label: 'Duplicate', icon: 'copy', run: duplicate }, solids().length ? { label: 'Put a section around it', icon: 'frame', run: wrap } : false,
    solids().length === 2 ? { label: 'Connect the two', icon: 'arrow', run: () => { const [a, b] = solids(); connect(a.id, b.id); } } : false, null,
    { label: 'Bring to the front', icon: 'front', run: () => order(1) }, { label: 'Send to the back', icon: 'behind', run: () => order(-1) }, null, { label: 'Delete', icon: 'trash', danger: true, run: remove },
  ];

  // --- Changing things ---
  const topZ = () => Math.max(0, ...[...sync.items.values()].map((item) => item.z || 0));
  function remove() { if (!mayEdit() || !picked.size) return; const ids = [...picked]; sync.change([], ids); sync.done(); pick([]); }
  function order(way) {
    const edge = way > 0 ? topZ() : Math.min(0, ...[...sync.items.values()].map((item) => item.z || 0));
    sync.change(solids().sort((a, b) => (a.z || 0) - (b.z || 0)).map((item, index, all) => ({ id: item.id, z: way > 0 ? edge + 1 + index : edge - all.length + index })));
    sync.done();
  }
  function wrap() {
    const box = around(solids()), key = newId();
    sync.change([{ id: key, kind: 'frame', x: box.x - 30, y: box.y - 56, w: box.w + 60, h: box.h + 86, z: topZ() + 1, title: '', color: 'gray' }]);
    sync.done();
    pick([key]);
    write(key);
  }
  function connect(from, to) {
    if (from === to || [...sync.arrowsOn(from)].some((key) => get(key)?.to === to && get(key)?.from === from)) return;
    const key = newId();
    sync.change([{ id: key, kind: 'link', from, to, text: '', color: 'ink', z: 0 }]);
    sync.done();
    pick([key]);
  }
  // Copies, with the arrows between them
  function copiesOf(list, dx, dy) {
    const ids = new Map(list.map((item) => [item.id, newId()])), z = topZ();
    return list.filter((item) => item.kind !== 'link' || (ids.has(item.from) && ids.has(item.to))).map((item, index) => {
      const { by, at, ...rest } = item;
      return item.kind === 'link' ? { ...rest, id: ids.get(item.id), from: ids.get(item.from), to: ids.get(item.to) } : { ...rest, ...(item.kind === 'word' ? { at } : {}), id: ids.get(item.id), x: item.x + dx, y: item.y + dy, z: z + 1 + index };
    });
  }
  const withLinks = (ids) => { const all = new Set(ids); for (const key of ids) for (const link of sync.arrowsOn(key)) if (ids.includes(get(link)?.from) && ids.includes(get(link)?.to)) all.add(link); return [...all].map(get).filter(Boolean); };
  function duplicate() {
    if (!mayEdit() || !picked.size) return;
    const list = copiesOf(withLinks([...picked]), 30, 30);
    if (!list.length) return;
    sync.change(list);
    sync.done();
    pick(list.map((item) => item.id));
  }
  function travel(way) {
    if (editing) finish();
    const ids = sync[way]();
    if (ids.length) { pick(ids.filter(get)); const list = ids.map(get).filter((item) => item && item.kind !== 'link'); if (list.length && !list.some(inSight)) fit(list); }
    soon();
  }
  // How far to the right a box has to go to not lie on anything (overFrames: a section's inside counts as free)
  function roomFor(box, gap, overFrames = false) {
    const rest = [...sync.items.values(), ...[...growing.values()].map((entry) => entry.box)].filter((item) => item.kind !== 'link' && !(overFrames && item.kind === 'frame'));
    let right = 0;
    for (let tries = 0; tries < 80; tries++) { const hit = rest.find((item) => touches({ ...box, x: box.x + right }, item)); if (!hit) break; right = hit.x + hit.w + gap - box.x; }
    return right;
  }
  // New things, put around a place (the middle of what you see when it isn't said). Items: { kind, w?, h?, ... }.
  function add(list, at = null, { choose = true } = {}) {
    if (!mayEdit()) { notice('You can look at this board, but not change it.'); return []; }
    let [x, y] = at || center();
    const z = topZ();
    const made = list.map((item, index) => { const [w, hh] = item.w ? [item.w, item.h] : SIZES[item.form || item.kind]; const whole = { ...item, id: newId(), x: item.x ?? x - w / 2 + index * 24, y: item.y ?? y - hh / 2 + index * 24, w, h: hh, z: z + 1 + index }; return whole; });
    // (not right on top of something, when you didn't point)
    if (!at) { const right = roomFor(around(made), 24, true); for (const item of made) item.x += right; }
    sync.change(made);
    sync.done();
    fitText(made.map((item) => item.id));
    if (choose) pick(made.map((item) => item.id));
    if (!made.some(inSight)) fit(made);
    return made;
  }
  // A set of cards with the arrows between them (what the AI wrote): together, where there's room, as one step
  function put(cards, links) {
    if (!cards.length && !links.length) return;
    if (cards.length) {
      const right = roomFor(around(cards), 60);
      cards = cards.map((item, index) => ({ ...item, x: item.x + right, z: topZ() + 1 + index }));
    }
    sync.change([...cards, ...links.map((link) => ({ ...link, id: newId(), z: 0 }))]);
    fitText(cards.map((item) => item.id));
    sync.done();
    pick(cards.map((item) => item.id));
    if (cards.length) fit(cards.map((item) => get(item.id)));
  }
  // Notes and lists as tall as what's in them
  const heightOf = (item) => {
    const node = nodes.get(item.id)?.node;
    if (!node) return item.h;
    if (item.kind === 'list') { let tall = 16; for (const child of node.children) tall += child.offsetHeight + 6; return tall; }
    const inside = node.querySelector('.pl-words, textarea');
    if (!inside) return item.h;
    if (inside.localName === 'textarea') { inside.style.height = '0'; const tall = inside.scrollHeight; inside.style.height = ''; return tall + (item.kind === 'text' ? 4 : 28); }
    return inside.scrollHeight + (item.kind === 'text' ? 4 : 28);
  };
  function fitText(ids, wait) {
    if (!mayEdit()) return;
    const changes = [];
    for (const item of ids.map(get)) {
      if (!item || !['note', 'text', 'list'].includes(item.kind)) continue;
      const tall = Math.ceil(heightOf(item));
      if (tall > item.h + 1 || (item.kind === 'text' && Math.abs(tall - item.h) > 1)) changes.push({ id: item.id, h: tall });
    }
    if (!changes.length) return;
    const own = !editing && !gesture;
    sync.change(changes, [], wait);
    if (own) sync.done();
  }

  // --- Writing in things ---
  function write(key) {
    const item = get(key);
    if (!item || !mayEdit() || !TYPED.includes(item.kind) || editing?.id === key) return;
    const busy = [...others].find(([, other]) => other.editing === key);
    if (busy) return notice(`${onBoard.get(busy[0])?.name || 'Somebody'} is writing in it right now.`);
    finish();
    const known = nodes.get(key);
    const field = item.kind === 'frame' ? 'title' : 'text';
    editing = { id: key };
    pick([key]);
    if (item.kind === 'list') return editList(item, known);
    const input = h(item.kind === 'frame' || item.kind === 'link' ? 'input' : 'textarea', { class: 'pl-write', maxlength: item.kind === 'link' || item.kind === 'frame' ? '200' : '8000', placeholder: { note: 'Write something', text: 'Text', shape: '', frame: 'Name this section', link: 'What it means' }[item.kind], 'aria-label': 'Text' });
    input.value = item[field] || '';
    const host = item.kind === 'link' ? known.label : known.node;
    const letters = host.querySelector('.pl-words')?.style.fontSize;
    if (letters) input.style.fontSize = letters;
    host.hidden = false;
    host.classList.add('editing');
    host.replaceChildren(item.kind === 'frame' ? h('div', { class: 'pl-frame-title' }, input) : input);
    const wide = () => { if (input.localName === 'input') input.size = Math.max(10, input.value.length + 1); };
    wide();
    input.addEventListener('input', () => { sync.change([{ id: key, [field]: input.value }], [], 160); wide(); fitText([key], 160); });
    input.addEventListener('keydown', (event) => { event.stopPropagation(); if (event.key === 'Escape' || (event.key === 'Enter' && !event.isComposing && (input.localName === 'input' || event.metaKey || event.ctrlKey))) { event.preventDefault(); finish(); view.focus({ preventScroll: true }); } });
    input.addEventListener('blur', () => { if (editing?.id === key) finish(); });
    input.focus({ preventScroll: true });
    if (input.localName === 'input') input.select(); else input.setSelectionRange(input.value.length, input.value.length);
    tell();
  }
  function editList(item, known) {
    let rows = item.rows?.length ? item.rows.map((row) => ({ ...row })) : [{ id: newId(), text: '', done: false }], name = item.title || '';
    const { node } = known;
    const save = () => { sync.change([{ id: item.id, title: name, rows }], [], 160); fitText([item.id], 160); };
    function draw(at = null, where = null) {
      const heading = h('input', { class: 'pl-write', value: name, maxlength: '200', placeholder: 'List', 'aria-label': 'Name of the list', oninput: (event) => { name = event.target.value; save(); }, onkeydown: (event) => keys(event, -1) });
      node.replaceChildren(h('div', { class: 'pl-list-title' }, heading), h('ul', { class: 'pl-list' }, rows.map((row, index) => h('li', { class: row.done ? 'done' : null },
        h('input', { type: 'checkbox', checked: row.done, 'aria-label': 'Done', onchange: (event) => { row.done = event.target.checked; rows = [...rows]; save(); } }),
        h('input', { class: 'pl-write', value: row.text, maxlength: '500', placeholder: 'Something to do', 'aria-label': 'Item', oninput: (event) => { row.text = event.target.value; rows = [...rows]; save(); }, onkeydown: (event) => keys(event, index), onpaste: (event) => pasteRows(event, index) })))),
      h('button', { type: 'button', class: 'pl-row-add', onclick: () => { rows = [...rows, { id: newId(), text: '', done: false }]; save(); draw(rows.length - 1); } }, '+ Add'));
      const fields = node.querySelectorAll('.pl-write'), target = at === null ? (name || item.rows?.length ? fields[fields.length - 1] : fields[0]) : fields[at + 1];
      target?.focus({ preventScroll: true });
      const spot = where ?? target?.value.length;
      target?.setSelectionRange(spot, spot);
      fitText([item.id], 160);
    }
    function pasteRows(event, index) {
      const lines = event.clipboardData.getData('text/plain').split(/\r?\n/).map((text) => text.replace(/^\s*(?:[-*•]|\d+[.)]|\[[ x]?\])\s*/i, '').trim()).filter(Boolean);
      if (lines.length < 2) return;
      event.preventDefault();
      const fresh = lines.slice(0, 150).map((text) => ({ id: newId(), text: text.slice(0, 500), done: false }));
      rows = rows[index].text ? [...rows.slice(0, index + 1), ...fresh, ...rows.slice(index + 1)] : [...rows.slice(0, index), ...fresh, ...rows.slice(index + 1)];
      save();
      draw(index + fresh.length - (rows[index]?.id === fresh[0].id ? 1 : 0));
    }
    function keys(event, index) {
      event.stopPropagation();
      if (event.isComposing) return;
      const { value, selectionStart } = event.target;
      if (event.key === 'Escape') { event.preventDefault(); finish(); view.focus({ preventScroll: true }); }
      else if (event.key === 'Enter') { event.preventDefault(); if (index >= 0) rows[index].text = value.slice(0, selectionStart); rows = [...rows.slice(0, index + 1), { id: newId(), text: index >= 0 ? value.slice(selectionStart) : '', done: false }, ...rows.slice(index + 1)]; save(); draw(index + 1, 0); }
      else if (event.key === 'Backspace' && index >= 0 && !value && rows.length > 1) { event.preventDefault(); rows = rows.filter((_, i) => i !== index); save(); draw(index - 1); }
      else if (event.key === 'ArrowDown' && index < rows.length - 1) { event.preventDefault(); node.querySelectorAll('.pl-write')[index + 2].focus(); }
      else if (event.key === 'ArrowUp' && index >= 0) { event.preventDefault(); node.querySelectorAll('.pl-write')[index].focus(); }
    }
    node.classList.add('editing');
    node.onfocusout = (event) => { if (!node.contains(event.relatedTarget)) setTimeout(() => { if (editing?.id === item.id && !node.contains(document.activeElement) && document.hasFocus()) finish(); }, 0); };
    draw();
    tell();
  }
  function finish() {
    if (!editing) return;
    const { id: key } = editing, item = get(key);
    editing = null;
    if (item) {
      const known = nodes.get(key);
      known.node.classList.remove('editing');
      known.node.onfocusout = null;
      known.label?.classList.remove('editing');
      if (item.kind === 'list') { const rows = item.rows?.filter((row) => row.text.trim()) || []; if (rows.length !== (item.rows?.length || 0)) sync.change([{ id: key, rows }]); }
      if (item.kind === 'text' && !item.text?.trim()) sync.change([], [key]);
      else if (item.kind === 'link') drawArrow(get(key));
      else redraw(get(key));
    }
    sync.done();
    picks.key = null;
    tell();
    soon();
  }

  // --- The pointer ---
  const fingers = new Map();
  let lastTap = { at: 0, id: null };
  view.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch') {
      fingers.set(event.pointerId, [event.clientX, event.clientY]);
      if (fingers.size === 2) { stopGesture(true); gesture = pinch(); return; }
      if (fingers.size > 2) return;
    }
    const { target } = event;
    if (editing && target.closest?.('.editing')) return;
    if (editing) finish();
    view.focus({ preventScroll: true });
    if (gesture) return;
    const at = toWorld(event.clientX, event.clientY), key = target.closest?.('[data-id]')?.dataset?.id || target.closest?.('[data-id]')?.getAttribute('data-id');
    if (event.button === 1 || event.button === 2 || space || tool === 'hand') { if (event.button !== 2) event.preventDefault(); return begin(event, pan(event, event.button === 2 ? key : undefined)); }
    if (event.button !== 0) return;
    if (tool === 'select' && target.closest?.('button, input, video.pl-live')) { if (key && !picked.has(key)) pick([key]); return; }
    event.preventDefault();
    const handle = target.dataset?.handle, port = target.dataset?.port;
    if (handle) return begin(event, resize(handle, at));
    if (port) return begin(event, dragArrow(solids()[0].id));
    if (tool === 'arrow') { if (!key || get(key)?.kind === 'link') return notice('Drag from one thing to another to connect them.'); return begin(event, dragArrow(key)); }
    if (tool === 'pen') return begin(event, dragInk(at));
    if (tool === 'eraser') return begin(event, erase(at));
    if (tool !== 'select') return begin(event, create(tool, at));
    if (!key) return begin(event, event.pointerType === 'touch' ? pan(event, null) : marquee(at, event.shiftKey));
    begin(event, move(key, at, event));
  });
  function begin(event, made) {
    gesture = { ...made, pointer: event.pointerId, from: [event.clientX, event.clientY], moved: false };
    soon();
  }
  function stopGesture(cancelled) { const now = gesture; gesture = null; if (cancelled) now?.cancel?.(); guides.replaceChildren(); soon(); }
  const onMove = (event) => {
    if (fingers.has(event.pointerId)) fingers.set(event.pointerId, [event.clientX, event.clientY]);
    if (gesture?.pinch) return gesture.move();
    if (view.contains(event.target) || gesture) tellCursor(event);
    if (!gesture || event.pointerId !== gesture.pointer) return;
    if (!gesture.moved) {
      if (Math.hypot(event.clientX - gesture.from[0], event.clientY - gesture.from[1]) < (event.pointerType === 'touch' ? 7 : 3)) return;
      gesture.moved = true;
      view.setPointerCapture?.(event.pointerId);
    }
    gesture.move?.(event, toWorld(event.clientX, event.clientY));
    soon();
  };
  const onUp = (event) => {
    fingers.delete(event.pointerId);
    if (gesture?.pinch) { if (fingers.size < 2) stopGesture(); return; }
    if (!gesture || event.pointerId !== gesture.pointer) return;
    const now = gesture;
    gesture = null;
    if (event.type === 'pointercancel') now.cancel?.();
    else if (now.moved) now.end?.(event, toWorld(event.clientX, event.clientY));
    else {
      now.tap?.(event, toWorld(event.clientX, event.clientY));
      // (two taps, or a double click)
      const key = event.target.closest?.('[data-id]')?.getAttribute('data-id') || null;
      if (tool === 'select' && event.button === 0) { if (Date.now() - lastTap.at < 380 && lastTap.id === key) { lastTap.at = 0; twice(key, toWorld(event.clientX, event.clientY)); } else lastTap = { at: Date.now(), id: key }; }
    }
    if (now.moved) swallow = Date.now();
    soon();
  };
  let swallow = 0; // a drag that ended on a link isn't a click on it
  view.addEventListener('click', (event) => { if (Date.now() - swallow < 60 && event.target.closest('a')) event.preventDefault(); }, true);
  addEventListener('pointermove', onMove);
  addEventListener('pointerup', onUp);
  addEventListener('pointercancel', onUp);
  view.addEventListener('contextmenu', (event) => event.preventDefault());
  view.addEventListener('pointerleave', () => { cursorAt = null; tell(); });

  function twice(key, at) {
    const item = key ? get(key) : null;
    if (!item) { if (mayEdit()) { const [made] = add([{ kind: 'note', text: '', color: lastColor.note, size: 'm' }], at); write(made.id); } }
    else if (TYPED.includes(item.kind)) write(key);
    else if (item.kind === 'word') side.look(item.word);
    else if (item.kind === 'image') fit([item]);
  }
  const lastColor = { note: 'yellow', shape: 'white', frame: 'gray' };

  const pan = (event, key) => { // key: right-clicked it (undefined: another button)
    const from = { x: cam.x, y: cam.y };
    return {
      move(now) { cam.x = from.x - (now.clientX - event.clientX) / cam.k; cam.y = from.y - (now.clientY - event.clientY) / cam.k; drawCamera(); },
      tap(now, at) {
        if (key === undefined || event.button !== 2) { if (event.pointerType === 'touch' && tool === 'select') pick([]); return; }
        if (key && !picked.has(key)) pick([key]);
        const spot = h('span', { style: `position:fixed;left:${now.clientX}px;top:${now.clientY}px;width:1px;height:1px` });
        document.body.append(spot);
        menu(spot, key ? (mayEdit() ? moreEntries() : [{ label: 'Look closer', icon: 'fit', run: () => fit(solids()) }]) : [
          ...(mayEdit() ? [['note', 'Note here'], ['list', 'To-do list here'], ['text', 'Text here']].map(([kind, label]) => ({ label, icon: kind, run: () => create(kind, at).tap(null, at) })) : []), mayEdit() ? null : false,
          { label: 'Select everything', icon: 'select', run: () => pick(sync.items.keys()) }, { label: 'See everything', icon: 'fit', run: () => fit() },
        ]);
        setTimeout(() => spot.remove(), 0);
      },
    };
  };
  function pinch() {
    const spots = () => { const [a, b] = [...fingers.values()]; return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, far: Math.max(20, Math.hypot(a[0] - b[0], a[1] - b[1])) }; };
    let last = spots();
    return { pinch: true, move() { if (fingers.size < 2) return; const now = spots(); cam.x -= (now.x - last.x) / cam.k; cam.y -= (now.y - last.y) / cam.k; zoomTo(cam.k * (now.far / last.far), now.x, now.y); last = now; } };
  }
  const marquee = (from, add) => {
    const before = add ? [...picked] : [];
    const made = {
      box: null,
      move(event, [x, y]) {
        made.box = gesture.box = { x: Math.min(x, from[0]), y: Math.min(y, from[1]), w: Math.abs(x - from[0]), h: Math.abs(y - from[1]) };
        const inside = [...sync.items.values()].filter((item) => (item.kind === 'frame' ? item.x >= made.box.x && item.y >= made.box.y && item.x + item.w <= made.box.x + made.box.w && item.y + item.h <= made.box.y + made.box.h : item.kind !== 'link' && touches(item, made.box))).map((item) => item.id);
        pick([...before, ...inside]);
      },
      tap() { if (!add) pick([]); },
    };
    return made;
  };
  // A section takes what's in it along
  const inFrame = (frame) => [...sync.items.values()].filter((item) => item.id !== frame.id && item.kind !== 'link' && item.x + item.w / 2 > frame.x && item.x + item.w / 2 < frame.x + frame.w && item.y + item.h / 2 > frame.y && item.y + item.h / 2 < frame.y + frame.h && (item.kind !== 'frame' || item.w * item.h < frame.w * frame.h));
  function move(key, from, event) {
    const was = picked.has(key);
    if (event.shiftKey) { return { tap() { if (was) { picked.delete(key); pick([...picked]); } else pick([key], true); }, move() {} }; }
    if (!was) pick([key]);
    let start = null;
    return {
      move(now, [x, y]) {
        if (!mayEdit()) return;
        if (!start) {
          if (now.altKey) { const copies = copiesOf(withLinks([...picked]), 0, 0); if (copies.length) { sync.change(copies); pick(copies.map((item) => item.id)); } }
          const all = new Map(solids().map((item) => [item.id, item]));
          for (const item of [...all.values()]) if (item.kind === 'frame') for (const inside of inFrame(item)) all.set(inside.id, inside);
          start = [...all.values()];
          if (!start.length) return;
          start.near = [...sync.items.values()].filter((item) => !all.has(item.id) && item.kind !== 'link' && item.kind !== 'draw' && inSight(item)).slice(0, 300);
          start.box = around(solids());
        }
        if (!start.length) return;
        const [dx, dy] = now.metaKey || now.ctrlKey ? [x - from[0], y - from[1]] : snap(start.box, x - from[0], y - from[1], start.near);
        sync.change(start.map((item) => ({ id: item.id, x: Math.round(item.x + dx), y: Math.round(item.y + dy) })));
      },
      end() { sync.done(); },
      cancel() { if (start) sync.cancel(); },
      tap() { if (was && picked.size > 1) pick([key]); },
    };
  }
  // Lines up with the edges and middles of what's near; the guides show with what
  function snap(box, dx, dy, near) {
    const reach = 6 / cam.k, best = { x: null, y: null };
    for (const [way, size, moved] of [['x', 'w', dx], ['y', 'h', dy]]) {
      for (const item of near) for (const line of [item[way], item[way] + item[size] / 2, item[way] + item[size]]) for (const own of [0, box[size] / 2, box[size]]) {
        const off = line - (box[way] + moved + own);
        if (Math.abs(off) < reach && (!best[way] || Math.abs(off) < Math.abs(best[way].off))) best[way] = { off, line };
      }
    }
    if (gesture) gesture.guides = ['x', 'y'].filter((way) => best[way]).map((way) => [way, best[way].line]);
    return [dx + (best.x?.off || 0), dy + (best.y?.off || 0)];
  }
  function resize(edge, from) {
    const list = solids(), box = around(list), fixed = list.length > 1 || keepsShape(list[0]);
    return {
      move(event, [x, y]) {
        const right = edge.includes('e'), below = edge.includes('s');
        let w = Math.max(24, box.w + (right ? x - from[0] : from[0] - x)), hh = Math.max(24, box.h + (below ? y - from[1] : from[1] - y));
        if (fixed !== event.shiftKey) { // (Shift the other way round)
          const bar = list.length === 1 && ['video', 'clip'].includes(list[0].kind) ? TITLE : 0, scale = Math.max(w / box.w, (hh - bar) / Math.max(1, box.h - bar));
          w = box.w * scale; hh = (box.h - bar) * scale + bar;
        }
        const left = right ? box.x : box.x + box.w - w, up = below ? box.y : box.y + box.h - hh, sx = w / box.w, sy = hh / box.h;
        sync.change(list.map((item) => ({ id: item.id, x: Math.round(left + (item.x - box.x) * sx), y: Math.round(up + (item.y - box.y) * sy), w: Math.round(Math.max(20, item.w * sx)), h: Math.round(Math.max(20, item.h * sy)) })));
      },
      end() { fitText(list.map((item) => item.id)); sync.done(); },
      cancel() { sync.cancel(); },
    };
  }
  function dragArrow(from) {
    const under = (event) => { const key = document.elementsFromPoint(event.clientX, event.clientY).map((node) => node.closest?.('[data-id]')?.getAttribute('data-id')).find((entry) => entry && entry !== from && get(entry) && get(entry).kind !== 'link'); return key || null; };
    return {
      move(event, [x, y]) { const key = under(event); gesture.line = { from: get(from), to: key ? get(key) : { x: x - 1, y: y - 1, w: 2, h: 2 } }; },
      // Let go on nothing: a new note there, connected
      end(event, at) {
        let to = under(event);
        if (!get(from)) return;
        if (!to) { const [w, tall] = SIZES.note; to = newId(); sync.change([{ id: to, kind: 'note', x: Math.round(at[0] - w / 2), y: Math.round(at[1] - 20), w, h: tall, z: topZ() + 1, text: '', color: get(from).kind === 'note' ? get(from).color : lastColor.note, size: 'm' }]); connect(from, to); write(to); } else connect(from, to);
        choose('select');
      },
      tap() { if (tool === 'arrow') notice('Drag from one thing to another to connect them.'); },
    };
  }
  function create(kind, from) {
    const shape = kind === 'box' || kind === 'oval', real = shape ? 'shape' : kind;
    const make = (box) => {
      const key = newId();
      sync.change([{ id: key, kind: real, ...box, z: topZ() + 1, ...{ note: { text: '', color: lastColor.note, size: 'm' }, text: { text: '', color: 'ink', size: 'm' }, list: { title: '', rows: [], color: 'white' }, frame: { title: '', color: lastColor.frame }, shape: { form: kind, text: '', color: lastColor.shape } }[real] }]);
      choose('select');
      write(key);
    };
    return {
      move(event, [x, y]) { gesture.box = { x: Math.min(x, from[0]), y: Math.min(y, from[1]), w: Math.abs(x - from[0]), h: Math.abs(y - from[1]) }; },
      end(event, [x, y]) { make({ x: Math.round(Math.min(x, from[0])), y: Math.round(Math.min(y, from[1])), w: Math.round(Math.max(real === 'text' ? 120 : 60, Math.abs(x - from[0]))), h: Math.round(Math.max(40, Math.abs(y - from[1]))) }); },
      tap(event, [x, y]) { const [w, tall] = SIZES[kind]; make({ x: Math.round(real === 'text' ? x - 4 : x - w / 2), y: Math.round(real === 'text' ? y - 22 : y - tall / 2), w, h: tall }); },
    };
  }
  function dragInk(from) {
    const stroke = [from];
    const made = {
      stroke,
      move(event) { for (const part of event.getCoalescedEvents?.() || [event]) { const at = toWorld(part.clientX, part.clientY), last = stroke.at(-1); if (Math.hypot(at[0] - last[0], at[1] - last[1]) > 1.5 / cam.k) stroke.push(at); } },
      end() {
        const list = thin(stroke, 0.6 / cam.k), xs = list.map((point) => point[0]), ys = list.map((point) => point[1]);
        const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(8, Math.max(...xs) - x), tall = Math.max(8, Math.max(...ys) - y);
        sync.change([{ id: newId(), kind: 'draw', x, y, w, h: tall, z: topZ() + 1, color: pen.color, width: pen.width, points: list.flatMap(([px, py]) => [Math.round(((px - x) / w) * 1000), Math.round(((py - y) / tall) * 1000)]) }]);
        sync.done();
      },
      tap() { stroke.push([from[0] + 0.5, from[1] + 0.5]); made.end(); }, // a dot
    };
    return made;
  }
  function erase(from) {
    const rub = ([x, y]) => {
      const reach = 10 / cam.k;
      const hit = [...sync.items.values()].filter((item) => item.kind === 'draw' && x > item.x - reach && x < item.x + item.w + reach && y > item.y - reach && y < item.y + item.h + reach).filter((item) => {
        const { points } = item;
        for (let i = 0; i < points.length - 2; i += 2) {
          const ax = item.x + (points[i] / 1000) * item.w, ay = item.y + (points[i + 1] / 1000) * item.h, bx = item.x + (points[i + 2] / 1000) * item.w, by = item.y + (points[i + 3] / 1000) * item.h;
          const t = clamp(((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / (((bx - ax) ** 2 + (by - ay) ** 2) || 1), 0, 1);
          if (Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)) < reach + (item.width || 4) / 2) return true;
        }
        return false;
      });
      if (hit.length) sync.change([], hit.map((item) => item.id));
    };
    return { move: (event, at) => rub(at), tap: () => { rub(from); sync.done(); }, end: () => sync.done() };
  }
  // Fewer points for the same line (Douglas-Peucker), never more than a stroke may have
  function thin(points, off) {
    if (points.length < 3) return points;
    const keep = new Uint8Array(points.length), stack = [[0, points.length - 1]];
    keep[0] = keep[points.length - 1] = 1;
    while (stack.length) {
      const [a, b] = stack.pop(), [ax, ay] = points[a], [bx, by] = points[b], long = Math.hypot(bx - ax, by - ay) || 1e-9;
      let far = 0, at = 0;
      for (let i = a + 1; i < b; i++) { const [x, y] = points[i], away = long < 1e-6 ? Math.hypot(x - ax, y - ay) : Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / long; if (away > far) { far = away; at = i; } }
      if (far > off) { keep[at] = 1; stack.push([a, at], [at, b]); }
    }
    const list = points.filter((_, index) => keep[index]);
    return list.length > 2900 ? thin(list, off * 2) : list;
  }

  // The wheel: a trackpad moves the board, a mouse wheel and pinching zoom
  let wheel = { at: 0, mouse: false };
  view.addEventListener('wheel', (event) => {
    event.preventDefault();
    if (Date.now() - wheel.at > 350) wheel.mouse = event.deltaMode !== 0 || (event.deltaX === 0 && Math.abs(event.deltaY) >= 50 && Number.isInteger(event.deltaY) && Math.abs(event.wheelDeltaY || 0) % 120 === 0);
    wheel.at = Date.now();
    if (event.ctrlKey || event.metaKey || (wheel.mouse && !event.shiftKey)) return zoomTo(cam.k * Math.exp(-clamp(event.deltaY * (event.deltaMode ? 24 : 1), -120, 120) * (wheel.mouse ? 0.0016 : 0.01)), event.clientX, event.clientY);
    cam.x += (event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX) / cam.k;
    cam.y += (event.shiftKey && !event.deltaX ? 0 : event.deltaY) / cam.k;
    drawCamera();
  }, { passive: false });

  // --- Tools and keys ---
  function choose(next) {
    if (next === 'picture') return pickFile.click();
    if (!mayEdit() && !['select', 'hand'].includes(next)) return;
    tool = next;
    view.dataset.tool = tool;
    if (!['select', 'hand'].includes(tool)) pick([]);
    drawTools();
  }
  function drawTools() {
    const shown = mayEdit() ? TOOLS : TOOLS.slice(0, 2);
    tools.replaceChildren(...shown.map((entry) => (entry ? h('button', { type: 'button', class: 'icon-button', 'aria-label': entry[2], title: `${entry[2]} (${entry[3]})`, 'aria-pressed': String(tool === entry[0]), onclick: () => choose(entry[0]) }, icon(entry[1])) : h('hr'))));
    ink.hidden = tool !== 'pen';
    if (tool === 'pen') {
      ink.replaceChildren(...COLORS.filter((color) => color !== 'white').map((color) => h('button', { type: 'button', class: `pl-swatch c-${color}`, 'aria-label': color, title: color, 'aria-pressed': String(pen.color === color), onclick: () => { pen.color = color; drawTools(); } })), h('hr'),
        ...[[2, 'Thin'], [4, 'Medium'], [10, 'Thick'], [24, 'Marker']].map(([width, label]) => h('button', { type: 'button', class: 'pl-width', 'aria-label': label, title: label, 'aria-pressed': String(pen.width === width), onclick: () => { pen.width = width; drawTools(); } }, h('i', { style: `height:${Math.min(14, width)}px` }))));
    }
  }
  pickFile.addEventListener('change', () => { addFiles([...pickFile.files]); pickFile.value = ''; });
  const busy = (event) => typing(event.target) || document.querySelector('dialog[open]') || event.target.closest?.('.ct-root');
  const onKey = (event) => {
    if (busy(event) || event.isComposing) return;
    const command = event.metaKey || event.ctrlKey, key = event.key.toLowerCase();
    const run = (what) => { event.preventDefault(); what(); };
    if (key === ' ') { if (event.target.closest?.('button, a')) return; event.preventDefault(); space = true; view.classList.add('grab'); return; }
    if (command && key === 'z') return run(() => travel(event.shiftKey ? 'redo' : 'undo'));
    if (command && key === 'y') return run(() => travel('redo'));
    if (command && key === 'a') return run(() => pick(sync.items.keys()));
    if (command && key === 'd') return run(duplicate);
    if (command && (key === '=' || key === '+')) return run(() => zoomTo(cam.k * 1.25));
    if (command && key === '-') return run(() => zoomTo(cam.k / 1.25));
    if (command && key === '0') return run(() => zoomTo(1));
    if (command || event.altKey) return;
    if (event.shiftKey && event.code === 'Digit1') return run(() => fit());
    if (key === 'delete' || key === 'backspace') return run(remove);
    if (key === 'escape') { if (gesture) { stopGesture(true); return; } if (tool !== 'select') choose('select'); else pick([]); return; }
    if (key === 'enter' && picked.size === 1 && !event.target.closest?.('button, a')) return run(() => write([...picked][0]));
    const step = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[key];
    if (step && !event.target.closest?.('[role="tablist"]')) return run(() => {
      const far = event.shiftKey ? 40 : 8;
      if (!picked.size || !mayEdit()) { cam.x += (step[0] * 60) / cam.k; cam.y += (step[1] * 60) / cam.k; return drawCamera(); }
      sync.change(solids().map((item) => ({ id: item.id, x: item.x + step[0] * far, y: item.y + step[1] * far })));
      sync.done();
    });
    if (event.shiftKey) return;
    const byKey = TOOLS.find((entry) => entry && entry[3].toLowerCase() === key);
    if (byKey) run(() => choose(byKey[0]));
  };
  const onKeyUp = (event) => { if (event.key === ' ') { space = false; view.classList.remove('grab'); } };
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', onKeyUp);

  // --- Pasting and dropping ---
  const onCopy = (event) => {
    if (busy(event) || !picked.size || String(getSelection())) return;
    event.preventDefault();
    const list = withLinks([...picked]);
    event.clipboardData.setData(CLIP, JSON.stringify(list));
    event.clipboardData.setData('text/plain', list.filter((item) => item.kind !== 'link').map((item) => (item.kind === 'list' ? [item.title, ...(item.rows || []).map((row) => `- ${row.text}`)].filter(Boolean).join('\n') : item.kind === 'web' ? item.url : item.kind === 'clip' ? `https://youtu.be/${item.video}` : item.text || labelOf(item))).join('\n\n'));
    if (event.type === 'cut') remove();
  };
  // Where to paste: at the pointer, or beside the last one when it hasn't moved since
  let pasted = 0, pastedAt = '';
  const pasteSpot = () => { const now = String(cursorAt); if (!cursorAt || now === pastedAt) return null; pastedAt = now; return cursorAt; };
  const onPaste = (event) => {
    if (busy(event) || !mayEdit()) return;
    const data = event.clipboardData, own = data.getData(CLIP);
    event.preventDefault();
    if (own) {
      try {
        const list = JSON.parse(own), solid = list.filter((item) => item.kind !== 'link');
        const box = around(solid), [x, y] = cursorAt || center(), off = inSight(box) && !cursorAt ? [30 * ++pasted, 30 * pasted] : [x - box.x - box.w / 2, y - box.y - box.h / 2];
        const made = copiesOf(list, Math.round(off[0]), Math.round(off[1]));
        sync.change(made);
        sync.done();
        return pick(made.map((item) => item.id));
      } catch { /* not ours after all */ }
    }
    const files = [...data.files];
    if (files.length) return addFiles(files, pasteSpot());
    addText(data.getData('text/plain'), pasteSpot());
  };
  document.addEventListener('copy', onCopy);
  document.addEventListener('cut', onCopy);
  document.addEventListener('paste', onPaste);
  async function addText(text, at = null) {
    const clean = text.trim();
    if (!clean) return;
    const address = readAddress(clean);
    if (address?.kind === 'game') {
      const where = at;
      try { const { data } = await api(`/v1/plan/place?id=${address.place}`); universe.set(data.game.universe, data.game); add([{ kind: 'game', universe: data.game.universe, place: address.place, name: data.game.name, icon: data.game.icon || undefined, ...(ours().some((game) => game.universe === data.game.universe) ? { game: ours().find((game) => game.universe === data.game.universe).id } : {}) }], where); } catch { add([{ kind: 'web', url: address.url, title: 'Roblox game' }], where); }
      return;
    }
    if (address) return add([address], at);
    // A pasted list of lines is a to-do list when it looks like one
    const lines = clean.split(/\r?\n/).filter((line) => line.trim());
    if (lines.length > 1 && lines.every((line) => /^\s*(?:[-*•]|\d+[.)]|\[[ x]?\])\s+/i.test(line))) return add([{ kind: 'list', title: '', color: 'white', rows: lines.slice(0, 200).map((line) => ({ id: newId(), text: line.replace(/^\s*(?:[-*•]\s*)?(?:\d+[.)]\s*)?(?:\[[ x]?\])?\s*/i, '').slice(0, 500), done: /\[x\]/i.test(line) })) }], at);
    add([{ kind: 'note', text: clean.slice(0, 8000), color: lastColor.note, size: clean.length > 160 ? 's' : 'm', w: clean.length > 300 ? 320 : 200, h: 160 }], at);
  }
  // Pictures and videos: a box with how far it is, then the thing itself
  async function sizeOf(file) {
    const url = URL.createObjectURL(file);
    try {
      if (file.type.startsWith('image/')) { const picture = new Image(); picture.src = url; await picture.decode(); return [picture.naturalWidth, picture.naturalHeight]; }
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.src = url;
      await new Promise((resolve, reject) => { video.onloadedmetadata = resolve; video.onerror = reject; setTimeout(resolve, 4000); });
      return [video.videoWidth || 640, video.videoHeight || 360];
    } catch { return [640, 400]; } finally { URL.revokeObjectURL(url); }
  }
  async function addFiles(files, at = null) {
    if (!mayEdit()) return notice('You can look at this board, but not change it.');
    let [x, y] = at || center();
    for (const file of files.slice(0, 20)) {
      const kind = file.type.startsWith('video/') ? 'video' : 'image';
      const [wide, tall] = await sizeOf(file), scale = Math.min(1, 480 / Math.max(wide, tall));
      const w = Math.max(60, Math.round(wide * scale)), hh = Math.max(40, Math.round(tall * scale)) + (kind === 'video' ? TITLE : 0);
      const key = newId(), box = { x: Math.round(x - w / 2), y: Math.round(y - hh / 2), w, h: hh };
      if (!at) { const right = roomFor(box, 24, true); box.x += right; x += right; }
      x += w + 24;
      growing.set(key, { box, done: 0 });
      soon();
      upload(file, `b:${id}`, (done) => { if (growing.has(key)) growing.get(key).done = done; soon(); }).then((saved) => { if (stopped) return; sync.change([{ id: key, kind: saved.kind || kind, ...box, z: topZ() + 1, file: saved.id, name: file.name || (kind === 'video' ? 'Video' : 'Picture') }]); sync.done(); pick([key]); }, (error) => notice(error.message)).then(() => { growing.delete(key); soon(); });
    }
  }
  stage.addEventListener('dragover', (event) => { if (!mayEdit()) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; });
  stage.addEventListener('drop', (event) => {
    event.preventDefault();
    if (!mayEdit()) return;
    const at = toWorld(event.clientX, event.clientY), data = event.dataTransfer, ownItems = data.getData(DRAG);
    if (ownItems) { try { add(JSON.parse(ownItems), at); } catch { /* not ours */ } return; }
    if (data.files.length) return addFiles([...data.files], at);
    addText(data.getData('text/uri-list').split('\n').find((line) => line && !line.startsWith('#')) || data.getData('text/plain'), at);
  });

  // --- Everyone else ---
  let cursorAt = null, toldAt = 0, later = null;
  function tellCursor(event) { cursorAt = view.contains(event.target) || gesture ? toWorld(event.clientX, event.clientY) : null; tell(); }
  function tell() {
    if (later) return;
    later = setTimeout(() => {
      later = null;
      toldAt = Date.now();
      if (onBoard.size > 1) live.send({ t: 'cursor', board: id, x: cursorAt?.[0] ?? null, y: cursorAt?.[1] ?? null, picked: [...picked].slice(0, 50), editing: editing?.id || null });
    }, Math.max(0, 50 - (Date.now() - toldAt)));
  }

  // What's playing now, and how the words are doing now
  let askSoon = null;
  function askAbout() { askSoon ||= setTimeout(() => { askSoon = null; refreshFacts(false); }, 300); }
  async function refreshFacts(again) {
    const items = [...sync.items.values()];
    const games = [...new Set(items.filter((item) => item.kind === 'game' && item.universe).map((item) => item.universe))].filter((key) => again || !asked.has(key)).slice(0, 50);
    const fresh = [...new Set(items.filter((item) => item.kind === 'word').map((item) => item.word))].filter((word) => again || !asked.has(`w ${word}`)).slice(0, 40);
    for (const key of games) asked.add(key);
    for (const word of fresh) asked.add(`w ${word}`);
    if (games.length) api(`/v1/plan/games?ids=${games.join(',')}`).then(({ data }) => { for (const game of data.games) universe.set(game.universe, game); for (const item of sync.items.values()) if (item.kind === 'game' && games.includes(item.universe)) redraw(item); }, () => {});
    for (const word of fresh) {
      await api(`/v1/trends/word?quick=1&q=${encodeURIComponent(word)}`).then(({ data }) => { words.set(word, data); for (const item of sync.items.values()) if (item.kind === 'word' && item.word === word) redraw(item); }, () => {});
      if (stopped) return;
    }
  }
  const minute = setInterval(() => { if (!document.hidden) refreshFacts(true); }, 120000);

  // --- Opening, and being thrown off ---
  const side = createSide({ id, api, ours, chat, stage, get: (key) => get(key), picked: () => [...picked], add, put, addText, center, mayEdit, focus, inSight, role: () => role, items: () => sync.items });
  root.querySelector('.pl-main').append(side.node);
  function focus(ids) { const list = ids.map(get).filter(Boolean); if (!list.length) return notice('That isn’t on the board any more.'); pick(ids); fit(list.map(boxOf)); if (narrow()) side.toggle(false); }
  const setHere = (list) => { onBoard.clear(); for (const entry of list) onBoard.set(entry.page, entry); for (const key of [...others.keys()]) if (!onBoard.has(key)) others.delete(key); drawHere(); drawPeople(); soon(); if (onBoard.size > 1) tell(); };
  async function reopen() {
    try {
      const answer = await live.ask('open', { board: id });
      if (stopped) return;
      ({ page } = answer);
      info = answer.board;
      role = info.role;
      others.clear();
      sync.load(answer.items);
      setHere(answer.here);
      side.load(answer);
      drawTop();
      drawTools();
      picks.key = null;
      if (!seen) {
        seen = true;
        const before = JSON.parse(sessionStorage.getItem(`board-view:${id}`) || 'null');
        if (show.length) focus(show); else if (before) { Object.assign(cam, before); drawCamera(); } else fit();
      }
      soon();
    } catch (error) { if (!error.offline && !stopped) leave(error.message); }
  }
  const off = [
    live.on('up', reopen), live.on('down', () => { sync.away(); others.clear(); drawPeople(); drawTop(); }),
    live.on('ops', (message) => { if (message.board === id) sync.remote(message); }),
    live.on('here', (message) => { if (message.board === id) setHere(message.here); }),
    live.on('cursor', (message) => {
      const before = others.get(message.page), changed = !before || before.editing !== message.editing || String(before.picked) !== String(message.picked);
      others.set(message.page, message);
      people.classList.remove('still');
      drawPeople();
      if (changed) soon();
    }),
    live.on('off', (message) => { if (message.board === id) leave('You’re not on that board any more.'); }),
    live.on('role', (message) => { if (message.board !== id) return; finish(); role = message.role; choose('select'); drawTop(); picks.key = null; for (const item of sync.items.values()) if (item.kind === 'list') redraw(item); soon(); notice(role === 'view' ? 'You can look at this board now, not change it.' : 'You can change this board now.'); }),
    live.on('state', (message) => { const now = message.boards.find((board) => board.id === id); if (now) { info = now; drawTop(); } }),
  ];
  title.addEventListener('change', () => { if (title.value.trim() !== info.title) live.ask('edit', { board: id, title: title.value }).catch((error) => notice(error.message)); });
  title.addEventListener('input', () => { title.size = Math.max(8, Math.min(44, title.value.length + 1)); });
  title.addEventListener('keydown', (event) => { if (event.key === 'Enter') title.blur(); if (event.key === 'Escape') { title.value = info.title; title.blur(); } });
  const onHide = () => sync.send();
  addEventListener('pagehide', onHide);
  const watcher = new ResizeObserver(() => soon());
  watcher.observe(view);
  document.body.append(root);
  document.body.classList.add('on-board');
  choose('select');
  drawCamera();
  if (live.up) reopen(); else drawTop();
  view.focus({ preventScroll: true });

  return {
    id, focus, chat: () => side.show('chat'), refresh: () => { drawTop(); for (const item of sync.items.values()) if (item.kind === 'game' && item.game) redraw(item); },
    stop() {
      finish();
      sessionStorage.setItem(`board-view:${id}`, JSON.stringify(cam));
      stopped = true;
      sync.stop();
      live.ask('close').catch(() => {});
      for (const undo of off) undo();
      side.stop();
      closeMenu();
      clearInterval(minute);
      clearTimeout(later);
      clearTimeout(askSoon);
      watcher.disconnect();
      removeEventListener('pointermove', onMove); removeEventListener('pointerup', onUp); removeEventListener('pointercancel', onUp); removeEventListener('pagehide', onHide);
      for (const [type, run] of [['keydown', onKey], ['keyup', onKeyUp], ['copy', onCopy], ['cut', onCopy], ['paste', onPaste]]) document.removeEventListener(type, run);
      root.remove();
      document.body.classList.remove('on-board');
    },
  };
}
