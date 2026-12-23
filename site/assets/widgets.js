// Draws the panel's widget JSON (the collector builds the same widgets the in-game panel shows): Tiles, Line,
// Bars, Columns, Funnel, Table, Text and Section, plus the Money page's own (money.js) and Roblox's
// benchmark cards (benchmarks.js), the highly engaged players counter and milestones (milestones.js), and the Ads and
// Home pages' image cards (promo.js), and the Live page's servers with their players (players.js). Unknown types
// are skipped. Widgets that belong together are drawn together first (arrange): charts in a row share a plate, a funnel
// takes in where its first sessions ended, a section takes its text.

import { format, change, h } from './format.js';
import { lineChart, sparkline, dataTable } from './charts.js';
import { moneyWidgets } from './money.js';
import { benchmarksWidget } from './benchmarks.js';
import { engagedWidget, milestonesWidget } from './milestones.js';
import { promoWidgets } from './promo.js';
import { audienceWidgets } from './audience.js';
import { serversWidget, tasteWidget } from './players.js';
import { panel, stackPanel, sortTable } from './ui.js';


const pct = (value) => (Number.isFinite(value) ? `${(value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0)}%` : '—');
const fact = (label, value, tone = '') => h('div', { class: 'fact' }, h('div', { class: 'fact-label' }, label), h('div', { class: `fact-value ${tone}` }, value));
const tipRow = (label, value) => h('div', { class: 'tooltip-row' }, label, h('span', { class: 'v' }, value));
const legendItem = (key, text) => h('span', { class: 'legend-item' }, h('span', { class: `fkey ${key}` }), text);

const funnelLegend = () => h('div', { class: 'legend' },
  legendItem('fkey-kept', 'Reached the step'), legendItem('fkey-lost', 'Lost since the step before'),
  legendItem('fkey-biggest', 'Biggest drop'), legendItem('fkey-optional', 'Optional step'));

// Steps from an older collector carry no drops: every step then counts from the one before it
function withDrops(steps) {
  if (steps.some((step) => step.From !== undefined || step.Optional)) return steps;
  let biggest = null;
  const list = steps.map((step, index) => {
    if (!index) return { ...step };
    const previous = steps[index - 1].Value;
    const lost = Math.max(0, previous - step.Value);
    return { ...step, From: index - 1, Lost: lost, Rate: previous > 0 ? lost / previous : 0 };
  });
  list.forEach((step, index) => { if (step.Lost > 0 && (biggest === null || step.Lost > list[biggest].Lost)) biggest = index; });
  if (biggest !== null) list[biggest].Biggest = true;
  return list;
}

// One line chart with its title, for a plate of its own or one it shares
function trend(widget) {
  const series = widget.Series.map((entry, index) => ({
    name: entry.Name,
    values: entry.Values,
    // The current period in the accent; the one before dashed and muted, never another hue
    color: index === 0 ? 'var(--primary)' : 'var(--series-prev)',
    dashed: index > 0 && /before/i.test(entry.Name),
  }));
  return lineChart(series, {
    labels: widget.Labels, format: widget.Format, partial: widget.Partial, markers: widget.Markers,
    title: widget.Title, area: series.length === 1 || series.slice(1).every((entry) => entry.dashed),
  });
}

const MAX_ROWS = 300;
const SHORT_FUNNEL = 7; // funnels up to this many steps share a row with another

// A row of figures: [{ label, value, title?, foot?, spark? }]
export function figures(items) {
  return h('section', { class: `figures of-${items.length}` }, items.map((item) => h('div', { class: 'figure', title: item.title || null },
    h('div', { class: 'figure-label' }, item.label),
    h('div', { class: 'figure-line' }, h('div', { class: 'figure-value' }, item.value), item.spark || null),
    item.foot ? h('div', { class: 'figure-foot' }, item.foot) : null)));
}

const Draw = {
  Launch: () => null, // the masthead has it (games.js)
  Section: (widget) => h('header', { class: 'section-title' }, h('h2', {}, widget.Title), widget.Text ? h('p', { class: 'note' }, widget.Text) : null),
  Text: (widget) => (widget.Text ? h('p', { class: `note lead ${widget.Tone === 'error' ? 'error' : ''}` }, widget.Text) : null),

  Tiles: (widget) => figures(widget.Items.map((item) => {
    const delta = change(item.Value, item.Prev, item.Good);
    return {
      label: item.Label, value: format(item.Value, item.Format), title: item.Hint,
      foot: delta ? [h('span', { class: `delta ${delta.tone}`, title: `Before: ${format(item.Prev, item.Format)}` }, delta.text), h('span', {}, `from ${format(item.Prev, item.Format)}`)] : null,
      spark: item.Spark && item.Spark.length > 1 ? sparkline(item.Spark) : null,
    };
  })),

  Line: (widget) => panel(widget.Title, trend(widget)),
  Lines: (widget) => h('section', { class: 'panel bare' }, h('div', { class: 'panel-body trends' },
    widget.Items.map((item) => h('div', { class: 'trend' }, h('h2', { class: 'card-title' }, item.Title), trend(item))))),

  Bars: (widget) => {
    const items = widget.Items || [];
    if (!items.length) return widget.Bare ? null : panel(widget.Title, h('p', { class: 'note' }, 'Nothing yet.'));
    const top = Math.max(1, ...items.map((item) => item.Value));
    const bars = h('div', { class: 'bars' }, items.map((item) => h('div', { class: 'bar-row' },
      h('span', { class: 'bar-label', title: item.Label }, item.Label),
      h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: `width:${(item.Value / top) * 100}%` })),
      h('span', { class: 'bar-value' }, format(item.Value, widget.Format),
        item.Prev !== undefined ? h('span', { class: 'muted' }, `was ${format(item.Prev, widget.Format)}`) : null))));
    return widget.Bare ? bars : panel(widget.Title, bars);
  },

  Columns: (widget) => Draw.Bars({ ...widget, Items: (widget.Items || []).filter((item) => item.Value) }),

  // One funnel: what it's for, a one-line summary, then a bar per step. The bar's full width is the funnel's
  // first step; the solid part is who reached this step, the lighter part right after it who was lost since the
  // step before (red for the biggest drop), and a striped bar is an optional step (players can skip it).
  Funnel: (widget, ctx = {}) => {
    const steps = withDrops(widget.Steps || []);
    const unit = widget.Unit || 'players';
    const description = widget.Description ? h('p', { class: 'card-sub' }, widget.Description) : null;
    const ended = widget.Ended ? Draw.Bars({ ...widget.Ended, Bare: true }) : null;
    const folds = [
      ended ? h('details', { class: 'data' }, h('summary', {}, 'Where first sessions ended'), ended) : null,
      widget.Table ? h('details', { class: 'data' }, h('summary', {}, 'Every step in numbers'), Draw.Table({ ...widget.Table, Title: '' })) : null,
    ].filter(Boolean);
    const table = folds.length ? h('div', { class: 'folded' }, folds) : null;
    const short = steps.length <= SHORT_FUNNEL;
    const plate = (...children) => {
      const node = stackPanel(widget.Title, ...children);
      node.classList.add('funnel-panel');
      if (!short) node.classList.add('long');
      node.tabIndex = -1;
      return node;
    };
    if (!steps.length || !steps.some((step) => step.Value > 0)) {
      return plate(description, h('p', { class: 'note empty' }, `No ${unit} reached this funnel in this range yet.`), table);
    }
    const start = Math.max(1, ...steps.map((step) => step.Value));
    const first = steps.find((step) => !step.Optional) || steps[0];
    const biggest = steps.find((step) => step.Biggest);
    const summary = widget.Summary || {};
    const end = summary.End ?? steps[steps.length - 1].Value;
    const facts = [
      fact('Started', format(first.Value, 'int')),
      fact('Reached the last step', `${format(end, 'int')}${first.Value > 0 ? ` (${pct(end / first.Value)})` : ''}`),
      biggest
        ? fact('Biggest drop', [h('span', { class: 'bad' }, `−${format(biggest.Lost, 'int')} (${pct(biggest.Rate)})`), h('span', { class: 'muted' }, ` ${steps[biggest.From].Label} to ${biggest.Label}`)])
        : fact('Biggest drop', 'None'),
    ];
    if (short) facts.pop(); // its few rows show it
    const tip = h('div', { class: 'tooltip', hidden: true, role: 'status' });
    const show = (row, step) => {
      const lines = [
        h('div', { class: 'tooltip-title' }, `${step.Order ?? ''}${step.Order ? '. ' : ''}${step.Label}`),
        tipRow(unit[0].toUpperCase() + unit.slice(1), format(step.Value, 'int')),
        tipRow('% of start', pct(step.Value / first.Value)),
      ];
      if (step.Optional) lines.push(h('div', { class: 'tooltip-row' }, 'Optional: a later step has more players, so they can skip this one.'));
      else if (step.From !== undefined) {
        lines.push(tipRow(`Lost since "${steps[step.From].Label}"`, `${format(step.Lost, 'int')} (${pct(step.Rate)})`));
      }
      tip.replaceChildren(...lines);
      tip.hidden = false;
      tip.style.left = '50%';
      tip.style.top = `${row.offsetTop - 6}px`;
    };
    const hide = () => { tip.hidden = true; };
    const rows = steps.map((step, index) => {
      const kept = (step.Value / start) * 100;
      const lost = step.From !== undefined ? (step.Lost / start) * 100 : 0;
      const label = `${step.Order ?? index + 1}. ${step.Label}`;
      const row = h('div', {
        class: `fstep${step.Optional ? ' optional' : ''}${step.Biggest ? ' biggest' : ''}`, tabindex: '0',
        'aria-label': `${label}: ${format(step.Value, 'int')} ${unit}${step.Optional ? ', optional' : step.Lost ? `, lost ${format(step.Lost, 'int')}` : ''}`,
      },
        h('span', { class: 'fstep-label', title: label }, h('span', {}, label),
          step.Biggest && !short ? h('span', { class: 'flag bad' }, 'Biggest drop') : null,
          step.Optional ? h('span', { class: 'flag' }, 'optional') : null),
        h('div', { class: 'fbar' },
          h('div', { class: 'fbar-kept', style: `width:${kept}%` }),
          lost > 0 ? h('div', { class: 'fbar-lost', style: `width:${lost}%` }) : null),
        h('span', { class: 'fnum' }, format(step.Value, 'int')),
        h('span', { class: 'fnum muted' }, pct(step.Value / first.Value)),
        h('span', { class: `fnum ${step.Biggest ? 'bad' : 'muted'}` }, step.Optional ? '' : step.From !== undefined ? (step.Lost ? `−${pct(step.Rate)}` : '0%') : ''));
      row.addEventListener('pointerenter', (event) => { if (event.pointerType === 'mouse') show(row, step); });
      row.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') hide(); });
      row.addEventListener('pointerdown', (event) => { if (event.pointerType !== 'mouse') (tip.hidden ? show(row, step) : hide()); });
      row.addEventListener('focus', () => show(row, step));
      row.addEventListener('blur', hide);
      return row;
    });
    return plate(description,
      h('div', { class: 'facts' }, facts),
      summary.Small ? h('p', { class: 'note' }, `Only ${format(first.Value, 'int')} ${unit} so far: too few to read much into the drops yet.`) : null,
      h('div', { class: 'funnel' },
        h('div', { class: 'fstep fhead', 'aria-hidden': 'true' }, h('span', {}, 'Step'), h('span', {}), h('span', { class: 'fnum' }, unit[0].toUpperCase() + unit.slice(1)), h('span', { class: 'fnum' }, '% of start'), h('span', { class: 'fnum' }, 'vs before')),
        ...rows, tip),
      ctx.funnelIndex ? null : funnelLegend(), table);
  },

  // The biggest drops across every funnel, ranked by players lost
  Drops: (widget) => {
    const items = widget.Items || [];
    const description = widget.Description ? h('p', { class: 'card-sub' }, widget.Description) : null;
    if (!items.length) return panel(widget.Title, description, h('p', { class: 'note empty' }, 'No drops yet: no funnel has players in this range.'));
    const top = Math.max(1, ...items.map((item) => item.Lost));
    return panel(widget.Title, description, h('ol', { class: 'drops' }, items.map((item) => h('li', { class: 'drop' },
      h('div', { class: 'drop-text' },
        h('div', { class: 'drop-steps' }, item.From, h('span', { class: 'muted' }, ' to '), item.To),
        h('div', { class: 'drop-funnel' }, item.Funnel, item.Small ? ' (small sample)' : '')),
      h('div', { class: 'drop-bar' }, h('div', { style: `width:${(item.Lost / top) * 100}%` })),
      h('div', { class: 'drop-value' }, `−${format(item.Lost, 'int')}`, h('span', { class: 'muted' }, `${pct(item.Rate)} of ${item.Unit === 'times' ? 'times' : 'them'}`))))));
  },

  // A short legend that opens on demand
  Help: (widget) => h('details', { class: 'help' }, h('summary', {}, widget.Title),
    h('dl', {}, (widget.Items || []).flatMap(([term, text]) => [h('dt', {}, term), h('dd', {}, text)]))),

  // Sortable: click (or Enter on) a header
  Table: (widget) => {
    const rows = widget.Rows || [];
    if (!rows.length) return stackPanel(widget.Title, h('p', { class: 'note' }, 'Nothing yet.'));
    const columns = (widget.Columns || []).map((column, index) => ({
      key: index, name: column.Name || '', text: column.Format === 'text',
      value: (row) => row[index], cell: (row) => format(row[index], column.Format),
    }));
    const table = sortTable(columns, rows.slice(0, MAX_ROWS), { key: null, descending: true });
    const more = rows.length > MAX_ROWS ? h('p', { class: 'note' }, `and ${rows.length - MAX_ROWS} more`) : null;
    return widget.Title ? stackPanel(widget.Title, table, more) : h('div', {}, table, more);
  },
};

Object.assign(Draw, moneyWidgets, promoWidgets, audienceWidgets, { Benchmarks: benchmarksWidget, Engaged: engagedWidget, Milestones: milestonesWidget, Servers: serversWidget, Taste: tasteWidget });

// Puts together what belongs together: charts in a row, a funnel and where its first sessions ended, a section and
// the text under it, and an index over a page of many funnels
function arrange(widgets) {
  const list = [];
  for (const widget of widgets) {
    const last = list[list.length - 1];
    if (widget.Type === 'Line' && last?.Type === 'Line') list[list.length - 1] = { Type: 'Lines', Items: [last, widget] };
    else if (widget.Type === 'Line' && last?.Type === 'Lines') last.Items.push(widget);
    else if (widget.Type === 'Bars' && last?.Type === 'Funnel' && widget.Title?.startsWith(`${last.Title}: where`)) list[list.length - 1] = { ...last, Ended: widget };
    else if (widget.Type === 'Text' && last?.Type === 'Section' && !last.Text && widget.Tone !== 'error') list[list.length - 1] = { ...last, Text: widget.Text };
    else list.push(widget);
  }
  return list;
}

// Every funnel on the page as a small profile of its steps: where to look first, and a way there
const INDEX_FROM = 5; // funnels on a page before it gets an index
function funnelIndex(funnels) {
  return stackPanel('Every funnel', h('p', { class: 'card-sub' }, 'Each shape is how many players are left at each step. Pick one to go to it.'),
    h('div', { class: 'funnel-index' }, funnels.map(({ widget, node }) => {
      const steps = widget.Steps || [];
      const top = Math.max(1, ...steps.map((step) => step.Value));
      const first = steps.find((step) => !step.Optional) || steps[0];
      const end = widget.Summary?.End ?? steps[steps.length - 1]?.Value ?? 0;
      return h('button', { type: 'button', onclick: () => { node.focus({ preventScroll: true }); node.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); } },
        h('span', { class: 'funnel-shape', 'aria-hidden': 'true' }, steps.slice(0, 40).map((step) => h('i', { class: step.Biggest ? 'biggest' : '', style: `height:${Math.max(2, (step.Value / top) * 100)}%` }))),
        h('span', { class: 'funnel-index-name' }, widget.Title),
        h('span', { class: 'muted' }, first?.Value ? `${format(first.Value, 'int')} started, ${pct(end / first.Value)} finished` : 'Nobody yet'));
    })), funnelLegend());
}

// ctx: what some widgets need from the page (Benchmarks: { owner, saveBenchmarks }, Engaged: { owner, saveEngaged },
// Servers: { loadPlayer })
export function renderWidgets(widgets, container, ctx = {}) {
  const nodes = [];
  const funnels = [];
  let pair = null; // the grid that short funnels in a row share
  const list = arrange(widgets || []);
  ctx = { ...ctx, funnelIndex: list.filter((widget) => widget.Type === 'Funnel').length >= INDEX_FROM };
  for (const widget of list) {
    const draw = Draw[widget.Type];
    if (!draw) continue;
    try {
      const node = draw(widget, ctx);
      if (!node) continue;
      if (widget.Type === 'Funnel') {
        if (!funnels.length) nodes.push(null); // the index goes here
        funnels.push({ widget, node, at: funnels.length ? null : nodes.length - 1 });
        if (!node.classList.contains('long')) {
          if (!pair) nodes.push(pair = h('div', { class: 'funnel-pairs' }));
          pair.append(node);
          continue;
        }
      }
      pair = null;
      nodes.push(node);
    } catch (error) {
      console.warn('widget failed', widget.Type, error);
    }
  }
  if (funnels.length >= INDEX_FROM) {
    // Before the first section's title when there is one, so the title stays with its funnels
    const at = funnels[0].at;
    const before = nodes[at - 1]?.classList?.contains('section-title') ? at - 1 : at;
    nodes.splice(at, 1);
    nodes.splice(before, 0, funnelIndex(funnels));
  }
  container.replaceChildren(...nodes.filter(Boolean));
}

export { dataTable };
