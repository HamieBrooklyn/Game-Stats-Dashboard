// The pieces every page is built from: a panel (a plate with its title and explanation beside or above what it
// shows), a table that sorts, and the short notice at the bottom of the screen.

import { h } from './format.js';

const inHead = (node) => node instanceof Element && node.matches('.card-title, .card-sub');

// title: text, nodes or null. Children that are a .card-title or .card-sub go up into the head; the rest is the
// body. On a wide page the head stands to the left of the body; `stack: true` keeps it above (wide tables, grids).
export function panel(title, ...children) {
  return build({}, title, children);
}
export function stackPanel(title, ...children) {
  return build({ stack: true }, title, children);
}
function build({ stack }, title, children) {
  const nodes = children.flat(Infinity).filter((node) => node !== null && node !== undefined && node !== false);
  const head = [title ? h('h2', { class: 'card-title' }, title) : null, ...nodes.filter(inHead)].filter(Boolean);
  return h('section', { class: `panel${stack ? ' stack' : ''}${head.length ? '' : ' bare'}` },
    head.length ? h('header', { class: 'panel-head' }, head) : null,
    h('div', { class: 'panel-body' }, nodes.filter((node) => !inHead(node))));
}

// columns: [{ key, name, text?, title?, value(row), cell(row), sortable? }]. state: { key, descending } (kept by the
// caller, so a refresh keeps the sorting). row(item) gives extra attributes for a row.
export function sortTable(columns, rows, state, row = () => ({})) {
  const head = h('tr'), body = h('tbody');
  const draw = () => {
    const column = columns.find((entry) => entry.key === state.key);
    const list = column ? [...rows].sort((a, b) => {
      const x = column.value(a), y = column.value(b);
      if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1;
      if (y === null || y === undefined) return -1;
      const order = typeof x === 'number' ? x - y : String(x).localeCompare(String(y));
      return state.descending ? -order : order;
    }) : rows;
    head.replaceChildren(...columns.map((entry) => h('th', { class: entry.text ? '' : 'n', title: entry.title || null, 'aria-sort': entry.key === state.key ? (state.descending ? 'descending' : 'ascending') : null },
      entry.sortable === false ? entry.name : h('button', { type: 'button', onclick: (event) => {
        if (state.key === entry.key) state.descending = !state.descending;
        else { state.key = entry.key; state.descending = !entry.text; }
        const index = [...head.children].indexOf(event.currentTarget.parentNode);
        draw();
        head.children[index]?.querySelector('button')?.focus({ preventScroll: true });
      } }, entry.name, entry.key === state.key ? h('span', { class: 'sort-mark', 'aria-hidden': 'true' }, state.descending ? '↓' : '↑') : null))));
    body.replaceChildren(...list.map((item) => h('tr', row(item), columns.map((entry) => h('td', { class: entry.text ? '' : 'n' }, entry.cell(item))))));
  };
  draw();
  return h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, head), body));
}

// A short message at the bottom, with one action (an Undo) when there is one
let current = null;
export function notice(text, action = null) {
  current?.remove();
  const node = h('div', { class: 'notice', role: 'status' }, h('span', {}, text),
    action?.run ? h('button', { type: 'button', onclick: () => { node.remove(); action.run(); } }, action.label) : null);
  current = node;
  document.body.append(node);
  if (!action?.stay) setTimeout(() => node.remove(), action ? 8000 : 4500);
}
