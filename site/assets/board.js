// The board: every game as a lane over the same 24 hours, the total on top. Move along it (or use the arrow keys)
// and every number on the right reads that moment instead of now. Lanes have their own scale unless "One scale" is
// on, so a small game's day still shows next to a big one's.

import { format, h } from './format.js';
import { gameMark, shortName } from './games.js';
import { dataTable } from './charts.js';

const NS = 'http://www.w3.org/2000/svg';
const FLOOR = 10; // a lane's scale never tops out below this, so 0 to 1 players doesn't look like a rush
let oneScale = (() => { try { return localStorage.getItem('boardScale') === 'one'; } catch { return false; } })();

const known = (value) => typeof value === 'number';
const whole = (value) => (known(value) ? Math.round(value).toLocaleString('en-US') : '—');

function lane(values, top) {
  const width = Math.max(1, values.length - 1);
  const y = (value) => (98 - (Math.min(value, top) / top) * 94).toFixed(2);
  let line = '', area = '';
  values.forEach((value, index) => {
    if (!known(value)) return;
    const first = !known(values[index - 1]), last = !known(values[index + 1]);
    line += `${first ? 'M' : 'L'}${index},${y(value)}`;
    area += `${first ? `M${index},100L` : 'L'}${index},${y(value)}${last ? `L${index},100Z` : ''}`;
  });
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} 100`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  for (const [name, d] of [['lane-area', area], ['lane-line', line]]) {
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('class', name);
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

function peakOf(values, labels) {
  let at = -1;
  values.forEach((value, index) => { if (known(value) && (at < 0 || value > values[at])) at = index; });
  return at < 0 ? null : { value: values[at], label: labels[at] };
}

// online: { labels, total, series } from the all-games overview. head: what stands above the lanes.
// openGame(id): a lane was clicked.
export function board({ online, games, now, openGame }) {
  const root = h('div', { class: 'board' });
  const labels = online.labels;
  const count = labels.length;
  const rows = games.map((game) => {
    const values = online.series.find((entry) => entry.Name === game.name)?.Values || null;
    return { game, values, peak: values ? peakOf(values, labels) : null, now: game.online };
  }).sort((a, b) => (b.peak?.value ?? -1) - (a.peak?.value ?? -1));
  const total = { values: online.total, peak: peakOf(online.total, labels), now };

  const numbers = []; // [node, row]
  const at = (percent) => `${percent * 100}%`;
  const ticks = labels.map((label, index) => ({ label, index })).filter(({ label }) => /^(00|03|06|09|12|15|18|21):00$/.test(label));

  const draw = () => {
    numbers.length = 0;
    const top = oneScale ? Math.max(FLOOR, ...rows.map((row) => row.peak?.value || 0)) : null;
    const numberOf = (row) => {
      const node = h('span', { class: 'lane-now' }, whole(row.now));
      numbers.push([node, row]);
      return node;
    };
    const peakText = (row) => (Math.round(row.peak?.value) >= 1 ? `peak ${whole(row.peak.value)} at ${row.peak.label}` : '');
    const totalRow = h('div', { class: 'lane lane-total' },
      h('div', { class: 'lane-name' }, h('span', { class: 'lane-text' }, h('strong', {}, 'All games'), h('small', {}, peakText(total)))),
      h('div', { class: 'lane-plot' }, lane(total.values, Math.max(FLOOR, total.peak?.value || 0))), numberOf(total));
    const lanes = rows.map((row) => {
      const quiet = row.game.status.state !== 'ok';
      return h('a', { class: 'lane', href: `#/overview?game=${encodeURIComponent(row.game.id)}`, style: `--lane:var(--game-${row.game.slot || 1})`, title: row.game.name,
        'aria-label': `${shortName(row.game.name)}: ${whole(row.now)} playing now${row.peak ? `, ${peakText(row)}` : ''}` },
      h('div', { class: 'lane-name' }, gameMark(row.game, 34),
        h('span', { class: 'lane-text' }, h('strong', {}, shortName(row.game.name)), h('small', { title: row.game.status.detail || null }, quiet ? row.game.status.label : peakText(row)))),
      h('div', { class: 'lane-plot' }, row.values ? lane(row.values, top ?? Math.max(FLOOR, row.peak?.value || 0)) : null), numberOf(row));
    });
    const time = h('span', { class: 'board-time', hidden: true });
    const cross = h('div', { class: 'board-cross', hidden: true });
    const overlay = h('div', { class: 'board-overlay', 'aria-hidden': 'true' },
      ticks.map(({ index }) => h('i', { style: `left:${at(index / (count - 1))}` })), cross);
    const axis = h('div', { class: 'board-axis', 'aria-hidden': 'true' }, h('div', { class: 'board-ticks' },
      ticks.filter(({ index }) => index > 6 && index < count - 7).map(({ label, index }) => h('span', { style: `left:${at(index / (count - 1))}` }, label)), time));
    const field = h('div', { class: 'board-field', tabindex: '0', role: 'group', 'aria-label': 'Players online over the last 24 hours. Use the left and right arrow keys to read a moment.' }, overlay, totalRow, lanes);
    const spoken = h('span', { class: 'sr-only', 'aria-live': 'polite' });

    let picked = null;
    const read = (index, say = false) => {
      picked = index;
      root.classList.toggle('reading', index !== null);
      cross.hidden = time.hidden = index === null;
      for (const [node, row] of numbers) node.textContent = whole(index === null ? row.now : row.values?.[index]);
      if (index === null) return;
      cross.style.left = time.style.left = at(index / (count - 1));
      time.textContent = labels[index];
      if (say) spoken.textContent = `${labels[index]} UTC: ${numbers.map(([node, row]) => `${row.game ? shortName(row.game.name) : 'all games'} ${node.textContent}`).join(', ')}`;
    };
    const indexAt = (event) => {
      const box = overlay.getBoundingClientRect();
      const share = (event.clientX - box.left) / box.width;
      return share < 0 || share > 1 ? null : Math.round(share * (count - 1));
    };
    field.addEventListener('pointermove', (event) => read(indexAt(event)));
    field.addEventListener('pointerleave', () => read(null));
    field.addEventListener('keydown', (event) => {
      if (event.target !== field) return;
      const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -12, PageDown: 12 }[event.key];
      if (step) { event.preventDefault(); read(Math.min(count - 1, Math.max(0, (picked ?? count - 1) + step)), true); }
      if (event.key === 'Escape') read(null);
    });
    field.addEventListener('blur', () => read(null));
    // A tap reads the moment; the game's name opens it
    let touched = false;
    field.addEventListener('pointerdown', (event) => { touched = event.pointerType !== 'mouse'; });
    field.addEventListener('click', (event) => {
      if (touched && event.target.closest('.lane-plot')) event.preventDefault();
    });

    const scale = h('div', { class: 'segmented small', role: 'group', 'aria-label': 'Scale' },
      [[false, 'Own scale', 'Each lane fills its height at its own peak'], [true, 'One scale', 'Every game against the busiest one']].map(([value, label, title]) => h('button', {
        type: 'button', title, 'aria-pressed': String(oneScale === value),
        onclick: () => {
          oneScale = value;
          try { localStorage.setItem('boardScale', value ? 'one' : 'own'); } catch {}
          draw();
          root.querySelector('.segmented [aria-pressed="true"]')?.focus();
        },
      }, label)));
    const table = h('details', { class: 'data' }, h('summary', {}, 'Show data'));
    table.addEventListener('toggle', () => {
      if (table.open && !table.querySelector('table')) table.append(dataTable(['UTC', 'All games', ...rows.filter((row) => row.values).map((row) => shortName(row.game.name))],
        labels.map((label, index) => [label, online.total[index], ...rows.filter((row) => row.values).map((row) => row.values[index])]), 'int'));
    });
    root.replaceChildren(field, axis, h('div', { class: 'board-foot' }, scale, h('span', { class: 'note' }, 'Last 24 hours, UTC. A gap means a count was missing.'), table), spoken);
  };
  draw();
  return root;
}
