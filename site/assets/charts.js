// Hand-made SVG charts: a line chart (crosshair + tooltip on hover, tap to pin on touch, arrow keys, the slot still
// in progress dashed, markers for notes and updates), a sparkline, and a data table under each chart.

import { format, h } from './format.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const element = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  return element;
};

// An axis for values up to `value`: [its top, how many steps], so that every step is a round number of the kind
// (whole players and Robux, minutes and hours for durations)
const WHOLE = new Set(['int', 'robux', 'big']);
const TIME_AXES = [[10, 2], [20, 4], [30, 3], [60, 4], [120, 4], [300, 5], [600, 5], [900, 3], [1200, 4], [1800, 3], [3600, 4], [7200, 4], [10800, 3], [21600, 3], [43200, 4], [86400, 4]];
function axisFor(value, kind) {
  if (kind === 'dur') {
    const axis = TIME_AXES.find(([top]) => value <= top);
    if (axis) return axis;
  }
  if (value <= 0) return [1, 1];
  const power = 10 ** Math.floor(Math.log10(value) + 1e-9);
  const [step, steps] = [[1, 5], [1.5, 3], [2, 4], [2.5, 5], [3, 3], [4, 4], [5, 5], [6, 3], [8, 4], [10, 5]].find(([entry]) => value <= entry * power * (1 + 1e-9));
  const top = WHOLE.has(kind) ? Math.ceil(step * power - 1e-9) : step * power;
  return [top, WHOLE.has(kind) && top < 5 ? top : steps];
}
const axisText = (value, kind) => format(value, ['pct', 'dur', 'usd'].includes(kind) ? kind : kind === 'num' && value < 10 ? 'num' : 'big').replace(/(\.\d*?)0+(?=%?$)/, '$1').replace(/\.(?=%?$)/, '').replace(/^(\d+[mh]) 0[sm]$/, '$1');

export function sparkline(values, color = 'currentColor') {
  const clean = values.map((value) => (typeof value === 'number' ? value : null));
  const max = Math.max(1, ...clean.filter((value) => value !== null));
  const width = 64, height = 18;
  const step = clean.length > 1 ? width / (clean.length - 1) : width;
  let d = '';
  clean.forEach((value, index) => {
    if (value === null) return;
    d += `${d && clean[index - 1] !== null ? 'L' : 'M'}${(index * step).toFixed(1)},${(height - 1 - (value / max) * (height - 2)).toFixed(1)}`;
  });
  const element = svg('svg', { viewBox: `0 0 ${width} ${height}`, class: 'spark', 'aria-hidden': 'true', preserveAspectRatio: 'none' });
  element.append(svg('path', { d, fill: 'none', stroke: color, 'stroke-width': '1.5', 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke' }));
  return element;
}

// series: [{ name, values, color, dashed?, muted? }] (values may hold null = no data)
// options: { labels, format, partial (last slot still in progress), markers: [{ At, Text, Kind }], height }
export function lineChart(series, options) {
  const labels = options.labels || [];
  const count = labels.length;
  const height = options.height || 180;
  const pad = { top: 10, right: 8, bottom: 22, left: 40 };
  const root = h('div', { class: 'chart', tabindex: '0', role: 'group', 'aria-label': `${options.title || 'Chart'}. Use the left and right arrow keys to read it.` });
  const tooltip = h('div', { class: 'tooltip', hidden: true, role: 'status' });
  root.append(tooltip);
  const all = series.flatMap((entry) => entry.values).filter((value) => typeof value === 'number');
  const [top, ticks] = axisFor(Math.max(0, ...all), options.format);
  let pinned = null;
  let show = () => {};

  function draw() {
    root.querySelector('svg')?.remove();
    const width = Math.max(root.clientWidth || 600, 240);
    const plotW = width - pad.left - pad.right, plotH = height - pad.top - pad.bottom;
    const x = (index) => pad.left + (count > 1 ? (index / (count - 1)) * plotW : plotW / 2);
    const y = (value) => pad.top + plotH - (value / top) * plotH;
    const chart = svg('svg', { viewBox: `0 0 ${width} ${height}`, height, role: 'img', 'aria-label': options.title || 'chart' });

    const axis = svg('g', { class: 'axis' });
    for (let tick = 0; tick <= ticks; tick++) {
      const value = (top / ticks) * tick;
      axis.append(svg('line', { class: tick ? 'gridline' : 'gridline base', x1: pad.left, x2: width - pad.right, y1: y(value), y2: y(value) }));
      const text = svg('text', { x: pad.left - 8, y: y(value) + 4, 'text-anchor': 'end' });
      text.textContent = axisText(value, options.format);
      axis.append(text);
    }
    // Evenly spaced names, counted back from the newest
    const every = Math.max(1, Math.ceil((count - 1) / Math.max(1, Math.floor(plotW / 68))));
    for (let index = count - 1; index >= 0; index -= every) {
      const text = svg('text', { x: x(index), y: height - 6, 'text-anchor': count > 1 && x(index) - pad.left < 20 ? 'start' : count > 1 && index === count - 1 ? 'end' : 'middle' });
      text.textContent = labels[index];
      axis.append(text);
    }
    chart.append(axis);

    for (const marker of options.markers || []) {
      const mx = pad.left + (count > 1 ? Math.min(1, Math.max(0, marker.At / (count - 1))) * plotW : 0);
      // (its note shows in the tooltip when that point is hovered or tapped)
      chart.append(svg('line', { class: 'marker', x1: mx, x2: mx, y1: pad.top, y2: pad.top + plotH }));
    }

    for (const entry of series) {
      const color = entry.color || 'var(--primary)';
      const points = entry.values.map((value, index) => (typeof value === 'number' ? [x(index), y(value)] : null));
      const solidEnd = options.partial && !entry.dashed ? count - 2 : count - 1;
      let d = '';
      points.forEach((point, index) => {
        if (!point || index > solidEnd) return;
        d += `${d && points[index - 1] && index - 1 <= solidEnd ? 'L' : 'M'}${point[0].toFixed(1)},${point[1].toFixed(1)}`;
      });
      if (options.area && entry === series[0]) {
        // Close each stretch against the baseline separately so gaps stay empty.
        let area = '';
        points.forEach((point, index) => {
          if (!point || index > solidEnd) return;
          if (!points[index - 1]) area += `M${point[0]},${y(0)}`;
          area += `L${point[0]},${point[1]}`;
          if (!points[index + 1] || index === solidEnd) area += `L${point[0]},${y(0)}Z`;
        });
        chart.append(svg('path', { d: area, fill: color, 'fill-opacity': .1 }));
      }
      const attrs = { fill: 'none', stroke: color, 'stroke-width': '2', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
      if (entry.dashed) attrs['stroke-dasharray'] = '4 4';
      chart.append(svg('path', { d, ...attrs }));
      // The slot still in progress: dashed, so a half-finished hour doesn't read as a drop
      if (options.partial && !entry.dashed && count > 1 && points[count - 1] && points[count - 2]) {
        chart.append(svg('path', { d: `M${points[count - 2][0]},${points[count - 2][1]}L${points[count - 1][0]},${points[count - 1][1]}`, ...attrs, 'stroke-dasharray': '3 4', opacity: '0.7' }));
      }
      // A dot where the line is now
      const lastPoint = points[count - 1];
      if (lastPoint && !entry.dashed) chart.append(svg('circle', { cx: lastPoint[0], cy: lastPoint[1], r: 3.5, fill: color, stroke: 'var(--plate)', 'stroke-width': 2 }));
    }

    const cross = svg('line', { class: 'crosshair', y1: pad.top, y2: pad.top + plotH, visibility: 'hidden' });
    chart.append(cross);
    const dots = series.map((entry) => {
      const dot = svg('circle', { r: 4, fill: entry.color || 'var(--primary)', stroke: 'var(--plate)', 'stroke-width': 2, visibility: 'hidden' });
      chart.append(dot);
      return dot;
    });
    const hit = svg('rect', { x: pad.left, y: 0, width: plotW, height, fill: 'transparent' });
    chart.append(hit);

    show = (index) => {
      if (index === null || index < 0 || index >= count) {
        cross.setAttribute('visibility', 'hidden');
        dots.forEach((dot) => dot.setAttribute('visibility', 'hidden'));
        tooltip.hidden = true;
        return;
      }
      const px = x(index);
      cross.setAttribute('x1', px);
      cross.setAttribute('x2', px);
      cross.setAttribute('visibility', 'visible');
      tooltip.replaceChildren(h('div', { class: 'tooltip-title' }, labels[index], options.partial && index === count - 1 ? ' (in progress)' : ''));
      // Notes and updates at this point (the dashed vertical lines)
      for (const marker of options.markers || []) {
        if (Math.min(count - 1, Math.round(marker.At)) === index) tooltip.append(h('div', { class: 'tooltip-title' }, `${marker.Kind}: ${marker.Text}`));
      }
      series.forEach((entry, i) => {
        const value = entry.values[index];
        if (typeof value === 'number') {
          dots[i].setAttribute('cx', px);
          dots[i].setAttribute('cy', y(value));
          dots[i].setAttribute('visibility', 'visible');
        } else dots[i].setAttribute('visibility', 'hidden');
        tooltip.append(h('div', { class: 'tooltip-row' },
          h('span', { class: 'legend-swatch' + (entry.dashed ? ' dashed' : ''), style: `color:${entry.color || 'var(--primary)'}` }),
          entry.name, h('span', { class: 'v' }, format(value ?? null, options.format))));
      });
      tooltip.hidden = false;
      const half = tooltip.offsetWidth / 2;
      const left = Math.min(Math.max(px, half), width - half);
      tooltip.style.left = `${(left / width) * 100}%`;
      tooltip.style.top = `${pad.top}px`;
    };
    const indexAt = (event) => {
      const rect = chart.getBoundingClientRect();
      const px = ((event.clientX - rect.left) / rect.width) * width;
      return Math.round(((px - pad.left) / plotW) * (count - 1));
    };
    hit.addEventListener('pointermove', (event) => { if (event.pointerType === 'mouse' && pinned === null) show(indexAt(event)); });
    hit.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse' && pinned === null) show(null); });
    hit.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse') return;
      const index = indexAt(event);
      pinned = pinned === index ? null : index;
      show(pinned);
    });
    root.prepend(chart);
    if (pinned !== null) show(pinned);
  }

  let key = null; // the point read with the arrow keys
  root.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -count, End: count }[event.key];
    if (event.key === 'Escape' && key !== null) { key = null; show(null); }
    if (!step) return;
    event.preventDefault();
    key = Math.min(count - 1, Math.max(0, (key ?? count - (step > 0 ? 2 : 0)) + step));
    show(key);
  });
  root.addEventListener('blur', () => { if (key !== null) { key = null; show(pinned); } });

  // Redraw for the width; stop watching once the chart is gone (the page re-renders on updates)
  const observer = new ResizeObserver(() => (root.isConnected ? draw() : observer.disconnect()));
  observer.observe(root);
  queueMicrotask(draw);

  const legend = series.length > 1
    ? h('div', { class: 'legend' }, series.map((entry) => h('span', { class: 'legend-item' },
      h('span', { class: 'legend-swatch' + (entry.dashed ? ' dashed' : ''), style: `color:${entry.color || 'var(--primary)'}` }), entry.name)))
    : null;
  const table = dataTable(['', ...series.map((entry) => entry.name)], labels.map((label, index) => [label, ...series.map((entry) => entry.values[index])]), options.format);
  return h('div', {}, root, legend, h('details', { class: 'data' }, h('summary', {}, 'Show data'), table));
}

// Columns of what is and, lighter on top, what's expected on top of it, with a thin line over how much that can differ.
// items: [{ label, value, more?, low?, high?, tip: () => nodes }]. options: { title, axis: (value) => text, height? }.
// Hover, tap or the arrow keys read a column.
export function columnChart(items, options) {
  const count = items.length, height = options.height || 220;
  const root = h('div', { class: 'chart columns', tabindex: '0', role: 'group', 'aria-label': `${options.title}. Use the left and right arrow keys to read it.` });
  const tooltip = h('div', { class: 'tooltip', hidden: true, role: 'status' });
  root.append(tooltip);
  const [top, ticks] = axisFor(Math.max(0, ...items.map((item) => Math.max(item.value + (item.more || 0), item.high || 0))), 'money');
  let read = null, show = () => {};

  function draw() {
    root.querySelector('svg')?.remove();
    const width = Math.max(root.clientWidth || 600, 240);
    const names = Array.from({ length: ticks + 1 }, (_, tick) => options.axis((top / ticks) * tick));
    const pad = { top: 10, right: 4, bottom: 22, left: 12 + Math.max(...names.map((name) => name.length)) * 6.6 };
    const plotW = width - pad.left - pad.right, plotH = height - pad.top - pad.bottom, slot = plotW / count;
    const y = (value) => pad.top + plotH - (value / top) * plotH;
    const middle = (index) => pad.left + slot * (index + 0.5);
    const thick = Math.max(2, Math.min(24, slot - 2));
    const chart = svg('svg', { viewBox: `0 0 ${width} ${height}`, height, role: 'img', 'aria-label': options.title });
    const axis = svg('g', { class: 'axis' });
    names.forEach((name, tick) => {
      const at = y((top / ticks) * tick);
      axis.append(svg('line', { class: tick ? 'gridline' : 'gridline base', x1: pad.left, x2: width - pad.right, y1: at, y2: at }));
      const text = svg('text', { x: pad.left - 8, y: at + 4, 'text-anchor': 'end' });
      text.textContent = name;
      axis.append(text);
    });
    const now = Math.max(0, items.findIndex((item) => item.now)), every = Math.max(1, Math.ceil(56 / slot));
    items.forEach((item, index) => {
      if ((index - now) % every || middle(index) - pad.left < 12 || width - middle(index) < 14) return;
      const text = svg('text', { x: middle(index), y: height - 6, 'text-anchor': 'middle', class: item.now ? 'now' : '' });
      text.textContent = item.label;
      axis.append(text);
    });
    chart.append(axis);
    // A block standing on `from`, its top corners rounded when nothing stands on it
    const block = (index, from, to, round, kind) => {
      const x = middle(index) - thick / 2, high = y(to), low = y(from), r = round ? Math.min(4, thick / 2, low - high) : 0;
      if (low - high < 0.5) return;
      chart.append(svg('path', { class: kind, d: `M${x},${low}V${high + r}Q${x},${high} ${x + r},${high}H${x + thick - r}Q${x + thick},${high} ${x + thick},${high + r}V${low}Z` }));
    };
    items.forEach((item, index) => {
      const more = item.more || 0, both = item.value > 0 && more > 0;
      if (item.value > 0) block(index, 0, item.value, !more, 'col');
      if (more) block(index, item.value + (both ? Math.min(more / 2, (2 / plotH) * top) : 0), item.value + more, true, 'col-more');
      if (item.high) chart.append(svg('line', { class: 'col-range', x1: middle(index), x2: middle(index), y1: y(item.low), y2: y(item.high) }));
    });
    const lit = svg('rect', { class: 'col-lit', y: pad.top, height: plotH, width: slot, visibility: 'hidden' });
    chart.append(lit);

    show = (index) => {
      read = index === null || index < 0 || index >= count ? null : index;
      lit.setAttribute('visibility', read === null ? 'hidden' : 'visible');
      tooltip.hidden = read === null;
      if (read === null) return;
      lit.setAttribute('x', pad.left + slot * read);
      tooltip.replaceChildren(...items[read].tip());
      const half = tooltip.offsetWidth / 2;
      tooltip.style.left = `${(Math.min(Math.max(middle(read), half), width - half) / width) * 100}%`;
      tooltip.style.top = `${pad.top}px`;
    };
    const at = (event) => { const box = chart.getBoundingClientRect(); return Math.floor((((event.clientX - box.left) / box.width) * width - pad.left) / slot); };
    chart.addEventListener('pointermove', (event) => { if (event.pointerType === 'mouse') show(at(event)); });
    chart.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') show(null); });
    chart.addEventListener('pointerdown', (event) => { if (event.pointerType !== 'mouse') show(read === at(event) ? null : at(event)); });
    root.prepend(chart);
    if (read !== null) show(read);
  }

  root.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -count, End: count }[event.key];
    if (event.key === 'Escape') show(null);
    if (!step) return;
    event.preventDefault();
    show(Math.min(count - 1, Math.max(0, (read ?? Math.max(0, items.findIndex((item) => item.now)) - step) + step)));
  });
  root.addEventListener('blur', () => show(null));
  const observer = new ResizeObserver(() => (root.isConnected ? draw() : observer.disconnect()));
  observer.observe(root);
  queueMicrotask(draw);
  return root;
}

// A plain table of a chart's numbers (the accessible view)
export function dataTable(headers, rows, kind) {
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, headers.map((name, index) => h('th', { class: index ? 'n' : '' }, name)))),
    h('tbody', {}, rows.map((row) => h('tr', {}, row.map((value, index) => h('td', { class: index ? 'n' : '' }, index ? format(value ?? null, kind) : value)))))));
}
