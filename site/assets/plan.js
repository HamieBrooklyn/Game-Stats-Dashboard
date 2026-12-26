// The Plans page: every board you're on, for new games and for updates to the ones you have, and starting a new one
// from a template. A board itself is canvas.js.

import { h, timeAgo } from './format.js';
import { panel, notice } from './ui.js';
import { gameMark, shortName } from './games.js';
import { live } from './live.js';
import { dialog, faceOf, icon, iconButton, menu, newId } from './planui.js';
import { gamePicks } from './share.js';
import { moving, wordItem } from './trends.js';

const NS = 'http://www.w3.org/2000/svg';
// A small drawing of what's on a board
function miniature(boxes) {
  const box = document.createElementNS(NS, 'svg');
  box.setAttribute('class', 'pl-mini');
  box.setAttribute('aria-hidden', 'true');
  if (!boxes.length) return box;
  const x = Math.min(...boxes.map((entry) => entry[0])), y = Math.min(...boxes.map((entry) => entry[1]));
  const w = Math.max(...boxes.map((entry) => entry[0] + entry[2])) - x, tall = Math.max(...boxes.map((entry) => entry[1] + entry[3])) - y, edge = Math.max(w, tall) * 0.06;
  box.setAttribute('viewBox', `${x - edge} ${y - edge} ${w + edge * 2} ${tall + edge * 2}`);
  for (const [left, top, wide, high, kind, color] of boxes) {
    const shape = document.createElementNS(NS, 'rect');
    for (const [name, value] of Object.entries({ x: left, y: top, width: wide, height: high, rx: Math.min(wide, high) * 0.06, class: `m-${kind} c-${color || { note: 'yellow', frame: 'gray' }[kind] || 'white'}` })) shape.setAttribute(name, value);
    box.append(shape);
  }
  return box;
}

// --- Templates: what a new plan starts with ---
const note = (x, y, text, color = 'yellow', w = 220, height = 150) => ({ id: newId(), kind: 'note', x, y, w, h: height, text, color, size: 'm', z: 2 });
const list = (x, y, title, rows, w = 280) => ({ id: newId(), kind: 'list', x, y, w, h: 70 + rows.length * 34, title, rows: rows.map((text) => ({ id: newId(), text, done: false })), color: 'white', z: 2 });
const section = (x, y, w, height, title, color) => ({ id: newId(), kind: 'frame', x, y, w, h: height, title, color, z: 0 });
const arrow = (from, to, text = '') => ({ id: newId(), kind: 'link', from: from.id, to: to.id, text, color: 'ink', z: 0 });
const wordsAt = (x, y, words) => words.map((row, index) => ({ ...wordItem(row), id: newId(), x: x + (index % 2) * 240, y: y + Math.floor(index / 2) * 112, z: 2 }));
const cardsAt = (x, y, games) => games.map((game, index) => ({ id: newId(), kind: 'game', game: game.id, universe: game.universe || undefined, place: game.place || undefined, name: shortName(game.name), icon: game.icon || undefined, x, y: y + index * 124, w: 260, h: 104, z: 2 }));

const TEMPLATES = {
  game: {
    name: 'New game', about: 'The idea, what players do over and over, why they click and come back, and the first version', icon: 'games',
    build({ words }) {
      const a = note(40, 540, 'The player does…', 'green'), b = note(320, 540, 'and gets…', 'green'), c = note(600, 540, 'so they can…', 'green');
      return [
        section(0, 0, 520, 430, 'The idea', 'yellow'), note(40, 60, 'The game in one sentence', 'yellow', 440, 150), note(40, 240, 'Who is it for?', 'orange', 210), note(270, 240, 'What does it feel like?', 'orange', 210),
        section(560, 0, 540, 430, 'Popular right now', 'blue'), ...wordsAt(600, 60, words), ...(words.length ? [] : [note(600, 60, 'Drag words in from the Trends tab', 'blue')]),
        section(1140, 0, 520, 430, 'Why they click', 'pink'), note(1180, 60, 'Title ideas', 'pink', 210), note(1410, 60, 'What the icon shows', 'pink', 210), note(1180, 240, 'What the first 10 seconds look like', 'purple', 440, 150),
        section(0, 470, 860, 260, 'What players do, over and over', 'green'), a, b, c, arrow(a, b), arrow(b, c),
        section(900, 470, 760, 260, 'Why they come back tomorrow', 'purple'), note(940, 540, 'Something that’s waiting for them', 'purple'), note(1190, 540, 'Something to show friends', 'purple'), note(1440, 540, 'Something new every week', 'purple', 190),
        list(0, 770, 'First version', ['The core of it, playable', 'The first five minutes', 'Something to buy', 'Icon and thumbnails', 'Test it with friends'], 400), list(440, 770, 'Not in the first version', [], 400),
      ];
    },
  },
  update: {
    name: 'Update', about: 'What players say, what to add, this update’s to-do list and how you’ll tell everyone', icon: 'edit',
    build({ words, games }) {
      const cards = cardsAt(40, 60, games.slice(0, 3));
      return [
        section(0, 0, 340, 430, 'The game', 'gray'), ...cards, ...(cards.length ? [] : [note(40, 60, 'Which game?', 'gray')]),
        section(380, 0, 520, 430, 'What players say and do', 'orange'), note(420, 60, 'What do they ask for?', 'orange', 210), note(650, 60, 'Where do they stop playing?', 'orange', 210), note(420, 240, 'What do they like most?', 'orange', 210), note(650, 240, 'What do they buy?', 'orange', 210),
        section(940, 0, 540, 430, 'Popular right now', 'blue'), ...wordsAt(980, 60, words), ...(words.length ? [] : [note(980, 60, 'Drag words in from the Trends tab', 'blue')]),
        section(0, 470, 900, 270, 'Ideas', 'yellow'), note(40, 540, ''), note(290, 540, ''), note(540, 540, ''),
        list(940, 470, 'This update', ['The main new thing', 'Something for new players', 'Something for the best players', 'Fix what annoys people', 'Test it'], 260), list(1220, 470, 'Telling everyone', ['Update title', 'Icon and thumbnail', 'Roblox event', 'Post and codes'], 260),
      ];
    },
  },
  blank: { name: 'Blank', about: 'An empty board', icon: 'box', build: () => [] },
};

// ctx: { api, ours(), open(id) }
export function newPlan(ctx, game = null, start = game ? 'update' : 'game') {
  const chosen = new Set(game ? [game] : []);
  let kind = start, title = '', busy = false;
  dialog('New plan', (close, draw) => {
    const create = async () => {
      if (busy) return;
      busy = true;
      draw();
      let words = [];
      if (kind !== 'blank') {
        try {
          let { data } = await ctx.api('/v1/trends?scope=all');
          if (data.scopes?.length && data.words.filter((row) => row.week).length < 12) { const all = await Promise.all(data.scopes.map((scope) => ctx.api(`/v1/trends?scope=${encodeURIComponent(scope)}`).then((answer) => answer.data))); data = all.filter((entry) => entry.market?.week).sort((a, b) => b.market.players - a.market.players)[0] || data; }
          if (!data.waiting) words = [...moving(data, 'week', true).filter((row) => row.games > 1 && row.top.share < 0.8), ...data.words].filter((row, index, all) => all.indexOf(row) === index).slice(0, 6);
        } catch { /* it starts without them */ }
      }
      const games = ctx.ours().filter((entry) => chosen.has(entry.id));
      try {
        const made = await live.ask('make', { title: title.trim() || (kind === 'update' && games.length === 1 ? `${shortName(games[0].name)}: next update` : kind === 'game' ? 'New game' : 'Untitled plan'), games: [...chosen], items: TEMPLATES[kind].build({ words, games }) });
        close();
        ctx.open(made.board.id);
      } catch (error) { busy = false; notice(error.message); draw(); }
    };
    return [h('form', { onsubmit: (event) => { event.preventDefault(); create(); } },
      h('div', { class: 'pl-templates', role: 'group', 'aria-label': 'What it starts with' }, Object.entries(TEMPLATES).map(([key, template]) => h('button', { type: 'button', 'aria-pressed': String(key === kind), onclick: () => { kind = key; draw(); } }, icon(template.icon), h('strong', {}, template.name), h('small', {}, template.about)))),
      h('label', { class: 'pl-field' }, h('span', {}, 'Name'), h('input', { class: 'input', value: title, maxlength: '120', placeholder: kind === 'game' ? 'What will you call it?' : kind === 'update' ? 'Next update' : 'Untitled plan', oninput: (event) => { title = event.target.value; } })),
      h('div', { class: 'pl-field' }, h('span', {}, kind === 'update' ? 'Which games?' : 'For games you have? (optional)'), gamePicks(ctx.ours(), chosen)),
      h('button', { class: 'button primary', type: 'submit', disabled: busy }, busy ? 'Making it…' : 'Make the plan'))];
  }, { wide: true });
}

let boards = null;
export async function plansPage(ctx) { // ctx also: game (the one picked in the rail, or null), show(...nodes), here() (still this page?)
  const again = async () => { ({ boards } = await live.ask('boards')); ctx.asOf(Math.floor(Date.now() / 1000)); if (ctx.here()) draw(); };
  const act = (what, body, done) => live.ask(what, body).then(again).then(done, (error) => notice(error.message));
  function card(board) {
    const games = board.games.map((game) => ctx.ours().find((entry) => entry.id === game)).filter(Boolean), mine = board.role === 'own', on = board.people.map((entry) => live.person(entry.id));
    return h('li', { class: 'pl-card' },
      h('a', { href: `#/plans?board=${board.id}` }, miniature(board.mini), h('strong', {}, board.title), h('small', {}, `Changed ${timeAgo(board.updatedAt)}${mine ? '' : `, by ${live.person(board.owner).name}`}`)),
      h('div', { class: 'pl-card-foot' }, h('span', { class: 'pl-card-games' }, games.slice(0, 5).map((game) => h('span', { title: shortName(game.name) }, gameMark(game, 22)))), h('span', { class: 'pl-card-faces' }, on.length > 1 ? on.slice(0, 5).map((person) => h('span', { title: person.name }, faceOf(person, 24))) : null),
        iconButton('more', `More about ${board.title}`, (event) => menu(event.currentTarget, [
          { label: 'Duplicate', icon: 'copy', run: () => act('copy', { board: board.id }, () => notice('Duplicated')) },
          mine ? { label: 'Delete', icon: 'trash', danger: true, run: () => act('bin', { board: board.id }, () => notice(`Deleted ${board.title}`, { label: 'Undo', run: () => act('unbin', { board: board.id }) })) }
            : { label: 'Leave', icon: 'close', danger: true, run: () => { if (confirm(`Leave “${board.title}”?`)) act('leave', { board: board.id }); } },
        ]))));
  }
  function draw() {
    const { game } = ctx, shown = game ? boards.filter((board) => board.games.includes(game.id)) : boards;
    const begin = (kind, label, main) => h('button', { type: 'button', class: `button${main ? ' primary' : ''}`, onclick: () => newPlan(ctx, game?.id || null, kind) }, icon(TEMPLATES[kind].icon), label);
    ctx.show(
      h('div', { class: 'page-bar' }, h('div', {}, h('h1', {}, game ? `Plans for ${shortName(game.name)}` : 'Plans'), h('p', { class: 'note' }, 'Boards for new games and updates. Invite people and plan at the same time.')),
        h('div', { class: 'filters' }, game ? null : begin('game', 'Plan a new game', true), begin('update', game ? 'Plan an update' : 'Plan an update', Boolean(game)), begin('blank', 'Blank'))),
      shown.length ? h('ul', { class: 'pl-cards' }, shown.map(card)) : panel(null, h('p', {}, game ? `No plans for ${shortName(game.name)} yet.` : 'No plans yet. Start one for a new game, or for the next update of one you have.'),
        game && boards.length ? h('a', { href: '#/plans' }, `See all ${boards.length} plan${boards.length === 1 ? '' : 's'}`) : null));
  }
  if (boards) draw();
  if (!live.up) await new Promise((resolve) => { const off = live.on('up', () => { off(); resolve(); }); setTimeout(resolve, 8000); });
  await again();
}
